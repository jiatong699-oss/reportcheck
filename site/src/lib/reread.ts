// A saved check keeps the text its report was read as. When the check is made new for a later version, the file is
// read again by that version's readers, so a better reading (the lines a printed PDF cut off, marked) reaches checks
// made before it. Text decoded or picked by hand (an encoding, a worksheet) stays as it was saved. Plain module:
// site/scripts/regression-test.mjs imports it directly.

import { filledOf, type Fill, type OldFill } from './printed.ts';

type Reading = { reportText: string; reportSource?: unknown; reportBook?: unknown; reportSheet?: unknown; reportFile?: File; reportFill?: Fill | OldFill };
type Saved = { report: string; reportFile?: { name: string; bytes: Uint8Array<ArrayBuffer> }; reportFill?: Fill | OldFill };
/** Reads a report file; `url`: the page a printed web page's cuts were filled from before, read again first. */
type Read = (f: File, url?: string) => Promise<Reading>;

/** What a new check keeps of its report file: the file, when its text came from a reader. */
export async function keptFile(mat: Reading): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> } | undefined> {
  const f = mat.reportFile;
  if (!f || mat.reportSource || mat.reportBook || mat.reportSheet !== undefined) return undefined;
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

/** The report's text for a check made new: its file read again when it kept one, else the saved text. */
export async function renewedText(check: Saved, read: Read): Promise<string> {
  return (await renewedReport(check, read)).report;
}

/** The report's text and what filling a printed web page's cut lines gave, for a check made new. A printed page whose
 *  cuts are filled less now than before (the page moved, or the site is down) keeps the text it was filled to. */
export async function renewedReport(check: Saved, read: Read): Promise<{ report: string; reportFill?: Fill | OldFill }> {
  const kept = { report: check.report, reportFill: check.reportFill };
  if (!check.reportFile) return kept;
  try {
    const saved = check.reportFill;
    const r = await read(new File([check.reportFile.bytes], check.reportFile.name), saved && !('kind' in saved) ? saved.url : undefined);
    if (r.reportSource || r.reportBook || !r.reportText.trim()) return kept;
    if (filledOf(r.reportFill) < filledOf(saved)) return kept;
    return { report: r.reportText, reportFill: r.reportFill };
  } catch {
    return kept;
  }
}
