// Video Studio server: AI script writing (Claude), audio analysis (ffmpeg) and MP4 rendering (Playwright + ffmpeg).
// Run: npm install && node server.mjs   (needs ffmpeg + Chromium for Playwright; ANTHROPIC_API_KEY for AI scripts)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { writeScript } from './ai.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const DATA = path.join(HERE, 'data');
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY = 60 * 1024 * 1024; // uploads arrive as base64 JSON
fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'jobs'), { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.mp4': 'video/mp4' };
const UPLOAD_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/ogg': '.ogg' };
const FORMATS = { reel: [1080, 1920], square: [1080, 1080], wide: [1920, 1080] };
const jobs = new Map();

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readJson = (req) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('الملف كبير جداً')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Bad JSON')); } });
  req.on('error', reject);
});
const run = (cmd, args) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args); let err = '';
  p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
  p.on('error', reject);
  p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`${cmd} failed: ${err.slice(-400)}`))));
});

// serve a file only from inside an allowed root
function serveFile(res, root, rel) {
  const p = path.normalize(path.join(root, rel));
  if (!p.startsWith(root + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.stat(p, (e, st) => {
    if (e || !st.isFile()) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size });
    fs.createReadStream(p).pipe(res);
  });
}

// ---------- audio analysis: duration + speech segments (for auto-timing scenes to the voice) ----------
async function analyzeAudio(file) {
  const log = await run('ffmpeg', ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-36dB:d=0.18', '-f', 'null', '-']);
  const dm = log.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const duration = dm ? (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]) : 0;
  const silences = []; let s = null;
  for (const line of log.split('\n')) {
    const a = line.match(/silence_start: ([\d.]+)/); if (a) s = parseFloat(a[1]);
    const b = line.match(/silence_end: ([\d.]+)/); if (b && s !== null) { silences.push([s, parseFloat(b[1])]); s = null; }
  }
  if (s !== null) silences.push([s, duration]);
  return { duration: +duration.toFixed(3), silences };
}

// ---------- rendering ----------
async function render(job) {
  const { chromium } = require('playwright');
  const cfg = job.config;
  const [W, H] = FORMATS[cfg.format] || FORMATS.reel;
  const fps = cfg.fps === 60 ? 60 : 30;
  const dir = path.join(DATA, 'jobs', job.id);
  const frames = path.join(dir, 'frames');
  fs.mkdirSync(frames, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${PORT}/player.html?job=${job.id}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
    const dur = await page.evaluate(() => window.DURATION);
    const n = Math.max(1, Math.round(dur * fps));
    job.status = 'rendering'; job.total = n;
    for (let i = 0; i < n; i++) {
      if (job.cancelled) throw new Error('cancelled');
      await page.evaluate((t) => window.seek(t), i / fps);
      await page.screenshot({ path: path.join(frames, `f_${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
      job.done = i + 1;
    }
  } finally { await browser.close(); }
  job.status = 'encoding';
  const out = path.join(dir, 'video.mp4');
  const args = ['-y', '-framerate', String(fps), '-i', path.join(frames, 'f_%05d.jpg')];
  const audio = cfg.audio && cfg.audio.file ? path.join(DATA, 'uploads', path.basename(cfg.audio.file)) : null;
  if (audio && fs.existsSync(audio)) {
    const off = Math.max(0, Number(cfg.audio.offset) || 0);
    args.push('-itsoffset', String(off), '-i', audio, '-map', '0:v', '-map', '1:a', '-af', `loudnorm=I=-14:TP=-1:LRA=11,apad`, '-c:a', 'aac', '-b:a', '192k', '-shortest');
  }
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '19', '-preset', 'medium', '-r', String(fps), '-movflags', '+faststart', out);
  await run('ffmpeg', args);
  fs.rmSync(frames, { recursive: true, force: true });
  job.status = 'done'; job.url = `/jobs/${job.id}/video.mp4`;
}
let queue = Promise.resolve();
function enqueue(job) {
  queue = queue.then(() => render(job).catch((e) => { job.status = 'error'; job.error = String(e.message || e); }));
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname === '/api/script') {
      const body = await readJson(req);
      const desc = String(body.description || '').slice(0, 2000);
      if (!desc.trim()) return send(res, 400, { error: 'اكتب وصف مشروعك أولاً' });
      const result = await writeScript({ description: desc, seconds: Number(body.seconds) || 20, language: body.language === 'en' ? 'en' : 'ar' });
      return send(res, 200, result);
    }
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const body = await readJson(req);
      const m = String(body.data || '').match(/^data:([\w/+.-]+);base64,(.+)$/);
      if (!m || !UPLOAD_EXT[m[1]]) return send(res, 400, { error: 'نوع الملف غير مدعوم (صور PNG/JPG/WebP أو صوت MP3/WAV/M4A/OGG)' });
      const name = crypto.randomUUID() + UPLOAD_EXT[m[1]];
      const file = path.join(DATA, 'uploads', name);
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
      const out = { file: name, url: `/uploads/${name}` };
      if (m[1].startsWith('audio/')) Object.assign(out, await analyzeAudio(file));
      return send(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/render') {
      const body = await readJson(req);
      if (!body || !Array.isArray(body.scenes) || !body.scenes.length) return send(res, 400, { error: 'لا توجد مشاهد' });
      const id = crypto.randomUUID();
      const job = { id, status: 'queued', done: 0, total: 0, config: body };
      jobs.set(id, job); enqueue(job);
      return send(res, 200, { id });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/jobs/')) {
      const job = jobs.get(url.pathname.split('/')[3]);
      if (!job) return send(res, 404, { error: 'not found' });
      const { config, ...pub } = job; return send(res, 200, pub);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/uploads/')) return serveFile(res, path.join(DATA, 'uploads'), url.pathname.slice(9));
    if (req.method === 'GET' && url.pathname.startsWith('/jobs/')) return serveFile(res, path.join(DATA, 'jobs'), url.pathname.slice(6));
    if (req.method === 'GET') return serveFile(res, PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e) });
  }
});
server.listen(PORT, () => console.log(`Video Studio: http://localhost:${PORT}`));
