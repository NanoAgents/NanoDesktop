/**
 * View-local choice. The key is opaque (even a native button can be the key).
 * It never becomes display text or a command. Owners supply only visible items,
 * guard the lifetime of the list and recheck permissions before acting.
 */
export interface WorkChoiceV1<Key> {
  readonly id: Key;
  readonly name: string;
  readonly available: boolean;
  readonly selected: boolean;
}

/** The suffix belongs to this list, never to the stored name. */
export interface WorkChoiceRowV1<Key> extends WorkChoiceV1<Key> {
  readonly suffix: string;
}
