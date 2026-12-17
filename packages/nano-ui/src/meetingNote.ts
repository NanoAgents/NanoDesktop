import { mount, unmount } from 'svelte';
import MeetingNote from '../../../apps/desktop/src/shared/catalog/MeetingNote.svelte';
import type { MeetingNoteOptionsV1, MeetingNoteHandleV1 } from '../../../contracts/meeting-note-v1';

export function mountMeetingNote(target: HTMLElement, options: MeetingNoteOptionsV1): MeetingNoteHandleV1 {
  if (target.childNodes.length || options?.contractVersion !== 1 || !['ru', 'en'].includes(options.language)
    || typeof options.append !== 'function') throw new Error('Invalid local meeting editor.');
  let live = true;
  const component = mount(MeetingNote, { target, props: {
    language: options.language,
    append: (note: string) => live && target.isConnected && options.append(note),
  } });
  return {
    dispose() {
      if (live) void unmount(component);
      live = false;
    },
  };
}
