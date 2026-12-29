import { readZip, unzipEntry, type ZipEntry } from './zip';

export interface Relationship {
  id: string;
  type: string;
  /** Archive entry name; empty for an external target, which is never loaded. */
  target: string;
}

/** Parses one XML part. A document type declaration is refused: Office parts have none. */
export function parseXml(bytes: Uint8Array): XMLDocument {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(utf16).decode(bytes);
  if (text.includes('<!DOCTYPE')) throw new Error('BROKEN_XML');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length > 0) throw new Error('BROKEN_XML');
  return xml;
}

export function resolveTarget(from: string, target: string): string {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export class OfficePackage {
  private constructor(readonly entries: ReadonlyMap<string, ZipEntry>) {}

  static open(bytes: Uint8Array): OfficePackage {
    return new OfficePackage(readZip(bytes));
  }

  async bytes(name: string): Promise<Uint8Array | undefined> {
    const entry = this.entries.get(name);
    return entry === undefined ? undefined : unzipEntry(entry);
  }

  async xml(name: string, limit: number = Number.POSITIVE_INFINITY): Promise<XMLDocument | undefined> {
    const entry = this.entries.get(name);
    if (entry === undefined) return undefined;
    if (entry.size > limit) throw new Error('TOO_LARGE');
    return parseXml(await unzipEntry(entry));
  }

  /** The relationships of `part` (`''` for the package itself). */
  async relationships(part: string): Promise<Relationship[]> {
    const cut = part.lastIndexOf('/') + 1;
    const xml = await this.xml(part === '' ? '_rels/.rels' : `${part.slice(0, cut)}_rels/${part.slice(cut)}.rels`);
    return Array.from(xml?.documentElement.children ?? [], (node) => ({
      id: node.getAttribute('Id') ?? '',
      type: (node.getAttribute('Type') ?? '').split('/').pop() ?? '',
      target: node.getAttribute('TargetMode') === 'External' ? '' : resolveTarget(part, node.getAttribute('Target') ?? ''),
    }));
  }

  async mainPart(): Promise<string> {
    const main = (await this.relationships('')).find((relation) => relation.type === 'officeDocument');
    if (!main || !this.entries.has(main.target)) throw new Error('BROKEN_PACKAGE');
    return main.target;
  }
}
