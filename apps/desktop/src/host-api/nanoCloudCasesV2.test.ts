import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostFence, LOCAL_LOCATION, requestFence } from '../shared/location/workLocation';
import { cloudCaseActions, validReceipt } from './nanoCloudCasesV2';
import { caseJournal, blockedByPending } from '../app/cloud/caseJournal';
import { CaseBookmarkState, bookmarkNoteText } from '../app/cloud/caseBookmark.svelte';
import { forgetCloudStorage } from '../app/location/cloudStorageCleanup';
import { activeCaseLab, caseLab } from './lab/nanoCaseActionsFake';
import { cloudCasesRu } from '../features/locale/ru/cloudCases';
import { NANO_CLOUD_CASES_COMMANDS_V2, type CasePost, type CaseRow, type CaseView } from '../../../../contracts/nano-cloud-cases-v2';
import { CLOUD_FAMILY_VERSIONS_V2 } from '../../../../contracts/work-location-v2';
import { parseCloudLocationContextV2 } from '../shared/location/cloudFamilies';
import type { HostInvoke } from './transport';

const fence = hostFence({ kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' }, 7, 'AAAAAAAAAAAAAAAAAAAAAA');
const other = hostFence({ kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_102' }, 7, 'BBBBBBBBBBBBBBBBBBBBBB');
const id = '3367985b-9dc7-41fa-9215-4b85622bc031';
const requestId = 'd77a60d5-14a7-4000-959a-5ba95e28e910';
const atUtc = '2026-12-17T09:00:00Z';
const card = { id, title: 'Invoice', version: 1, revision: 1, state: 'running', canDecide: false, independent: false, updatedAtUtc: atUtc };
const item = { version: 1, revision: 1, action: 'created', atUtc, note: 'Hello' };
const view: CaseView = { card, deskVersion: 7, actions: ['comment', 'stop'], history: [item], files: [], summary: null,
  decisionId: null, question: null, receiptId: null, untilUtc: null, credits: null, rows: null };
const receipt = { caseId: id, requestId, version: 2, state: 'running', receiptId: null };
const command: CasePost = { id, version: 1, deskVersion: 7, action: 'comment', requestId, note: 'Private draft' };

function setup(data: unknown) {
  let generation = 2;
  const calls: string[] = [];
  const invoke: HostInvoke = async <T>(key: string) => {
    calls.push(key);
    return { protocol: 2, fence, data } as T;
  };
  return { calls, client: cloudCaseActions(() => requestFence(fence, generation), invoke), move: () => generation++ };
}

describe('native case actions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects untrusted fields and does not create a decision out of missing data', async () => {
    expect(await setup(view).client.view(id)).toEqual(view);
    for (const data of [{ ...view, decisionToken: 'no' }, { ...view, actions: ['approve'] },
      { ...view, history: [] }, { ...view, credits: 2 }, { ...view, untilUtc: 'yesterday' }]) {
      await expect(setup(data).client.view(id)).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    const local = cloudCaseActions(() => requestFence(hostFence(LOCAL_LOCATION, null), 1));
    await expect(local.post(command)).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('accepts continuous comments only, under the exact authorization stamp', async () => {
    const data = { caseId: id, afterVersion: 1, version: 2, revision: 1, deskVersion: 7, reload: false,
      entries: [{ ...item, version: 2, action: 'comment' }] };
    expect(await setup(data).client.changes(view)).toEqual(data);
    for (const bad of [{ ...data, entries: [] }, { ...data, entries: [{ ...item, version: 2, action: 'transfer' }] },
      { ...data, deskVersion: 8 }, { ...data, caseId: requestId }]) {
      await expect(setup(bad).client.changes(view)).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    const { client, move } = setup(data);
    const waiting = client.changes(view);
    move();
    await expect(waiting).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('matches the original request, case, version and decision outcome', async () => {
    const { client, calls } = setup(receipt);
    expect(await client.post(command)).toEqual(receipt);
    expect(await client.receipt(requestId)).toEqual(receipt);
    expect(calls).toEqual(['nano_cloud_case_post_v2', 'nano_cloud_case_receipt_v2']);
    for (const wrong of [{ ...receipt, caseId: requestId }, { ...receipt, requestId: id }, { ...receipt, version: 1 }]) {
      await expect(setup(wrong).client.post(command)).rejects.toMatchObject({ code: 'unconfirmed' });
    }
    expect(validReceipt({ ...command, action: 'approve' }, receipt)).toBe(false);
    expect(validReceipt({ ...command, action: 'approve' }, { ...receipt, state: 'approved', receiptId: id })).toBe(true);
  });

  it('disposes only the original selection after teardown, including a late picker result', async () => {
    const handle = 'a'.repeat(22);
    let mounted = true;
    const calls: string[] = [];
    const invoke: HostInvoke = async <T>(key: string) => {
      calls.push(key);
      const data = key === 'nano_cloud_case_pick_v2' ? { handle, name: 'invoice.csv', size: 10 } : null;
      return { protocol: 2, fence, data } as T;
    };
    const client = cloudCaseActions(() => mounted ? requestFence(fence, 2) : undefined, invoke);
    await client.pick('invoices');
    mounted = false;
    await client.release('arbitrary');
    await client.release(handle);
    await client.release(handle);
    mounted = true;
    const late = client.pick('tariffs');
    mounted = false;
    await expect(late).rejects.toMatchObject({ code: 'stale-fence' });
    expect(calls).toEqual(['nano_cloud_case_pick_v2', 'nano_cloud_case_release_v2', 'nano_cloud_case_pick_v2', 'nano_cloud_case_release_v2']);
  });

  it('persists only recovery identifiers for this owner and keeps stop independent', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() { return values.size; },
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (i: number) => Array.from(values.keys())[i] ?? null,
    });
    const journal = caseJournal(fence.location);
    const saved = journal.reserve(command);
    expect(saved).toEqual([{ requestId, action: 'comment', id, version: 1 }]);
    expect(JSON.stringify([...values])).not.toContain(command.note);
    expect(caseJournal(fence.location).read()).toEqual(saved);
    expect(caseJournal(other.location).read()).toEqual([]);
    expect(journal.reserve({ ...command, requestId: id })).toBeUndefined();
    expect(blockedByPending(saved!, 'stop', id)).toBe(false);
    forgetCloudStorage('usr_synthetic01');
    expect(journal.read()).toEqual([]);
    vi.stubGlobal('localStorage', undefined);
    expect(journal.reserve(command)).toBeUndefined();
  });
});

describe('continue from this line', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stamp = '0f8f3b1e-5a3c-4c55-9d7e-2b1a6c4d8e90';
  const line: CaseRow = { reference: 'A-1', date: '2026-12-12', service: 'City', quantity: '1', billed: '20',
    rate: '20', expected: '20', difference: '0', edition: null, clause: null, status: 'match' };
  const report: CaseView = { ...view, card: { ...card, version: 1, state: 'review' }, actions: ['comment'],
    rows: [line, { ...line, reference: 'A-2' }, { ...line, reference: 'A-3', status: 'over' }] };
  const saved = { caseId: id, version: 1, revision: 1, position: 2, stamp };

  function capture(data: unknown) {
    const sent: { key: string; request: unknown }[] = [];
    const invoke: HostInvoke = async <T>(key: string, args?: Record<string, unknown>) => {
      sent.push({ key, request: args?.request });
      return { protocol: 2, fence, data } as T;
    };
    return { sent, client: cloudCaseActions(() => requestFence(fence, 2), invoke) };
  }

  it('declares the family and its two commands without changing existing ones', () => {
    expect(CLOUD_FAMILY_VERSIONS_V2.businessbookmark).toEqual([1]);
    expect(NANO_CLOUD_CASES_COMMANDS_V2).toMatchObject({
      bookmark: 'nano_cloud_case_bookmark_v2', mark: 'nano_cloud_case_mark_v2', sources: 'nano_cloud_case_sources_v2' });
    // The whole v2 context stays readable when the host offers the pair.
    const context = parseCloudLocationContextV2({
      location: { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' },
      accountGeneration: 7,
      families: [{ id: 'conversations', version: 1 }, { id: 'business', version: 1 }, { id: 'business', version: 2 },
        { id: 'businessbookmark', version: 1 }],
      custodyStamp: 'AAAAAAAAAAAAAAAAAAAAAA',
    });
    expect(context?.families).toContainEqual({ id: 'businessbookmark', version: 1 });
  });

  it('accepts a mark only for the card and the full report on screen', async () => {
    const { client, sent } = capture(saved);
    expect(await client.bookmark(report)).toEqual(saved);
    expect(sent).toEqual([{ key: 'nano_cloud_case_bookmark_v2', request: { id, version: 1, revision: 1, fence } }]);
    expect(await capture({ ...saved, position: null }).client.bookmark(report)).toMatchObject({ position: null });
    for (const bad of [{ ...saved, caseId: requestId }, { ...saved, version: 2 }, { ...saved, revision: 2 },
      { ...saved, position: 0 }, { ...saved, position: 4 }, { ...saved, position: 1.5 },
      { ...saved, stamp: '00000000-0000-0000-0000-000000000000' }, { ...saved, ownerId: 83 }]) {
      await expect(capture(bad).client.bookmark(report)).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    // No report rows: nothing to read.
    const empty = capture(saved);
    await expect(empty.client.bookmark({ ...report, rows: [] })).rejects.toMatchObject({ code: 'invalid' });
    expect(empty.sent).toEqual([]);
  });

  it('saves one explicit full-report position with exactly the last stamp', async () => {
    const { client, sent } = capture(saved);
    expect(await client.mark(report, 2, stamp)).toEqual(saved);
    expect(sent).toEqual([{ key: 'nano_cloud_case_mark_v2', request: { id, version: 1, revision: 1, position: 2, stamp, fence } }]);
    await expect(client.mark(report, 3, stamp)).rejects.toMatchObject({ code: 'invalid-answer' });
    for (const [position, tag] of [[0, stamp], [4, stamp], [2, 'not-a-stamp'], [2, '00000000-0000-0000-0000-000000000000']] as const) {
      await expect(client.mark(report, position, tag)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(sent).toHaveLength(2);
  });

  function lab(bookmarks = true) {
    const gates = new Map<string, Promise<void>>();
    const labCard = { ...card, version: 3, state: 'review', canDecide: true };
    const handlers = caseLab('actions', labCard, (key) => gates.get(key) ?? Promise.resolve(),
      (request) => ({ fence: request.fence }), bookmarks);
    const calls: string[] = [];
    const invoke: HostInvoke = async <T>(key: string, args?: Record<string, unknown>) => {
      calls.push(key);
      return await handlers[key]!(args ?? {}) as T;
    };
    const client = cloudCaseActions(() => requestFence(fence, 2), invoke);
    const port = { client, problem: vi.fn(), reload: vi.fn() };
    return { calls, client, port, gates, probe: activeCaseLab()!, mark: new CaseBookmarkState(port) };
  }

  it('reads, saves, resolves a change from the web and forgets a lost card', async () => {
    const { client, port, probe, mark } = lab();
    const shown = await client.view(id);
    mark.sync(shown, true);
    await vi.waitFor(() => expect(mark.ready).toBe(true));
    expect(mark.position).toBeNull();
    expect(mark.note).toEqual({ kind: 'empty' });

    await mark.save(2);
    expect(mark.position).toBe(2);
    expect(mark.note).toEqual({ kind: 'saved', position: 2 });
    const marks = probe.marks;
    await mark.save(2);
    expect(probe.marks).toBe(marks);

    // The web marks row 1: this device's stamp is old, the save gets 409 and reads the new mark.
    probe.markElsewhere(1);
    await mark.save(1);
    expect(mark.note).toEqual({ kind: 'changed' });
    expect(mark.position).toBe(1);

    // "Go to line": read first, jump only to an unchanged position.
    expect(await mark.resume()).toBe(1);
    probe.markElsewhere(2);
    expect(await mark.resume()).toBeUndefined();
    expect(mark.position).toBe(2);
    expect(mark.note).toEqual({ kind: 'changed' });

    // A comment raises the case version: the old card is stale and is read again.
    probe.comment();
    await mark.refresh();
    expect(mark.position).toBeUndefined();
    expect(mark.note).toEqual({ kind: 'stale' });
    expect(port.reload).toHaveBeenCalledTimes(1);
    const next = await client.view(id);
    mark.sync(next, true);
    await vi.waitFor(() => expect(mark.ready).toBe(true));
    // The mark belongs to the report revision, not to the comment.
    expect(mark.position).toBe(2);

    // Handover or withdrawal: the mark and every control disappear at once.
    probe.revoke();
    await mark.refresh();
    expect(mark.shown).toBe(false);
    expect(mark.position).toBeUndefined();
    expect(port.reload).toHaveBeenCalledTimes(2);
    expect(port.problem).not.toHaveBeenCalled();
  });

  it('never flashes the mark for a reader and keeps it, without old data, during a background read', async () => {
    // A reader who is not the owner: the server answers 404. Nothing is shown before or after it.
    const reader = lab();
    const seen = await reader.client.view(id);
    reader.probe.revoke();
    let release: () => void = () => {};
    reader.gates.set('nano_cloud_case_bookmark_v2', new Promise<void>((resolve) => { release = () => resolve(); }));
    reader.mark.sync(seen, true);
    expect(reader.mark.busy).toBe(true);
    expect(reader.mark.shown).toBe(false);
    release();
    await vi.waitFor(() => expect(reader.mark.busy).toBe(false));
    expect(reader.mark.shown).toBe(false);
    expect(reader.port.reload).toHaveBeenCalledTimes(1);
    // A new comment reads the mark again (the server decides) but re-reads the case no more.
    await reader.mark.sync({ ...seen, card: { ...seen.card, version: seen.card.version + 1 } }, true);
    expect(reader.mark.shown).toBe(false);
    expect(reader.port.reload).toHaveBeenCalledTimes(1);

    // The owner: a comment keeps the group, but no earlier line and no stamp until the new read.
    const { client, probe, gates, mark } = lab();
    mark.sync(await client.view(id), true);
    await vi.waitFor(() => expect(mark.ready).toBe(true));
    await mark.save(2);
    probe.comment();
    gates.set('nano_cloud_case_bookmark_v2', new Promise<void>((resolve) => { release = () => resolve(); }));
    const reading = mark.sync(await client.view(id), true);
    expect(mark.shown).toBe(true);
    expect(mark.ready).toBe(false);
    expect(mark.position).toBeUndefined();
    await mark.save(1);
    expect(probe.marks).toBe(1);
    release();
    await reading;
    expect(mark.ready).toBe(true);
    expect(mark.position).toBe(2);
  });

  it('stays silent for an older server and drops a late answer of an ended screen', async () => {
    const old = lab(false);
    const shown = await old.client.view(id);
    old.mark.sync(shown, false);
    expect(old.mark.shown).toBe(false);
    expect(old.calls).toEqual(['nano_cloud_case_view_v2']);
    // Even a mistaken declaration ends quietly: the host refuses before any request.
    old.mark.sync(shown, true);
    await vi.waitFor(() => expect(old.mark.shown).toBe(false));
    expect(old.port.reload).not.toHaveBeenCalled();
    expect(old.mark.note).toBeUndefined();

    const late = lab();
    const pending = await late.client.view(id);
    let release: () => void = () => {};
    late.gates.set('nano_cloud_case_bookmark_v2', new Promise<void>((resolve) => { release = () => resolve(); }));
    late.mark.sync(pending, true);
    expect(late.mark.busy).toBe(true);
    late.mark.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late.mark.busy).toBe(false);
    expect(late.mark.position).toBeUndefined();
    expect(late.mark.shown).toBe(false);
  });

  it('sends a lost save once and turns off quietly on a node without the route', async () => {
    const sent: string[] = [];
    const refusals = new Map<string, string>();
    const invoke: HostInvoke = async <T>(key: string) => {
      sent.push(key);
      const code = refusals.get(key);
      if (code) throw { code };
      return { protocol: 2, fence, data: { ...saved, position: null } } as T;
    };
    const port = { client: cloudCaseActions(() => requestFence(fence, 2), invoke), problem: vi.fn(), reload: vi.fn() };
    const mark = new CaseBookmarkState(port);
    mark.sync(report, true);
    await vi.waitFor(() => expect(mark.ready).toBe(true));

    // No answer after the click: one POST, nothing shown as saved, no automatic repeat.
    refusals.set('nano_cloud_case_mark_v2', 'offline');
    await mark.save(2);
    expect(mark.position).toBeUndefined();
    expect(mark.note).toEqual({ kind: 'unverified' });
    await mark.save(2);
    expect(sent.filter((key) => key === 'nano_cloud_case_mark_v2')).toHaveLength(1);

    // A bare 404 reaches the WebView as `unsupported-server`: no message, no case re-read, no owner loss.
    refusals.set('nano_cloud_case_bookmark_v2', 'unsupported-server');
    await mark.refresh();
    expect(mark.shown).toBe(false);
    expect(mark.note).toBeUndefined();
    expect(port.reload).not.toHaveBeenCalled();
    expect(port.problem).not.toHaveBeenCalled();
    expect(sent.filter((key) => key === 'nano_cloud_case_mark_v2')).toHaveLength(1);
  });

  it('keeps the position in memory only and translates every message', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
    const { client, mark } = lab();
    mark.sync(await client.view(id), true);
    await vi.waitFor(() => expect(mark.ready).toBe(true));
    await mark.save(2);
    expect(values.size).toBe(0);
    for (const note of [{ kind: 'saved', position: 2 }, { kind: 'changed' }, { kind: 'empty' }, { kind: 'unverified' }, { kind: 'stale' }] as const) {
      expect(cloudCasesRu[bookmarkNoteText(note)[0]]).toBeTruthy();
    }
    for (const text of ['Continue from a line', 'Continue from this line · {0}', 'Marked · {0}', 'Go to line {0}', 'Refresh mark',
      'Line {0} is hidden by the filter or search. Choose All lines or clear the search.',
      'Showing from line {0}. Totals include the whole selection.', 'From the start']) {
      expect(cloudCasesRu[text]).toBeTruthy();
    }
  });
});
