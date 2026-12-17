/**
 * Unsent text of cloud conversations (ADR-084).
 *
 * The stable owner of a draft is the cloud location (account, workspace and
 * profile: its location key) and the conversation (a server session id or
 * {@link NEW_CONVERSATION}); it survives a reload like the web composer's
 * drafts (`HermesComposerDraftStore.cs`). The live binding is separate: the
 * drafts of an owner are read only after the host reported a fresh context
 * of exactly that owner (`bind`), and are then bound to that context's host
 * fence. A read or write under any other fence is refused, so a composer of
 * an ended generation, workspace or account cannot write late. A sign-out the
 * account status shows ends them in memory only (`forgetAll`): a pending
 * write is cancelled and nothing stored is touched. Erasing the stored drafts
 * is the account's verified storage cleanup (`forgetCloudStorage`), the one
 * authority that knows the credential is gone and no new sign-in won. Being
 * offline or an unsupported server is not a sign-out and keeps them.
 *
 * The temporary conversation's text is never written (`keepUnwritten`): the
 * web's composer keeps it in the field only (`Home.ComposerDrafts.cs`), so a
 * reload never restores it as an ordinary draft. It stays in memory, across
 * presentation switches, until that conversation ends (`forgetUnwritten`) or
 * the binding does.
 */
import type { HostFenceV1, LocationKeyV1 } from '../../../../../contracts/work-location-v1';
import { sameHostFence } from '../../shared/location/workLocation';
import { locationStorageKey, readStoredJson, removeStored, writeStoredJson } from '../location/locationStorage';

export const NEW_CONVERSATION = 'new';
/** The active agent list may be revoked. First-turn drafts for additional
 * agents stay in the current owner only. A slash cannot occur in a session id. */
export const NEW_AGENT_PREFIX = 'new/agent/';
const DRAFTS = 'cloud.drafts';
const WRITE_DELAY_MS = 400;

function readDrafts(owner: LocationKeyV1): Record<string, string> {
  const stored = readStoredJson(locationStorageKey(owner, DRAFTS));
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] =>
    !entry[0].startsWith(NEW_AGENT_PREFIX) && typeof entry[1] === 'string' && entry[1] !== ''));
}

export class CloudDrafts {
  private bound: HostFenceV1 | undefined;
  private values: Record<string, string> = {};
  private edits = new Map<string, symbol>();
  /** Conversations whose text is kept in memory only (the temporary conversation's). */
  private unwritten = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pendingOwner: LocationKeyV1 | undefined;

  /** The fence the drafts are bound to now, if any. */
  get fence(): HostFenceV1 | undefined {
    return this.bound;
  }

  /**
   * A fresh host context of this owner: its stored drafts are restored and
   * bound to the context's generation. Binding another fence first settles
   * the previous owner's pending write under that owner.
   */
  bind(fence: HostFenceV1): void {
    if (this.bound !== undefined && sameHostFence(this.bound, fence)) return;
    this.unbind();
    this.bound = Object.freeze({ location: fence.location, accountGeneration: fence.accountGeneration });
    this.values = readDrafts(fence.location);
    this.edits.clear();
    this.unwritten.clear();
  }

  /** The binding ended (another owner or generation, or no context). The owner's own pending write is kept for it. */
  unbind(): void {
    this.flush();
    this.bound = undefined;
    this.values = {};
    this.edits.clear();
    this.unwritten.clear();
  }

  private current(fence: HostFenceV1 | undefined): boolean {
    return fence !== undefined && this.bound !== undefined && sameHostFence(fence, this.bound);
  }

  get(fence: HostFenceV1 | undefined, conversation: string): string {
    return this.current(fence) ? (this.values[conversation] ?? '') : '';
  }

  /** Whether the text was kept: a write under another fence than the bound one is refused. */
  set(fence: HostFenceV1 | undefined, conversation: string, text: string): boolean {
    if (!this.current(fence) || this.bound === undefined) return false;
    this.edits.set(conversation, Symbol());
    const next = { ...this.values };
    if (text) next[conversation] = text;
    else delete next[conversation];
    this.values = next;
    this.schedule(this.bound.location);
    return true;
  }

  /**
   * After an accepted send: clears the draft only when nobody edited it
   * meanwhile and the same binding is current. Any later edit, including
   * the same text typed again, keeps it.
   */
  captureAcknowledgement(fence: HostFenceV1 | undefined, conversation: string): () => void {
    if (!this.current(fence)) return () => undefined;
    const edit = this.edits.get(conversation);
    const text = this.values[conversation] ?? '';
    return () => {
      if (!this.current(fence) || this.edits.get(conversation) !== edit || (this.values[conversation] ?? '') !== text) return;
      this.set(fence, conversation, '');
    };
  }

  /** The text of `conversation` is kept in memory only from now on: the temporary conversation's. */
  keepUnwritten(fence: HostFenceV1 | undefined, conversation: string): void {
    if (this.current(fence)) this.unwritten.add(conversation);
  }

  /**
   * The temporary conversation ended: the texts kept in memory only go (an
   * edit, so a pending acknowledgement clears nothing typed later), and
   * nothing of them was ever written. Whether any text went.
   */
  forgetUnwritten(fence: HostFenceV1 | undefined): boolean {
    if (!this.current(fence)) return false;
    const conversations = [...this.unwritten];
    this.unwritten.clear();
    let forgot = false;
    for (const conversation of conversations) {
      forgot = (this.values[conversation] ?? '') !== '' || forgot;
      this.set(fence, conversation, '');
    }
    return forgot;
  }

  /**
   * Sign-out teardown in memory: every draft in memory is dropped and a
   * pending write is cancelled, never made later. Stored drafts are left to
   * the account's storage cleanup; nothing is deleted here.
   */
  forgetAll(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.pendingOwner = undefined;
    this.bound = undefined;
    this.values = {};
    this.edits.clear();
    this.unwritten.clear();
  }

  /** Writes the pending drafts now (unmount, binding change); a text kept in memory only is never written. */
  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const owner = this.pendingOwner;
    this.pendingOwner = undefined;
    if (owner === undefined || this.bound === undefined || this.bound.location !== owner) return;
    const written = Object.fromEntries(Object.entries(this.values).filter(([conversation]) =>
      !this.unwritten.has(conversation) && !conversation.startsWith(NEW_AGENT_PREFIX)));
    if (Object.keys(written).length === 0) removeStored(locationStorageKey(owner, DRAFTS));
    else writeStoredJson(locationStorageKey(owner, DRAFTS), written);
  }

  private schedule(owner: LocationKeyV1): void {
    this.pendingOwner = owner;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), WRITE_DELAY_MS);
  }
}
