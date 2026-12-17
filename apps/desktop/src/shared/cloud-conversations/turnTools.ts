/**
 * Modes, corrections into a running reply, branches and the identity of one
 * outgoing message.
 */
import type { NanoEntitlementsV1, NanoModeIdV1, NanoModeLockV1 } from '../../../../../contracts/nano-server-v1';
import type { NanoCloudBranchV1, NanoCloudRichPolicyV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import { cell, failureCode, type PortFailureCode, type Readable } from '../cloud-transfer/transferPort';
import { trimLikeHost } from './cloudText';
import type { CloudConversationPort, OutgoingMessageV1, SendResult } from './richPort';
import { catalogStep } from '../catalog/workCatalog';

// ---- modes -------------------------------------------------------------------------

export interface ModeOption {
  readonly id: NanoModeIdV1;
  /** Server-localized. */
  readonly name: string;
  readonly available: boolean;
  readonly lockedReason: NanoModeLockV1 | null;
  readonly selected: boolean;
}

/**
 * The modes of the account's entitlements in the server's order; no
 * entitlements, no modes. A price hint is not part of an option: money is
 * never shown.
 */
export function modeOptions(entitlements: NanoEntitlementsV1 | null, selected: NanoModeIdV1 | null): readonly ModeOption[] {
  if (entitlements === null) return [];
  return entitlements.modes.map((mode) => Object.freeze({
    id: mode.id,
    name: mode.name,
    available: mode.available,
    lockedReason: mode.available ? null : mode.lockedReason,
    selected: mode.id === selected,
  }));
}

/**
 * The mode a send names: the selected one while the entitlements mark it
 * available, `null` (the server's default) when none is selected. A selected
 * mode that became locked is refused, never silently replaced.
 */
export function modeForSend(
  entitlements: NanoEntitlementsV1 | null,
  selected: NanoModeIdV1 | null,
): { readonly ok: true; readonly model: NanoModeIdV1 | null } | { readonly ok: false; readonly code: 'mode-locked' } {
  if (selected === null) return { ok: true, model: null };
  const mode = entitlements?.modes.find((entry) => entry.id === selected);
  return mode?.available === true ? { ok: true, model: selected } : { ok: false, code: 'mode-locked' };
}

/**
 * The one mode of the radio group the keyboard reaches with Tab: the
 * selected mode while it is available, otherwise the first available one. A
 * selected mode the entitlements locked stays selected (a send naming it is
 * refused, never silently replaced) and cannot take the focus, so the person
 * reaches another one; reaching it selects nothing, only their choice does.
 */
export function modeTabStop(modes: readonly ModeOption[]): NanoModeIdV1 | undefined {
  return (modes.find((mode) => mode.selected && mode.available) ?? modes.find((mode) => mode.available))?.id;
}

/** The available mode an arrow key moves to by `step` from `from` (the focused mode, else the keyboard stop); none without one. */
export function nextMode(modes: readonly ModeOption[], from: NanoModeIdV1 | undefined, step: 1 | -1): NanoModeIdV1 | undefined {
  const available = modes.filter((mode) => mode.available);
  if (available.length === 0) return undefined;
  let index = available.findIndex((mode) => mode.id === from);
  if (index < 0) index = available.findIndex((mode) => mode.id === modeTabStop(modes));
  return catalogStep(available, index, step)?.id;
}

// ---- steering ----------------------------------------------------------------------

export interface SteerView {
  readonly text: string;
  readonly sending: boolean;
  readonly result: 'steered' | 'unconfirmed' | null;
  readonly failure: PortFailureCode | 'too-long' | null;
}

/**
 * The correction of one conversation. It outlives the running reply: a
 * correction the reply did not take (typed, refused or of unknown outcome)
 * keeps its text after the reply ended, until the person moves it into the
 * message field or discards it (`setText('')`).
 */
export interface SteerModel extends Readable<SteerView> {
  setText(text: string): void;
  /**
   * Sends the text once into the running reply `turnId`. `steered` clears
   * it; `unconfirmed` keeps it and is never sent again by itself (the reply
   * may already follow it); a refusal (`steer-not-accepted`,
   * `turn-not-running`) keeps it so the user can send it as a new message.
   */
  submit(turnId: string): Promise<void>;
  dispose(): void;
}

export function createSteerModel(port: Pick<CloudConversationPort, 'steer'>, limits: NanoCloudRichPolicyV1['steer']): SteerModel {
  const view = cell<SteerView>(Object.freeze({ text: '', sending: false, result: null, failure: null }));
  let disposed = false;
  const set = (change: Partial<SteerView>) => {
    if (!disposed) view.set(Object.freeze({ ...view.get(), ...change }));
  };
  return {
    subscribe: view.subscribe,
    get: view.get,
    setText(text) {
      set({ text, result: null, failure: null });
    },
    async submit(turnId) {
      const { text, sending } = view.get();
      const trimmed = trimLikeHost(text);
      if (disposed || sending || trimmed.length === 0) return;
      if (trimmed.length > limits.maxTextLength) return set({ failure: 'too-long' });
      set({ sending: true, result: null, failure: null });
      try {
        const answer = await port.steer(turnId, trimmed);
        if (answer.outcome === 'steered') set({ sending: false, result: 'steered', text: '' });
        else set({ sending: false, result: 'unconfirmed' });
      } catch (error) {
        const code = failureCode(error);
        if (code === 'stale') set({ sending: false });
        else set({ sending: false, failure: code });
      }
    },
    dispose() {
      disposed = true;
    },
  };
}

// ---- branches ----------------------------------------------------------------------

export type BranchOutcome =
  | { readonly kind: 'branched'; readonly branch: NanoCloudBranchV1 }
  /** The branch may exist: it may appear in the list; it is not created again by itself. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'refused'; readonly code: PortFailureCode }
  /** Another branch is pending, or the owner is gone. */
  | { readonly kind: 'not-sent' };

export interface BranchModel extends Readable<string | null> {
  /**
   * Branches the conversation at the server message `messageId` once; the
   * source conversation keeps its history. One branch per owner at a time
   * (`Home.Branch.cs`). The value is the block being branched.
   *
   * On `branched` the caller refreshes the list, adds the branch when the
   * list lacks it, selects it and puts `draft` into an empty composer.
   */
  branch(sessionId: string, blockId: string, messageId: number): Promise<BranchOutcome>;
  dispose(): void;
}

export function createBranchModel(port: Pick<CloudConversationPort, 'branch'>): BranchModel {
  const pending = cell<string | null>(null);
  let disposed = false;
  return {
    subscribe: pending.subscribe,
    get: pending.get,
    async branch(sessionId, blockId, messageId) {
      if (disposed || pending.get() !== null) return { kind: 'not-sent' };
      pending.set(blockId);
      try {
        const answer = await port.branch(sessionId, messageId);
        if (disposed) return { kind: 'not-sent' };
        return answer.outcome === 'branched' ? { kind: 'branched', branch: answer.branch } : { kind: 'unconfirmed' };
      } catch (error) {
        const code = failureCode(error);
        return disposed || code === 'stale' ? { kind: 'not-sent' } : { kind: 'refused', code };
      } finally {
        if (!disposed) pending.set(null);
      }
    },
    dispose() {
      disposed = true;
    },
  };
}

// ---- one outgoing message ------------------------------------------------------------

export type OutgoingStatus = 'ready' | 'sending' | 'streaming' | 'answered' | 'busy' | 'interrupted' | 'refused';

export interface OutgoingView {
  readonly message: OutgoingMessageV1;
  readonly status: OutgoingStatus;
  readonly failure: PortFailureCode | null;
  /** The message can be sent again explicitly with the same identity. */
  readonly retryable: boolean;
}

export interface OutgoingModel extends Readable<OutgoingView> {
  /** The first send and every explicit retry: the same client message id, text, mode and files. */
  send(): Promise<SendResult | undefined>;
  /** Gives up the message and releases its files. */
  discard(): Promise<void>;
}

/**
 * The identity of one user message (`clientMessageId`) with its files. It
 * owns the handles the tray handed over: a confirmed send (`streaming`,
 * `answered`) releases them; `interrupted` or a lost answer keeps them for an
 * explicit retry, which the server recognizes by the same id; `busy` was not
 * taken and may be sent again. `attachment-changed` ends the identity: the
 * files must be attached again as a new message. Nothing here resends.
 */
export function createOutgoing(port: Pick<CloudConversationPort, 'send' | 'transfer'>, message: OutgoingMessageV1): OutgoingModel {
  const view = cell<OutgoingView>(Object.freeze({ message, status: 'ready', failure: null, retryable: true }));
  let released = false;
  let discarded = false;
  const set = (change: Partial<OutgoingView>) => view.set(Object.freeze({ ...view.get(), ...change }));
  const release = async () => {
    if (released || message.files.length === 0) return;
    released = true;
    try {
      await port.transfer.release(message.files);
    } catch {
      // The host drops them with its scope anyway.
    }
  };
  return {
    subscribe: view.subscribe,
    get: view.get,
    async send() {
      const current = view.get();
      if (current.status === 'sending' || !current.retryable) return undefined;
      set({ status: 'sending', failure: null });
      try {
        const answer = await port.send(message);
        const confirmed = answer.outcome === 'streaming' || answer.outcome === 'answered';
        set({ status: answer.outcome, retryable: !discarded && !confirmed });
        if (confirmed) await release();
        return answer;
      } catch (error) {
        const code = failureCode(error);
        // An answer that is lost or refused is not proof that nothing happened; only these codes end the identity.
        const ends = code === 'attachment-changed' || code === 'handle-unknown' || code === 'stale';
        set({ status: 'refused', failure: code, retryable: !discarded && !ends });
        return undefined;
      } finally {
        if (discarded) await release();
      }
    },
    async discard() {
      discarded = true;
      set({ retryable: false });
      if (view.get().status !== 'sending') await release();
    },
  };
}
