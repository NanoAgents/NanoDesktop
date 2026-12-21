import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import DictationLevel from './DictationLevel.svelte';
import { DICTATION_LEVEL_BARS } from './dictation';

const still = Array.from({ length: DICTATION_LEVEL_BARS }, () => 0);

function html(levels: readonly number[], silent: boolean): string {
  return render(DictationLevel, { props: { levels, silent } }).body;
}

describe('the level wave', () => {
  it('draws one bar per reading, hidden from assistive technology', () => {
    const body = html(still, false);
    expect(body).toContain('data-dictation-level');
    expect(body.match(/class="level__bar /g)).toHaveLength(DICTATION_LEVEL_BARS);
    expect(body).toMatch(/class="level__bars [^"]*" aria-hidden="true"/);
  });

  it('marks the bars the voice moved and leaves the still ones unmarked', () => {
    const body = html([0, 0.5, 1], false);
    expect(body).toContain('--level: 0.5');
    expect(body.match(/data-live/g)).toHaveLength(2);
  });

  it('keeps the live region in the tree from the start, empty while the microphone delivers sound', () => {
    const body = html(still, false);
    expect(body).not.toContain('Microphone hears no sound.');
    expect(body).toMatch(/class="visually-hidden" role="status">(<!--[^>]*-->)*<\/span>/);
  });

  it('says in one phrase that the microphone hears nothing: announced in the live region, shown beside the wave', () => {
    const body = html(still, true);
    expect(body).toMatch(/class="visually-hidden" role="status">(<!--[^>]*-->)*Microphone hears no sound\./);
    expect(body).toMatch(/class="level__hint [^"]*" aria-hidden="true">Microphone hears no sound\./);
  });

  it('draws nothing where there is nothing to read', () => {
    expect(html([], true)).not.toContain('data-dictation-level');
    expect(html([], true)).not.toContain('Microphone hears no sound.');
  });
});
