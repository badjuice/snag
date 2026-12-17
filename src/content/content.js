/* Runs in every page and frame. Finds the picture or video under the cursor, including ones a site
   covers with an invisible layer (where the browser's own menu doesn't see an image), tells the
   service worker which menu entry to show, and shows a small message when something goes wrong. */
(function () {
  'use strict';
  if (globalThis.__snag) return; // already here (added again when the extension was installed)
  globalThis.__snag = true;
  const MIN = 40; // smaller things (icons, buttons) under a layer are ignored
  let last = { el: null, kind: null, url: null }; // what was under the cursor at the last right-click
  let told = null; // last menu state sent: 'image' | 'video' | 'none' | 'shielded-video'
  let unblock = true; // setting: right-click works on pictures even where the site blocks it

  const FIREFOX = chrome.runtime.getURL('').startsWith('moz-');
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const send = (msg) => { if (alive()) chrome.runtime.sendMessage(msg).catch(() => {}); };

  // ------------------------------------------------------------ what is under the cursor

  const isNative = (el) => el instanceof HTMLImageElement || el instanceof HTMLVideoElement;
  const imgUrl = (el) => el.currentSrc || el.src || '';

  // A see-through picture laid over the real one so that right-click saves nothing useful.
  const blank = new WeakMap(); // img -> {url, yes}
  function isSpacer(el) {
    if (!(el instanceof HTMLImageElement) || !el.complete || !el.naturalWidth) return false;
    if (el.naturalWidth <= 4 && el.naturalHeight <= 4) return true;
    const url = imgUrl(el), known = blank.get(el);
    if (known?.url === url) return known.yes;
    let yes = /(?:^|[/_-])(?:spacer|blank|transparent|clear|pixel|shim)[^/]*\.(?:gif|png|webp|svg)(?:[?#]|$)/i.test(url);
    if (!yes) {
      try { // readable pictures: is there anything to see in it?
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(el, 0, 0, 16, 16);
        const px = g.getImageData(0, 0, 16, 16).data;
        yes = true;
        for (let i = 3; i < px.length; i += 4) if (px[i] > 8) { yes = false; break; }
      } catch { /* from another site: can't tell */ }
    }
    blank.set(el, { url, yes });
    return yes;
  }

  // Page components may be sealed; extensions are allowed to look inside.
  const shadowOf = (el) => {
    try { return el.openOrClosedShadowRoot ?? chrome.dom?.openOrClosedShadowRoot?.(el) ?? el.shadowRoot; } catch { return el.shadowRoot; }
  };

  function stackAt(x, y, root = document, seen = new Set()) {
    const out = [];
    for (const el of root.elementsFromPoint(x, y)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const inner = el instanceof HTMLElement && shadowOf(el);
      if (inner) out.push(...stackAt(x, y, inner, seen));
      out.push(el);
    }
    return out;
  }

  const inside = (el, x, y) => {
    const r = el.getBoundingClientRect();
    return r.width >= MIN && r.height >= MIN && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };

  function backgroundUrl(el, cs) {
    if (el === document.body || el === document.documentElement) return null;
    const r = el.getBoundingClientRect();
    if (r.width < MIN || r.height < MIN) return null;
    if (r.width > innerWidth * 0.85 && r.height > innerHeight * 0.85) return null; // page decoration
    const m = /url\("((?:[^"\\]|\\.)+)"\)/.exec(cs.backgroundImage || '');
    return m ? m[1].replace(/\\(.)/g, '$1') : null;
  }

  // An element you can't see through: whatever is behind it isn't what was clicked.
  function opaque(cs) {
    if (Number(cs.opacity) < 0.9) return false;
    const m = /^rgba?\(([^)]+)\)/.exec(cs.backgroundColor);
    if (!m) return false;
    const a = m[1].split(/[,/]/)[3];
    return a == null || parseFloat(a) > 0.9;
  }

  const hitOf = (el) => (el instanceof HTMLVideoElement ? { el, kind: 'video', url: null } : { el, kind: 'image', url: imgUrl(el) });

  function mediaBelow(x, y) {
    const stack = stackAt(x, y);
    for (const el of stack) {
      if (isNative(el) && !isSpacer(el) && inside(el, x, y)) return hitOf(el);
      const cs = getComputedStyle(el);
      const bg = backgroundUrl(el, cs);
      if (bg) return { el, kind: 'image', url: bg };
      if (opaque(cs)) return null;
    }
    // Media that ignores the mouse (pointer-events: none) isn't in that list: look close by.
    let box = stack[0];
    for (let i = 0; box && box !== document.body && box !== document.documentElement && i < 4; i++, box = box.parentElement) {
      const near = [...box.querySelectorAll('video, img')].find((m) => !isSpacer(m) && inside(m, x, y) && m.checkVisibility?.() !== false);
      if (near) return hitOf(near);
    }
    return null;
  }

  // ------------------------------------------------------------ menu entry

  function look(e) {
    const top = e.composedPath()[0];
    if (isNative(top) && !isSpacer(top)) return { hit: hitOf(top), state: 'none' }; // the browser's own image/video menu applies
    const hit = mediaBelow(e.clientX, e.clientY);
    // A see-through picture on top already gets the image entry from the browser; only its wording may be wrong
    if (isSpacer(top)) return { hit, state: hit?.kind === 'video' ? 'shielded-video' : 'none' };
    return { hit, state: hit ? hit.kind : 'none' };
  }

  function tell(state, force) {
    if (!force && state === told) return;
    told = state;
    send({ type: 'menu', state });
  }

  let t;
  document.addEventListener('pointerover', (e) => {
    if (!e.isTrusted) return;
    clearTimeout(t);
    t = setTimeout(() => { try { tell(look(e).state); } catch { /* odd page */ } }, 50);
  }, { capture: true, passive: true });

  const onRight = (e) => {
    if (!e.isTrusted || (e.type !== 'contextmenu' && e.button !== 2)) return;
    clearTimeout(t);
    try {
      const { hit, state } = look(e);
      last = hit || { el: null, kind: null, url: null };
      tell(state, e.type !== 'contextmenu'); // pressed: always refresh; another tab may have changed it
    } catch { /* odd page */ }
  };
  // composedPath() is empty once the event is over, so both run while it is being handled.
  window.addEventListener('pointerdown', onRight, true);
  window.addEventListener('contextmenu', onRight, true);

  // Sites that block right-click do it in their own handlers. This one runs first and keeps the
  // click from them, but only over a picture or a video that is a plain file: menus that sites
  // show elsewhere (maps, editors, players) keep working.
  const keep = (e) => {
    if (!unblock || !e.isTrusted || e.button !== 2) return;
    const { el, kind } = last;
    const plain = kind === 'image' || (el instanceof HTMLVideoElement && /^https?:/.test(el.currentSrc || el.src));
    if (plain) e.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick', 'contextmenu']) window.addEventListener(type, keep, true);
  const readSetting = () => chrome.storage.sync.get('settings').then(({ settings }) => { unblock = settings?.unblock !== false; }, () => {});
  readSetting();
  chrome.storage.onChanged.addListener((c) => { if (c.settings) readSetting(); });
  document.addEventListener('visibilitychange', () => { told = null; });
  document.documentElement?.addEventListener('pointerleave', () => { clearTimeout(t); tell('none'); });

  // ------------------------------------------------------------ details for the service worker

  const isFileUrl = (u) => /^https?:/i.test(u || '') && /\.(mp4|webm|m4v|mov|ogv)(?:[?#]|$)/i.test(u);

  function pageVideoFile() {
    // Only trustworthy when the page is about one video
    const big = [...document.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width > 200);
    if (big.length > 1) return null;
    for (const m of document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]')) {
      if (isFileUrl(m.content)) return m.content;
    }
    return null;
  }

  function videoUrls(v) {
    const list = [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)].filter(Boolean);
    const og = /^blob:/.test(list[0] || '') || !list.length ? pageVideoFile() : null;
    return [...new Set(og ? [...list, og] : list)];
  }

  function describe({ kind, srcUrl }) {
    let hit = last;
    // The browser says what it clicked; trust that unless it's an invisible spacer picture.
    const spacer = srcUrl && hit.el && hit.url !== srcUrl && [...document.images].some((i) => imgUrl(i) === srcUrl && isSpacer(i));
    if (kind !== 'overlay' && srcUrl && !spacer) {
      if (kind === 'image') hit = { el: hit.url === srcUrl ? hit.el : null, kind: 'image', url: srcUrl };
      else if (!(hit.el instanceof HTMLVideoElement)) hit = { el: [...document.querySelectorAll('video')].find((v) => v.currentSrc === srcUrl) || null, kind: 'video', url: srcUrl };
    }
    const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch { return u; } };
    const urls = (hit.el instanceof HTMLVideoElement ? videoUrls(hit.el) : [hit.url]).filter(Boolean).map(abs);
    return { kind: hit.kind, urls, title: document.title || '', alt: hit.el?.alt || '', page: location.href, referrerPolicy: hit.el?.referrerPolicy || '' };
  }

  const toDataUrl = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('Could not read the picture'));
    r.readAsDataURL(blob);
  });

  // blob: addresses only exist inside the page that made them.
  async function savePageBlob(url, base) {
    let blob;
    try { blob = await (await fetch(url)).blob(); } catch { return { ok: false, stream: true }; } // a MediaSource, not a file
    if (FIREFOX) return { ok: true, blob }; // messages can carry files there
    const ext = { 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv' }[blob.type.split(';')[0]] || 'mp4';
    const own = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = own;
    a.download = `${base}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(own), 60000);
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.type === 'describe') { reply(describe(msg)); return; }
    if (msg?.type === 'toast') { toast(msg); return; }
    if (msg?.type === 'readImage') {
      fetch(msg.url, { credentials: 'same-origin', cache: 'force-cache' })
        .then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return toDataUrl(await r.blob()); })
        .then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: String(e?.message || e) }));
      return true;
    }
    if (msg?.type === 'savePageBlob') {
      savePageBlob(msg.url, msg.base).then(reply, (e) => reply({ ok: false, error: String(e?.message || e) }));
      return true;
    }
  });

  // ------------------------------------------------------------ message in the corner

  let host = null, box = null, hideT;
  const CSS = `
    .t { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; display: flex; gap: 10px; align-items: flex-start; max-width: min(360px, calc(100vw - 40px));
      padding: 12px 14px; border-radius: 12px; background: #17181b; color: #ebecee; border: 1px solid #33363c; border-left: 4px solid var(--c);
      box-shadow: 0 10px 30px rgba(0,0,0,.35); font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; text-align: left; }
    b { display: block; font-weight: 650; }
    span { display: block; color: #a9aeb5; overflow-wrap: anywhere; }
    span:empty { display: none; }
    button { margin: -2px -4px 0 auto; border: 0; background: none; color: #a9aeb5; font: 18px/1 system-ui; cursor: pointer; padding: 2px 4px; }
    button:hover { color: #fff; }`;
  function toast({ state, title, text }) {
    if (!host?.isConnected) {
      host = document.createElement('snag-toast');
      const root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = CSS;
      box = document.createElement('div');
      box.className = 't';
      box.setAttribute('role', 'status');
      root.append(style, box);
      (document.body || document.documentElement).append(host);
    }
    clearTimeout(hideT);
    box.style.setProperty('--c', { busy: '#60a5fa', done: '#34d399', error: '#f87171' }[state]);
    const wrap = document.createElement('div');
    const b = document.createElement('b');
    const s = document.createElement('span');
    const x = document.createElement('button');
    b.textContent = title;
    s.textContent = text || '';
    x.textContent = '×';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', () => host.remove());
    wrap.append(b, s);
    box.replaceChildren(wrap, x);
    if (state !== 'busy') hideT = setTimeout(() => host.remove(), state === 'error' ? 9000 : 2500);
  }
})();
