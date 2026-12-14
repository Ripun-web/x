'use strict';
require('dotenv').config();
const path = require('path');
const root = __dirname;
const dataDir = process.env.DATA_DIR || (process.env.RAILWAY_VOLUME_MOUNT_PATH || '/data');
module.exports = Object.freeze({
  name: 'RB WhatsApp Manager',
  version: '7.0.0',
  port: Number(process.env.PORT || 3000),
  host: '0.0.0.0',
  dataDir,
  authDir: process.env.AUTH_DIR || path.join(dataDir, 'auth'),
  dbPath: process.env.DB_PATH || path.join(dataDir, 'rb-whatsapp.sqlite'),
  publicDir: path.join(root, 'public'),
  dashboardPin: process.env.DASHBOARD_PIN || '784180',
  sessionSecret: process.env.SESSION_SECRET || 'rb-wa-change-this-session-secret',
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  logLevel: process.env.LOG_LEVEL || 'info',
  defaultCountry: process.env.DEFAULT_COUNTRY || 'IN',
  otpTtlMs: Number(process.env.OTP_TTL_MS || 300000),
  otpCooldownMs: Number(process.env.OTP_COOLDOWN_MS || 60000),
  otpMaxPerHour: Number(process.env.OTP_MAX_PER_HOUR || 5),
  sendDelayMs: Number(process.env.SEND_DELAY_MS || 3000),
  sessionTtlMs: 12 * 60 * 60 * 1000,
  jsonLimit: '10mb'
});