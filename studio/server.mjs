// Video Studio server: AI scripts, uploads + audio analysis, MP4 rendering, settings panel and system check.
// Start: node app.js  (works as a Node.js app on shared hosting / cPanel / hPanel, or any VPS)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as settings from './lib/settings.mjs';
import * as system from './lib/system.mjs';
import { writeScript, pickProvider } from './lib/ai.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const DATA = settings.DATA;
const UPLOADS = path.join(DATA, 'uploads'), JOBS = path.join(DATA, 'jobs');
fs.mkdirSync(UPLOADS, { recursive: true }); fs.mkdirSync(JOBS, { recursive: true });
const MAX_BODY = 60 * 1024 * 1024;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.mp4': 'video/mp4' };
const UPLOAD_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/ogg': '.ogg' };
const FORMATS = { reel: [1080, 1920], square: [1080, 1080], wide: [1920, 1080] };
const jobs = new Map();

const send = (res, code, body, type = 'application/json; charset=utf-8', headers = {}) => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readJson = (req) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('الملف كبير جداً')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Bad JSON')); } });
  req.on('error', reject);
});
function serveFile(res, root, rel) {
  let p; try { p = path.normalize(path.join(root, decodeURIComponent(rel))); } catch { return send(res, 400, { error: 'bad path' }); }
  if (!p.startsWith(root + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.stat(p, (e, st) => {
    if (e || !st.isFile()) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(p).pipe(res);
  });
}
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'x';
const cookie = (req, name) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`)) || [])[1];
const isAdmin = (req) => settings.validSession(cookie(req, 'sid'));

// per-IP hourly limits (protect API keys and CPU)
const hits = new Map();
function limited(req, kind, perHour) {
  const k = `${kind}:${clientIp(req)}:${new Date().toISOString().slice(0, 13)}`;
  const n = (hits.get(k) || 0) + 1; hits.set(k, n);
  if (hits.size > 5000) hits.clear();
  return n > perHour;
}

// ---------- audio analysis: duration + pauses (to time scenes to the voice) ----------
async function analyzeAudio(file) {
  const ff = await system.ffmpeg();
  const { err: log } = await system.run(ff.bin, ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-36dB:d=0.18', '-f', 'null', '-'], { timeout: 120000 });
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
// Rendering talks to a private HTTP server on 127.0.0.1 (the public one may be a Passenger socket on shared hosting).
let internalPort = 0;
async function render(job) {
  const cfg = job.config;
  const [W, H] = FORMATS[cfg.format] || FORMATS.reel;
  const fps = Number(cfg.fps) === 60 ? 60 : 30;
  const dir = path.join(JOBS, job.id), frames = path.join(dir, 'frames');
  fs.mkdirSync(frames, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  const ff = await system.ffmpeg();
  const ch = await system.chromium();
  const browser = await ch.launch();
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${internalPort}/player.html?job=${job.id}`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
    const dur = Math.min(await page.evaluate(() => window.DURATION), Number(settings.get('maxSeconds')) || 60);
    const n = Math.max(1, Math.round(dur * fps));
    job.status = 'rendering'; job.total = n;
    for (let i = 0; i < n; i++) {
      await page.evaluate((t) => window.seek(t), i / fps);
      await page.screenshot({ path: path.join(frames, `f_${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
      job.done = i + 1;
    }
  } finally { await browser.close(); }
  job.status = 'encoding';
  const out = path.join(dir, 'video.mp4');
  const args = ['-y', '-framerate', String(fps), '-i', path.join(frames, 'f_%05d.jpg')];
  const audio = cfg.audio && cfg.audio.file ? path.join(UPLOADS, path.basename(String(cfg.audio.file))) : null;
  if (audio && fs.existsSync(audio)) {
    const off = Math.max(0, Math.min(30, Number(cfg.audio.offset) || 0));
    args.push('-itsoffset', String(off), '-i', audio, '-map', '0:v', '-map', '1:a', '-af', 'loudnorm=I=-14:TP=-1:LRA=11,apad', '-c:a', 'aac', '-b:a', '192k', '-shortest');
  }
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '19', '-preset', 'medium', '-r', String(fps), '-movflags', '+faststart', out);
  await system.run(ff.bin, args, { timeout: 20 * 60 * 1000 });
  fs.rmSync(frames, { recursive: true, force: true });
  job.status = 'done'; job.url = `/jobs/${job.id}/video.mp4`;
}
let queue = Promise.resolve();
function enqueue(job) {
  queue = queue.then(() => render(job).catch((e) => { job.status = 'error'; job.error = String(e.message || e).slice(0, 500); console.error('[render]', e); }));
}
function newJob(config) {
  const id = crypto.randomUUID();
  const job = { id, status: 'queued', done: 0, total: 0, config, created: Date.now() };
  jobs.set(id, job); enqueue(job);
  for (const [k, j] of jobs) if (Date.now() - j.created > 24 * 3600e3) jobs.delete(k);
  return job;
}
const TEST_CONFIG = {
  format: 'square', style: 'glass', fps: 30, colors: { primary: '#FF8A1F', secondary: '#38BDF8' }, brand: { name: 'Test', tagline: 'فحص' }, audio: null,
  scenes: [{ type: 'intro', title: 'فحص ✓', subtitle: 'الرسم يعمل على هذا الخادم', items: [{ icon: '⚡', text: 'جاهز' }], dur: 1.5 }],
};

// ---------- routes ----------
async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // ----- public studio API -----
    if (req.method === 'GET' && p === '/api/info') return send(res, 200, { title: settings.get('siteTitle'), provider: pickProvider(), defaultFps: settings.get('defaultFps'), maxSeconds: settings.get('maxSeconds') });
    if (req.method === 'POST' && p === '/api/script') {
      if (limited(req, 'script', Number(settings.get('scriptsPerHour')) || 30)) return send(res, 429, { error: 'طلبات كثيرة، حاول بعد قليل' });
      const body = await readJson(req);
      const desc = String(body.description || '').slice(0, 2000);
      if (!desc.trim()) return send(res, 400, { error: 'اكتب وصف مشروعك أولاً' });
      const provider = ['claude', 'deepseek', 'nvidia'].includes(body.provider) ? body.provider : undefined;
      return send(res, 200, await writeScript({ description: desc, seconds: Math.max(8, Math.min(Number(settings.get('maxSeconds')) || 60, Number(body.seconds) || 20)), language: body.language === 'en' ? 'en' : 'ar', provider }));
    }
    if (req.method === 'POST' && p === '/api/upload') {
      if (limited(req, 'upload', 120)) return send(res, 429, { error: 'طلبات كثيرة، حاول بعد قليل' });
      const body = await readJson(req);
      const m = String(body.data || '').match(/^data:([\w/+.-]+);base64,(.+)$/);
      if (!m || !UPLOAD_EXT[m[1]]) return send(res, 400, { error: 'نوع الملف غير مدعوم (صور PNG/JPG/WebP أو صوت MP3/WAV/M4A/OGG)' });
      const name = crypto.randomUUID() + UPLOAD_EXT[m[1]];
      const file = path.join(UPLOADS, name);
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
      const out = { file: name, url: `/uploads/${name}` };
      if (m[1].startsWith('audio/')) Object.assign(out, await analyzeAudio(file));
      return send(res, 200, out);
    }
    if (req.method === 'POST' && p === '/api/render') {
      if (limited(req, 'render', Number(settings.get('rendersPerHour')) || 6)) return send(res, 429, { error: 'وصلت للحد المسموح من الفيديوهات بالساعة' });
      const body = await readJson(req);
      if (!body || !Array.isArray(body.scenes) || !body.scenes.length || body.scenes.length > 12) return send(res, 400, { error: 'لا توجد مشاهد' });
      return send(res, 200, { id: newJob(body).id });
    }
    if (req.method === 'GET' && p.startsWith('/api/jobs/')) {
      const job = jobs.get(p.split('/')[3]);
      if (!job) return send(res, 404, { error: 'not found' });
      const { config, ...pub } = job; return send(res, 200, pub);
    }

    // ----- admin (settings panel) -----
    if (p.startsWith('/api/admin/')) {
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      const login = () => ({ 'Set-Cookie': `sid=${settings.newSession()}; HttpOnly; SameSite=Strict; Path=/${secure}; Max-Age=43200` });
      if (req.method === 'GET' && p === '/api/admin/status') return send(res, 200, { hasPassword: settings.hasPassword(), loggedIn: isAdmin(req) });
      if (req.method === 'POST' && p === '/api/admin/setup') {
        if (settings.hasPassword()) return send(res, 403, { error: 'كلمة المرور موجودة مسبقاً' });
        const { password } = await readJson(req);
        if (typeof password !== 'string' || password.length < 8) return send(res, 400, { error: 'كلمة المرور 8 أحرف على الأقل' });
        settings.setPassword(password);
        return send(res, 200, { ok: true }, undefined, login());
      }
      if (req.method === 'POST' && p === '/api/admin/login') {
        if (limited(req, 'login', 10)) return send(res, 429, { error: 'محاولات كثيرة، حاول بعد ساعة' });
        const { password } = await readJson(req);
        if (!settings.checkPassword(password)) return send(res, 401, { error: 'كلمة المرور غير صحيحة' });
        return send(res, 200, { ok: true }, undefined, login());
      }
      if (req.method === 'POST' && p === '/api/admin/logout') { settings.endSession(cookie(req, 'sid')); return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' }); }
      if (!isAdmin(req)) return send(res, 401, { error: 'سجّل الدخول أولاً' });
      if (req.method === 'GET' && p === '/api/admin/settings') return send(res, 200, settings.publicView());
      if (req.method === 'POST' && p === '/api/admin/settings') {
        const body = await readJson(req);
        if (body.newPassword) { if (String(body.newPassword).length < 8) return send(res, 400, { error: 'كلمة المرور 8 أحرف على الأقل' }); settings.setPassword(String(body.newPassword)); }
        settings.save(body); system.resetCache();
        return send(res, 200, settings.publicView());
      }
      if (req.method === 'POST' && p === '/api/admin/check') return send(res, 200, { checks: await system.checks() });
      if (req.method === 'POST' && p === '/api/admin/test-render') return send(res, 200, { id: newJob(TEST_CONFIG).id });
      if (req.method === 'POST' && p === '/api/admin/test-ai') {
        const { provider } = await readJson(req);
        const r = await writeScript({ description: 'مقهى صغير في بغداد يقدم قهوة مختصة وحلويات، الموقع cafe.example', seconds: 15, provider });
        return send(res, 200, { ok: r.source === 'ai', provider: r.provider || pickProvider(provider), note: r.note || '', sample: r.script.scenes.slice(0, 2) });
      }
      return send(res, 404, { error: 'not found' });
    }

    if (req.method === 'GET' && p.startsWith('/uploads/')) return serveFile(res, UPLOADS, p.slice(9));
    if (req.method === 'GET' && p.startsWith('/jobs/')) return serveFile(res, JOBS, p.slice(6));
    if (req.method === 'GET' && p === '/settings') return serveFile(res, PUBLIC, 'settings.html');
    if (req.method === 'GET') return serveFile(res, PUBLIC, p === '/' ? 'index.html' : p.slice(1));
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e).slice(0, 300) });
  }
}

const internal = http.createServer(handler).listen(0, '127.0.0.1', () => { internalPort = internal.address().port; });
// PORT may be a number or (with Passenger on shared hosting) a socket path
const PORT = process.env.PORT || 3000;
http.createServer(handler).listen(PORT, () => console.log(`Video Studio running on ${PORT}`));
