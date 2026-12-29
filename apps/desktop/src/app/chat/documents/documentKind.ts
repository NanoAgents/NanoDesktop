/** Files the built-in viewer opens (ADR-116). */
export type DocumentKind = 'docx' | 'xlsx';

export function documentKind(name: string): DocumentKind | undefined {
  const lower = name.toLowerCase();
  return lower.endsWith('.docx') ? 'docx' : lower.endsWith('.xlsx') ? 'xlsx' : undefined;
}
