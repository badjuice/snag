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
  let fullSize = true; // setting: save the big picture when the page shows a small copy
  let hoverButton = true; // setting: a round save button on pictures and videos under the mouse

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
      if (seen.has(el) || el === btnHost) continue;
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
    const top = e.composedPath()[0]; // gone once the event is over
    if (top === btnHost) return; // moving onto the save button keeps it
    clearTimeout(t);
    t = setTimeout(() => {
      try {
        tell(look(e).state);
        if (hoverButton && e.pointerType !== 'touch') showButton(isNative(top) && !isSpacer(top) ? hitOf(top) : mediaBelow(e.clientX, e.clientY));
      } catch { /* odd page */ }
    }, 50);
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
  const readSetting = () => chrome.storage.sync.get('settings').then(({ settings }) => {
    unblock = settings?.unblock !== false;
    fullSize = settings?.fullSize !== false;
    hoverButton = settings?.hoverButton !== false;
    if (!hoverButton) hideButton();
  }, () => {});
  readSetting();
  chrome.storage.onChanged.addListener((c) => { if (c.settings) readSetting(); });
  document.addEventListener('visibilitychange', () => { told = null; });
  document.documentElement?.addEventListener('pointerleave', () => { clearTimeout(t); tell('none'); hideButton(); });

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

  const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch { return u; } };

  // ------------------------------------------------------------ full-size pictures
  // Pages often show a small copy and keep the big one elsewhere. Each guess is tried first; the
  // service worker falls back to the next one, and finally to the picture as shown.

  const IMG_PATH = /\.(jpe?g|jfif|png|gif|webp|avif|bmp|tiff?|heic|jxl)$/i;

  // Known sites, where the small copy's address says where the original is.
  function siteOriginal(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const host = u.hostname;
    // Reddit: preview.redd.it/<title>-v0-<id>.png?width=320&… -> i.redd.it/<id>.png
    if (host === 'preview.redd.it') {
      const m = /(?:^|-v0-)([a-z0-9]+\.(?:jpe?g|png|gif|webp))$/i.exec(u.pathname.split('/').pop() || '');
      return m ? `https://i.redd.it/${m[1]}` : null;
    }
    // X / Twitter: pbs.twimg.com/media/<id>?format=jpg&name=small -> name=orig
    if (host === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) {
      if (u.searchParams.get('name') === 'orig') return null;
      u.searchParams.set('name', 'orig');
      return u.href;
    }
    // Wikipedia / Wikimedia: /thumb/a/ab/File.jpg/320px-File.jpg -> /a/ab/File.jpg
    if (host === 'upload.wikimedia.org') {
      const m = /^(.*)\/thumb(\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+)\/[^/]+$/.exec(u.pathname);
      if (m) { u.pathname = m[1] + m[2]; u.search = ''; return u.href; }
    }
    return null;
  }

  // A link around the picture that leads straight to a picture file: usually the big one.
  function linkedImage(el) {
    const a = el?.closest?.('a[href]');
    if (!a) return null;
    try {
      const u = new URL(a.href, document.baseURI);
      return /^https?:$/.test(u.protocol) && IMG_PATH.test(u.pathname) ? u.href : null;
    } catch { return null; }
  }

  // The widest picture the page offers in srcset, when the browser picked a smaller one.
  function largestSrcset(el) {
    if (!(el instanceof HTMLImageElement)) return null;
    const sets = [el.srcset, ...[...(el.parentElement instanceof HTMLPictureElement ? el.parentElement.querySelectorAll('source') : [])]
      .filter((s) => !s.type || /^image\/(jpeg|png|gif|webp|avif)$/.test(s.type)).map((s) => s.srcset)];
    let best = null, bestW = 0;
    for (const set of sets.filter(Boolean)) {
      for (const part of set.split(/,\s+/)) {
        const [u, d] = part.trim().split(/\s+/);
        const w = /^(\d+)w$/.exec(d || '')?.[1] * 1 || /^([\d.]+)x$/.exec(d || '')?.[1] * 10000 || 0;
        if (u && w > bestW) { best = u; bestW = w; }
      }
    }
    return best;
  }

  function imageUrls({ el, url }) {
    if (!url) return [];
    if (!fullSize || url.startsWith('blob:') || url.startsWith('data:')) return [url];
    const link = linkedImage(el), set = largestSrcset(el);
    const guesses = [siteOriginal(url), link && siteOriginal(abs(link)), link, set && siteOriginal(abs(set)), set];
    return [...new Set([...guesses.filter(Boolean).map(abs), abs(url)])];
  }

  function describe({ kind, srcUrl }) {
    let hit = last;
    // The browser says what it clicked; trust that unless it's an invisible spacer picture.
    const spacer = srcUrl && hit.el && hit.url !== srcUrl && [...document.images].some((i) => imgUrl(i) === srcUrl && isSpacer(i));
    if (kind !== 'overlay' && srcUrl && !spacer) {
      if (kind === 'image') hit = { el: hit.url === srcUrl ? hit.el : null, kind: 'image', url: srcUrl };
      else if (!(hit.el instanceof HTMLVideoElement)) hit = { el: [...document.querySelectorAll('video')].find((v) => v.currentSrc === srcUrl) || null, kind: 'video', url: srcUrl };
    }
    if (hit.kind === 'image' && !hit.el && hit.url) hit = { ...hit, el: [...document.images].find((i) => imgUrl(i) === hit.url) || null };
    const urls = (hit.el instanceof HTMLVideoElement ? videoUrls(hit.el) : imageUrls(hit)).filter(Boolean).map(abs);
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

  // ------------------------------------------------------------ save button on the picture
  // A small round button in the top right corner of the picture or video under the mouse. It lives
  // outside the page's own elements, so links and players around the picture never see the click.

  const BTN = 34, GAP = 8, BTN_MIN = 100; // smaller pictures (avatars, icons) get no button
  let btnHost = null, btn = null, anchor = null, busyBtn = false;
  const ICONS = { // drawn with DOM calls: some sites forbid innerHTML (Trusted Types)
    save: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14',
    busy: 'M12 4a8 8 0 1 0 8 8',
    done: 'M5 12.5l4.5 4.5L19 7',
    error: 'M7 7l10 10M17 7L7 17',
  };
  const BTN_CSS = `
    :host { all: initial; position: fixed; z-index: 2147483646; top: 0; left: 0; }
    button { all: unset; box-sizing: border-box; width: ${BTN}px; height: ${BTN}px; border-radius: 50%; display: grid; place-items: center; cursor: pointer;
      background: rgba(23,24,27,.78); color: #fff; border: 1px solid rgba(255,255,255,.22); box-shadow: 0 2px 10px rgba(0,0,0,.35);
      backdrop-filter: blur(6px); transition: opacity .15s, transform .15s, background .15s; opacity: 0; transform: scale(.85); }
    button.on { opacity: 1; transform: none; }
    button:hover { background: rgba(37,99,235,.92); }
    button:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
    button.done { background: rgba(5,150,105,.92); }
    button.error { background: rgba(220,38,38,.92); }
    button.busy svg { animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }`;

  function makeButton() {
    btnHost = document.createElement('snag-button');
    const root = btnHost.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = BTN_CSS;
    btn = document.createElement('button');
    btn.type = 'button';
    root.append(style, btn);
    setIcon('save');
  }

  function setIcon(state) {
    btn.className = 'on ' + state;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', ICONS[state]);
    svg.append(path);
    btn.replaceChildren(svg);
    btn.setAttribute('aria-label', state === 'busy' ? 'Saving…' : `Save ${anchor?.kind || 'image'} to Downloads`);
    btn.title = state === 'busy' ? 'Saving…' : `Save ${anchor?.kind || 'image'} to Downloads`;
  }

  // Top right of the part of the picture that is on screen
  function placeButton() {
    if (!anchor || !btnHost) return;
    const r = anchor.el.getBoundingClientRect();
    const left = Math.min(r.right, innerWidth) - BTN - GAP, top = Math.max(r.top, 0) + GAP;
    const bottom = Math.min(r.bottom, innerHeight);
    if (!anchor.el.isConnected || bottom - top < BTN || left < Math.max(r.left, 0)) { if (!busyBtn) hideButton(); return; }
    btnHost.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  function showButton(hit) {
    if (busyBtn) return; // keep it where it is until the save is done
    const r = hit?.el?.getBoundingClientRect();
    if (!r || r.width < BTN_MIN || r.height < BTN_MIN) { hideButton(); return; }
    if (anchor?.el === hit.el && btnHost?.isConnected) { anchor = hit; placeButton(); return; }
    if (!btnHost) makeButton();
    anchor = hit;
    setIcon('save');
    btn.classList.remove('on');
    (document.body || document.documentElement).append(btnHost);
    placeButton();
    requestAnimationFrame(() => btn.classList.add('on'));
  }

  function hideButton() {
    if (busyBtn) return;
    anchor = null;
    btnHost?.remove();
  }

  addEventListener('scroll', () => { if (anchor) requestAnimationFrame(placeButton); }, { capture: true, passive: true });
  addEventListener('resize', () => { if (anchor) requestAnimationFrame(placeButton); }, { passive: true });

  // Runs before the page's own handlers (this script starts first) and keeps the click to itself.
  const onButton = (e) => {
    if (!btnHost || e.target !== btnHost) return;
    e.stopImmediatePropagation();
    if (e.type === 'click' && e.isTrusted && e.button === 0) save();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']) window.addEventListener(type, onButton, true);

  async function save() {
    if (busyBtn || !anchor || !alive()) return;
    busyBtn = true;
    last = anchor;
    const what = describe({ kind: 'overlay' });
    setIcon('busy');
    let r = null;
    try { r = await chrome.runtime.sendMessage({ type: 'save', what }); } catch { /* extension reloaded */ }
    setIcon(r?.ok ? 'done' : 'error');
    setTimeout(() => {
      busyBtn = false;
      if (btnHost?.isConnected && anchor) { setIcon('save'); placeButton(); }
    }, 1500);
  }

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
