// Text of a Word 97–2003 document (.doc, and WPS .wps saved in the same format): the main text through the piece
// table, with field codes dropped (their results kept) and table rows as tab-separated lines. Plain module:
// site/scripts/import-test.mjs imports it directly.
import { openCfb } from './cfb.ts';

export function docToText(buf: Uint8Array): string {
  let cfb;
  try {
    cfb = openCfb(buf);
  } catch {
    throw new Error('doc_unreadable');
  }
  const word = cfb.stream('WordDocument');
  if (!word || word.length < 0x200) throw new Error('doc_unreadable');
  const wv = new DataView(word.buffer, word.byteOffset, word.byteLength);
  if (wv.getUint16(0, true) !== 0xa5ec) throw new Error('doc_unreadable');
  const flags = wv.getUint16(0x0a, true);
  if (flags & 0x0100) throw new Error('doc_protected');
  const table = cfb.stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) throw new Error('doc_unreadable');

  // FIB: fibRgW (csw words), fibRgLw (cslw longs, ccpText is the 4th), then fibRgFcLcb (fcClx is pair 33).
  const csw = wv.getUint16(32, true);
  const lw = 32 + 2 + csw * 2;
  const cslw = wv.getUint16(lw, true);
  const ccpText = wv.getInt32(lw + 2 + 3 * 4, true);
  const fc = lw + 2 + cslw * 4 + 2;
  const fcClx = wv.getUint32(fc + 33 * 8, true);
  const lcbClx = wv.getUint32(fc + 33 * 8 + 4, true);
  if (!lcbClx || fcClx + lcbClx > table.length) throw new Error('doc_unreadable');

  // Clx: skip Prc entries (0x01), then the Pcdt (0x02) holding the piece table.
  const tv = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let p = fcClx;
  while (p < fcClx + lcbClx && table[p] === 0x01) p += 3 + tv.getInt16(p + 1, true);
  if (table[p] !== 0x02) throw new Error('doc_unreadable');
  const lcb = tv.getUint32(p + 1, true);
  const plc = p + 5;
  const n = Math.floor((lcb - 4) / 12);
  const latin = new TextDecoder('windows-1252');
  const utf16 = new TextDecoder('utf-16le');
  let text = '';
  for (let i = 0; i < n; i++) {
    const cpStart = tv.getUint32(plc + i * 4, true);
    const cpEnd = Math.min(tv.getUint32(plc + (i + 1) * 4, true), ccpText > 0 ? ccpText : Infinity);
    if (cpEnd <= cpStart) continue;
    const pcd = plc + (n + 1) * 4 + i * 8;
    const raw = tv.getUint32(pcd + 2, true);
    const count = cpEnd - cpStart;
    if (raw & 0x40000000) {
      const start = (raw & 0x3fffffff) / 2;
      text += latin.decode(word.subarray(start, start + count));
    } else {
      text += utf16.decode(word.subarray(raw, raw + count * 2));
    }
  }
  return cleanWordText(text);
}

/** Word's control characters to plain text: fields to their results, table marks to tabs and lines. */
export function cleanWordText(raw: string): string {
  let out = '';
  const fields: boolean[] = []; // per open field: still in the instruction part
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (c === 0x13) {
      fields.push(true);
      continue;
    }
    if (c === 0x14) {
      if (fields.length) fields[fields.length - 1] = false;
      continue;
    }
    if (c === 0x15) {
      fields.pop();
      continue;
    }
    if (fields.some(Boolean)) continue;
    if (c === 0x0d) out += '\n';
    else if (c === 0x07) out += '\x07';
    else if (c === 0x0b) out += '\n';
    else if (c === 0x0c) out += '\n\n';
    else if (c === 0x09) out += '\t';
    else if (c === 0x1e) out += '-';
    else if (c === 0xa0) out += ' ';
    else if (c < 0x20 || c === 0x1f) continue;
    else out += ch;
  }
  // A cell ends with 0x07; a row ends with one more.
  out = out.replace(/\x07\x07/g, '\n').replace(/\x07/g, '\t');
  return (
    out
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/, ''))
      .join('\n')
      .replace(/\n(?=[^\n])/g, '\n\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n'
  );
}
