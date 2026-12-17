'use strict';
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- settings

async function init() {
  const settings = await Snag.getSettings();
  let flagT, saveT;
  const save = async (patch) => {
    Object.assign(settings, patch);
    let ok = true;
    try { await chrome.storage.sync.set({ settings }); } catch { ok = false; }
    $('savedFlag').textContent = ok ? 'Saved' : 'Could not save';
    $('savedFlag').classList.add('on');
    clearTimeout(flagT);
    flagT = setTimeout(() => $('savedFlag').classList.remove('on'), 1400);
  };
  const preview = () => {
    const dir = Snag.cleanFolder($('folder').value);
    $('preview').textContent = `Downloads/${dir ? dir + '/' : ''}${$('originalNames').checked ? 'IMG_2041' : 'Sunset at the beach - Photo blog'}.jpg`;
  };
  $('convertWebp').checked = settings.convertWebp;
  $('fullSize').checked = settings.fullSize;
  $('hoverButton').checked = settings.hoverButton;
  $('originalNames').checked = settings.originalNames;
  $('unblock').checked = settings.unblock;
  $('folder').value = settings.folder;
  preview();
  $('convertWebp').addEventListener('change', () => save({ convertWebp: $('convertWebp').checked }));
  $('hoverButton').addEventListener('change', () => save({ hoverButton: $('hoverButton').checked }));
  $('fullSize').addEventListener('change', () => save({ fullSize: $('fullSize').checked }));
  $('unblock').addEventListener('change', () => save({ unblock: $('unblock').checked }));
  $('originalNames').addEventListener('change', () => { preview(); save({ originalNames: $('originalNames').checked }); });
  $('folder').addEventListener('input', () => {
    preview();
    clearTimeout(saveT);
    saveT = setTimeout(() => save({ folder: Snag.cleanFolder($('folder').value) }), 400);
  });
}

// Firefox lets people install without giving access to websites, and both browsers let them take it away.
const ALL = { origins: ['<all_urls>'] };
const checkAccess = async () => { $('access').hidden = await chrome.permissions.contains(ALL); };
$('allow').addEventListener('click', () => chrome.permissions.request(ALL).then(checkAccess, checkAccess));
checkAccess();

// ---------------------------------------------------------------- pages (sidebar)

function showPage(name) {
  if (!['settings', 'changelog'].includes(name)) name = 'settings';
  for (const p of document.querySelectorAll('.page')) p.hidden = p.dataset.page !== name;
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.page === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));

// ---------------------------------------------------------------- changelog

// Parses the Keep-a-Changelog style CHANGELOG.md shipped with the extension.
function parseChangelog(md) {
  const releases = [];
  let rel = null, grp = null;
  for (const line of md.split(/\r?\n/)) {
    let m;
    if ((m = /^##\s+\[?([^\]\s]+)\]?(?:\s*-\s*(\S+))?/.exec(line))) {
      rel = { version: m[1], date: m[2] || '', groups: [] };
      releases.push(rel);
      grp = null;
    } else if (rel && (m = /^###\s+(.+)/.exec(line))) {
      grp = { type: m[1].trim(), items: [] };
      rel.groups.push(grp);
    } else if (grp && (m = /^\s*[-*]\s+(.+)/.exec(line))) {
      grp.items.push(m[1]);
    } else if (grp && grp.items.length && /^\s{2,}\S/.test(line)) {
      grp.items[grp.items.length - 1] += ' ' + line.trim();
    }
  }
  return releases;
}

// Minimal inline markdown: `code`, **bold** and *italic*, everything else as text.
function inlineMd(text, parent) {
  for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/)) {
    if (!part) continue;
    if (part.startsWith('`')) { const c = document.createElement('code'); c.textContent = part.slice(1, -1); parent.appendChild(c); }
    else if (part.startsWith('**')) { const b = document.createElement('b'); b.textContent = part.slice(2, -2); parent.appendChild(b); }
    else if (/^\*[^*]+\*$/.test(part)) { const i = document.createElement('em'); i.textContent = part.slice(1, -1); parent.appendChild(i); }
    else parent.appendChild(document.createTextNode(part));
  }
}

const GROUP_ORDER = ['added', 'changed', 'removed', 'fixed'];

async function initChangelog() {
  const current = chrome.runtime.getManifest().version;
  $('ver').textContent = 'v' + current;
  const box = $('clog');
  let releases;
  try {
    releases = parseChangelog(await (await fetch(chrome.runtime.getURL('CHANGELOG.md'))).text());
  } catch {
    box.innerHTML = '<p class="muted">Changelog unavailable.</p>';
    return;
  }
  box.textContent = '';
  // Each version folds; the installed one (or the newest) starts open.
  const openVer = releases.some((r) => r.version === current) ? current : releases[0]?.version;
  for (const r of releases) {
    const sec = document.createElement('details');
    sec.className = 'rel' + (r.version === current ? ' current' : '');
    sec.open = r.version === openVer;
    const h = document.createElement('summary');
    h.className = 'rel-h';
    const b = document.createElement('b');
    b.textContent = 'v' + r.version;
    h.appendChild(b);
    if (r.version === current) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'Installed'; h.appendChild(t); }
    if (r.date) {
      const t = document.createElement('time');
      t.dateTime = r.date;
      const d = new Date(r.date + 'T00:00:00');
      t.textContent = isNaN(d) ? r.date : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      h.appendChild(t);
    }
    sec.appendChild(h);
    const groups = [...r.groups].sort((a, c) => {
      const ia = GROUP_ORDER.indexOf(a.type.toLowerCase()), ic = GROUP_ORDER.indexOf(c.type.toLowerCase());
      return (ia < 0 ? 99 : ia) - (ic < 0 ? 99 : ic);
    });
    for (const g of groups) {
      if (!g.items.length) continue;
      const row = document.createElement('div');
      row.className = 'grp ' + g.type.toLowerCase();
      const badge = document.createElement('span');
      badge.className = 'badge ' + g.type.toLowerCase();
      badge.textContent = g.type;
      const ul = document.createElement('ul');
      for (const it of g.items) { const li = document.createElement('li'); inlineMd(it, li); ul.appendChild(li); }
      row.append(badge, ul);
      sec.appendChild(row);
    }
    box.appendChild(sec);
  }
}

showPage(location.hash.slice(1));
init();
initChangelog();
