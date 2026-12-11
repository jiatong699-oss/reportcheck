// Compound File Binary (the container of .doc, .xls, .wps, .et and other pre-2007 Office files): reads one stream by
// name. No dependencies. Plain module: site/scripts/import-test.mjs imports it directly.

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffe;
const FREE = 0xffffffff;

export const isCfb = (b: Uint8Array) => b.length >= 512 && SIGNATURE.every((x, i) => b[i] === x);

export type Cfb = { names: string[]; stream: (name: string) => Uint8Array | null };

/** Opens the container; throws 'cfb_unreadable' when the structure does not hold together. */
export function openCfb(buf: Uint8Array): Cfb {
  if (!isCfb(buf)) throw new Error('cfb_unreadable');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u32 = (o: number) => view.getUint32(o, true);
  const u16 = (o: number) => view.getUint16(o, true);
  const sectorSize = 1 << u16(0x1e);
  const miniSize = 1 << u16(0x20);
  const cutoff = u32(0x38);
  if (sectorSize !== 512 && sectorSize !== 4096) throw new Error('cfb_unreadable');
  const at = (sector: number) => (sector + 1) * sectorSize;
  const per = sectorSize / 4;
  const fail = () => {
    throw new Error('cfb_unreadable');
  };

  // FAT sectors: 109 in the header, the rest in the DIFAT chain.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s !== FREE && s !== END) fatSectors.push(s);
  }
  let difat = u32(0x44);
  for (let guard = 0; difat !== END && difat !== FREE && guard < 10000; guard++) {
    if (at(difat) + sectorSize > buf.length) fail();
    for (let i = 0; i < per - 1; i++) {
      const s = u32(at(difat) + i * 4);
      if (s !== FREE && s !== END) fatSectors.push(s);
    }
    difat = u32(at(difat) + sectorSize - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    if (at(s) + sectorSize > buf.length) fail();
    for (let i = 0; i < per; i++) fat.push(u32(at(s) + i * 4));
  }

  const chain = (start: number, next: number[], limit: number) => {
    const out: number[] = [];
    for (let s = start; s !== END && s !== FREE; s = next[s]) {
      if (s >= next.length || out.length > limit) fail();
      out.push(s);
    }
    return out;
  };
  const readChain = (start: number, size: number) => {
    const out = new Uint8Array(size);
    let off = 0;
    for (const s of chain(start, fat, buf.length / sectorSize + 1)) {
      const n = Math.min(sectorSize, size - off);
      if (n <= 0) break;
      if (at(s) + n > buf.length) fail();
      out.set(buf.subarray(at(s), at(s) + n), off);
      off += n;
    }
    return off >= size ? out : fail();
  };

  // Directory: 128-byte entries; the root entry holds the mini stream.
  const dirSectors = chain(u32(0x30), fat, buf.length / sectorSize + 1);
  const dir = new Uint8Array(dirSectors.length * sectorSize);
  dirSectors.forEach((s, i) => dir.set(buf.subarray(at(s), at(s) + sectorSize), i * sectorSize));
  const dv = new DataView(dir.buffer);
  type Entry = { name: string; type: number; start: number; size: number };
  const entries: Entry[] = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const len = dv.getUint16(o + 64, true);
    const type = dir[o + 66];
    if (!type || len < 2 || len > 64) continue;
    const name = new TextDecoder('utf-16le').decode(dir.subarray(o, o + len - 2));
    entries.push({ name, type, start: dv.getUint32(o + 116, true), size: dv.getUint32(o + 120, true) });
  }
  const root = entries.find((e) => e.type === 5);
  let mini: Uint8Array | null = null;
  let miniFat: number[] | null = null;
  const loadMini = () => {
    if (mini) return;
    if (!root) fail();
    mini = readChain(root!.start, root!.size);
    const mf = u32(0x3c);
    const count = u32(0x40);
    const raw = mf === END || mf === FREE ? new Uint8Array(0) : readChain(mf, count * sectorSize);
    const mv = new DataView(raw.buffer);
    miniFat = Array.from({ length: raw.length / 4 }, (_, i) => mv.getUint32(i * 4, true));
  };
  const stream = (name: string) => {
    const e = entries.find((x) => x.type === 2 && x.name.toLowerCase() === name.toLowerCase());
    if (!e) return null;
    if (e.size >= cutoff) return readChain(e.start, e.size);
    loadMini();
    const out = new Uint8Array(e.size);
    let off = 0;
    for (const s of chain(e.start, miniFat!, mini!.length / miniSize + 1)) {
      const n = Math.min(miniSize, e.size - off);
      if (n <= 0) break;
      out.set(mini!.subarray(s * miniSize, s * miniSize + n), off);
      off += n;
    }
    return off >= e.size ? out : fail();
  };
  return { names: entries.filter((e) => e.type === 2).map((e) => e.name), stream };
}
