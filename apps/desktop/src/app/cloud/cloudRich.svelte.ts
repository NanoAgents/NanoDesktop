/**
 * The full personal conversation features of one cloud owner whose location
 * declares `conversations` version 2 (contracts/nano-cloud-rich-v1.ts): the
 * live policy, search, the attachment trays and their uploads, the
 * temporary lifecycle, corrections into a running reply, branches, linked
 * conversations and message actions.
 *
 * - Everything goes through the owner's injected port
 *   (`CloudConversationPort`): the desktop passes the host commands
 *   (`app/cloud-rich/desktopCloudRich.ts`), a browser its own transport. This
 *   module reaches no host singleton, no Tauri API and no URL.
 * - It lives exactly as long as its owner in `CloudConversations`: another
 *   location, account generation or family set disposes it, and every model
 *   drops the answers that arrive later. The trays release their handles
 *   then; the host drops them with their scope anyway.
 * - Nothing here repeats an effect by itself. A correction, branch or
 *   decision of unknown outcome keeps its text or state until the person acts
 *   again; an upload continues only by an explicit step.
 * - A call of its models that the port refuses `stale` while this owner
 *   lives asks the store for a fresh context, once per refused call
 *   (`withFreshContext`); the store's own sends and history reads do so in
 *   its refusal handling. An owner that is gone asks for nothing.
 */
import type { NanoCloudRichPolicyV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoModeIdV1 } from '../../../../../contracts/nano-server-v1';
import { createLinkedModel, type LinkedModel } from '../../shared/cloud-conversations/linked';
import { createMessageControls, type MessageControls } from '../../shared/cloud-conversations/messageControls';
import { withFreshContext, type CloudConversationPort, type CloudConversationPortFactory } from '../../shared/cloud-conversations/richPort';
import { createSearchModel, type SearchModel } from '../../shared/cloud-conversations/search';
import { createTemporaryModel, type TemporaryModel, type TemporaryQueueStore } from '../../shared/cloud-conversations/temporary';
import { createBranchModel, createSteerModel, type BranchModel, type SteerModel } from '../../shared/cloud-conversations/turnTools';
import { failureCode, type PortFailureCode } from '../../shared/cloud-transfer/transferPort';
import { createUploadTray, type UploadTray } from '../../shared/cloud-transfer/uploadTray';

/** What a host supplies for the rich family; the store opens one port per owner with it. */
export interface CloudRichOptions {
  readonly port: CloudConversationPortFactory;
  /** Where temporary conversation ids wait for their deletion (the web keeps them in local storage too). */
  readonly temporaryQueue: TemporaryQueueStore;
  /** Writes copied message text (the clipboard); without it Copy is not offered. */
  readonly copyText?: (text: string) => Promise<void>;
}

/** The temporary queue of the main agent (agent 0) of one location. */
const temporaryKey = (owner: string): string => `${owner}:0`;

export class CloudRichOwner {
  /** The live policy of this owner; undefined until it was read. */
  policy = $state.raw<NanoCloudRichPolicyV1 | undefined>(undefined);
  policyFailure = $state.raw<PortFailureCode | undefined>(undefined);
  /** Searching needs the policy's limits: created with it. */
  search = $state.raw<SearchModel | undefined>(undefined);
  /** The mode the person picked for this owner's sends; `null`: the server's default. */
  mode = $state.raw<NanoModeIdV1 | null>(null);
  /** The conversation a file dialog is open for. */
  picking = $state.raw<string | undefined>(undefined);
  pickFailure = $state.raw<PortFailureCode | undefined>(undefined);
  /** The block whose text was copied last. */
  copied = $state.raw<string | null>(null);
  /** The block being branched (one branch per owner at a time). */
  branching = $state.raw<string | null>(null);
  /** Sessions this owner keeps out of the list: temporary ones. */
  hidden = $state.raw<ReadonlySet<string>>(new Set());
  /** The temporary conversation: on while the new conversation is temporary, then its session. */
  temporaryActive = $state(false);
  temporarySession = $state.raw<string | null>(null);

  readonly linked: LinkedModel;
  readonly temporary: TemporaryModel;
  readonly branch: BranchModel;
  readonly controls: MessageControls = createMessageControls();
  /** The port as this owner's models use it: a `stale` refusal while the owner lives asks for a fresh context. */
  private readonly shared: CloudConversationPort;
  private readonly trays = new Map<string, UploadTray>();
  private readonly steers = new Map<string, SteerModel>();
  private readonly unsubscribe: (() => void)[] = [];
  private policyRead: Promise<void> | undefined;
  private revealed = false;
  private disposed = false;

  constructor(
    readonly port: CloudConversationPort,
    private readonly options: CloudRichOptions,
    /** Stops a running reply with the store's own stop (the temporary lifecycle). */
    stopReply: (sessionId: string) => Promise<void>,
    /** The store reads the context again (`onStale`) while this is its owner. */
    freshContext: () => void,
  ) {
    this.shared = withFreshContext(port, () => {
      if (!this.disposed) freshContext();
    });
    this.linked = createLinkedModel(this.shared);
    this.temporary = createTemporaryModel({ port: this.shared, store: options.temporaryQueue, key: temporaryKey(port.owner), stopReply });
    this.branch = createBranchModel(this.shared);
    this.unsubscribe.push(
      this.temporary.subscribe((view) => {
        this.hidden = view.hidden;
        this.temporaryActive = view.active;
        this.temporarySession = view.sessionId;
      }),
      this.branch.subscribe((blockId) => {
        this.branching = blockId;
      }),
    );
  }

  get canCopy(): boolean {
    return this.options.copyText !== undefined;
  }

  /** The owner is shown: the policy and the linked conversations are read, earlier temporary ones deleted (once). */
  reveal(): void {
    if (this.disposed) return;
    this.loadPolicy();
    void this.linked.refresh();
    if (this.revealed) return;
    this.revealed = true;
    void this.temporary.cleanUpLeftovers();
  }

  /**
   * Reads the live policy. Attachments and search need it: a failure is kept
   * in `policyFailure`, which the composer says with Try again (this call).
   * Nothing reads it again by itself; only that explicit call, or this owner
   * being shown again, does.
   */
  loadPolicy(): void {
    if (this.disposed || this.policy !== undefined || this.policyRead !== undefined) return;
    this.policyFailure = undefined;
    this.policyRead = this.shared.policy().then(
      (policy) => {
        if (this.disposed) return;
        this.policy = policy;
        this.search = createSearchModel(this.shared, policy.search);
      },
      (error: unknown) => {
        if (!this.disposed) this.policyFailure = failureCode(error);
      },
    ).finally(() => {
      this.policyRead = undefined;
    });
  }

  isHidden(sessionId: string): boolean {
    return this.temporary.isHidden(sessionId);
  }

  /** The attachment tray of a conversation (a session id or the new conversation); one per conversation and owner. */
  tray(conversation: string): UploadTray {
    let tray = this.trays.get(conversation);
    if (tray === undefined) {
      tray = createUploadTray(this.shared.transfer);
      this.trays.set(conversation, tray);
      if (this.disposed) void tray.dispose();
    }
    return tray;
  }

  /** The tray of a conversation if it has one. */
  existingTray(conversation: string): UploadTray | undefined {
    return this.trays.get(conversation);
  }

  /** The correction of one conversation's running reply; needs the policy's limit. */
  steer(sessionId: string): SteerModel | undefined {
    const policy = this.policy;
    if (policy === undefined || this.disposed) return undefined;
    let steer = this.steers.get(sessionId);
    if (steer === undefined) {
      steer = createSteerModel(this.shared, policy.steer);
      this.steers.set(sessionId, steer);
    }
    return steer;
  }

  /**
   * The correction of a conversation if one was started; none is made here.
   * After its reply ended a correction the reply did not take is still
   * offered, until the person moves it into the message field or discards it.
   */
  existingSteer(sessionId: string): SteerModel | undefined {
    return this.disposed ? undefined : this.steers.get(sessionId);
  }

  /** Opens the host's file dialog for a conversation; what the person picks joins its tray and starts uploading. */
  async pick(conversation: string): Promise<void> {
    if (this.disposed || this.picking !== undefined) return;
    this.picking = conversation;
    this.pickFailure = undefined;
    try {
      const picked = await this.shared.transfer.pick();
      if (this.disposed || picked.outcome !== 'picked') return;
      const tray = this.tray(conversation);
      tray.add(picked.files);
      void tray.startPending();
    } catch (error) {
      if (!this.disposed) this.pickFailure = failureCode(error);
    } finally {
      if (!this.disposed) this.picking = undefined;
    }
  }

  /**
   * A send with these files was accepted: the tray of its conversation lets
   * them go and their handles are released (the server keeps the files now).
   */
  accepted(conversation: string, files: readonly string[]): void {
    if (files.length === 0) return;
    this.trays.get(conversation)?.forget(files);
    void this.shared.transfer.release(files).catch(() => undefined);
  }

  /** Copies a message's text; `blockId` is shown as copied. */
  async copy(blockId: string, text: string): Promise<void> {
    const copyText = this.options.copyText;
    if (copyText === undefined || this.disposed) throw new Error('Copying is not available.');
    await copyText(text);
    if (!this.disposed) this.copied = blockId;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const stop of this.unsubscribe) stop();
    this.search?.dispose();
    this.linked.dispose();
    this.temporary.dispose();
    this.branch.dispose();
    for (const steer of this.steers.values()) steer.dispose();
    for (const tray of this.trays.values()) void tray.dispose();
  }
}
