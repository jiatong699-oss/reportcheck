// Minimal ZIP reading for Office files (.docx, .xlsx): find one entry and inflate it. No dependencies; works in
// the browser and in Node (DecompressionStream).
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function findEntry(buf: Uint8Array, name: string): { method: number; offset: number; size: number } | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) return null;
    const method = view.getUint16(p + 10, true);
    const csize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const entry = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    if (entry === name) {
      const lNameLen = view.getUint16(local + 26, true);
      const lExtraLen = view.getUint16(local + 28, true);
      return { method, offset: local + 30 + lNameLen + lExtraLen, size: csize };
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/** The bytes of one entry, or null when it is missing, too large, or packed with a method other than store/deflate. */
export async function readEntry(buf: Uint8Array, name: string, limit = 20 * 1024 * 1024): Promise<Uint8Array | null> {
  const e = findEntry(buf, name);
  if (!e || e.size > limit) return null;
  const raw = buf.subarray(e.offset, e.offset + e.size);
  if (e.method === 0) return raw;
  if (e.method !== 8) return null;
  const out = await inflateRaw(raw);
  return out.length > limit * 8 ? null : out;
}
