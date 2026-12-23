// A saved check keeps the text its report was read as. When the check is made new for a later version, the file is
// read again by that version's readers, so a better reading (the lines a printed PDF cut off, marked) reaches checks
// made before it. Text decoded or picked by hand (an encoding, a worksheet) stays as it was saved. Plain module:
// site/scripts/regression-test.mjs imports it directly.

type Reading = { reportText: string; reportSource?: unknown; reportBook?: unknown; reportSheet?: unknown; reportFile?: File };

/** What a new check keeps of its report file: the file, when its text came from a reader. */
export async function keptFile(mat: Reading): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> } | undefined> {
  const f = mat.reportFile;
  if (!f || mat.reportSource || mat.reportBook || mat.reportSheet !== undefined) return undefined;
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

/** The report's text for a check made new: its file read again when it kept one, else the saved text. */
export async function renewedText(
  check: { report: string; reportFile?: { name: string; bytes: Uint8Array<ArrayBuffer> } },
  read: (f: File) => Promise<Reading>,
): Promise<string> {
  if (!check.reportFile) return check.report;
  try {
    const r = await read(new File([check.reportFile.bytes], check.reportFile.name));
    return r.reportSource || r.reportBook || !r.reportText.trim() ? check.report : r.reportText;
  } catch {
    return check.report;
  }
}
