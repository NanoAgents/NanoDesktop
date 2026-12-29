export type ChangeKind = 'insert' | 'delete' | 'format';
export interface RevisionPlace {
  node: Element;
  kind: ChangeKind;
  role: 'inline' | 'run' | 'mark' | 'paragraph' | 'row' | 'cell' | 'table' | 'section';
}
export interface RevisionGroup {
  author: string;
  date: string;
  unit: 'text' | 'paragraph' | 'row' | 'table' | 'mark' | 'format' | 'table-format' | 'cells' | 'page' | 'move' | 'mixed';
  move: string | null;
  ids: string[];
  places: RevisionPlace[];
  pieces: { kind: ChangeKind; text: string }[];
  picture: boolean;
}
export interface DocxComment {
  id: string;
  author: string;
  date: string;
  text: string;
  replies: DocxComment[];
  hidden: boolean;
}
export const REVISIONS: ReadonlySet<string>;
export const CELL_CHANGES: ReadonlySet<string>;
export const CONTENT_KINDS: Readonly<Record<string, 'insert' | 'delete'>>;
export const MOVE_RANGES: ReadonlySet<string>;
export function attributeOf(element: Element, name: string): string | null;
export function childOf(parent: Element | null | undefined, name: string): Element | null;
export function textOf(node: Element, withDeleted: boolean): string;
export function numberRevisions(roots: Element[]): void;
export function collectGroups(root: Element): RevisionGroup[];
export function mergeGroups(groups: RevisionGroup[]): RevisionGroup[];
export function readComments(comments: XMLDocument | undefined, extended: XMLDocument | undefined): Map<string, DocxComment>;
