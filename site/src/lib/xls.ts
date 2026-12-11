// Worksheets of an Excel 97–2003 workbook (.xls, and WPS .et saved in the same BIFF8 format), read like an .xlsx:
// shared strings, numbers (including RK and MULRK), saved formula results, booleans, percent and date formats.
// Plain module: site/scripts/import-test.mjs imports it directly.
import { openCfb } from './cfb.ts';
import { BUILTIN, formatNumber, kindOfCode, tidy, type Kind, type Sheet } from './xlsx.ts';

const MAX_CELLS = 300_000;
type Rec = { type: number; data: Uint8Array; offset: number };

function records(s: Uint8Array): Rec[] {
  const out: Rec[] = [];
  const v = new DataView(s.buffer, s.byteOffset, s.byteLength);
  for (let p = 0; p + 4 <= s.length; ) {
    const type = v.getUint16(p, true);
    const len = v.getUint16(p + 2, true);
    out.push({ type, data: s.subarray(p + 4, p + 4 + len), offset: p });
    p += 4 + len;
  }
  return out;
}

/** Reads strings that may run on across CONTINUE records, where each new record repeats the 8/16-bit flag. */
class Reader {
  seg = 0;
  pos = 0;
  segs: Uint8Array[];
  constructor(segs: Uint8Array[]) {
    this.segs = segs;
  }
  byte() {
    this.wrap();
    return this.segs[this.seg][this.pos++];
  }
  u16() {
    return this.byte() | (this.byte() << 8);
  }
  u32() {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number) {
    while (n > 0) {
      this.wrap();
      const k = Math.min(n, this.segs[this.seg].length - this.pos);
      this.pos += k;
      n -= k;
    }
  }
  wrap() {
    while (this.seg < this.segs.length && this.pos >= this.segs[this.seg].length) {
      this.seg++;
      this.pos = 0;
    }
    if (this.seg >= this.segs.length) throw new Error('xls_unreadable');
  }
  /** XLUnicodeRichExtendedString (SST) or XLUnicodeString when `rich` is false. */
  string(cch: number, rich = true): string {
    let flags = this.byte();
    const runs = rich && flags & 0x08 ? this.u16() : 0;
    const ext = rich && flags & 0x04 ? this.u32() : 0;
    let out = '';
    while (out.length < cch) {
      if (this.pos >= this.segs[this.seg].length) {
        this.seg++;
        this.pos = 0;
        if (this.seg >= this.segs.length) throw new Error('xls_unreadable');
        flags = this.byte();
      }
      const wide = flags & 0x01;
      const left = this.segs[this.seg].length - this.pos;
      const take = Math.min(cch - out.length, wide ? Math.floor(left / 2) : left);
      const seg = this.segs[this.seg];
      for (let k = 0; k < take; k++) {
        out += String.fromCharCode(wide ? seg[this.pos] | (seg[this.pos + 1] << 8) : seg[this.pos]);
        this.pos += wide ? 2 : 1;
      }
      if (take === 0) {
        this.pos = seg.length;
      }
    }
    this.skip(runs * 4 + ext);
    return out;
  }
}

function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(0, v & 0xfffffffc, false);
    b.setUint32(4, 0, false);
    n = b.getFloat64(0, false);
  }
  return v & 1 ? n / 100 : n;
}

export function xlsSheets(buf: Uint8Array): Sheet[] {
  let cfb;
  try {
    cfb = openCfb(buf);
  } catch {
    throw new Error('xlsx_unreadable');
  }
  const stream = cfb.stream('Workbook');
  if (!stream) throw new Error(cfb.stream('Book') ? 'xls_old' : 'xlsx_unreadable');
  const recs = records(stream);
  const formats = new Map<number, string>();
  const xfFormat: number[] = [];
  const sheets: { name: string; offset: number }[] = [];
  let sst: string[] = [];
  let date1904 = false;
  let i = 0;
  for (; i < recs.length; i++) {
    const r = recs[i];
    const d = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (r.type === 0x2f) throw new Error('xls_protected');
    if (r.type === 0x22) date1904 = d.getUint16(0, true) === 1;
    else if (r.type === 0x41e) {
      const rd = new Reader([r.data]);
      const id = rd.u16();
      formats.set(id, rd.string(rd.u16(), false));
    } else if (r.type === 0xe0) xfFormat.push(d.getUint16(2, true));
    else if (r.type === 0x85) {
      if (r.data[5] !== 0) continue; // chart, macro or dialog sheet
      const rd = new Reader([r.data.subarray(6)]);
      sheets.push({ name: rd.string(rd.byte(), false), offset: d.getUint32(0, true) });
    } else if (r.type === 0xfc) {
      const segs = [r.data.subarray(8)];
      while (recs[i + 1]?.type === 0x3c) segs.push(recs[++i].data);
      const rd = new Reader(segs);
      const unique = d.getUint32(4, true);
      sst = [];
      for (let k = 0; k < unique; k++) sst.push(rd.string(rd.u16()));
    } else if (r.type === 0x0a) break; // end of the workbook globals
  }
  const kindOf = (xf: number): Kind => {
    const id = xfFormat[xf] ?? 0;
    return formats.has(id) ? kindOfCode(formats.get(id)!) : (BUILTIN[id] ?? 'number');
  };
  const num = (n: number, xf: number) => formatNumber(String(n), kindOf(xf), date1904);
  const byOffset = new Map(recs.map((r, k) => [r.offset, k]));
  let cells = 0;
  const out: Sheet[] = [];
  for (const sheet of sheets) {
    const start = byOffset.get(sheet.offset);
    if (start === undefined) throw new Error('xlsx_unreadable');
    const grid: string[][] = [];
    const put = (row: number, col: number, value: string) => {
      if (++cells > MAX_CELLS) throw new Error('xlsx_too_large');
      (grid[row] ??= [])[col] = value;
    };
    let pendingString: [number, number] | null = null;
    for (let k = start + 1; k < recs.length && recs[k].type !== 0x0a; k++) {
      const r = recs[k];
      const d = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      if (r.data.length < 6) continue;
      const row = d.getUint16(0, true);
      const col = d.getUint16(2, true);
      const xf = d.getUint16(4, true);
      switch (r.type) {
        case 0xfd:
          put(row, col, sst[d.getUint32(6, true)] ?? '');
          break;
        case 0x203:
          put(row, col, num(d.getFloat64(6, true), xf));
          break;
        case 0x27e:
          put(row, col, num(rk(d.getUint32(6, true)), xf));
          break;
        case 0xbd: {
          const last = d.getUint16(r.data.length - 2, true);
          for (let c = col, p = 4; c <= last && p + 6 <= r.data.length - 2; c++, p += 6)
            put(row, c, num(rk(d.getUint32(p + 2, true)), d.getUint16(p, true)));
          break;
        }
        case 0x204: {
          const rd = new Reader([r.data.subarray(6)]);
          put(row, col, rd.string(rd.u16(), false));
          break;
        }
        case 0x205:
          put(row, col, r.data[7] ? '' : r.data[6] ? 'TRUE' : 'FALSE');
          break;
        case 0x06: {
          if (d.getUint16(12, true) !== 0xffff) {
            put(row, col, num(d.getFloat64(6, true), xf));
            break;
          }
          const t = r.data[6];
          if (t === 0) pendingString = [row, col];
          else if (t === 1) put(row, col, r.data[8] ? 'TRUE' : 'FALSE');
          break;
        }
        case 0x207: {
          if (!pendingString) break;
          const segs = [r.data];
          while (recs[k + 1]?.type === 0x3c) segs.push(recs[++k].data);
          const rd = new Reader(segs);
          put(pendingString[0], pendingString[1], rd.string(rd.u16(), false));
          pendingString = null;
          break;
        }
        default:
          break;
      }
    }
    out.push({ name: sheet.name, rows: tidy(grid) });
  }
  if (!out.length) throw new Error('xlsx_unreadable');
  return out;
}
