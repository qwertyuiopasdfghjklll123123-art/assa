// Finds ffmpeg and a Chromium that can run on this host, and runs the "can this server make videos?" checks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import * as settings from './settings.mjs';

const require = createRequire(import.meta.url);

export function run(cmd, args, { timeout = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let p; try { p = spawn(cmd, args); } catch (e) { return reject(e); }
    let out = '', err = '';
    const timer = timeout ? setTimeout(() => p.kill('SIGKILL'), timeout) : null;
    p.stdout.on('data', (d) => { out += d; if (out.length > 4e6) out = out.slice(-2e6); });
    p.stderr.on('data', (d) => { err += d; if (err.length > 4e6) err = err.slice(-2e6); });
    p.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    p.on('close', (code) => { if (timer) clearTimeout(timer); code === 0 ? resolve({ out, err }) : reject(new Error(`${path.basename(cmd)} exited ${code}: ${err.slice(-500)}`)); });
  });
}

// ---------- ffmpeg: panel/env path -> system ffmpeg -> bundled npm binary ----------
let ffCache = null;
export async function ffmpeg() {
  if (ffCache) return ffCache;
  const tried = [];
  const cands = [];
  if (settings.get('ffmpegPath')) cands.push(['الإعدادات', settings.get('ffmpegPath')]);
  cands.push(['النظام', 'ffmpeg']);
  try { cands.push(['حزمة npm', require('@ffmpeg-installer/ffmpeg').path]); } catch { tried.push('حزمة @ffmpeg-installer غير مثبتة'); }
  for (const [source, bin] of cands) {
    try {
      if (bin !== 'ffmpeg') try { fs.chmodSync(bin, 0o755); } catch { /* may be read-only */ }
      const { out } = await run(bin, ['-hide_banner', '-version'], { timeout: 15000 });
      ffCache = { bin, source, version: out.split('\n')[0].slice(0, 80) };
      return ffCache;
    } catch (e) { tried.push(`${source}: ${e.code || e.message.slice(0, 80)}`); }
  }
  throw new Error('ffmpeg غير متوفر (' + tried.join(' | ') + ')');
}

// ---------- Chromium: panel/env path -> Playwright's browser -> bundled @sparticuz/chromium ----------
let chCache = null;
export async function chromium() {
  if (chCache) return chCache;
  const { chromium: pw } = require('playwright-core');
  const tried = [];
  const cands = [];
  if (settings.get('chromiumPath')) cands.push(async () => ({ source: 'الإعدادات', opts: { executablePath: settings.get('chromiumPath') } }));
  cands.push(async () => { const p = pw.executablePath(); if (!p || !fs.existsSync(p)) throw new Error('غير مثبت'); return { source: 'Playwright', opts: { executablePath: p } }; });
  cands.push(async () => {
    const sp = require('@sparticuz/chromium'); const c = sp.default || sp;
    return { source: 'حزمة npm (@sparticuz/chromium)', opts: { executablePath: await c.executablePath(), args: c.args } };
  });
  for (const cand of cands) {
    try {
      const { source, opts } = await cand();
      const browser = await pw.launch({ ...opts, headless: true, timeout: 45000 });
      const version = browser.version(); await browser.close();
      chCache = { source, opts, version, launch: () => pw.launch({ ...opts, headless: true, timeout: 45000 }) };
      return chCache;
    } catch (e) { tried.push(String(e.message || e).split('\n')[0].slice(0, 120)); }
  }
  throw new Error('تعذّر تشغيل متصفح Chromium (' + tried.join(' | ') + ')');
}
export function resetCache() { ffCache = null; chCache = null; }

// ---------- full system check ----------
export async function checks() {
  resetCache();
  const list = [];
  const add = (id, label, ok, detail, fix = '') => list.push({ id, label, ok, detail, fix });

  const major = Number(process.versions.node.split('.')[0]);
  add('node', 'إصدار Node.js', major >= 18, `v${process.versions.node}`, major >= 18 ? '' : 'اختر Node.js 18 أو أحدث من لوحة الاستضافة');

  try {
    const f = path.join(settings.DATA, `.write-test-${Date.now()}`);
    fs.writeFileSync(f, 'ok'); fs.unlinkSync(f);
    add('write', 'صلاحية الكتابة (مجلد data)', true, settings.DATA);
  } catch (e) { add('write', 'صلاحية الكتابة (مجلد data)', false, e.message, 'اعطِ مجلد التطبيق صلاحية الكتابة (755)'); }

  const memGB = os.totalmem() / 1024 ** 3, freeGB = os.freemem() / 1024 ** 3;
  add('mem', 'الذاكرة', memGB >= 1, `${freeGB.toFixed(1)} GB متاحة من ${memGB.toFixed(1)} GB`, memGB >= 1 ? '' : 'رسم الفيديو يحتاج 1GB رام على الأقل');

  try {
    const ff = await ffmpeg();
    let x264 = false; try { x264 = /libx264/.test((await run(ff.bin, ['-hide_banner', '-encoders'], { timeout: 15000 })).out); } catch { /* ignore */ }
    add('ffmpeg', 'برنامج ffmpeg (دمج الصوت والفيديو)', x264, `${ff.source} · ${ff.version}${x264 ? '' : ' · بدون libx264'}`, x264 ? '' : 'ثبّت ffmpeg يدعم libx264');
  } catch (e) { add('ffmpeg', 'برنامج ffmpeg (دمج الصوت والفيديو)', false, e.message, 'شغّل npm install، أو ضع مسار ffmpeg في الإعدادات'); }

  try {
    const ch = await chromium();
    add('chromium', 'متصفح الرسم (Chromium)', true, `${ch.source} · ${ch.version}`);
  } catch (e) { add('chromium', 'متصفح الرسم (Chromium)', false, e.message, 'استضافتك تمنع تشغيل المتصفح: تحتاج VPS، أو ضع مسار Chromium في الإعدادات'); }

  try {
    const r = await fetch('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@700', { signal: AbortSignal.timeout(8000) });
    add('net', 'الاتصال بالإنترنت (الخطوط)', r.ok, `HTTP ${r.status}`, r.ok ? '' : 'الخادم لا يصل لـ Google Fonts');
  } catch (e) { add('net', 'الاتصال بالإنترنت (الخطوط)', false, e.message, 'الخادم لا يصل للإنترنت، الخطوط العربية لن تظهر'); }

  const keys = { claude: settings.get('anthropicKey'), deepseek: settings.get('deepseekKey'), nvidia: settings.get('nvidiaKey') };
  const any = Object.entries(keys).filter(([, v]) => v).map(([k]) => k);
  add('ai', 'مفتاح الذكاء الاصطناعي', any.length > 0, any.length ? `متوفر: ${any.join('، ')}` : 'لا يوجد مفتاح، سيُستخدم القالب الجاهز', any.length ? '' : 'أضف مفتاح Claude أو DeepSeek أو NVIDIA في الإعدادات');
  return list;
}
