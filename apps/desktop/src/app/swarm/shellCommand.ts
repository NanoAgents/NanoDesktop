const SHELL = /^(?:"[^"]*?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"|(?:\S*[\\/])?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?)\s+(?:-\w+(?:\s+[a-z]\w*)?\s+)*?(?:-l?c|-command|\/c)\s+(.+)$/i;

/** The command itself, without the shell program that a harness runs it through. */
export function shellCommand(line: string): string {
  const inner = SHELL.exec(line)?.[1]?.trim();
  if (!inner) return line;
  const quote = inner[0];
  if (quote !== '"' && quote !== "'") return inner;
  // The closing quote is missing when the line was cut.
  return inner.slice(1, inner.length > 1 && inner.endsWith(quote) ? -1 : undefined).trim() || line;
}
