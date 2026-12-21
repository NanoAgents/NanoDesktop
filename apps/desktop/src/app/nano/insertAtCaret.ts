/**
 * Puts dictated text into a message at the caret. The caret clamps into the
 * text; a space keeps the words apart when the neighbours are not blanks.
 * Returns the new text and the caret after the inserted words.
 */
export function insertAtCaret(text: string, caret: number, inserted: string): { text: string; caret: number } {
  const words = inserted.trim();
  const at = Math.min(Math.max(0, Number.isFinite(caret) ? Math.floor(caret) : text.length), text.length);
  if (words === '') return { text, caret: at };
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : '';
  const tail = after !== '' && !/^\s/.test(after) ? ' ' : '';
  const next = `${before}${lead}${words}${tail}${after}`;
  // The caret lands after the separating blank, whether added or already there.
  const gap = tail !== '' || /^[ \t]/.test(after) ? 1 : 0;
  return { text: next, caret: before.length + lead.length + words.length + gap };
}
