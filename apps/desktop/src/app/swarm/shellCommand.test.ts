import { describe, expect, it } from 'vitest';
import { activityText } from './agentText';
import { shellCommand } from './shellCommand';

describe('shellCommand', () => {
  it('leaves only what the shell was asked to run', () => {
    expect(shellCommand(String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'git status --short'`)).toBe('git status --short');
    expect(shellCommand(String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass -Command "rg -n human js"`)).toBe('rg -n human js');
    expect(shellCommand("/bin/bash -lc 'pnpm test'")).toBe('pnpm test');
    expect(shellCommand('cmd.exe /c dir')).toBe('dir');
  });

  it('copes with a line cut before the closing quote', () => {
    expect(shellCommand("powershell.exe -Command 'Get-Content ART.md; rg")).toBe('Get-Content ART.md; rg');
  });

  it('keeps every other command as it is', () => {
    for (const line of ['git status', 'bash scripts/build.sh', 'node -c file.js', 'powershell.exe -File run.ps1', "bash -c '"]) expect(shellCommand(line)).toBe(line);
  });

  it('is what the stage and the feed show', () => {
    expect(activityText({ kind: 'tool', toolName: 'commandExecution', label: 'Command', title: "bash -lc 'pnpm test'" }, (key) => key)).toBe('pnpm test');
  });
});
