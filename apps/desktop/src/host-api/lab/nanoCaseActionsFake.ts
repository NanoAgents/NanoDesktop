/** Synthetic account-only case journal. No native dialog, API or real document. */
import type { HostFenceV1 } from '../../../../../contracts/work-location-v1';
import type { NanoCloudCaseCardV1 } from '../../../../../contracts/nano-cloud-cases-v1';
import {
  NANO_CLOUD_CASES_COMMANDS_V2 as commands,
  type CaseAction, type CaseBookmark, type CasePost, type CaseReceipt, type CaseRequests, type CaseView,
} from '../../../../../contracts/nano-cloud-cases-v2';
import {
  NANO_CLOUD_WORK_CASES_COMMANDS_V1 as workCommands,
  type WorkCaseFeed, type WorkCaseRequests, type WorkEntry, type WorkMaterial, type WorkReferenceInput,
} from '../../../../../contracts/nano-cloud-work-cases-v1';
import type { LabHandlers } from './labHandlers';

export type CaseScenario = 'actions' | 'uncertain' | 'unresolved' | 'changed' | 'work';
export function caseScenario(value: string | null | undefined): value is CaseScenario {
  return value === 'actions' || value === 'uncertain' || value === 'unresolved' || value === 'changed' || value === 'work';
}

function refuse(code: string): never { throw { code }; }

const decision = '364c0f44-6310-4deb-a1eb-511bf4c8ffe2';
const at = '2026-12-16T10:00:00Z';
const file = { id: '21c4af04-8fad-43dc-bff6-96287459b47e', name: 'Reconciliation.xlsx',
  revision: 1, atUtc: at, kind: 'report', sha256: 'b'.repeat(64) };

function sample(card: NanoCloudCaseCardV1): CaseView {
  const base = { quantity: '1', date: '2026-12-12', rate: '20', expected: '20', edition: 'Agreement', clause: '3.2' };
  return {
    card, deskVersion: 7, untilUtc: null, credits: '0', actions: ['approve', 'reject', 'comment', 'replace'],
    rows: [
      { ...base, reference: 'A-1', service: 'City', billed: '20', difference: '0', status: 'match' },
      { ...base, reference: 'A-2', service: 'Delivery', billed: '21.5', difference: '1.50', status: 'over' },
    ],
    files: [file], question: 'Approve this draft?', decisionId: decision, receiptId: null,
    history: ['created', 'started', 'draft-ready'].map((action, index) => ({ version: index + 1, revision: 1, action, atUtc: at, note: null })),
    summary: { billed: '41.5', verifiedBilled: '41.5', expected: '40', difference: '1.50', unresolved: 0, currency: 'RUB' },
  };
}

function grant(state: string): CaseAction[] {
  const common: CaseAction[] = ['comment', 'replace'];
  if (state === 'queued') common.push('stop');
  if (state === 'stopped') common.push('retry');
  if (state === 'review') common.push('approve', 'reject');
  return common;
}

function advance(view: CaseView, action: CasePost['action'], note: string | null): CaseView {
  const state = action === 'approve' ? 'approved' : action === 'reject' ? 'returned' : action === 'stop' ? 'stopped'
    : action === 'comment' ? view.card.state : 'queued';
  const version = action === 'create' ? 1 : view.card.version + 1;
  const revision = action === 'replace' ? view.card.revision + 1 : view.card.revision;
  const item = { version, revision, action: action === 'create' ? 'created' : action, note, atUtc: at };
  const report = ['review', 'approved', 'returned'].includes(state);
  const review = state === 'review';
  const { question: _oldQuestion, ...baseCard } = view.card;
  const question = review ? view.question : null;
  return { ...view, card: { ...baseCard, version, revision, state, canDecide: review, updatedAtUtc: at,
    ...(question ? { question } : {}) },
    actions: grant(state), files: action === 'create' ? [] : view.files,
    history: action === 'create' ? [item] : [...view.history, item],
    summary: report ? view.summary : null, rows: report ? view.rows : null,
    decisionId: review ? decision : null, question,
    receiptId: action === 'approve' || action === 'reject' ? crypto.randomUUID() : action === 'comment' ? view.receiptId : null };
}

type Probe = {
  offline(): void; revoke(): void; comment(): void;
  /** The same person marks a row in the web app: this device's stamp no longer matches. */
  markElsewhere(position: number): void;
  posted: number; changes: number; marks: number;
};
let last: Probe | undefined;
export const activeCaseLab = () => last;

export function caseLab(
  mode: CaseScenario,
  card: NanoCloudCaseCardV1,
  gate: (command: string) => Promise<void>,
  admit: (request: { fence: HostFenceV1 }) => { fence: HostFenceV1 },
  /** The context declares `businessbookmark` 1; `false` stands for a server before migration 367. */
  bookmarks = true,
  /** The context declares `businesswork` 1; `false` stands for a server before migration 371. */
  workCases = false,
): LabHandlers {
  const workId = '44b8f192-7a03-4c11-9b56-0c87d4e21a09';
  const workMatId = '55c9a203-8b14-4d22-ac67-1d98e5f32b1a';
  const workDocId = '66da0314-9c25-4e33-bd78-2ea9f6043c2b';
  const seedWorkCard = (): NanoCloudCaseCardV1 => ({
    id: workId,
    title: 'Synthetic supply terms',
    version: 3,
    revision: 2,
    state: 'open',
    updatedAtUtc: at,
    canDecide: false,
    independent: false,
    responsibility: 'owner',
    kind: 'work',
  });
  const seedWorkView = (): CaseView => ({
    card: seedWorkCard(),
    deskVersion: 7,
    untilUtc: null,
    credits: null,
    actions: ['comment'],
    rows: null,
    files: [],
    question: null,
    decisionId: null,
    receiptId: null,
    history: [
      { version: 1, revision: 1, action: 'created', atUtc: at, note: null },
      { version: 2, revision: 1, action: 'entry-added', atUtc: at, note: null },
      { version: 3, revision: 2, action: 'entry-added', atUtc: at, note: null },
    ],
    summary: null,
  });
  const seedWorkFeed = (): WorkCaseFeed => {
    const mat: WorkMaterial = {
      id: workMatId,
      revision: 2,
      isOwnAuthor: true,
      name: 'Supply-terms.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1280,
      sha256: 'c'.repeat(64),
      atUtc: at,
    };
    return {
      caseId: workId,
      deskVersion: 7,
      version: 3,
      revision: 2,
      kind: 'work',
      scope: 'department',
      state: 'open',
      isCreator: true,
      isSubstitute: false,
      untilUtc: null,
      entries: [
        {
          id: '77eb1425-ad36-4f44-8e89-3fba07154d3c',
          sequence: 1,
          caseVersion: 1,
          revision: 1,
          isOwnAuthor: true,
          entryKind: 'message',
          originKind: 'manual',
          accessScope: 'department',
          status: 'available',
          atUtc: at,
          body: 'Synthetic: recorded initial delivery terms for review.',
          reference: null,
          material: null,
        },
        {
          id: '88fc2536-be47-4055-9f9a-40cb18265e4d',
          sequence: 2,
          caseVersion: 2,
          revision: 1,
          isOwnAuthor: false,
          entryKind: 'reference',
          originKind: 'department_document',
          accessScope: 'department',
          status: 'available',
          atUtc: at,
          body: 'Synthetic: attached department policy clause.',
          reference: {
            originKind: 'department_document',
            id: workDocId,
            revision: 1,
            position: 2,
            status: 'available',
            title: 'Synthetic department guide',
            text: 'Synthetic clause text checked live against department access.',
            format: 'pdf',
            from: '2026-01-01',
            through: null,
            sourceHash: 'd'.repeat(64),
            row: null,
            fact: null,
            report: null,
          },
          material: null,
        },
        {
          id: '990d3647-cf58-4166-a0ab-51dc29376f5e',
          sequence: 3,
          caseVersion: 3,
          revision: 2,
          isOwnAuthor: true,
          entryKind: 'material',
          originKind: 'case_material',
          accessScope: 'department',
          status: 'available',
          atUtc: at,
          body: null,
          reference: null,
          material: mat,
        },
      ],
      materials: [mat],
      actions: ['append', 'comment'],
    };
  };
  const records = new Map<string, CaseView>([[card.id, sample(card)]]);
  const workFeeds = new Map<string, WorkCaseFeed>();
  if (workCases) {
    records.set(workId, seedWorkView());
    workFeeds.set(workId, seedWorkFeed());
  }
  const receipts = new Map<string, CaseReceipt>();
  const handles = new Map<string, string>();
  const workHandles = new Map<string, { name: string; size: number }>();
  let location: string | undefined;
  let custody: string | undefined;
  let offline = false;
  // One synthetic mark. As on the server it is bound to the report revision,
  // and the stamp is this channel's tag of (version, revision, saved token).
  let saved: { revision: number; position: number; token: string } | undefined;
  let repeat: { stamp: string; position: number; token: string } | undefined;
  const stamps = new Map<string, string>();
  const probe = {
    posted: 0, changes: 0, marks: 0,
    offline() { offline = true; },
    revoke() { records.delete(card.id); },
    comment() {
      const value = records.get(card.id);
      if (value) records.set(card.id, advance(value, 'comment', 'Synthetic web comment'));
    },
    markElsewhere(position: number) {
      const value = records.get(card.id);
      if (value) saved = { revision: value.card.revision, position, token: crypto.randomUUID() };
    },
  };
  const visible = (view: CaseView) => saved?.revision === view.card.revision ? saved : undefined;
  function stampOf(view: CaseView): string {
    const key = JSON.stringify([view.card.version, view.card.revision, visible(view)?.token ?? null]);
    let stamp = stamps.get(key);
    if (!stamp) {
      stamp = crypto.randomUUID();
      stamps.set(key, stamp);
    }
    return stamp;
  }
  const mark = (view: CaseView): CaseBookmark => ({ caseId: view.card.id, version: view.card.version,
    revision: view.card.revision, position: visible(view)?.position ?? null, stamp: stampOf(view) });
  function markable(id: string, version: number, revision: number): CaseView {
    // The host refuses an undeclared family before any request.
    if (!bookmarks) refuse('feature-unavailable');
    const view = get(id);
    if (view.card.version !== version || view.card.revision !== revision) refuse('case-changed');
    if (!view.rows?.length) refuse('not-found');
    return view;
  }
  last = probe;
  const get = (id: string) => records.get(id) ?? refuse('not-found');
  const command = <K extends keyof CaseRequests>(key: K, read: (r: CaseRequests[K], owner: string) => unknown): LabHandlers =>
    ({ [commands[key]]: async (args) => {
      await gate(commands[key]);
      const request = args.request as CaseRequests[K] & { fence: HostFenceV1 };
      const { fence } = admit(request);
      if (custody !== fence.custodyStamp) {
        handles.clear();
        workHandles.clear();
        custody = fence.custodyStamp;
      }
      if (location !== fence.location) {
        records.clear();
        workFeeds.clear();
        receipts.clear();
        handles.clear();
        workHandles.clear();
        saved = repeat = undefined;
        stamps.clear();
        location = fence.location;
        records.set(card.id, sample(card));
        if (workCases) {
          records.set(workId, seedWorkView());
          workFeeds.set(workId, seedWorkFeed());
        }
        if (mode === 'uncertain') restoreFixture(location);
      }
      return { protocol: 2, fence, data: read(request, fence.location) };
    } });
  // Persist only the synthetic receipt for the reload check, never the user-entered text.
  const key = (owner: string, requestId: string) => JSON.stringify(['lab.case-receipt', owner, requestId]);
  function restoreFixture(owner: string) {
    const prefix = JSON.stringify(['lab.case-receipt', owner]).slice(0, -1) + ',';
    const saved: CaseReceipt[] = [];
    for (const name of Object.keys(sessionStorage)) {
      if (!name.startsWith(prefix)) continue;
      const raw = sessionStorage.getItem(name);
      if (raw) saved.push(JSON.parse(raw) as CaseReceipt);
    }
    for (const receipt of saved.sort((a, b) => a.version - b.version)) {
      const current = records.get(receipt.caseId);
      if (!current || current.card.version + 1 !== receipt.version) continue;
      const action = receipt.state === 'approved' ? 'approve' : receipt.state === 'returned' ? 'reject' : 'comment';
      const restored = advance(current, action, null);
      records.set(current.card.id, { ...restored, receiptId: receipt.receiptId });
    }
  }
  const workCommand = <K extends keyof WorkCaseRequests>(key: K, read: (r: WorkCaseRequests[K]) => unknown): LabHandlers =>
    ({ [workCommands[key]]: async (args) => {
      await gate(workCommands[key]);
      const request = args.request as WorkCaseRequests[K] & { fence: HostFenceV1 };
      const { fence } = admit(request);
      if (!workCases) refuse('feature-unavailable');
      if (custody !== fence.custodyStamp) {
        handles.clear();
        workHandles.clear();
        custody = fence.custodyStamp;
      }
      return { protocol: 1, fence, data: read(request) };
    } });
  const makeWorkEntry = (
    sequence: number,
    caseVersion: number,
    revision: number,
    scope: WorkCaseFeed['scope'],
    body: string | null,
    refInput: WorkReferenceInput | undefined,
    mat: WorkMaterial | null,
  ): WorkEntry => {
    if (refInput) {
      return {
        id: crypto.randomUUID(), sequence, caseVersion, revision, isOwnAuthor: true,
        entryKind: 'reference', originKind: refInput.kind, accessScope: 'department', status: 'available', atUtc: at,
        body, material: null,
        reference: {
          originKind: refInput.kind, id: refInput.id,
          revision: 'revision' in refInput ? refInput.revision : 1,
          position: 'position' in refInput ? (refInput.position ?? null) : null,
          status: 'available', title: 'Synthetic department reference',
          text: 'Synthetic live-checked content.', format: 'pdf', from: '2026-01-01', through: null,
          sourceHash: 'd'.repeat(64), row: null, fact: null, report: null,
        },
      };
    }
    if (mat) {
      return {
        id: crypto.randomUUID(), sequence, caseVersion, revision, isOwnAuthor: true,
        entryKind: 'material', originKind: 'case_material', accessScope: scope, status: 'available', atUtc: at,
        body, reference: null, material: mat,
      };
    }
    return {
      id: crypto.randomUUID(), sequence, caseVersion, revision, isOwnAuthor: true,
      entryKind: 'message', originKind: 'manual', accessScope: scope, status: 'available', atUtc: at,
      body, reference: null, material: null,
    };
  };
  return {
    ...workCommand('feed', ({ id }) => workFeeds.get(id) ?? refuse('not-found')),
    ...workCommand('pick', () => {
      const handle = crypto.randomUUID().replaceAll('-', '').slice(0, 22);
      const picked = { name: 'Synthetic-attachment.pdf', size: 1024 };
      workHandles.set(handle, picked);
      return { handle, ...picked };
    }),
    ...workCommand('release', ({ handle }) => { workHandles.delete(handle); return null; }),
    ...workCommand('save', ({ id, materialId, version, sha256 }) => {
      const current = workFeeds.get(id) ?? refuse('not-found');
      if (current.version !== version || !current.materials.some((m) => m.id === materialId && m.sha256 === sha256)) {
        refuse('case-changed');
      }
      return true;
    }),
    ...workCommand('create', (request) => {
      const existing = receipts.get(request.requestId);
      if (existing) return existing;
      if (request.deskVersion !== 7) refuse('case-changed');
      let mat: WorkMaterial | null = null;
      if (request.materialHandle) {
        const picked = workHandles.get(request.materialHandle);
        if (!picked) refuse('file-changed');
        mat = {
          id: crypto.randomUUID(), revision: 1, isOwnAuthor: true, name: picked.name,
          contentType: 'application/pdf', sizeBytes: picked.size, sha256: 'e'.repeat(64), atUtc: at,
        };
      }
      const newId = crypto.randomUUID();
      const newCard: NanoCloudCaseCardV1 = {
        id: newId, title: request.title, version: 1, revision: 1, state: 'open',
        updatedAtUtc: at, canDecide: false, independent: false, responsibility: 'owner', kind: 'work',
      };
      records.set(newId, {
        card: newCard, deskVersion: 7, untilUtc: null, credits: null, actions: ['comment'],
        rows: null, files: [], question: null, decisionId: null, receiptId: null,
        history: [{ version: 1, revision: 1, action: 'created', atUtc: at, note: null }], summary: null,
      });
      workFeeds.set(newId, {
        caseId: newId, deskVersion: 7, version: 1, revision: 1, kind: 'work', scope: request.scope,
        state: 'open', isCreator: true, isSubstitute: false, untilUtc: null,
        entries: [makeWorkEntry(1, 1, 1, request.scope, request.message ?? null, request.reference, mat)],
        materials: mat ? [mat] : [], actions: ['append', 'comment'],
      });
      const answer: CaseReceipt = { caseId: newId, version: 1, state: 'open', requestId: request.requestId, receiptId: null };
      receipts.set(request.requestId, answer);
      return answer;
    }),
    ...workCommand('append', (request) => {
      const existing = receipts.get(request.requestId);
      if (existing) return existing;
      const current = workFeeds.get(request.id) ?? refuse('not-found');
      const view = get(request.id);
      if (request.deskVersion !== 7 || current.version !== request.version) refuse('case-changed');
      let mat: WorkMaterial | null = null;
      if (request.materialHandle) {
        const picked = workHandles.get(request.materialHandle);
        if (!picked) refuse('file-changed');
        mat = {
          id: crypto.randomUUID(), revision: current.revision + 1, isOwnAuthor: true, name: picked.name,
          contentType: 'application/pdf', sizeBytes: picked.size, sha256: 'f'.repeat(64), atUtc: at,
        };
      }
      const nextVersion = current.version + 1;
      const nextRevision = mat ? current.revision + 1 : current.revision;
      const nextEntry = makeWorkEntry(
        current.entries.length + 1, nextVersion, nextRevision, current.scope,
        request.message ?? null, request.reference, mat,
      );
      workFeeds.set(request.id, {
        ...current, version: nextVersion, revision: nextRevision,
        entries: [...current.entries, nextEntry],
        materials: mat ? [...current.materials, mat] : current.materials,
      });
      records.set(request.id, {
        ...view,
        card: { ...view.card, version: nextVersion, revision: nextRevision, updatedAtUtc: at },
        history: [...view.history, { version: nextVersion, revision: nextRevision, action: 'entry-added', atUtc: at, note: null }],
      });
      const answer: CaseReceipt = { caseId: request.id, version: nextVersion, state: 'open', requestId: request.requestId, receiptId: null };
      receipts.set(request.requestId, answer);
      return answer;
    }),
    ...command('desk', () => {
      if (offline) { offline = false; refuse('offline'); }
      return {
        deskVersion: 7,
        canCreate: mode !== 'work',
        ...(workCases ? { canCreateWork: true } : {}),
        canUseDepartment: true,
        cases: [...records.values()].map((item) => item.card),
      };
    }),
    ...command('view', ({ id }) => get(id)),
    ...command('changes', ({ id, after }) => {
      probe.changes++;
      const view = get(id);
      const delta = view.history.slice(after);
      const reload = delta.some((entry) => entry.action !== 'comment');
      return { caseId: id, afterVersion: after, version: view.card.version, revision: view.card.revision,
        deskVersion: 7, reload, entries: reload ? [] : delta };
    }),
    ...command('sources', ({ id, position, version }) => {
      const view = get(id);
      const row = view.rows?.[position - 1];
      if (!row || view.card.version !== version) refuse('case-changed');
      const base = { service: row.service, from: row.date, through: null };
      return { caseId: id, version, revision: view.card.revision,
        invoice: { position, fact: { ...base, quantity: row.quantity, billed: row.billed, reference: row.reference, rate: null, edition: null, clause: null } },
        tariffs: [{ position: 4, fact: { ...base, quantity: null, billed: null, reference: null, rate: row.rate, edition: row.edition, clause: row.clause } }] };
    }),
    ...command('bookmark', ({ id, version, revision }) => mark(markable(id, version, revision))),
    ...command('mark', ({ id, version, revision, position, stamp }) => {
      probe.marks++;
      const view = markable(id, version, revision);
      if (!Number.isInteger(position) || position < 1 || position > (view.rows?.length ?? 0)) refuse('invalid-case');
      // The same command again returns the same mark, even after the first one was applied.
      if (repeat && repeat.stamp === stamp && repeat.position === position && visible(view)?.token === repeat.token) return mark(view);
      if (stamp !== stampOf(view)) refuse('case-changed');
      saved = { revision: view.card.revision, position, token: crypto.randomUUID() };
      repeat = { stamp, position, token: saved.token };
      return mark(view);
    }),
    ...command('pick', ({ table }) => {
      const handle = crypto.randomUUID().replaceAll('-', '').slice(0, 22);
      handles.set(handle, table);
      return { name: table + '.csv', size: 82, handle };
    }),
    ...command('release', ({ handle }) => { handles.delete(handle); return null; }),
    ...command('save', ({ id, version, fileId, sha256 }) => {
      const current = get(id);
      if (version !== current.card.version || !current.files.some((f) => f.id === fileId && f.sha256 === sha256)) refuse('case-changed');
      return true;
    }),
    ...command('receipt', ({ requestId }, owner) => {
      if (mode === 'unresolved') refuse('not-found');
      const item = receipts.get(requestId);
      if (item) return item;
      const raw = mode === 'uncertain' ? sessionStorage.getItem(key(owner, requestId)) : null;
      if (!raw) refuse('not-found');
      return JSON.parse(raw) as unknown;
    }),
    ...command('post', ({ command: request }, owner) => {
      probe.posted++;
      if (mode === 'changed' || request.deskVersion !== 7) refuse('case-changed');
      if ('inputs' in request && (handles.get(request.inputs.invoices) !== 'invoices'
        || handles.get(request.inputs.tariffs) !== 'tariffs')) refuse('file-changed');
      const old = request.action === 'create' ? sample({ ...card, id: crypto.randomUUID(), title: request.title }) : get(request.id);
      if (request.action !== 'create' && (old.card.version !== request.version || !old.actions.includes(request.action)
        || ('decisionId' in request && old.decisionId !== request.decisionId))) refuse('case-changed');
      const next = advance(old, request.action, 'note' in request ? request.note : null);
      records.set(next.card.id, next);
      const answer: CaseReceipt = { requestId: request.requestId, caseId: next.card.id, state: next.card.state,
        version: next.card.version, receiptId: next.receiptId };
      receipts.set(answer.requestId, answer);
      if (mode === 'uncertain') sessionStorage.setItem(key(owner, answer.requestId), JSON.stringify(answer));
      if (mode === 'uncertain' || mode === 'unresolved') refuse('unconfirmed');
      return answer;
    }),
  };
}
