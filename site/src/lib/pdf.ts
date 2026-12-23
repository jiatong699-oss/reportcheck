// Reads the text layer of a PDF in the browser with pdf.js, loaded only when a PDF is chosen. Scanned pages have
// no text layer; those files are refused with a clear message instead of an empty report.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { pdfPagesToText, printedAddress, type PdfItem } from './pdftext.ts';

const MAX_PAGES = 200;

/** The text of a PDF, and the address in its footer when it is a printed web page. */
export async function pdfToText(file: ArrayBuffer | Uint8Array): Promise<{ text: string; address?: string }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  // Text only: no fonts loaded into the page, no WebAssembly image decoders.
  const task = pdfjs.getDocument({
    data: new Uint8Array(file),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    disableFontFace: true,
    useWasm: false,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    throw new Error((e as Error)?.name === 'PasswordException' ? 'pdf_protected' : 'pdf_unreadable');
  }
  try {
    if (doc.numPages > MAX_PAGES) throw new Error('pdf_too_long');
    const pages: PdfItem[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(content.items.filter((x): x is PdfItem & typeof x => 'str' in x) as PdfItem[]);
      page.cleanup();
    }
    const text = pdfPagesToText(pages);
    if (text.replace(/\s/g, '').length < 20) throw new Error('pdf_no_text');
    return { text, address: printedAddress(pages) };
  } catch (e) {
    const code = (e as Error)?.message;
    throw new Error(code === 'pdf_too_long' || code === 'pdf_no_text' ? code : 'pdf_unreadable');
  } finally {
    void task.destroy();
  }
}
