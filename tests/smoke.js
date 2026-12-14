'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-wa-test-'));
  const port = 31000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['connector.js'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DATA_DIR: dataDir, AUTH_DIR: path.join(dataDir, 'auth'),
      DB_PATH: path.join(dataDir, 'test.sqlite'), DASHBOARD_PIN: '784180',
      SESSION_SECRET: 'test-only-session-secret', COOKIE_SECURE: 'false', LOG_LEVEL: 'silent' },
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + port;
  try {
    let health;
    for (let i = 0; i < 40; i++) {
      try { health = await fetch(base + '/api/health'); if (health.ok) break; } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
    assert.ok(health && health.ok, 'health endpoint should start');
    const healthJson = await health.json();
    assert.equal(healthJson.service, 'rb-whatsapp-manager');
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /RB WhatsApp Manager/);
    const login = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '784180' })
    });
    assert.equal(login.status, 200, 'valid PIN should log in');
    const loginJson = await login.json();
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('rb_session='), 'login should set HttpOnly session cookie');
    assert.ok(loginJson.csrf, 'login should return CSRF token');
    const stats = await fetch(base + '/api/statistics', { headers: { cookie } });
    assert.equal(stats.status, 200, 'authenticated read should work');
    const blocked = await fetch(base + '/api/send-message', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '919876543210', message: 'test' })
    });
    assert.equal(blocked.status, 403, 'mutation without CSRF should be blocked');
    const invalid = await fetch(base + '/api/send-message', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': loginJson.csrf },
      body: JSON.stringify({ phone: '', message: '' })
    });
    assert.equal(invalid.status, 400, 'message validation should reject missing fields');
    console.log('Smoke tests passed: health, dashboard, login, session, CSRF and request validation.');
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
