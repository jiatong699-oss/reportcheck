// The report and data a person brings: reading the files, picking worksheets, and keeping examples apart from them.
import { type BookTable, type Contract } from '../types';
import { byRoles, defaultRoles, readBook, reportSheetOf, type Role, sheetText, tablesOf, WHOLE } from './book';
import { type ColRow } from './contract';
import { decodeText, type Encoding } from './decode';
import { detectSeparator, parseDelimited } from './delimited';
import { docToText } from './doc';
import { docxToText } from './docx';
import { htmlBytesToText, htmlTables } from './html';
import { odsSheets, odtToText } from './odf';
import { pdfToText } from './pdf';
import { pptxToText } from './pptx';
import { fillPrinted, type Fill, type Look, type OldFill } from './printed';
import { isClipped } from './pdftext';
import { rtfToText } from './rtf';
import { sniff, type Kind as SniffKind } from './sniff';
import { SAMPLES } from './store';
import { xlsSheets } from './xls';
import { fromHeader, type Sheet, toCsv, xlsxSheets } from './xlsx';

export type Materials = {
  reportName: string;
  reportText: string;
  csvName: string;
  csvText: string;
  csvBytes: Uint8Array;
  sampleId?: string;
  base?: Contract;
  rows?: ColRow[];
  /** The original file, kept so it can be read again in another encoding or from another sheet. */
  reportSource?: { bytes: Uint8Array; encoding: Encoding };
  csvSource?: { kind: 'text'; bytes: Uint8Array; encoding: Encoding } | { kind: 'xlsx'; fileName: string; sheets: Sheet[]; sheet: number };
  /** The whole workbook as data: its tables. `csvSource.sheet` is then WHOLE. */
  tables?: BookTable[];
  /** The worksheet the report was read from, when it is one of the workbook's (the first summary sheet). */
  reportSheet?: number;
  /** A whole workbook reviewed: what each sheet is (summary to check, data, or not used). The program sets them; the
   *  person may change them. */
  roles?: Role[];
  /** A table to check that is a file of its own (a summary made from the data): its sheets and the one in use. It is
   *  checked against the data file the way a workbook's report sheet is checked against the other sheets. */
  reportBook?: { fileName: string; sheets: Sheet[]; sheet: number };
  /** A PDF of a printed web page whose cut lines were filled from the page at its address, or why they were not. */
  reportFill?: Fill | OldFill;
  /** The files as chosen, so the two can be swapped. Memory only. */
  reportFile?: File;
  dataFile?: File;
};

/** csvSource.sheet when every table of the workbook is the data. */
export { WHOLE };

export const enc = (s: string) => new TextEncoder().encode(s);

export function sampleMaterials(id: string): Materials {
  const s = SAMPLES.find((x) => x.id === id) ?? SAMPLES[0];
  return {
    reportName: s.reportName,
    reportText: s.report,
    csvName: s.csvName,
    csvText: s.csv,
    csvBytes: enc(s.csv),
    sampleId: s.id,
    base: s.contract,
  };
}

export const NO_FILES: Materials = { reportName: '', reportText: '', csvName: '', csvText: '', csvBytes: new Uint8Array() };

/** The person's own files so far. An example's report or data is never paired with their file. */
export const ownFiles = (m: Materials | null): Materials => (m && !m.sampleId ? m : NO_FILES);

const SHEET_KINDS: SniffKind[] = ['xlsx', 'ods', 'xls'];

/** Formats that cannot be read, with the message that says what to do instead. */
const REFUSED: Partial<Record<SniffKind, string>> = {
  ppt: 'ppt_unsupported',
  image: 'image_unsupported',
  apple: 'apple_unsupported',
  unknown: 'unsupported_file',
};

/** Whether a dropped file is data (a table) rather than a report. */
export async function isDataFile(f: File): Promise<boolean> {
  const kind = sniff(f.name, new Uint8Array(await f.slice(0, 1 << 20).arrayBuffer()));
  return SHEET_KINDS.includes(kind) || /\.(csv|tsv|xlsx|xlsm|xls|et|ods)$/i.test(f.name);
}

type ReportFile = Pick<Materials, 'reportName' | 'reportText' | 'reportSource' | 'reportSheet' | 'reportBook' | 'reportFile' | 'reportFill'>;

/** The sheets of a spreadsheet file, or null when it is not one. CSV and other text tables are one sheet. */
async function sheetsOf(f: File, bytes: Uint8Array, kind: SniffKind): Promise<Sheet[] | null> {
  if (kind === 'xlsx') return xlsxSheets(bytes);
  if (kind === 'ods') return odsSheets(bytes);
  if (kind === 'xls') return xlsSheets(bytes);
  if (kind === 'text' && /\.(csv|tsv)$/i.test(f.name)) {
    const { text } = decodeText(bytes);
    return [{ name: f.name, rows: parseDelimited(text, detectSeparator(text)) }];
  }
  return null;
}

/** One sheet of a table file as the report: its rows become lines, and its numbers are checked against the data. */
export function bookReport(fileName: string, sheets: Sheet[], sheet: number): ReportFile {
  return {
    reportName: sheets.length > 1 ? `${fileName} · ${sheets[sheet].name}` : fileName,
    reportText: sheetText(sheets[sheet]),
    reportSource: undefined,
    reportSheet: undefined,
    reportBook: { fileName, sheets, sheet },
    reportFill: undefined,
  };
}

/** A report file read for what it is. `look`: how to find the page a printed web page came from (fillPrinted). */
export async function readReportFile(f: File, look?: Look): Promise<ReportFile> {
  if (f.size > 30 * 1024 * 1024) throw new Error('report_too_large');
  const bytes = new Uint8Array(await f.arrayBuffer());
  const kind = sniff(f.name, bytes);
  if (REFUSED[kind]) throw new Error(REFUSED[kind]);
  const sheets = SHEET_KINDS.includes(kind) || kind === 'text' ? await sheetsOf(f, bytes, kind) : null;
  if (sheets) {
    const first = sheets.findIndex((s) => fromHeader(s.rows).length >= 2);
    if (first < 0) throw new Error('xlsx_empty');
    const out = bookReport(f.name, sheets, first);
    if (enc(out.reportText).length > 2 * 1024 * 1024) throw new Error('report_too_large');
    return { ...out, reportFile: f };
  }
  let reportSource: Materials['reportSource'];
  let reportFill: Fill | undefined;
  let text: string;
  switch (kind) {
    case 'pdf': {
      const read = await pdfToText(bytes);
      text = read.text;
      // A printed web page that lost the ends of its lines: they are filled from the file itself and the page it came from.
      if (isClipped(text)) ({ text, fill: reportFill } = await fillPrinted(text, { name: f.name, address: read.address, site: read.site, title: read.title }, look));
      break;
    }
    case 'docx':
      text = await docxToText(bytes.buffer as ArrayBuffer);
      break;
    case 'doc':
      text = docToText(bytes);
      break;
    case 'rtf':
      text = rtfToText(bytes);
      break;
    case 'odt':
      text = await odtToText(bytes);
      break;
    case 'pptx':
      text = await pptxToText(bytes);
      break;
    case 'html':
      text = htmlBytesToText(bytes);
      break;
    default: {
      const d = decodeText(bytes);
      text = d.text;
      reportSource = { bytes, encoding: d.encoding };
    }
  }
  if (enc(text).length > 2 * 1024 * 1024) throw new Error('report_too_large');
  if (!text.trim()) throw new Error('report_empty');
  return { reportName: f.name, reportText: text, reportSource, reportSheet: undefined, reportBook: undefined, reportFile: f, reportFill };
}

/** Text tables in any common separator (tab, semicolon, pipe) become CSV; comma-separated text stays as it is. */
export function tableText(text: string): string {
  const sep = detectSeparator(text);
  return sep === ',' ? text : toCsv(fromHeader(parseDelimited(text, sep)));
}

/** The data as UTF-8 CSV for the engine, whatever the file was. */
export const csvFrom = (text: string) => ({ csvText: text, csvBytes: enc(text) });

type DataFile = Pick<Materials, 'csvName' | 'csvText' | 'csvBytes' | 'csvSource' | 'tables' | 'dataFile'>;

/** One worksheet as the data, or every table of the workbook (WHOLE). */
export function sheetMaterials(fileName: string, sheets: Sheet[], sheet: number, reportSheet?: number): DataFile {
  if (sheet === WHOLE) {
    const { tables } = readBook(sheets, reportSheet);
    return { csvName: fileName, csvText: '', csvBytes: new Uint8Array(), csvSource: { kind: 'xlsx', fileName, sheets, sheet }, tables };
  }
  const csv = toCsv(fromHeader(sheets[sheet].rows));
  if (csv.length > 5 * 1024 * 1024) throw new Error('csv_too_large');
  return {
    csvName: sheets.length > 1 ? `${fileName} · ${sheets[sheet].name}` : fileName,
    ...csvFrom(csv),
    csvSource: { kind: 'xlsx', fileName, sheets, sheet },
    tables: undefined,
  };
}

/** A worksheet as the report. */
export const sheetReport = (fileName: string, sheets: Sheet[], sheet: number): Partial<Materials> => ({
  reportName: `${fileName} · ${sheets[sheet].name}`,
  reportText: sheetText(sheets[sheet]),
  reportSource: undefined,
  reportSheet: sheet,
  reportFill: undefined,
});

/** A whole workbook reviewed by roles: its summary sheets are the report, its data sheets the tables. */
export function wholeBook(file: File | undefined, fileName: string, sheets: Sheet[], roles: Role[] = defaultRoles(sheets)): Partial<Materials> {
  const b = byRoles(sheets, roles);
  const first = b.summaries[0];
  return {
    csvName: fileName,
    csvText: '',
    csvBytes: new Uint8Array(),
    csvSource: { kind: 'xlsx', fileName, sheets, sheet: WHOLE },
    tables: b.tables,
    reportName: first === undefined ? '' : `${fileName} · ${b.summaries.map((i) => sheets[i].name).join(' + ')}`,
    reportText: first === undefined ? '' : b.text,
    reportSource: undefined,
    reportSheet: first,
    roles,
    reportBook: undefined,
    reportFile: undefined,
    reportFill: undefined,
    dataFile: file,
  };
}

/** One workbook as both, when the same file is picked for the report and the data: the sheet given (or the program's
 *  choice) is a summary, and every other sheet keeps the program's role. */
export function bothFromOne(file: File | undefined, fileName: string, sheets: Sheet[], wanted?: number): Partial<Materials> {
  const roles = defaultRoles(sheets, reportSheetOf(sheets, wanted));
  // A workbook with no data besides that sheet (one table, say) is not a summary waiting for data: it is the data,
  // checked on its own.
  if (!byRoles(sheets, roles).tables.length) {
    const table = sheets.findIndex((s) => tablesOf(s).length > 0);
    return { ...NO_REPORT, ...sheetMaterials(fileName, sheets, Math.max(0, table)), dataFile: file, roles: undefined };
  }
  return wholeBook(file, fileName, sheets, roles);
}

const NO_REPORT = { reportName: '', reportText: '', reportSource: undefined, reportSheet: undefined, reportBook: undefined, reportFile: undefined, reportFill: undefined };

/** The person's files with a new data file: a workbook that holds its own report brings it along, unless a report was
 *  chosen already. */
export function withData(mat: Materials, data: DataFile): Materials {
  const own = mat.reportText && mat.reportSheet === undefined;
  const next: Materials = {
    ...mat,
    ...data,
    ...(own ? {} : { reportName: '', reportText: '', reportSource: undefined, reportSheet: undefined, reportBook: undefined, reportFill: undefined, roles: undefined }),
  };
  const src = data.csvSource;
  if (own || src?.kind !== 'xlsx' || src.sheet !== WHOLE) return next;
  const roles = defaultRoles(src.sheets);
  return roles.includes('summary') ? { ...next, ...wholeBook(data.dataFile, src.fileName, src.sheets, roles) } : next;
}

export async function readDataFile(f: File): Promise<DataFile> {
  return { ...(await readData(f)), dataFile: f };
}

async function readData(f: File): Promise<DataFile> {
  if (f.size > 20 * 1024 * 1024) throw new Error('csv_too_large');
  const bytes = new Uint8Array(await f.arrayBuffer());
  const kind = sniff(f.name, bytes);
  if (REFUSED[kind]) throw new Error(REFUSED[kind]);
  let sheets: Sheet[] | null = null;
  if (kind === 'xlsx') sheets = await xlsxSheets(bytes);
  else if (kind === 'ods') sheets = await odsSheets(bytes);
  else if (kind === 'xls') sheets = xlsSheets(bytes);
  else if (kind === 'html') sheets = htmlTables(bytes);
  else if (kind !== 'text') throw new Error('report_file_as_data');
  if (sheets) {
    // Several tables, or a report sheet with its data: the whole workbook is the data.
    const book = readBook(sheets);
    if (book.tables.length > 1 || (book.tables.length === 1 && book.report !== null)) return sheetMaterials(f.name, sheets, WHOLE);
    // Open on the first sheet that reads as a table (every column named), not on a cover or summary sheet.
    const table = sheets.findIndex((s) => {
      const r = fromHeader(s.rows);
      return r.length >= 2 && r[0].length >= 2 && r[0].every((x) => x.trim() !== '');
    });
    const first = table >= 0 ? table : sheets.findIndex((s) => s.rows.length >= 2);
    if (first < 0) throw new Error('xlsx_empty');
    return sheetMaterials(f.name, sheets, first);
  }
  if (bytes.length > 5 * 1024 * 1024) throw new Error('csv_too_large');
  const { text, encoding } = decodeText(bytes);
  return { csvName: f.name, ...csvFrom(tableText(text)), csvSource: { kind: 'text', bytes, encoding }, tables: undefined };
}

/** The tables a report is checked against when it is checked against tables rather than one confirmed CSV: every
 *  table of a workbook, or the tables of one sheet or CSV when the report is itself a table file. */
export function dataTables(mat: Materials): BookTable[] {
  const src = mat.csvSource;
  if (src?.kind === 'xlsx' && src.sheet === WHOLE) return mat.tables ?? [];
  if (!mat.reportBook) return [];
  if (src?.kind === 'xlsx') return tablesOf(src.sheets[src.sheet]);
  return mat.csvText.trim() ? tablesOf({ name: mat.csvName, rows: parseDelimited(mat.csvText, ',') }) : [];
}

/** The tables of a check with no report: the data's tables, or the table file chosen as the report when no data came.
 *  Empty when there is a report and data, or nothing at all. */
export function aloneTables(mat: Materials): BookTable[] {
  const has = mat.reportText.trim() !== '';
  const src = mat.csvSource;
  if (has && mat.reportBook && !mat.csvText.trim() && !mat.tables?.length) return tablesOf(mat.reportBook.sheets[mat.reportBook.sheet]);
  if (has) return [];
  if (src?.kind === 'xlsx') return src.sheet === WHOLE ? (mat.tables ?? []) : tablesOf(src.sheets[src.sheet]);
  return mat.csvText.trim() ? tablesOf({ name: mat.csvName, rows: parseDelimited(mat.csvText, ',') }) : [];
}

/** The two files the other way round: the report file becomes the data and the data file the report. */
export async function swapped(mat: Materials, look?: Look): Promise<Materials> {
  if (!mat.reportFile || !mat.dataFile) return mat;
  const report = await readReportFile(mat.dataFile, look);
  return withData({ ...NO_FILES, ...report }, await readDataFile(mat.reportFile));
}

/** Files dropped together: documents are the report; of several tables, the largest file is the data and the next
 *  one, when no document came, the table to check. */
export async function readDropped(files: File[], look?: Look): Promise<Materials> {
  const kinds = await Promise.all(files.map(isDataFile));
  const docs = files.filter((_, i) => !kinds[i]);
  const tables = files.filter((_, i) => kinds[i]).sort((a, b) => b.size - a.size);
  let mat: Materials = NO_FILES;
  if (tables[0]) mat = withData(mat, await readDataFile(tables[0]));
  const report = docs[0] ?? tables[1];
  if (report) mat = { ...mat, ...(await readReportFile(report, look)) };
  return mat;
}
