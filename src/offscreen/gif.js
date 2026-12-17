/* A small GIF writer for animated WebP/AVIF. Each frame gets its own 255 colours (median cut);
   in pictures without transparency, pixels that didn't change since the last frame are left out,
   which keeps files much smaller. */
(function () {
  'use strict';

  class Bytes {
    constructor() { this.parts = []; this.buf = new Uint8Array(65536); this.n = 0; }
    byte(b) { if (this.n === this.buf.length) { this.parts.push(this.buf); this.buf = new Uint8Array(65536); this.n = 0; } this.buf[this.n++] = b; }
    u16(v) { this.byte(v & 255); this.byte((v >> 8) & 255); }
    text(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
    done() { return [...this.parts, this.buf.slice(0, this.n)]; }
  }

  const COLORS = 255; // one index is kept for "transparent"
  const CLEAR = 255;

  // Colours are counted at 5-6-5 bits; boxes of similar colours are split until there are enough.
  function quantize(px, skip) {
    const count = new Uint32Array(65536), sr = new Float64Array(65536), sg = new Float64Array(65536), sb = new Float64Array(65536);
    for (let i = 0, p = 0; p < px.length; i++, p += 4) {
      if (skip[i]) continue;
      const k = ((px[p] >> 3) << 11) | ((px[p + 1] >> 2) << 5) | (px[p + 2] >> 3);
      count[k]++; sr[k] += px[p]; sg[k] += px[p + 1]; sb[k] += px[p + 2];
    }
    const keys = [];
    for (let k = 0; k < 65536; k++) if (count[k]) keys.push(k);
    const chan = [(k) => (k >> 11) << 3, (k) => ((k >> 5) & 63) << 2, (k) => (k & 31) << 3];
    const makeBox = (list) => {
      let n = 0, best = 0, axis = 0;
      for (const k of list) n += count[k];
      for (let c = 0; c < 3; c++) {
        let lo = 255, hi = 0;
        for (const k of list) { const v = chan[c](k); if (v < lo) lo = v; if (v > hi) hi = v; }
        if (hi - lo > best) { best = hi - lo; axis = c; }
      }
      return { list, n, axis, score: list.length > 1 ? best * Math.sqrt(n) : 0 };
    };
    const boxes = keys.length ? [makeBox(keys)] : [];
    while (boxes.length < COLORS) {
      let bi = -1, bs = 0;
      boxes.forEach((b, i) => { if (b.score > bs) { bs = b.score; bi = i; } });
      if (bi < 0) break;
      const b = boxes[bi], f = chan[b.axis];
      b.list.sort((x, y) => f(x) - f(y));
      let acc = 0, cut = 1;
      for (let i = 0; i < b.list.length - 1; i++) { acc += count[b.list[i]]; cut = i + 1; if (acc >= b.n / 2) break; }
      boxes.splice(bi, 1, makeBox(b.list.slice(0, cut)), makeBox(b.list.slice(cut)));
    }
    const palette = new Uint8Array(768), map = new Uint8Array(65536);
    boxes.forEach((b, i) => {
      let r = 0, g = 0, bl = 0;
      for (const k of b.list) { r += sr[k]; g += sg[k]; bl += sb[k]; map[k] = i; }
      palette[i * 3] = Math.round(r / b.n); palette[i * 3 + 1] = Math.round(g / b.n); palette[i * 3 + 2] = Math.round(bl / b.n);
    });
    const idx = new Uint8Array(skip.length);
    for (let i = 0, p = 0; p < px.length; i++, p += 4) {
      idx[i] = skip[i] ? CLEAR : map[((px[p] >> 3) << 11) | ((px[p + 1] >> 2) << 5) | (px[p + 2] >> 3)];
    }
    return { palette, idx };
  }

  function lzw(idx, out) {
    const MINBITS = 8, CC = 256, EOI = 257, HSIZE = 16411;
    const hk = new Int32Array(HSIZE), hv = new Uint16Array(HSIZE);
    const block = new Uint8Array(255);
    let bn = 0, acc = 0, bits = 0, size = MINBITS + 1, next = EOI + 1;
    const flush = () => { if (!bn) return; out.byte(bn); for (let i = 0; i < bn; i++) out.byte(block[i]); bn = 0; };
    const put = (c) => {
      acc |= c << bits; bits += size;
      while (bits >= 8) { block[bn++] = acc & 255; if (bn === 255) flush(); acc >>>= 8; bits -= 8; }
    };
    out.byte(MINBITS);
    hk.fill(-1);
    put(CC);
    let cur = idx[0];
    for (let i = 1; i < idx.length; i++) {
      const c = idx[i], key = (cur << 8) | c;
      let h = (key * 2654435761 >>> 0) % HSIZE;
      while (hk[h] !== -1 && hk[h] !== key) h = h + 1 === HSIZE ? 0 : h + 1;
      if (hk[h] === key) { cur = hv[h]; continue; }
      put(cur);
      if (next < 4096) {
        if (next === 1 << size) size++;
        hk[h] = key; hv[h] = next++;
      } else {
        put(CC); hk.fill(-1); next = EOI + 1; size = MINBITS + 1;
      }
      cur = c;
    }
    put(cur);
    if (next === 1 << size && size < 12) size++; // the reader has added one more code by now
    put(EOI);
    if (bits > 0) { block[bn++] = acc & 255; if (bn === 255) flush(); }
    flush();
    out.byte(0);
  }

  class GifWriter {
    /** loops: 0 = forever, n = repeat n more times, null = play once */
    constructor(w, h, { alpha, loops }) {
      this.w = w; this.h = h; this.alpha = alpha; this.prev = null; this.out = new Bytes(); this.owed = 0;
      const o = this.out;
      o.text('GIF89a'); o.u16(w); o.u16(h); o.byte(0x70); o.byte(0); o.byte(0);
      if (loops != null) { o.byte(0x21); o.byte(0xff); o.byte(11); o.text('NETSCAPE2.0'); o.byte(3); o.byte(1); o.u16(Math.min(loops, 65535)); o.byte(0); }
    }
    /** px: RGBA of the whole picture; ms: how long it shows */
    add(px, ms) {
      const n = this.w * this.h, skip = new Uint8Array(n);
      if (this.alpha) for (let i = 0; i < n; i++) skip[i] = px[i * 4 + 3] < 128 ? 1 : 0;
      else if (this.prev) {
        const a = new Uint32Array(px.buffer, px.byteOffset, n), b = this.prev;
        for (let i = 0; i < n; i++) skip[i] = a[i] === b[i] ? 1 : 0;
      }
      if (!this.alpha) this.prev = new Uint32Array(px.buffer.slice(px.byteOffset, px.byteOffset + n * 4));
      const { palette, idx } = quantize(px, skip);
      // GIF counts in 1/100 s; carry the rounding over so long animations stay in time.
      const want = ms / 10 + this.owed, cs = Math.max(2, Math.round(want));
      this.owed = Math.max(-5, Math.min(5, want - cs));
      const o = this.out;
      o.byte(0x21); o.byte(0xf9); o.byte(4); o.byte(((this.alpha ? 2 : 1) << 2) | 1); o.u16(cs); o.byte(CLEAR); o.byte(0);
      o.byte(0x2c); o.u16(0); o.u16(0); o.u16(this.w); o.u16(this.h); o.byte(0x87);
      for (const b of palette) o.byte(b);
      lzw(idx, o);
    }
    finish() { this.out.byte(0x3b); return new Blob(this.out.done(), { type: 'image/gif' }); }
  }

  globalThis.GifWriter = GifWriter;
})();
