// Minimal, dependency-free .docx text extraction (paragraphs + heading levels). Runs locally in the browser.
import { readEntry } from './zip';

export async function docxToText(file: ArrayBuffer): Promise<string> {
  const xmlBytes = await readEntry(new Uint8Array(file), 'word/document.xml');
  if (!xmlBytes) throw new Error('docx_unreadable');
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xmlBytes), 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const paras: string[] = [];
  for (const p of Array.from(doc.getElementsByTagNameNS(W, 'p'))) {
    let text = '';
    const walk = (node: Element) => {
      for (const child of Array.from(node.children)) {
        if (child.namespaceURI === W && child.localName === 't') text += child.textContent ?? '';
        else if (child.namespaceURI === W && child.localName === 'tab') text += '\t';
        else if (child.namespaceURI === W && (child.localName === 'br' || child.localName === 'cr')) text += ' ';
        else if (!(child.namespaceURI === W && child.localName === 'pPr')) walk(child);
      }
    };
    walk(p);
    if (!text.trim()) continue;
    const style = p.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttributeNS(W, 'val') ?? '';
    const level = /^(?:Heading|heading)\s?(\d)$/.exec(style)?.[1] ?? (style === 'Title' ? '1' : null);
    paras.push(level ? '#'.repeat(Math.min(Number(level), 3)) + ' ' + text.trim() : text.trim());
  }
  return paras.join('\n\n') + '\n';
}
