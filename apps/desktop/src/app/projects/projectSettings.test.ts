import { describe, expect, it, vi } from 'vitest';
import type { Mark } from '../marks/marks.svelte';
import { chosenMark, saveProjectSettings, startingLook, withColor, withIcon } from './projectSettings';

const terminal: Mark = { kind: 'icon', icon: 'terminal', color: 'red' };
const rocket: Mark = { kind: 'emoji', value: '🚀' };
const square: Mark = { kind: 'shape', shape: 'square', color: 'teal' };
const nothing = { color: undefined, icon: undefined };

describe('the look the settings dialog opens on', () => {
  it('is the icon mark of the project', () => {
    expect(startingLook(terminal)).toEqual({ color: 'red', icon: 'terminal' });
  });

  it('checks nothing for an emoji, a shape or no mark at all', () => {
    expect(startingLook(rocket)).toEqual(nothing);
    expect(startingLook(square)).toEqual(nothing);
    expect(startingLook(undefined)).toEqual(nothing);
  });

  it('fills the half that was not chosen, so the checked pair is the saved pair', () => {
    expect(withColor(nothing, 'green')).toEqual({ color: 'green', icon: 'folder' });
    expect(withIcon(nothing, 'gift')).toEqual({ color: 'blue', icon: 'gift' });
    expect(withColor({ color: 'red', icon: 'gift' }, 'pink')).toEqual({ color: 'pink', icon: 'gift' });
    expect(withIcon({ color: 'red', icon: 'gift' }, 'brain')).toEqual({ color: 'red', icon: 'brain' });
  });
});

describe('chosenMark', () => {
  it('keeps an emoji or shape mark until something is chosen', () => {
    expect(chosenMark(rocket, startingLook(rocket))).toBeUndefined();
    expect(chosenMark(square, startingLook(square))).toBeUndefined();
    expect(chosenMark(undefined, nothing)).toBeUndefined();
  });

  it('replaces them with the choice, even a blue folder', () => {
    expect(chosenMark(rocket, withColor(nothing, 'blue'))).toEqual({ kind: 'icon', icon: 'folder', color: 'blue' });
    expect(chosenMark(undefined, withIcon(nothing, 'folder'))).toEqual({ kind: 'icon', icon: 'folder', color: 'blue' });
  });

  it('saves nothing for the look the project already has, and a new one otherwise', () => {
    expect(chosenMark(terminal, startingLook(terminal))).toBeUndefined();
    expect(chosenMark(terminal, withColor(startingLook(terminal), 'pink'))).toEqual({ kind: 'icon', icon: 'terminal', color: 'pink' });
  });
});

describe('saveProjectSettings', () => {
  it('renames first and writes the mark after', async () => {
    const calls: string[] = [];
    await saveProjectSettings({
      rename: async () => void calls.push('rename'),
      mark: terminal,
      writeMark: () => void calls.push('mark'),
    });
    expect(calls).toEqual(['rename', 'mark']);
  });

  it('leaves the look alone when the host refuses the name', async () => {
    const writeMark = vi.fn();
    await expect(
      saveProjectSettings({ rename: () => Promise.reject(new Error('refused')), mark: terminal, writeMark }),
    ).rejects.toThrow('refused');
    expect(writeMark).not.toHaveBeenCalled();
  });

  it('writes the mark alone, or renames alone', async () => {
    const writeMark = vi.fn();
    await saveProjectSettings({ rename: undefined, mark: terminal, writeMark });
    expect(writeMark).toHaveBeenCalledWith(terminal);
    const rename = vi.fn(async () => undefined);
    const again = vi.fn();
    await saveProjectSettings({ rename, mark: undefined, writeMark: again });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(again).not.toHaveBeenCalled();
  });
});
