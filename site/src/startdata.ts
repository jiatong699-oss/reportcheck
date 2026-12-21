// The data tables a report is checked against when the data is one worksheet or a CSV: the same tables a whole
// workbook gives, so a report with a CSV, a worksheet or a workbook gets one kind of check. Plain module:
// site/scripts/regression-test.mjs imports it.
import type { BookTable } from './types';
import { tablesOf } from './lib/book.ts';
import { parseDelimited } from './lib/delimited.ts';
import type { Materials } from './lib/materials.ts';

export function sheetTables(mat: Pick<Materials, 'csvSource' | 'csvName' | 'csvText'>): BookTable[] {
  const src = mat.csvSource;
  if (src?.kind === 'xlsx') return tablesOf(src.sheets[src.sheet]);
  return mat.csvText.trim() ? tablesOf({ name: mat.csvName, rows: parseDelimited(mat.csvText, ',') }) : [];
}
