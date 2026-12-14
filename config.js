'use strict';
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = __dirname;
const dataDir = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || (process.env.RAILWAY_ENVIRONMENT ? '/data' : path.join(root, 'data'));
fs.mkdirSync(dataDir, { recursive: true });
function persistedSecret(file, bytes) {
  const target = path.join(dataDir, file);
  if (fs.existsSync(target)) return fs.readFileSync(target, 'utf8').trim();
  const value = crypto.randomBytes(bytes).toString('hex');
  fs.writeFileSync(target, value + '\n', { mode: 0o600, flag: 'wx' });
  return value;
}
const production = process.env.NODE_ENV === 'production';
const generatedPin = persistedSecret('dashboard-pin.txt', 4).slice(0, 8);
const generatedSessionSecret = persistedSecret('session-secret.txt', 48);
if (production && !process.env.DASHBOARD_PIN) console.warn('[RB-WA] First-run dashboard PIN:', generatedPin, '(save it; set DASHBOARD_PIN to replace it)');
module.exports = Object.freeze({
  name: 'RB WhatsApp Manager',
  version: '7.0.0',
  port: Number(process.env.PORT || 3000),
  host: '0.0.0.0',
  dataDir,
  authDir: process.env.AUTH_DIR || path.join(dataDir, 'auth'),
  dbPath: process.env.DB_PATH || path.join(dataDir, 'rb-whatsapp.sqlite'),
  publicDir: path.join(root, 'public'),
  dashboardPin: process.env.DASHBOARD_PIN || (production ? generatedPin : '784180'),
  sessionSecret: process.env.SESSION_SECRET || generatedSessionSecret,
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE !== 'false' : production,
  logLevel: process.env.LOG_LEVEL || 'info',
  defaultCountry: process.env.DEFAULT_COUNTRY || 'IN',
  otpTtlMs: Number(process.env.OTP_TTL_MS || 300000),
  otpCooldownMs: Number(process.env.OTP_COOLDOWN_MS || 60000),
  otpMaxPerHour: Number(process.env.OTP_MAX_PER_HOUR || 5),
  sendDelayMs: Number(process.env.SEND_DELAY_MS || 3000),
  sessionTtlMs: 12 * 60 * 60 * 1000,
  jsonLimit: '10mb'
});