import type { DocxChange } from '../../../lib/ooxml/docx';

type Translate = (value: string, parameters?: readonly unknown[]) => string;

function quote(text: string, picture: boolean, translate: Translate): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean) return `«${clean.length > 160 ? `${clean.slice(0, 160)}…` : clean}»`;
  return picture ? translate('image') : text === '' ? '' : translate('space');
}

const ADD: Partial<Record<DocxChange['unit'], string>> = { paragraph: 'Add paragraph {0}', row: 'Add table row {0}', table: 'Add table {0}' };
const DELETE: Partial<Record<DocxChange['unit'], string>> = { paragraph: 'Delete paragraph {0}', row: 'Delete table row {0}', table: 'Delete table {0}' };

/** What one decision changes, in words. */
export function describeChange(change: DocxChange, translate: Translate): string {
  const before = quote(change.before, change.picture, translate);
  const after = quote(change.after, change.picture, translate);
  switch (change.unit) {
    case 'format': return translate('Change formatting {0}', [quote(change.format, false, translate)]);
    case 'table-format': return translate('Change table formatting');
    case 'cells': return translate('Change table cells');
    case 'page': return translate('Change page setup');
    case 'move': return translate('Move {0}', [after || before]);
    case 'mark': return translate(change.markKind === 'insert' ? 'Start a new paragraph' : 'Join with the next paragraph');
    default:
  }
  const inserted = change.kinds.includes('insert');
  if (inserted && change.kinds.includes('delete')) return translate('Replace {0} with {1}', [before, after]);
  return inserted
    ? translate(ADD[change.unit] ?? 'Add {0}', [after])
    : translate(DELETE[change.unit] ?? 'Delete {0}', [before]);
}
