import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_DOCUMENT_MAX_BYTES } from '../../../../../contracts/chat-documents-v1';
import { INFLATE_PIECE_BYTES, packStored, readZip, rewriteZip, unzipEntry, type ZipEntry } from './zip';

const entry = (packed: Uint8Array, size: number, method = 8): ZipEntry => ({ name: 'a', method, crc: 0, size, packed });

async function deflated(data: Uint8Array): Promise<ZipEntry> {
  const zip = await rewriteZip(readZip(packStored({ a: '' })), new Map([['a', data]]));
  return readZip(zip).get('a')!;
}

describe('bounded zip', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('unpacks an entry fed in many pieces', async () => {
    let seed = 1;
    const data = Uint8Array.from({ length: 200_000 }, () => (seed = (seed * 48_271) % 2_147_483_647) & 0xff);
    const packed = await deflated(data);
    expect(packed.packed.length).toBeGreaterThan(INFLATE_PIECE_BYTES * 10);
    expect(await unzipEntry(packed)).toEqual(data);
  });

  it('refuses an entry that unpacks past its declared size', async () => {
    const bomb = await deflated(new Uint8Array(8 * 1024 * 1024));
    await expect(unzipEntry({ ...bomb, size: 10 })).rejects.toThrow('BROKEN_ZIP');
  });

  it('stops feeding the inflater once the size is exceeded', async () => {
    const pieces: number[] = [];
    vi.stubGlobal('DecompressionStream', function inflater() {
      return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          pieces.push(chunk.length);
          controller.enqueue(new Uint8Array(chunk.length * 1000));
        },
      });
    });
    await expect(unzipEntry(entry(new Uint8Array(INFLATE_PIECE_BYTES * 64), 10))).rejects.toThrow('BROKEN_ZIP');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pieces).toEqual([INFLATE_PIECE_BYTES]);
  });

  it('rejects data that is not deflate', async () => {
    await expect(unzipEntry(entry(new Uint8Array(5_000).fill(0xff), 10))).rejects.toThrow();
  });

  it('refuses entries that share their bytes', () => {
    const bytes = packStored({ a: 'x'.repeat(1000), b: 'y' });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const second = view.getUint32(bytes.length - 6, true) + 47;
    view.setUint32(second + 20, 1000, true);
    view.setUint32(second + 24, 1000, true);
    view.setUint32(second + 42, 0, true);
    expect(() => readZip(bytes)).toThrow('BROKEN_ZIP');
  });

  it('refuses to build an archive over the document limit', async () => {
    const packed = new Uint8Array(CHAT_DOCUMENT_MAX_BYTES / 4);
    const entries = new Map(['a', 'b', 'c', 'd'].map((name) => [name, { ...entry(packed, packed.length, 0), name }]));
    await expect(rewriteZip(entries, new Map())).rejects.toThrow('BROKEN_ZIP');
  });
});
