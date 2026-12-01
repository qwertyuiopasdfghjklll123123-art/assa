// Site settings (API keys, models, video limits, binary paths) stored in data/settings.json, plus admin login.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Keep settings (API keys) and uploads out of the web root: if the app was unpacked inside public_html,
// store data in ~/videostudio-data instead, so Apache can never serve settings.json.
export const DATA = process.env.STUDIO_DATA_DIR
  || (/[\\/]public_html([\\/]|$)/.test(APP_ROOT) ? path.join(os.homedir(), 'videostudio-data') : path.join(APP_ROOT, 'data'));
fs.mkdirSync(DATA, { recursive: true });
// extra guard for Apache hosts: deny web access to the data folder
try {
  const ht = path.join(DATA, '.htaccess');
  if (!fs.existsSync(ht)) fs.writeFileSync(ht, '<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n');
} catch { /* read-only is fine */ }
const FILE = path.join(DATA, 'settings.json');

const DEFAULTS = {
  siteTitle: 'استوديو الفيديو بالذكاء الاصطناعي',
  provider: 'auto', // auto | claude | deepseek | nvidia | template
  anthropicKey: '', claudeModel: 'claude-opus-5-5',
  deepseekKey: '', deepseekModel: 'deepseek-chat',
  nvidiaKey: '', nvidiaModel: 'meta/llama-3.3-70b-instruct',
  defaultFps: 30, maxSeconds: 60,
  scriptsPerHour: 30, rendersPerHour: 6,
  ffmpegPath: '', chromiumPath: '',
  adminSalt: '', adminHash: '',
};
const SECRET_KEYS = ['anthropicKey', 'deepseekKey', 'nvidiaKey'];
const ENV = { anthropicKey: 'ANTHROPIC_API_KEY', deepseekKey: 'DEEPSEEK_API_KEY', nvidiaKey: 'NVIDIA_API_KEY', ffmpegPath: 'FFMPEG_PATH', chromiumPath: 'CHROMIUM_PATH' };

let cache = null;
export function load() {
  if (cache) return cache;
  fs.mkdirSync(DATA, { recursive: true });
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  cache = { ...DEFAULTS, ...saved };
  return cache;
}
// a setting saved in the panel wins; otherwise fall back to an environment variable
export function get(key) {
  const s = load();
  if (s[key] !== '' && s[key] != null) return s[key];
  return ENV[key] ? process.env[ENV[key]] || '' : s[key];
}
export function save(patch) {
  const s = { ...load() };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) || k === 'adminSalt' || k === 'adminHash') continue;
    if (SECRET_KEYS.includes(k)) {
      if (v === '__clear__') s[k] = '';
      else if (typeof v === 'string' && v.trim()) s[k] = v.trim(); // empty = keep the current key
      continue;
    }
    if (typeof DEFAULTS[k] === 'number') { const n = Number(v); if (Number.isFinite(n)) s[k] = n; }
    else if (typeof v === 'string') s[k] = v.trim().slice(0, 300);
  }
  s.defaultFps = s.defaultFps === 60 ? 60 : 30;
  s.maxSeconds = Math.max(5, Math.min(180, s.maxSeconds));
  write(s);
}
function write(s) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
  cache = s;
}
// what the settings page may see: secrets only as "set / last 4 / source"
export function publicView() {
  const s = load(), out = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (k === 'adminSalt' || k === 'adminHash') continue;
    if (SECRET_KEYS.includes(k)) {
      const v = get(k);
      out[k] = { set: Boolean(v), last4: v ? v.slice(-4) : '', source: s[k] ? 'panel' : v ? 'env' : '' };
    } else out[k] = s[k];
  }
  return out;
}

// ---------- admin password + sessions ----------
const sessions = new Map(); // token -> expiry ms
export const hasPassword = () => Boolean(load().adminHash);
const hash = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
export function setPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  write({ ...load(), adminSalt: salt, adminHash: hash(pw, salt) });
}
export function checkPassword(pw) {
  const s = load(); if (!s.adminHash) return false;
  const a = Buffer.from(hash(pw, s.adminSalt), 'hex'), b = Buffer.from(s.adminHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function newSession() {
  const t = crypto.randomBytes(32).toString('hex');
  sessions.set(t, Date.now() + 12 * 3600 * 1000);
  return t;
}
export function validSession(t) {
  const exp = t && sessions.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}
export const endSession = (t) => sessions.delete(t);
