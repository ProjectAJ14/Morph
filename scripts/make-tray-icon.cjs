// Writes resources/trayTemplate.png (16x16) and trayTemplate@2x.png (32x32):
// a black "M" on a transparent ground, the shape macOS template images want.
// Plain zlib + a CRC table, so there is no image dependency. Run: node scripts/make-tray-icon.cjs
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

// The M as a polyline on a 16 grid, stroked 1.9 wide.
const PTS = [[3, 12.5], [3, 3.5], [8, 9.5], [13, 3.5], [13, 12.5]];
const W = 1.9;
const dist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

function png(size) {
  const k = size / 16, SS = 4;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = (x + (sx + 0.5) / SS) / k, py = (y + (sy + 0.5) / SS) / k;
        if (PTS.slice(1).some((p, i) => dist(px, py, PTS[i], p) <= W / 2)) hit++;
      }
      raw[y * (size * 4 + 1) + 1 + x * 4 + 3] = Math.round((hit / (SS * SS)) * 255); // black, alpha only
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const out = path.join(__dirname, "..", "resources");
fs.writeFileSync(path.join(out, "trayTemplate.png"), png(16));
fs.writeFileSync(path.join(out, "trayTemplate@2x.png"), png(32));
console.log("wrote resources/trayTemplate.png and trayTemplate@2x.png");
