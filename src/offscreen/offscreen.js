/* Fetches files, works out what they really are, and turns WebP/AVIF back into JPG, PNG or GIF.
   Chromium runs this in a hidden page, because a service worker can't make the blob: addresses that
   downloads need. In Firefox it's part of the background page, which calls WORK directly. */
'use strict';

const WANT_ORIGINAL = 'image/png,image/jpeg,image/gif,image/svg+xml,image/*;q=0.5,*/*;q=0.3'; // "no WebP, please"
const WANT_AS_SHOWN = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
const MODERN = new Set(['webp', 'avif']);
const MIME = { webp: 'image/webp', avif: 'image/avif', jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', tif: 'image/tiff', heic: 'image/heic', jxl: 'image/jxl' };

// What a file is, from its first bytes: servers and file names are often wrong.
function sniff(b, type = '') {
  const s = (i, t) => [...t].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && s(1, 'PNG')) return 'png';
  if (s(0, 'GIF8')) return 'gif';
  if (s(0, 'RIFF') && s(8, 'WEBP')) return 'webp';
  if (s(4, 'ftyp')) {
    if (s(8, 'avif') || s(8, 'avis')) return 'avif';
    if (s(8, 'heic') || s(8, 'heix') || s(8, 'mif1')) return 'heic';
  }
  if (s(0, 'BM')) return 'bmp';
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'ico';
  if (s(0, 'II*\0') || s(0, 'MM\0*')) return 'tif';
  if ((b[0] === 0xff && b[1] === 0x0a) || s(4, 'JXL ')) return 'jxl';
  const head = new TextDecoder().decode(b.subarray(0, 1024));
  if (/<svg[\s>]/i.test(head) && !/<html[\s>]/i.test(head)) return 'svg';
  if (/image\/svg/.test(type)) return 'svg';
  return null;
}

function fileNameFrom(header) {
  if (!header) return '';
  const star = /filename\*\s*=\s*(?:utf-8|iso-8859-1)?'[^']*'([^;]+)/i.exec(header);
  if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  return plain ? (plain[1] ?? plain[2]).trim() : '';
}

async function getImage(url, accept) {
  const data = url.startsWith('data:');
  const r = await fetch(url, data ? {} : { headers: { Accept: accept }, credentials: 'include', cache: 'no-store' });
  if (!r.ok) throw new Error(`The site answered HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const ext = sniff(bytes, r.headers.get('content-type') || '');
  if (!ext) throw new Error('The site sent something that is not a picture');
  return { bytes, ext, name: fileNameFrom(r.headers.get('content-disposition')) };
}

// Addresses where the picture may still exist as it was uploaded: photo.jpg.webp -> photo.jpg,
// and ?format=webp (or fm=, auto=…) without it.
function originalUrls(url) {
  const out = [];
  let u;
  try { u = new URL(url); } catch { return out; }
  if (!/^https?:$/.test(u.protocol)) return out;
  const m = /^(.*\.(?:jpe?g|png|gif))\.(?:webp|avif)$/i.exec(u.pathname);
  if (m) { const c = new URL(u); c.pathname = m[1]; out.push(c.href); }
  const q = new URL(u);
  for (const [k, v] of [...q.searchParams]) if (/^(webp|avif)$/i.test(v) || /^(webp|avif)$/i.test(k)) q.searchParams.delete(k);
  if (q.href !== u.href && q.search !== u.search) out.push(q.href);
  return out;
}

async function sizeOf(img) {
  const bmp = await createImageBitmap(new Blob([img.bytes], { type: MIME[img.ext] }));
  const px = bmp.width * bmp.height;
  bmp.close();
  return px;
}

async function convert(img, url) {
  const type = MIME[img.ext];
  if ('ImageDecoder' in self && await ImageDecoder.isTypeSupported(type)) {
    const dec = new ImageDecoder({ data: img.bytes, type });
    try {
      await dec.tracks.ready;
      await dec.completed;
      const track = dec.tracks.selectedTrack;
      if (track.frameCount > 1) return { blob: await toGif(dec, track), ext: 'gif' };
    } finally { dec.close(); }
  }
  const bmp = await createImageBitmap(new Blob([img.bytes], { type }));
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  bmp.close();
  // JPG can't be transparent and loses detail: see-through, lossless and known-PNG pictures become PNG.
  const lossless = img.ext === 'webp' && hasChunk(img.bytes, 'VP8L');
  const png = lossless || /\.png(?:[./?#&]|$)/i.test(url) || seeThrough(g, c.width, c.height);
  return png ? { blob: await c.convertToBlob({ type: 'image/png' }), ext: 'png' }
    : { blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 }), ext: 'jpg' };
}

function hasChunk(b, name) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = 12; p + 8 <= b.length;) {
    if (String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]) === name) return true;
    const n = v.getUint32(p + 4, true);
    p += 8 + n + (n & 1);
  }
  return false;
}

function seeThrough(g, w, h) {
  for (let y = 0; y < h; y += 256) {
    const px = g.getImageData(0, y, w, Math.min(256, h - y)).data;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 255) return true;
  }
  return false;
}

async function toGif(dec, track) {
  const draw = async (i) => {
    const { image } = await dec.decode({ frameIndex: i });
    const w = image.displayWidth, h = image.displayHeight;
    draw.c ??= new OffscreenCanvas(w, h);
    const g = draw.c.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, w, h);
    g.drawImage(image, 0, 0);
    const ms = (image.duration || 100000) / 1000;
    image.close();
    return { px: g.getImageData(0, 0, w, h).data, ms, w, h };
  };
  // Transparency anywhere changes how every frame is stored, so find out first.
  let alpha = false;
  for (let i = 0; i < track.frameCount && !alpha; i++) {
    const { px } = await draw(i);
    for (let p = 3; p < px.length; p += 4) if (px[p] < 128) { alpha = true; break; }
  }
  let gif = null;
  for (let i = 0; i < track.frameCount; i++) {
    const { px, ms, w, h } = await draw(i);
    const rep = track.repetitionCount;
    gif ??= new GifWriter(w, h, { alpha, loops: rep === Infinity ? 0 : rep > 0 ? rep : null });
    gif.add(px, ms);
  }
  return gif.finish();
}

async function image({ url, original }) {
  let img = await getImage(url, original ? WANT_ORIGINAL : WANT_AS_SHOWN);
  let how = 'asis';
  if (original && MODERN.has(img.ext)) {
    for (const u of originalUrls(url)) {
      try {
        const alt = await getImage(u, WANT_ORIGINAL);
        if (['jpg', 'png', 'gif'].includes(alt.ext) && await sizeOf(alt) >= await sizeOf(img)) { img = alt; how = 'found'; break; }
      } catch { /* not there: convert instead */ }
    }
    if (MODERN.has(img.ext)) {
      const c = await convert(img, url);
      return { url: URL.createObjectURL(c.blob), ext: c.ext, name: img.name, how: 'converted' };
    }
  }
  // Without a type the browser would rename the file to .txt
  return { url: URL.createObjectURL(new Blob([img.bytes], { type: MIME[img.ext] })), ext: img.ext, name: img.name, how };
}

// Ask for the first byte only: is the address really a video, and what is it called?
async function probe({ url }) {
  const ctrl = new AbortController();
  const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'include', cache: 'no-store', signal: ctrl.signal });
  const out = { status: r.status, type: (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), name: fileNameFrom(r.headers.get('content-disposition')) };
  ctrl.abort();
  return out;
}

async function file({ url, mime }) {
  const r = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (!r.ok) throw new Error(`The site answered HTTP ${r.status}`);
  if (/text\/html/.test(r.headers.get('content-type') || '')) throw new Error('The site sent a web page instead of the video');
  return { url: URL.createObjectURL(new Blob([await r.blob()], { type: mime })) };
}

const WORK = { image, probe, file };
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'revoke') { URL.revokeObjectURL(msg.url); return; }
  // The browser stops an idle service worker after 30 s; a long fetch must not look idle.
  const ping = setInterval(() => chrome.runtime.sendMessage({ type: 'ping' }).catch(() => {}), 15000);
  WORK[msg.type](msg).then((r) => reply({ ok: true, ...r }), (e) => reply({ ok: false, error: String(e?.message || e) }))
    .finally(() => clearInterval(ping));
  return true;
});
