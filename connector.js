'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const Database = require('better-sqlite3');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers,
  jidNormalizedUser, delay
} = require('@whiskeysockets/baileys');
const config = require('./config');

for (const dir of [config.dataDir, config.authDir, path.join(config.dataDir, 'tmp')]) fs.mkdirSync(dir, { recursive: true });
const log = pino({ level: config.logLevel });
const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, tags TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, phone TEXT NOT NULL, direction TEXT NOT NULL, type TEXT NOT NULL, body TEXT, status TEXT NOT NULL, wa_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, action TEXT NOT NULL, detail TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS otp_meta(phone TEXT PRIMARY KEY, code_hash TEXT, expires_at INTEGER, last_sent_at INTEGER, attempts INTEGER DEFAULT 0, history TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS connection_history(id INTEGER PRIMARY KEY, event TEXT NOT NULL, detail TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS api_logs(id INTEGER PRIMARY KEY, method TEXT, route TEXT, status INTEGER, duration_ms INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: config.jsonLimit }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());

const sessions = new Map();
const otpCache = new Map();
let sock = null, connecting = false, qrText = null, qrExpiresAt = 0;
let reconnectTimer = null, reconnectAttempts = 0, lastSendAt = 0, startedAt = Date.now();
let lastDisconnect = null;
const insertActivity = db.prepare('INSERT INTO activity(action,detail) VALUES(?,?)');
const insertMessage = db.prepare('INSERT INTO messages(phone,direction,type,body,status,wa_id) VALUES(?,?,?,?,?,?)');
const apiLog = db.prepare('INSERT INTO api_logs(method,route,status,duration_ms) VALUES(?,?,?,?)');
function activity(action, detail='') { try { insertActivity.run(action, String(detail).slice(0,500)); } catch {} }
function json(res, status, data) { return res.status(status).json({ success: status < 400, ...data }); }
function safeEqual(a,b) { const x=Buffer.from(String(a)); const y=Buffer.from(String(b)); return x.length===y.length && crypto.timingSafeEqual(x,y); }
function sign(value) { return crypto.createHmac('sha256', config.sessionSecret).update(value).digest('hex'); }
function normalizePhone(value) {
  let n=String(value||'').replace(/\\D/g,'');
  if(n.length===10 && config.defaultCountry==='IN') n='91'+n;
  return /^\\d{10,15}$/.test(n) ? n : '';
}
function jid(phone) { return jidNormalizedUser(`${normalizePhone(phone)}@s.whatsapp.net`); }
function auth(req,res,next) {
  const raw=req.cookies.rb_session;
  if(!raw) return json(res,401,{error:'Authentication required'});
  const [id,mac]=raw.split('.');
  if(!id || !mac || !safeEqual(sign(id),mac)) return json(res,401,{error:'Invalid session'});
  const session=sessions.get(id);
  if(!session || session.expires<Date.now()) { sessions.delete(id); res.clearCookie('rb_session'); return json(res,401,{error:'Session expired'}); }
  session.expires=Date.now()+config.sessionTtlMs;
  req.session=session;
  next();
}
function csrf(req,res,next) {
  if (['GET','HEAD','OPTIONS'].includes(req.method)) return next();
  if(!req.session || !req.get('x-csrf-token') || !safeEqual(req.get('x-csrf-token'),req.session.csrf)) return json(res,403,{error:'CSRF validation failed'});
  next();
}
const loginLimiter=rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false,message:{success:false,error:'Too many login attempts. Try later.'}});
const apiLimiter=rateLimit({windowMs:60*1000,limit:120,standardHeaders:true,legacyHeaders:false});
app.use('/api',apiLimiter);
app.use((req,res,next)=>{ const start=Date.now(); res.on('finish',()=>{ if(req.path.startsWith('/api/')) { try{apiLog.run(req.method,req.path,res.statusCode,Date.now()-start);}catch{} } }); next(); });

app.get('/api/health',(req,res)=>json(res,200,{service:'rb-whatsapp-manager',version:config.version,uptime:process.uptime(),connected:!!sock?.user,db:'ok'}));
app.get('/api/status',(req,res)=>json(res,200,{connected:!!sock?.user,connecting,qrAvailable:!!qrText&&qrExpiresAt>Date.now(),reconnectAttempts}));
app.get('/api/version',(req,res)=>json(res,200,{name:config.name,version:config.version,node:process.version}));
app.get('/api/uptime',(req,res)=>json(res,200,{seconds:Math.floor(process.uptime()),startedAt:new Date(startedAt).toISOString()}));
app.get('/api/system',(req,res)=>json(res,200,{node:process.version,platform:process.platform,arch:process.arch,memory:process.memoryUsage(),uptime:process.uptime(),storage:config.dataDir}));
app.get('/api/login/csrf',(req,res)=>json(res,200,{csrf:'login-form'}));
app.post('/api/login',loginLimiter,(req,res)=>{
  const pin=String(req.body.pin||'');
  if(!safeEqual(pin,config.dashboardPin)){ activity('login_failed',req.ip); return json(res,401,{error:'Incorrect PIN'}); }
  const id=crypto.randomBytes(32).toString('hex'), csrfToken=crypto.randomBytes(24).toString('hex');
  sessions.set(id,{expires:Date.now()+config.sessionTtlMs,csrf:csrfToken});
  res.cookie('rb_session',id+'.'+sign(id),{httpOnly:true,sameSite:'strict',secure:config.cookieSecure,path:'/',maxAge:config.sessionTtlMs});
  activity('login','Dashboard login');
  return json(res,200,{message:'Logged in',csrf:csrfToken});
});
app.post('/api/logout',auth,csrf,(req,res)=>{ for(const [id,s] of sessions) if(s===req.session) sessions.delete(id); res.clearCookie('rb_session'); activity('logout'); return json(res,200,{message:'Logged out'}); });
app.get('/api/session',auth,(req,res)=>json(res,200,{authenticated:true,csrf:req.session.csrf,expiresAt:new Date(req.session.expires).toISOString()}));

app.use('/api',auth);
app.use('/api',csrf);\napp.get('/api/system',(req,res)=>json(res,200,{node:process.version,platform:process.platform,arch:process.arch,memory:process.memoryUsage(),uptime:process.uptime(),storage:config.dataDir}));\n
app.get('/api/connection',(req,res)=>res.json({success:true,connected:!!sock?.user,connecting,account:sock?.user||null,qrAvailable:!!qrText&&qrExpiresAt>Date.now(),reconnectAttempts,lastDisconnect}));
app.get('/api/qr',async(req,res)=>{ if(!qrText||qrExpiresAt<Date.now()) return json(res,404,{error:'QR not available'}); return json(res,200,{qr:qrText,expiresAt:new Date(qrExpiresAt).toISOString(),image:await QRCode.toDataURL(qrText)}); });
app.get('/api/qr.png',async(req,res)=>{ if(!qrText||qrExpiresAt<Date.now()) return json(res,404,{error:'QR not available'}); res.type('png').send(await QRCode.toBuffer(qrText,{width:560,margin:2})); });
async function startConnection() {
  if(sock || connecting) return;
  connecting=true;
  try {
    const {state,saveCreds}=await useMultiFileAuthState(config.authDir);
    const next=makeWASocket({auth:state,logger:pino({level:'silent'}),browser:Browsers.ubuntu('RB WhatsApp Manager'),markOnlineOnConnect:false,syncFullHistory:false});
    sock=next;
    next.ev.on('creds.update',saveCreds);
    next.ev.on('connection.update',async update=>{
      if(update.qr){qrText=update.qr;qrExpiresAt=Date.now()+5*60*1000;activity('qr_generated','QR ready');}
      if(update.connection==='open'){connecting=false;reconnectAttempts=0;qrText=null;qrExpiresAt=0;lastDisconnect=null;activity('connected',next.user?.id||'WhatsApp connected');db.prepare('INSERT INTO connection_history(event,detail) VALUES(?,?)').run('connected',next.user?.id||'');}
      if(update.connection==='close'){
        connecting=false; const code=update.lastDisconnect?.error?.output?.statusCode;
        lastDisconnect=String(update.lastDisconnect?.error?.message||'Connection closed').slice(0,200);
        if(sock===next) sock=null;
        activity('disconnected',lastDisconnect);
        if(code!==DisconnectReason.loggedOut){ reconnectAttempts++; clearTimeout(reconnectTimer); reconnectTimer=setTimeout(()=>startConnection().catch(e=>log.error(e)),Math.min(30000,1000*reconnectAttempts)); }
        else { qrText=null; qrExpiresAt=0; }
      }
    });
  } catch(e) { connecting=false; sock=null; log.error({err:e.message},'WhatsApp connection start failed'); throw e; }
}
app.post('/api/connect',async(req,res)=>{try{await startConnection();return json(res,202,{message:'Connection start requested'});}catch(e){return json(res,500,{error:e.message});}});
app.post('/api/disconnect',async(req,res)=>{try{if(sock) await sock.logout();}catch(e){log.warn({err:e.message},'logout error');} sock=null;qrText=null;qrExpiresAt=0;clearTimeout(reconnectTimer);activity('logout','Manual disconnect');return json(res,200,{message:'Disconnected'});});
app.post('/api/logout-whatsapp',async(req,res)=>{try{if(sock) await sock.logout();}catch{} sock=null;qrText=null;qrExpiresAt=0;for(const f of fs.readdirSync(config.authDir)){const p=path.join(config.authDir,f);try{fs.rmSync(p,{recursive:true,force:true});}catch{}} activity('session_reset','WhatsApp auth reset');return json(res,200,{message:'WhatsApp session cleared. Connect again to pair.'});});
app.post('/api/pairing-code',async(req,res)=>{const phone=normalizePhone(req.body.phone);if(!phone)return json(res,400,{error:'Valid phone number required'});try{if(!sock)await startConnection();if(!sock) return json(res,503,{error:'Socket not ready; retry in a moment'});const code=await sock.requestPairingCode(phone);return json(res,200,{code});}catch(e){return json(res,400,{error:e.message});}});
async function sendText(phone,text) {
  if(!sock?.user) throw new Error('WhatsApp is not connected');
  const wait=config.sendDelayMs-(Date.now()-lastSendAt);if(wait>0)await delay(wait);
  const result=await sock.sendMessage(jid(phone),{text});lastSendAt=Date.now();
  insertMessage.run(phone,'out','text',text,'sent',result?.key?.id||null);activity('message_sent',phone);return result;
}
app.post('/api/send-message',async(req,res)=>{const phone=normalizePhone(req.body.phone),message=String(req.body.message||'').trim();if(!phone||!message)return json(res,400,{error:'phone and message are required'});try{const sent=await sendText(phone,message);return json(res,200,{message:'Message sent',phone,messageId:sent?.key?.id||null});}catch(e){return json(res,400,{error:e.message});}});
app.post('/api/send-image',async(req,res)=>sendMedia(req,res,'image'));
app.post('/api/send-video',async(req,res)=>sendMedia(req,res,'video'));
app.post('/api/send-audio',async(req,res)=>sendMedia(req,res,'audio'));
app.post('/api/send-document',async(req,res)=>sendMedia(req,res,'document'));
async function sendMedia(req,res,type){const phone=normalizePhone(req.body.phone),url=String(req.body.url||'').trim(),caption=String(req.body.caption||'');if(!phone||!/^https:\/\//i.test(url))return json(res,400,{error:'phone and HTTPS media url are required'});try{if(!sock?.user)throw new Error('WhatsApp is not connected');const payload=type==='document'?{document:{url},fileName:String(req.body.fileName||'file'),caption}:{[type]:{url},caption};const sent=await sock.sendMessage(jid(phone),payload);insertMessage.run(phone,'out',type,caption||url,'sent',sent?.key?.id||null);return json(res,200,{message:'Media sent',messageId:sent?.key?.id||null});}catch(e){return json(res,400,{error:e.message});}}
app.post('/api/send-location',async(req,res)=>{const phone=normalizePhone(req.body.phone),latitude=Number(req.body.latitude),longitude=Number(req.body.longitude);if(!phone||!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return json(res,400,{error:'Valid phone, latitude and longitude required'});try{if(!sock?.user)throw new Error('WhatsApp is not connected');await sock.sendMessage(jid(phone),{location:{degreesLatitude:latitude,degreesLongitude:longitude}});insertMessage.run(phone,'out','location',latitude+','+longitude,'sent',null);return json(res,200,{message:'Location sent'});}catch(e){return json(res,400,{error:e.message});}});
app.get('/api/contacts',(req,res)=>{const rows=db.prepare('SELECT * FROM contacts ORDER BY name LIMIT 1000').all();return json(res,200,{contacts:rows});});
app.post('/api/contacts',(req,res)=>{const name=String(req.body.name||'').trim(),phone=normalizePhone(req.body.phone);if(!name||!phone)return json(res,400,{error:'name and valid phone required'});try{const r=db.prepare('INSERT INTO contacts(name,phone,tags) VALUES(?,?,?)').run(name,phone,String(req.body.tags||''));return json(res,201,{id:r.lastInsertRowid});}catch(e){return json(res,409,{error:'Contact already exists'});}});
app.post('/api/contacts/import',(req,res)=>{if(!Array.isArray(req.body.contacts)||req.body.contacts.length>5000)return json(res,400,{error:'contacts array required (max 5000)'});const stmt=db.prepare('INSERT OR IGNORE INTO contacts(name,phone,tags) VALUES(?,?,?)');const tx=db.transaction(rows=>{let count=0;for(const c of rows){const p=normalizePhone(c.phone);if(p&&String(c.name||'').trim())count+=stmt.run(String(c.name).trim(),p,String(c.tags||'')).changes;}return count;});return json(res,200,{imported:tx(req.body.contacts)});});
app.get('/api/contacts/export',(req,res)=>{const rows=db.prepare('SELECT name,phone,tags FROM contacts ORDER BY name').all();res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="rb-contacts.csv"');res.send('name,phone,tags\\n'+rows.map(r=>[r.name,r.phone,r.tags].map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\\n'));});
app.delete('/api/contacts/:id',(req,res)=>{const r=db.prepare('DELETE FROM contacts WHERE id=?').run(Number(req.params.id));return json(res,r.changes?200:404,{deleted:!!r.changes});});
app.get('/api/chats',(req,res)=>{const rows=db.prepare('SELECT phone,MAX(created_at) last_message,COUNT(*) messages FROM messages GROUP BY phone ORDER BY last_message DESC LIMIT 200').all();return json(res,200,{chats:rows});});
app.get('/api/groups',async(req,res)=>{if(!sock?.user)return json(res,503,{error:'WhatsApp is not connected'});try{const groups=await sock.groupFetchAllParticipating();return json(res,200,{groups:Object.values(groups).map(g=>({id:g.id,subject:g.subject,participants:g.participants?.length||0}))});}catch(e){return json(res,500,{error:e.message});}});
app.get('/api/messages',(req,res)=>{const limit=Math.min(500,Math.max(1,Number(req.query.limit)||100));const rows=db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?').all(limit);return json(res,200,{messages:rows});});
app.get('/api/statistics',(req,res)=>{const total=db.prepare('SELECT COUNT(*) n FROM messages').get().n;const sent=db.prepare("SELECT COUNT(*) n FROM messages WHERE direction='out'").get().n;const contacts=db.prepare('SELECT COUNT(*) n FROM contacts').get().n;return json(res,200,{totalMessages:total,sentMessages:sent,contacts,connected:!!sock?.user});});
app.get('/api/logs',(req,res)=>json(res,200,{activity:db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 200').all()}));
app.get('/api/connection-history',(req,res)=>json(res,200,{history:db.prepare('SELECT * FROM connection_history ORDER BY id DESC LIMIT 100').all()}));
app.get('/api/api-logs',(req,res)=>json(res,200,{logs:db.prepare('SELECT * FROM api_logs ORDER BY id DESC LIMIT 200').all()}));
app.get('/api/settings',(req,res)=>json(res,200,{settings:db.prepare('SELECT key,value FROM settings').all()}));
app.put('/api/settings',(req,res)=>{const stmt=db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');for(const [k,v] of Object.entries(req.body||{})){if(!/^[a-z0-9_.-]{1,64}$/i.test(k))continue;stmt.run(k,String(v).slice(0,1000));}activity('settings_updated','Application settings');return json(res,200,{message:'Settings saved'});});
app.post('/api/send-otp',async(req,res)=>{const phone=normalizePhone(req.body.phone);if(!phone)return json(res,400,{error:'Valid phone required'});const now=Date.now(),old=otpCache.get(phone)||{history:[]};old.history=old.history.filter(t=>now-t<3600000);if(old.lastSentAt&&now-old.lastSentAt<config.otpCooldownMs)return json(res,429,{error:'OTP cooldown active'});if(old.history.length>=config.otpMaxPerHour)return json(res,429,{error:'Hourly OTP limit reached'});const code=crypto.randomInt(0,1000000).toString().padStart(6,'0');old.hash=crypto.createHash('sha256').update(code).digest('hex');old.expires=now+config.otpTtlMs;old.lastSentAt=now;old.attempts=0;old.history.push(now);otpCache.set(phone,old);try{await sendText(phone,'Your verification OTP is '+code+'. It expires in '+Math.ceil(config.otpTtlMs/60000)+' minutes.');return json(res,200,{message:'OTP sent',expiresIn:config.otpTtlMs/1000});}catch(e){otpCache.delete(phone);return json(res,400,{error:e.message});}});
app.post('/api/verify-otp',(req,res)=>{const phone=normalizePhone(req.body.phone),code=String(req.body.otp||''),item=otpCache.get(phone);if(!item||Date.now()>item.expires)return json(res,400,{verified:false,error:'OTP expired or not found'});if(++item.attempts>5){otpCache.delete(phone);return json(res,429,{verified:false,error:'Too many attempts'});}const hash=crypto.createHash('sha256').update(code).digest('hex');if(!safeEqual(hash,item.hash))return json(res,400,{verified:false,error:'Invalid OTP'});otpCache.delete(phone);return json(res,200,{verified:true});});
// Backwards-compatible v6 root paths. Sensitive actions still require dashboard auth + CSRF.
app.get('/health',(req,res)=>res.redirect('/api/health'));
app.get('/status',(req,res)=>res.redirect('/api/status'));
app.get('/qr',auth,(req,res)=>{if(!qrText||qrExpiresAt<Date.now())return json(res,404,{error:'QR not available'});res.type('text/plain').send(qrText);});
app.get('/qr.png',auth,async(req,res)=>{if(!qrText||qrExpiresAt<Date.now())return json(res,404,{error:'QR not available'});res.type('png').send(await QRCode.toBuffer(qrText,{width:560,margin:2}));});
app.post('/connect',auth,csrf,async(req,res)=>{try{await startConnection();return json(res,202,{message:'Connection start requested'});}catch(e){return json(res,500,{error:e.message});}});
app.post('/disconnect',auth,csrf,async(req,res)=>{try{if(sock)await sock.logout();}catch{}sock=null;qrText=null;qrExpiresAt=0;clearTimeout(reconnectTimer);return json(res,200,{message:'Disconnected'});});
app.post('/send-message',auth,csrf,async(req,res)=>{const phone=normalizePhone(req.body.phone),message=String(req.body.message||'').trim();if(!phone||!message)return json(res,400,{error:'phone and message are required'});try{const sent=await sendText(phone,message);return json(res,200,{message:'Message sent',phone,messageId:sent?.key?.id||null});}catch(e){return json(res,400,{error:e.message});}});
async function legacySendOtp(req,res){const phone=normalizePhone(req.body.phone);if(!phone)return json(res,400,{error:'Valid phone required'});const now=Date.now(),old=otpCache.get(phone)||{history:[]};old.history=old.history.filter(t=>now-t<3600000);if(old.lastSentAt&&now-old.lastSentAt<config.otpCooldownMs)return json(res,429,{error:'OTP cooldown active'});if(old.history.length>=config.otpMaxPerHour)return json(res,429,{error:'Hourly OTP limit reached'});const code=crypto.randomInt(0,1000000).toString().padStart(6,'0');old.hash=crypto.createHash('sha256').update(code).digest('hex');old.expires=now+config.otpTtlMs;old.lastSentAt=now;old.attempts=0;old.history.push(now);otpCache.set(phone,old);try{await sendText(phone,'Your verification OTP is '+code+'. It expires in '+Math.ceil(config.otpTtlMs/60000)+' minutes.');return json(res,200,{message:'OTP sent',expiresIn:config.otpTtlMs/1000});}catch(e){otpCache.delete(phone);return json(res,400,{error:e.message});}}
app.post('/send-otp',auth,csrf,legacySendOtp);
app.post('/otp/request',auth,csrf,legacySendOtp);
function legacyVerifyOtp(req,res){const phone=normalizePhone(req.body.phone),code=String(req.body.otp||''),item=otpCache.get(phone);if(!item||Date.now()>item.expires)return json(res,400,{verified:false,error:'OTP expired or not found'});if(++item.attempts>5){otpCache.delete(phone);return json(res,429,{verified:false,error:'Too many attempts'});}const hash=crypto.createHash('sha256').update(code).digest('hex');if(!safeEqual(hash,item.hash))return json(res,400,{verified:false,error:'Invalid OTP'});otpCache.delete(phone);return json(res,200,{verified:true});}
app.post('/verify-otp',auth,csrf,legacyVerifyOtp);
app.post('/otp/verify',auth,csrf,legacyVerifyOtp);
app.get('/api/webhooks',(req,res)=>json(res,200,{webhooks:[],note:'Webhook delivery configuration is not enabled in this release.'}));
app.post('/api/webhooks',(req,res)=>json(res,501,{error:'Webhook delivery is not implemented yet; no webhook was saved.'}));
app.get('/api/docs',(req,res)=>res.redirect('/docs'));
app.get('/api',(req,res)=>res.redirect('/docs'));
app.use('/docs',express.static(path.join(__dirname,'docs'),{extensions:['html']}));
app.use(express.static(config.publicDir,{index:'index.html',maxAge:'1h'}));
app.get('/login',(req,res)=>res.sendFile(path.join(config.publicDir,'index.html')));
app.get('/dashboard',(req,res)=>res.sendFile(path.join(config.publicDir,'index.html')));
app.get(/.*/,(req,res)=>res.sendFile(path.join(config.publicDir,'index.html')));
app.use((err,req,res,next)=>{log.error({err:err.message},'request error');if(res.headersSent)return next(err);return json(res,500,{error:'Internal server error'});});
const server=app.listen(config.port,config.host,()=>log.info(`${config.name} ${config.version} listening on ${config.host}:${config.port}`));
startConnection().catch(e=>log.error({err:e.message},'Initial WhatsApp startup failed'));
async function shutdown(signal){log.info({signal},'Shutting down');clearTimeout(reconnectTimer);try{sock?.end?.(new Error(signal));}catch{}server.close(()=>{try{db.close();}catch{}process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();}
process.on('SIGTERM',()=>shutdown('SIGTERM'));
process.on('SIGINT',()=>shutdown('SIGINT'));
