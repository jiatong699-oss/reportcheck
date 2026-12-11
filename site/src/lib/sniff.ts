// What a file is, from its bytes first and its name second: people send RTF saved as .doc, web pages saved as .xls,
// workbooks without an extension. Plain module: site/scripts/import-test.mjs imports it directly.
import { isCfb, openCfb } from './cfb.ts';

export type Kind =
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'odt'
  | 'doc'
  | 'rtf'
  | 'html'
  | 'text'
  | 'xlsx'
  | 'ods'
  | 'xls'
  | 'ppt'
  | 'image'
  | 'apple'
  | 'unknown';

const starts = (b: Uint8Array, s: string) => s.split('').every((ch, i) => b[i] === ch.charCodeAt(0));

/** Names of the entries of a ZIP file, from its central directory. */
function zipNames(buf: Uint8Array): string[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) return [];
  const names: string[] = [];
  let p = v.getUint32(eocd + 16, true);
  for (let n = v.getUint16(eocd + 10, true); n > 0 && p + 46 <= buf.length && v.getUint32(p, true) === 0x02014b50; n--) {
    const len = v.getUint16(p + 28, true);
    names.push(new TextDecoder().decode(buf.subarray(p + 46, p + 46 + len)));
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return names;
}

export function sniff(name: string, b: Uint8Array): Kind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (starts(b, '%PDF')) return 'pdf';
  if (starts(b, 'PK')) {
    const names = zipNames(b);
    if (names.includes('word/document.xml')) return 'docx';
    if (names.includes('ppt/presentation.xml')) return 'pptx';
    if (names.includes('xl/workbook.xml')) return 'xlsx';
    if (names.includes('content.xml')) {
      const head = new TextDecoder('latin1').decode(b.subarray(0, 200));
      if (/opendocument\.spreadsheet/.test(head) || ext === 'ods') return 'ods';
      if (/opendocument\.text/.test(head) || ext === 'odt') return 'odt';
    }
    if (names.some((n) => n.startsWith('Index/') || n === 'Index.zip')) return 'apple';
    return 'unknown';
  }
  if (isCfb(b)) {
    try {
      const names = openCfb(b).names.map((n) => n.toLowerCase());
      if (names.includes('worddocument')) return 'doc';
      if (names.includes('workbook') || names.includes('book')) return 'xls';
      if (names.includes('powerpoint document')) return 'ppt';
    } catch {
      /* fall through */
    }
    return 'unknown';
  }
  if (starts(b, '{\\rtf')) return 'rtf';
  if (
    starts(b, '\x89PNG') ||
    (b[0] === 0xff && b[1] === 0xd8) ||
    starts(b, 'GIF8') ||
    starts(b, 'BM') ||
    (starts(b, 'RIFF') && starts(b.subarray(8), 'WEBP')) ||
    ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'heic'].includes(ext)
  )
    return 'image';
  if (['pages', 'numbers', 'key'].includes(ext)) return 'apple';
  // Text: a web page, or plain text (reports) / a delimited table (data).
  const head = new TextDecoder('latin1')
    .decode(b.subarray(0, 2048))
    .replace(/^\xef\xbb\xbf|^\xff\xfe|^\xfe\xff/, '')
    .replace(/\0/g, '');
  if (/^\s*(<!doctype html|<html|<\?xml[^>]*>\s*<html)/i.test(head) || ['htm', 'html', 'xhtml'].includes(ext)) return 'html';
  return 'text';
}
