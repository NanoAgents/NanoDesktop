/**
 * A bounded zip reader and writer for Office files. The input is untrusted: entry count and unpacked sizes are
 * limited, inflating stops at the declared size, and nothing is ever written by entry name.
 */
import { CHAT_DOCUMENT_MAX_BYTES } from '../../../../../contracts/chat-documents-v1';

export const MAX_ZIP_ENTRIES = 4_000;
export const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
// A stream may emit everything one input chunk unpacks to before it is read; deflate grows about 1000 times.
export const INFLATE_PIECE_BYTES = 1024;

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  size: number;
  /** The stored (possibly compressed) bytes, copied unchanged when the entry is not replaced. */
  packed: Uint8Array;
}

const broken = (): Error => new Error('BROKEN_ZIP');

export function readZip(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw broken();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count > MAX_ZIP_ENTRIES || at >= bytes.length) throw broken();
  const entries = new Map<string, ZipEntry>();
  let total = 0;
  let packedTotal = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw broken();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const skip = view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    total += size;
    // Entries that share their bytes would multiply them on rewrite.
    packedTotal += packedSize;
    // Encrypted entries and other methods (zip64 sizes are over the limits anyway) are refused.
    if (flags & 1 || (method !== 0 && method !== 8) || size > MAX_ENTRY_BYTES || total > MAX_TOTAL_BYTES || packedTotal > bytes.length || entries.has(name)) throw broken();
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw broken();
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packedSize > bytes.length) throw broken();
    entries.set(name, { name, method, crc, size, packed: bytes.subarray(start, start + packedSize) });
    at += 46 + nameLength + skip;
  }
  return entries;
}

async function transform(bytes: Uint8Array, stream: GenericTransformStream, limit: number, piece: number): Promise<Uint8Array> {
  const { readable, writable } = stream as ReadableWritablePair<Uint8Array, Uint8Array>;
  const writer = writable.getWriter();
  const reader = readable.getReader();
  // Runs beside the reads: a write settles only as the output is taken. A stream error reaches `read` too.
  void (async () => {
    for (let at = 0; at < bytes.length; at += piece) await writer.write(new Uint8Array(bytes.subarray(at, at + piece)));
    await writer.close();
  })().catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      void reader.cancel().catch(() => undefined);
      throw broken();
    }
    chunks.push(value);
  }
  return concat(chunks);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export async function unzipEntry(entry: ZipEntry): Promise<Uint8Array> {
  const data = entry.method === 0
    ? entry.packed
    : await transform(entry.packed, new DecompressionStream('deflate-raw'), entry.size, INFLATE_PIECE_BYTES);
  if (data.length !== entry.size) throw broken();
  return data;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pack(entries: readonly ZipEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const local = new Uint8Array(30 + name.length);
    const header = new Uint8Array(46 + name.length);
    const l = new DataView(local.buffer);
    const c = new DataView(header.buffer);
    l.setUint32(0, 0x04034b50, true);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    // Version, UTF-8 flag, method, a fixed 1980-01-01 date, CRC and sizes share their layout in both headers.
    for (const [view, at] of [[l, 4], [c, 6]] as const) {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true);
      view.setUint16(at + 4, entry.method, true);
      view.setUint16(at + 8, 0x21, true);
      view.setUint32(at + 10, entry.crc, true);
      view.setUint32(at + 14, entry.packed.length, true);
      view.setUint32(at + 18, entry.size, true);
      view.setUint16(at + 22, name.length, true);
    }
    c.setUint32(42, offset, true);
    local.set(name, 30);
    header.set(name, 46);
    locals.push(local, entry.packed);
    central.push(header);
    offset += local.length + entry.packed.length;
  }
  const directory = concat(central);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, directory.length, true);
  view.setUint32(16, offset, true);
  if (offset + directory.length + end.length > CHAT_DOCUMENT_MAX_BYTES) throw broken();
  return concat([...locals, directory, end]);
}

/** An uncompressed archive (fixtures of the Lab and the tests). */
export function packStored(files: Readonly<Record<string, string>>): Uint8Array {
  return pack(Object.entries(files).map(([name, text]) => {
    const data = new TextEncoder().encode(text);
    return { name, method: 0, crc: crc32(data), size: data.length, packed: data };
  }));
}

/** The archive with `replaced` entries deflated anew and every other entry byte for byte. */
export async function rewriteZip(entries: ReadonlyMap<string, ZipEntry>, replaced: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array> {
  const out: ZipEntry[] = [];
  for (const entry of entries.values()) {
    const data = replaced.get(entry.name);
    out.push(data === undefined ? entry : {
      name: entry.name,
      method: 8,
      crc: crc32(data),
      size: data.length,
      packed: await transform(data, new CompressionStream('deflate-raw'), MAX_ENTRY_BYTES * 2, data.length),
    });
  }
  return pack(out);
}
