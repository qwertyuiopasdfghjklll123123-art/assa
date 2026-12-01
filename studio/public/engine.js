// Video Studio animation engine. Every frame is a pure function of time: seek(t).
// Config: { format, style, colors:{primary,secondary}, brand:{name,tagline,logo}, scenes:[{type,title,subtitle,items,price,badge,button,link,image,dur}], audio }
(function () {
  const FORMATS = { reel: [1080, 1920], square: [1080, 1080], wide: [1920, 1080] };
  const E = {
    xo: (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x)),
    io: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
    i: (x) => x * x * x,
    back: (x) => { const c = 1.5; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); },
  };
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ramp = (t, a, b, e = 'xo') => E[e](clamp((t - a) / (b - a)));
  const h = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; };

  let cfg = null, stage = null, scenes = [], bg = null, starts = [], total = 0, W = 1080, H = 1920;

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '★').slice(0, 2)).toUpperCase();
  }
  function logoEl(size) {
    const box = h('div', 'logo');
    box.style.width = box.style.height = `calc(var(--s) * ${size}px)`;
    if (cfg.brand && cfg.brand.logo) { const img = h('img'); img.src = cfg.brand.logo; box.appendChild(img); }
    else { box.classList.add('mono'); box.appendChild(h('span', '', initials(cfg.brand && cfg.brand.name))); box.style.fontSize = `calc(var(--s) * ${size * 0.38}px)`; }
    return box;
  }
  const add = (parent, el, list) => { parent.appendChild(el); el.classList.add('el'); list.push(el); return el; };

  function buildScene(sc) {
    const root = h('section', `scene sc-${sc.type}`);
    const els = [];
    const items = (sc.items || []).filter((it) => it && (it.text || it.icon));
    if (sc.type === 'intro') {
      add(root, logoEl(cfg.format === 'wide' ? 200 : 260), els);
      add(root, h('div', 'h-xl', sc.title || (cfg.brand && cfg.brand.name) || ''), els);
      if (sc.subtitle) add(root, h('div', 'sub', sc.subtitle), els);
      if (items.length) { const row = h('div', 'badges'); items.slice(0, 3).forEach((it) => add(row, h('span', 'badge', `${it.icon || ''} ${it.text || ''}`.trim()), els)); root.appendChild(row); }
    } else if (sc.type === 'features') {
      if (sc.title) add(root, h('div', 'h-l', sc.title), els);
      if (sc.subtitle) add(root, h('div', 'sub', sc.subtitle), els);
      const grid = h('div', 'grid'); root.appendChild(grid);
      items.slice(0, 6).forEach((it) => { const c = add(grid, h('div', 'card tile'), els); c.appendChild(h('div', 'ico', it.icon || '✓')); c.appendChild(h('div', 'tt', it.text || '')); });
    } else if (sc.type === 'offer') {
      if (sc.title) add(root, h('div', 'h-l', sc.title), els);
      const card = add(root, h('div', 'card offer'), els);
      const vis = h('div', 'vis');
      if (sc.image) { const img = h('img'); img.src = sc.image; vis.appendChild(img); } else vis.appendChild(h('span', 'emo', (items[0] && items[0].icon) || '🎁'));
      card.appendChild(vis);
      if (sc.subtitle) card.appendChild(h('div', 'osub', sc.subtitle));
      const row = h('div', 'orow'); card.appendChild(row);
      if (sc.badge) row.appendChild(h('span', 'obadge', sc.badge));
      if (sc.price) { const pr = h('span', 'price', sc.price); const n = sc.price.length; pr.style.fontSize = `calc(var(--s) * ${n > 9 ? 70 : n > 6 ? 88 : 130}px)`; row.appendChild(pr); }
    } else if (sc.type === 'steps') {
      if (sc.title) add(root, h('div', 'h-l', sc.title), els);
      const list = h('div', 'steps'); root.appendChild(list);
      items.slice(0, 5).forEach((it, i) => { const r = add(list, h('div', 'card step'), els); r.appendChild(h('span', 'num', String(i + 1))); r.appendChild(h('span', 'stx', `${it.icon ? it.icon + ' ' : ''}${it.text || ''}`)); });
    } else { // cta
      add(root, logoEl(150), els);
      if (sc.title) add(root, h('div', 'h-l', sc.title), els);
      if (sc.subtitle) add(root, h('div', 'sub', sc.subtitle), els);
      if (sc.button) add(root, h('div', 'btn', sc.button), els);
      if (sc.link) { const l = add(root, h('div', 'link'), els); l.appendChild(h('span', 'dot')); l.appendChild(h('span', '', sc.link)); }
    }
    return { root, els, sc };
  }

  function buildBackground() {
    const b = h('div', 'bgl');
    ['g1', 'g2', 'f1', 'f2', 'f3', 'f4', 'sun', 'grid', 'line'].forEach((c) => b.appendChild(h('div', c)));
    return b;
  }

  function load(config) {
    cfg = JSON.parse(JSON.stringify(config));
    // only show images that were uploaded to this server
    const safe = (u) => (typeof u === 'string' && /^\/uploads\/[\w-]+\.(png|jpe?g|webp)$/i.test(u) ? u : null);
    cfg.brand = cfg.brand || {}; cfg.brand.logo = safe(cfg.brand.logo);
    (cfg.scenes || []).forEach((sc) => { sc.image = safe(sc.image); });
    [W, H] = FORMATS[cfg.format] || FORMATS.reel;
    document.body.style.width = W + 'px'; document.body.style.height = H + 'px';
    stage = document.getElementById('stage');
    stage.innerHTML = '';
    stage.className = `st-${cfg.style || 'glass'} f-${cfg.format || 'reel'}`;
    stage.style.width = W + 'px'; stage.style.height = H + 'px';
    // content scale: vertical videos get bigger type so the frame never looks empty
    stage.style.setProperty('--s', ((Math.min(W, H) / 1080) * ({ reel: 1.3, square: 1.0, wide: 0.95 }[cfg.format] || 1)).toFixed(4));
    stage.style.setProperty('--p', (cfg.colors && cfg.colors.primary) || '#FF8A1F');
    stage.style.setProperty('--q', (cfg.colors && cfg.colors.secondary) || '#38BDF8');
    bg = buildBackground(); stage.appendChild(bg);
    scenes = (cfg.scenes || []).map(buildScene);
    scenes.forEach((s) => stage.appendChild(s.root));
    starts = []; total = 0;
    for (const s of scenes) { starts.push(total); total += Math.max(1, Number(s.sc.dur) || 3); }
    window.DURATION = total;
    seek(0);
    return total;
  }

  function animateEl(el, k, q, style) {
    // k: entrance progress (0..1, eased), q: exit progress (0..1)
    let tr = '', blur = (1 - k) * 14 + q * 12;
    if (style === 'ink') tr = `scale(${1 + (1 - k) * 0.35}) rotate(${(1 - k) * -4}deg)`;
    else if (style === 'neon') tr = `translateX(${(1 - k) * 70}px)`;
    else if (style === 'glass') tr = `translateY(${(1 - k) * 50}px) scale(${0.92 + 0.08 * k})`;
    else tr = `translateY(${(1 - k) * 70}px)`;
    tr += ` translateY(${q * -40}px)`;
    el.style.transform = tr;
    el.style.opacity = clamp(k * 1.3) * (1 - q);
    el.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : 'none';
  }

  function seek(t) {
    if (!cfg) return;
    const style = cfg.style || 'glass';
    scenes.forEach((s, i) => {
      const a = starts[i], d = Math.max(1, Number(s.sc.dur) || 3), lt = t - a;
      const last = i === scenes.length - 1;
      const visible = lt >= 0 && (lt < d || (last && t <= total + 1));
      s.root.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) return;
      const exitAt = last ? 1e9 : d - 0.4;
      s.els.forEach((el, j) => {
        const k = style === 'ink' ? ramp(lt, 0.08 + j * 0.12, 0.5 + j * 0.12, 'back') : ramp(lt, 0.05 + j * 0.11, 0.65 + j * 0.11, 'xo');
        const q = ramp(lt, exitAt + j * 0.025, exitAt + 0.32 + j * 0.025, 'i');
        animateEl(el, clamp(k, 0, 1.2), q, style);
      });
      // gentle continuous drift so held frames never freeze
      s.root.style.transform = `translateY(${-lt * 4}px) scale(${1 + lt * 0.004})`;
    });
    // background motion
    const g = bg.children;
    g[0].style.transform = `translate(${Math.sin(t * 0.35) * 90}px, ${t * 14}px)`;
    g[1].style.transform = `translate(${Math.cos(t * 0.3) * 80}px, ${-t * 12}px)`;
    for (let k = 2; k < 6; k++) g[k].style.transform = `translate(${Math.sin(t * 0.5 + k) * 30}px, ${Math.cos(t * 0.4 + k * 2) * 40}px) rotate(${(k % 2 ? 1 : -1) * (12 + t * 6)}deg)`;
    const si = Math.max(0, starts.filter((s) => s <= t).length - 1);
    g[6].style.transform = `translate(${[0, 220, -240, 200, -180, 0][si % 6]}px, ${[0, -260, -300, -280, -240, -120][si % 6]}px) scale(${[1, 0.8, 0.7, 0.75, 0.7, 1][si % 6]})`;
    g[7].style.transform = `translateY(${(t * 40) % 72}px)`;
    g[8].style.transform = `translateY(${((t * 0.25) % 1) * H}px)`;
  }

  window.Engine = { load, seek, get duration() { return total; } };
  window.seek = seek;
})();
