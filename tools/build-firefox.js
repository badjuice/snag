// Packs the extension for Firefox: dist/snag-firefox-<version>.xpi. Usage: node tools/build-firefox.js
// Same files as Chromium; only the manifest loses the parts Firefox doesn't know.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
delete manifest.minimum_chrome_version;
delete manifest.background.service_worker;
manifest.permissions = manifest.permissions.filter((p) => p !== 'offscreen');

const files = [['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2))]];
for (const f of ['CHANGELOG.md', 'LICENSE']) files.push([f, fs.readFileSync(path.join(root, f))]);
for (const dir of ['icons', 'src']) {
  for (const f of fs.readdirSync(path.join(root, dir), { recursive: true })) {
    const full = path.join(root, dir, f);
    if (fs.statSync(full).isFile()) files.push([`${dir}/${f.replace(/\\/g, '/')}`, fs.readFileSync(full)]);
  }
}

const parts = [], index = [];
let at = 0;
for (const [name, data] of files) {
  const n = Buffer.from(name), z = zlib.deflateRawSync(data, { level: 9 });
  const h = Buffer.alloc(26); // the part local and central headers share
  h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(8, 4); h.writeUInt16LE(0x21, 8);
  h.writeUInt32LE(zlib.crc32(data), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(at, 10);
  index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, n);
  parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, z);
  at += 30 + n.length + z.length;
}
const central = Buffer.concat(index), end = Buffer.alloc(22);
end.write('PK\x05\x06', 'latin1');
end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(central.length, 12); end.writeUInt32LE(at, 16);

const out = path.join(root, 'dist', `snag-firefox-${manifest.version}.xpi`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([...parts, central, end]));
console.log(out);
