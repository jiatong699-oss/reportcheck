// A saved check keeps the text its report was read as. When the check is made new for a later version, the file is
// read again by that version's readers, so a better reading (the lines a printed PDF cut off, marked) reaches checks
// made before it. Text decoded or picked by hand (an encoding, a worksheet) stays as it was saved. Plain module:
// site/scripts/regression-test.mjs imports it directly.

type Fill = { host: string; kind: 'filled' | 'unreachable' | 'mismatch'; count: number };
type Reading = { reportText: string; reportSource?: unknown; reportBook?: unknown; reportSheet?: unknown; reportFile?: File; reportFill?: Fill };
type Saved = { report: string; reportFile?: { name: string; bytes: Uint8Array<ArrayBuffer> }; reportFill?: Fill };

/** What a new check keeps of its report file: the file, when its text came from a reader. */
export async function keptFile(mat: Reading): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> } | undefined> {
  const f = mat.reportFile;
  if (!f || mat.reportSource || mat.reportBook || mat.reportSheet !== undefined) return undefined;
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

/** The report's text for a check made new: its file read again when it kept one, else the saved text. */
export async function renewedText(check: Saved, read: (f: File) => Promise<Reading>): Promise<string> {
  return (await renewedReport(check, read)).report;
}

/** The report's text and what filling a printed web page's cut lines gave, for a check made new. A printed page whose
 *  cuts were filled before and cannot be read now (it moved, or the site is down) keeps the text it was filled to. */
export async function renewedReport(check: Saved, read: (f: File) => Promise<Reading>): Promise<{ report: string; reportFill?: Fill }> {
  const kept = { report: check.report, reportFill: check.reportFill };
  if (!check.reportFile) return kept;
  try {
    const r = await read(new File([check.reportFile.bytes], check.reportFile.name));
    if (r.reportSource || r.reportBook || !r.reportText.trim()) return kept;
    if (check.reportFill?.kind === 'filled' && r.reportFill?.kind !== 'filled') return kept;
    return { report: r.reportText, reportFill: r.reportFill };
  } catch {
    return kept;
  }
}
