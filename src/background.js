/* The right-click menu and the downloads. In Chromium this is a service worker, with a hidden page
   (offscreen/) for the work a service worker can't do. Firefox runs it in an ordinary background
   page instead, where offscreen.js is loaded next to it (see "background" in the manifest). */
'use strict';
if (typeof importScripts === 'function') importScripts('shared/settings.js');
const FIREFOX = !chrome.offscreen;

const VIDEO_EXT = /\.(mp4|webm|m4v|mov|ogv|mkv|avi|ts)$/i;
const VIDEO_MIME = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv', 'video/x-m4v': 'm4v', 'video/x-matroska': 'mkv', 'video/mp2t': 'ts' };
const mimeOf = (name) => Object.keys(VIDEO_MIME).find((m) => name.endsWith('.' + VIDEO_MIME[m])) || 'video/mp4';
const STREAM_MIME = /mpegurl|dash\+xml/;
const STREAM_MSG = 'This site streams the video in small pieces, so there is no single file to save.';

// ------------------------------------------------------------------ menu
// Image and video entries follow the browser's own idea of what was clicked. The third one is for
// pictures and videos hidden under another layer; the page's script turns it on when there is one.

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const http = ['http://*/*', 'https://*/*'];
  chrome.contextMenus.create({ id: 'image', title: 'Save image to Downloads', contexts: ['image'], documentUrlPatterns: http });
  chrome.contextMenus.create({ id: 'video', title: 'Save video to Downloads', contexts: ['video'], documentUrlPatterns: http });
  chrome.contextMenus.create({ id: 'overlay', title: 'Save image to Downloads', contexts: ['page', 'frame', 'link', 'selection', 'editable'], documentUrlPatterns: http, visible: false });
  // Tabs that were already open don't get the page script by themselves.
  for (const tab of await chrome.tabs.query({ url: http })) {
    if (tab.discarded || tab.status === 'unloaded') continue;
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/content/content.js'] }).catch(() => {});
  }
});

let lastTab = null; // where the mouse was last: Zen doesn't always say which tab was clicked
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'menu') return;
  if (sender.tab) lastTab = sender.tab;
  const under = msg.state === 'image' || msg.state === 'video';
  chrome.contextMenus.update('overlay', under ? { visible: true, title: `Save ${msg.state} to Downloads` } : { visible: false }).catch(() => {});
  chrome.contextMenus.update('image', { title: `Save ${msg.state === 'shielded-video' ? 'video' : 'image'} to Downloads` }).catch(() => {});
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.contextMenus.onClicked.addListener(onMenu);
async function onMenu(info, tab) {
  if (!(tab?.id >= 0)) tab = lastTab;
  const at = { tabId: tab?.id ?? -1, frameId: info.frameId ?? 0 };
  let what = null;
  try { what = await chrome.tabs.sendMessage(at.tabId, { type: 'describe', kind: info.menuItemId, srcUrl: info.srcUrl || null }, { frameId: at.frameId }); } catch { /* no page script there */ }
  if (!what?.urls?.length) {
    what = { kind: info.menuItemId === 'video' ? 'video' : what?.kind || 'image', urls: info.srcUrl ? [info.srcUrl] : [], title: tab?.title || '', page: info.frameUrl || info.pageUrl || '' };
  }
  return save({ ...what, ...at, incognito: !!tab?.incognito });
}

// The round button on the picture: the page has already worked out what to save. The button shows
// its own progress, so only problems get a message.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== 'save' || !sender.tab || !msg.what?.kind) return;
  const what = { ...msg.what, urls: (msg.what.urls || []).filter((u) => typeof u === 'string') };
  save({ ...what, tabId: sender.tab.id, frameId: sender.frameId ?? 0, incognito: !!sender.tab.incognito }, true).then((ok) => reply({ ok }));
  return true;
});

async function save(job, quiet = false) {
  // Quick saves stay silent (the browser shows its own download); slow ones say they're working.
  let busy = false;
  const slow = quiet ? null : setTimeout(() => { busy = true; toast(job, 'busy', `Saving ${job.kind}…`); }, 1200);
  try {
    if (!job.urls.length) throw new Error(`Couldn't find the address of this ${job.kind}.`);
    await (job.kind === 'video' ? saveVideo(job) : saveImage(job));
    clearTimeout(slow);
    if (busy) toast(job, 'done', job.kind === 'video' ? 'Download started' : 'Saved to Downloads');
    return true;
  } catch (e) {
    clearTimeout(slow);
    fail(job, e);
    return false;
  }
}

// ------------------------------------------------------------------ messages

async function toast({ tabId, frameId }, state, title, text) {
  if (!(tabId >= 0)) return false;
  const msg = { type: 'toast', state, title, text };
  // In the page itself rather than inside a small embedded frame
  return chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).then(() => true, () => chrome.tabs.sendMessage(tabId, msg, { frameId }).then(() => true, () => false));
}

async function fail(job, e) {
  if (await toast(job, 'error', `Couldn't save this ${job.kind}`, String(e?.message || e))) return;
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  chrome.action.setBadgeText({ text: '!' });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 8000);
}

// ------------------------------------------------------------------ names

const lastPart = (path) => {
  const s = path.split('/').filter(Boolean).pop() || '';
  try { return decodeURIComponent(s); } catch { return s; }
};
function nameFromUrl(url) {
  if (!/^https?:/i.test(url)) return '';
  const u = new URL(url), last = lastPart(u.pathname);
  if (KNOWN_EXT.test(last)) return last;
  // Resizers carry the real address inside theirs: /_next/image?url=/photos/cat.png
  for (const v of u.searchParams.values()) {
    const inner = lastPart(v.split(/[?#]/)[0]);
    if (KNOWN_EXT.test(inner)) return inner;
  }
  return last;
}

const KNOWN_EXT = /\.(jpe?g|jfif|png|gif|webp|avif|svg|bmp|ico|tiff?|heic|jxl|mp4|webm|m4v|mov|ogv|mkv|avi|ts)$/i;
const stripExt = (n) => { let s = n; while (KNOWN_EXT.test(s)) s = s.replace(KNOWN_EXT, ''); return s; };

async function baseName(job, url, given) {
  const own = Snag.sanitize(stripExt(given || ''), 180) || Snag.sanitize(stripExt(nameFromUrl(url)), 180);
  const page = Snag.sanitize(job.title, 80) || Snag.sanitize(job.alt, 80);
  return ((await Snag.getSettings()).originalNames ? own || page : page || own) || job.kind;
}

async function download(job, url, name) {
  const { folder } = await Snag.getSettings();
  const dir = Snag.cleanFolder(folder);
  const opts = { url, filename: (dir ? dir + '/' : '') + name, conflictAction: 'uniquify', saveAs: false };
  if (!FIREFOX) return chrome.downloads.download(opts);
  // Firefox can send the Referer itself, and keeps private windows' downloads private if told to.
  if (job.incognito) opts.incognito = true;
  const referer = /^https?:/i.test(url) && refererFor(job, url);
  if (referer) opts.headers = [{ name: 'Referer', value: referer }];
  try { return await chrome.downloads.download(opts); } catch (e) {
    if (!/filename/i.test(e?.message || '')) throw e;
    // A character Firefox refuses: keep the plain ones
    return chrome.downloads.download({ ...opts, filename: (dir ? dir + '/' : '') + (name.replace(/[^\w.\- ]+/g, '_').replace(/ {2,}/g, ' ')) });
  }
}

// ------------------------------------------------------------------ hidden page

let creating = null;
async function offscreen(msg) {
  if (FIREFOX) return WORK[msg.type](msg);
  if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) {
    creating ??= chrome.offscreen.createDocument({
      url: 'src/offscreen/offscreen.html', reasons: ['BLOBS'],
      justification: 'Fetch pictures, convert WebP to JPG/PNG/GIF and hand the result to the downloads API',
    }).finally(() => { creating = null; });
    await creating;
  }
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  if (!r?.ok) throw new Error(r?.error || 'The extension did not answer');
  return r;
}

// Many sites refuse files to anyone not coming from their own pages. Send the same Referer the
// page would have sent, for this site and only for the extension's own requests.
function refererFor(job, url) {
  if (!/^https?:/i.test(url) || !/^https?:/i.test(job.page || '') || job.referrerPolicy === 'no-referrer') return null;
  const from = new URL(job.page);
  from.hash = ''; from.username = ''; from.password = '';
  return from.origin === new URL(url).origin ? from.href : from.origin + '/';
}

const SELF = new URL(chrome.runtime.getURL('')).hostname;
let ruleId = Math.floor(Math.random() * 1e6) + 1;
async function asPage(job, url, fn) {
  const referer = refererFor(job, url);
  if (!referer) return fn();
  const id = ruleId++;
  await chrome.declarativeNetRequest.updateSessionRules({
    addRules: [{
      id, priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }, { header: 'origin', operation: 'remove' }] },
      condition: { initiatorDomains: [SELF], requestDomains: [new URL(url).hostname], resourceTypes: ['xmlhttprequest'] },
    }],
  }).catch(() => {});
  try { return await fn(); } finally { chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] }).catch(() => {}); }
}

// ------------------------------------------------------------------ images

// The page lists the full-size guesses first and the picture as shown last: the first one that
// really is a picture wins. If none is, the reason given is the shown picture's own.
async function saveImage(job) {
  let problem = null;
  for (const url of job.urls) {
    try { return await saveImageFrom(job, url); } catch (e) { problem = e; }
  }
  throw problem;
}

async function saveImageFrom(job, url) {
  const original = (await Snag.getSettings()).convertWebp;
  const viaPage = async () => {
    const r = await chrome.tabs.sendMessage(job.tabId, { type: 'readImage', url }, { frameId: job.frameId });
    if (!r?.ok) throw new Error(r?.error || 'The page did not answer');
    return offscreen({ type: 'image', url: r.data, original });
  };
  let got;
  if (url.startsWith('blob:')) got = await viaPage();
  else {
    try { got = await asPage(job, url, () => offscreen({ type: 'image', url, original })); } catch (e) {
      // Refused the extension: the page itself may still be allowed to read it.
      got = await viaPage().catch(() => { throw e; });
    }
  }
  const id = await download(job, got.url, `${await baseName(job, url, got.name)}.${got.ext}`);
  await remember(id, { blob: got.url });
}

// ------------------------------------------------------------------ videos

async function saveVideo(job) {
  let problem = null;
  for (const url of job.urls) {
    try {
      if (url.startsWith('blob:')) {
        const r = await chrome.tabs.sendMessage(job.tabId, { type: 'savePageBlob', url, base: await baseName(job, url) }, { frameId: job.frameId });
        if (r?.blob) { // Firefox: the page script hands over the file itself
          const own = URL.createObjectURL(r.blob);
          await remember(await download(job, own, `${await baseName(job, url)}.${VIDEO_MIME[r.blob.type.split(';')[0]] || 'mp4'}`), { blob: own });
          return;
        }
        if (r?.ok) return;
        throw new Error(r?.stream ? STREAM_MSG : r?.error || 'The page did not answer');
      }
      if (/\.(m3u8|mpd)(?:[?#]|$)/i.test(url)) throw new Error(STREAM_MSG);
      if (url.startsWith('data:')) {
        const name = `${await baseName(job, url)}.${VIDEO_MIME[/^data:([^;,]+)/.exec(url)?.[1]] || 'mp4'}`;
        const got = await offscreen({ type: 'file', url, mime: mimeOf(name) });
        await remember(await download(job, got.url, name), { blob: got.url });
        return;
      }
      const p = await asPage(job, url, () => offscreen({ type: 'probe', url }));
      if (p.status >= 400 && p.status !== 416) throw new Error(`The site answered HTTP ${p.status}`);
      if (STREAM_MIME.test(p.type)) throw new Error(STREAM_MSG);
      if (/^(text\/html|image\/)/.test(p.type)) throw new Error('This address is not a video file');
      const ext = VIDEO_MIME[p.type] || VIDEO_EXT.exec(p.name)?.[1] || VIDEO_EXT.exec(nameFromUrl(url))?.[1] || 'mp4';
      const name = `${await baseName(job, url, p.name)}.${ext.toLowerCase()}`;
      // Let the browser download it, so big files can be paused and resumed. If the site refuses
      // that (see onChanged), fetch it the way the page would.
      const id = await download(job, url, name);
      await remember(id, { job: { ...job, urls: [url] }, name });
      return;
    } catch (e) { problem ??= e; }
  }
  throw problem;
}

// ------------------------------------------------------------------ after a download starts
// Kept in session storage: the service worker may be stopped while a long download runs.

async function remember(id, data) {
  await chrome.storage.session.set({ ['d:' + id]: data });
  const [item] = await chrome.downloads.search({ id }); // it may have ended before it was noted down
  if (item && item.state !== 'in_progress') settle(id, item.state, item.error);
}

const settling = new Set();
async function settle(id, state, error) {
  const key = 'd:' + id;
  if (settling.has(id)) return;
  settling.add(id);
  try {
    const d = (await chrome.storage.session.get(key))[key];
    if (!d) return;
    const [item] = await chrome.downloads.search({ id });
    if (state === 'interrupted' && item?.canResume && /^(NETWORK_|USER_SHUTDOWN|CRASH)/.test(error || '')) return; // can be resumed from the browser's list
    await chrome.storage.session.remove(key);
    if (d.blob && FIREFOX) URL.revokeObjectURL(d.blob);
    else if (d.blob) chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url: d.blob }).catch(() => {});
    const gotPage = state === 'complete' && d.job && item?.mime === 'text/html';
    if (state === 'complete' && !gotPage) return;
    if (error === 'USER_CANCELED' || !d.job) return;
    if (!gotPage && !/^(SERVER_|NETWORK_FAILED)/.test(error || '')) return; // disk full and the like: the browser says so
    if (gotPage) await chrome.downloads.removeFile(id).catch(() => {});
    await chrome.downloads.erase({ id });
    const url = d.job.urls[0];
    toast(d.job, 'busy', 'Saving video…', 'The site refused the browser, trying another way.');
    try {
      const got = await asPage(d.job, url, () => offscreen({ type: 'file', url, mime: mimeOf(d.name) }));
      await remember(await download(d.job, got.url, d.name), { blob: got.url });
      toast(d.job, 'done', 'Saved to Downloads');
    } catch (e) { fail(d.job, e); }
  } finally { settling.delete(id); }
}
chrome.downloads.onChanged.addListener((c) => {
  if (c.state && c.state.current !== 'in_progress') settle(c.id, c.state.current, c.error?.current);
});
