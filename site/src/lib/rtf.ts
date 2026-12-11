// Text of an RTF document: paragraphs, table rows as tab-separated lines, \uN characters and \'hh bytes in the
// document's or font's code page (GBK, Big5, Shift-JIS, …). Formatting, pictures, headers and field codes are
// dropped. Plain module: site/scripts/import-test.mjs imports it directly.

const SKIP = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'listtable',
  'listoverridetable',
  'rsidtbl',
  'generator',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
  'xmlnstbl',
  'mmathPr',
  'pgdsctbl',
  'revtbl',
  'fldinst',
  'datafield',
  'filetbl',
  'listtext',
  'pntext',
  'pntxtb',
  'pntxta',
  'footnote',
  'annotation',
  'atnid',
  'atnauthor',
  'shpinst',
  'nonshppict',
]);
const CHARSET_CP: Record<number, number> = {
  0: 1252,
  128: 932,
  129: 949,
  134: 936,
  136: 950,
  161: 1253,
  162: 1254,
  177: 1255,
  178: 1256,
  186: 1257,
  204: 1251,
  222: 874,
  238: 1250,
};
const LABEL: Record<number, string> = { 936: 'gbk', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr', 874: 'windows-874', 65001: 'utf-8' };
const decoders = new Map<number, TextDecoder>();
function decoder(cp: number): TextDecoder {
  if (!decoders.has(cp)) {
    let d: TextDecoder;
    try {
      d = new TextDecoder(LABEL[cp] ?? `windows-${cp}`);
    } catch {
      d = new TextDecoder('windows-1252');
    }
    decoders.set(cp, d);
  }
  return decoders.get(cp)!;
}

type State = { skip: boolean; uc: number; cp: number };

export function rtfToText(buf: Uint8Array): string {
  const src = buf;
  if (!(src[0] === 0x7b && String.fromCharCode(...src.subarray(1, 6)) === '\\rtf1')) throw new Error('rtf_unreadable');
  let out = '';
  let bytes: number[] = [];
  let state: State = { skip: false, uc: 1, cp: 1252 };
  let docCp = 1252;
  const fonts = new Map<number, number>();
  const stack: State[] = [];
  let pendingSkip = 0; // fallback characters still to drop after \uN
  let fontNo: number | null = null;
  let inFontTable = 0;
  const flush = () => {
    if (bytes.length) {
      if (!state.skip) out += decoder(state.cp).decode(new Uint8Array(bytes));
      bytes = [];
    }
  };
  const emit = (s: string) => {
    flush();
    if (!state.skip) out += s;
  };

  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === 0x7b) {
      flush();
      stack.push({ ...state });
      i++;
      if (inFontTable) inFontTable++;
      continue;
    }
    if (c === 0x7d) {
      flush();
      state = stack.pop() ?? state;
      i++;
      if (inFontTable) {
        inFontTable--;
        if (inFontTable === 0) state.skip = stack.length ? stack[stack.length - 1].skip : false;
      }
      continue;
    }
    if (c === 0x0d || c === 0x0a) {
      i++;
      continue;
    }
    if (c !== 0x5c) {
      if (pendingSkip > 0) {
        pendingSkip--;
        i++;
        continue;
      }
      if (!state.skip) bytes.push(c);
      i++;
      continue;
    }
    // Backslash: control symbol or control word.
    const n = src[i + 1];
    if (n === 0x27) {
      // \'hh
      const v = parseInt(String.fromCharCode(src[i + 2], src[i + 3]), 16);
      i += 4;
      if (pendingSkip > 0) {
        pendingSkip--;
        continue;
      }
      if (!state.skip && Number.isFinite(v)) bytes.push(v);
      continue;
    }
    if (n === 0x5c || n === 0x7b || n === 0x7d) {
      if (pendingSkip > 0) pendingSkip--;
      else if (!state.skip) bytes.push(n);
      i += 2;
      continue;
    }
    if (n === 0x7e) {
      emit(' ');
      i += 2;
      continue;
    }
    if (n === 0x2d) {
      i += 2;
      continue;
    }
    if (n === 0x5f) {
      emit('-');
      i += 2;
      continue;
    }
    if (n === 0x2a) {
      flush();
      state.skip = true;
      i += 2;
      continue;
    } // \* : optional destination we do not read
    if (n === 0x0d || n === 0x0a) {
      emit('\n');
      i += 2;
      continue;
    }
    let j = i + 1;
    let word = '';
    while (j < src.length && ((src[j] >= 0x61 && src[j] <= 0x7a) || (src[j] >= 0x41 && src[j] <= 0x5a)))
      word += String.fromCharCode(src[j++]);
    if (!word) {
      i += 2;
      continue;
    }
    let num = '';
    if (src[j] === 0x2d) ((num += '-'), j++);
    while (j < src.length && src[j] >= 0x30 && src[j] <= 0x39) num += String.fromCharCode(src[j++]);
    if (src[j] === 0x20) j++;
    i = j;
    const arg = num ? Number(num) : null;
    if (pendingSkip > 0 && word !== 'u') {
      pendingSkip--;
      continue;
    }

    if (word === 'fonttbl') {
      flush();
      state.skip = true;
      inFontTable = 1;
      continue;
    }
    if (inFontTable) {
      if (word === 'f' && arg !== null) fontNo = arg;
      else if (word === 'fcharset' && arg !== null && fontNo !== null) fonts.set(fontNo, CHARSET_CP[arg] ?? docCp);
      else if (word === 'cpg' && arg !== null && fontNo !== null) fonts.set(fontNo, arg);
      continue;
    }
    if (SKIP.has(word)) {
      flush();
      state.skip = true;
      continue;
    }
    switch (word) {
      case 'ansicpg':
        if (arg) {
          docCp = arg;
          state.cp = arg;
        }
        break;
      case 'f':
        flush();
        if (arg !== null) state.cp = fonts.get(arg) ?? docCp;
        break;
      case 'uc':
        if (arg !== null) state.uc = arg;
        break;
      case 'u':
        if (arg !== null) {
          emit(String.fromCharCode(arg < 0 ? arg + 65536 : arg));
          pendingSkip = state.uc;
        }
        break;
      case 'par':
      case 'sect':
      case 'page':
        emit('\n\n');
        break;
      case 'line':
        emit('\n');
        break;
      case 'tab':
        emit('\t');
        break;
      case 'cell':
        emit('\t');
        break;
      case 'row':
        emit('\n\n');
        break;
      case 'emdash':
        emit('—');
        break;
      case 'endash':
        emit('–');
        break;
      case 'lquote':
        emit('‘');
        break;
      case 'rquote':
        emit('’');
        break;
      case 'ldblquote':
        emit('“');
        break;
      case 'rdblquote':
        emit('”');
        break;
      case 'bullet':
        emit('•');
        break;
      default:
        break;
    }
  }
  flush();
  return (
    out
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/, '').replace(/^\s+/, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n'
  );
}
