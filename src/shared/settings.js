/* Settings and file-name helpers, shared by the service worker and the settings page. */
(function () {
  'use strict';
  const DEFAULTS = {
    convertWebp: true, // save WebP/AVIF pictures in their original format (JPG, PNG or GIF)
    fullSize: true, // save the full-size picture when the page shows a smaller copy
    originalNames: true, // name files as the site does; off = after the page's title
    hoverButton: true, // a round save button on pictures and videos under the mouse
    unblock: true, // right-click works on pictures and videos even where the site blocks it
    folder: '', // folder inside Downloads; empty = Downloads itself
  };

  async function getSettings() {
    const { settings } = await chrome.storage.sync.get('settings');
    return { ...DEFAULTS, ...(settings || {}) };
  }

  // Characters Windows refuses in names, control characters, and dots/spaces at either end.
  function sanitize(name, max = 120) {
    let s = String(name || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/[<>:"/\\|?*~]/g, '_').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
    s = Array.from(s).slice(0, max).join('').replace(/[. ]+$/, '');
    return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? '_' + s : s;
  }

  const cleanFolder = (f) => String(f || '').split(/[\\/]+/).map((p) => sanitize(p, 60)).filter(Boolean).join('/');

  globalThis.Snag = { DEFAULTS, getSettings, sanitize, cleanFolder };
})();
