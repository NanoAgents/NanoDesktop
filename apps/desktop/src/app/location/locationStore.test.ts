import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NanoAccountStatusV1 } from '../../../../../contracts/nano-account-v1';
import { LOCAL_LOCATION_KEY_V1, workLocationKeyV1, type CloudLocationContextV1 } from '../../../../../contracts/work-location-v1';
import { WorkLocationStore, type CloudContextSource } from './locationStore.svelte';
import { locationStorageKey } from './locationStorage';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

const PERSONAL: CloudLocationContextV1 = {
  location: { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' },
  accountGeneration: 2,
  families: [{ id: 'conversations', version: 1 }],
  custodyStamp: 'AAAAAAAAAAAAAAAAAAAAAA',
};
const TEAM: CloudLocationContextV1 = {
  ...PERSONAL,
  location: { ...PERSONAL.location, workspaceId: 'ws_synthetic02', profileId: 'prf_202' },
  custodyStamp: 'BBBBBBBBBBBBBBBBBBBBBB',
};
const PERSONAL_KEY = workLocationKeyV1(PERSONAL.location);
const TEAM_KEY = workLocationKeyV1(TEAM.location);

/** Who is signed in: what the host's status shows of them (never an account id) and the device of their credential. */
interface Person {
  readonly displayName: string;
  readonly email: string;
  readonly device: string;
}
const ME: Person = { displayName: 'Synthetic Person', email: 'synthetic@example.test', device: 'dev_synthetic01' };

let revision = 0;
function status(state: NanoAccountStatusV1['state'], workspace: string | null = 'ws_synthetic01', cloud = true, person: Person = ME): NanoAccountStatusV1 {
  revision += 1;
  const signedIn = state === 'signed-in' || state === 'offline' || state === 'expired';
  return {
    protocol: 1,
    revision,
    state,
    server: { origin: 'https://nano.invalid', development: true },
    user: signedIn ? { displayName: person.displayName, email: person.email } : null,
    // The host learns the device from `GET /me` and forgets it on expiry and sign-out (`forget_account`).
    device: state === 'signed-in' || state === 'offline' ? { id: person.device, name: 'Synthetic device' } : null,
    workspaces: [],
    selectedWorkspaceId: signedIn ? workspace : null,
    entitlements: state === 'signed-in'
      ? ({ features: { localAgent: true, cloud, dictation: false, imageGeneration: false, voice: false, avatars: false }, modes: [] } as unknown as NanoAccountStatusV1['entitlements'])
      : null,
    usage: null,
    capabilities: null,
    credentialStore: null,
    busy: false,
    lastError: null,
  };
}

interface Reads {
  readonly source: CloudContextSource;
  readonly reads: () => number;
  answer(context: CloudLocationContextV1 | null): void;
}

/** A context source whose answers the test releases, in order. */
function source(): Reads {
  let reads = 0;
  const waiting: ((context: CloudLocationContextV1 | null) => void)[] = [];
  return {
    source: {
      context: () => {
        reads += 1;
        return new Promise((resolve) => waiting.push(resolve));
      },
    },
    reads: () => reads,
    answer: (context) => waiting.shift()?.(context),
  };
}

const loadCounts = new WeakMap<WorkLocationStore, () => number>();

function store(reads: Reads, onSignOut = vi.fn()): WorkLocationStore {
  let loads = 0;
  const location = new WorkLocationStore({
    loadClient: () => {
      loads += 1;
      return Promise.resolve(reads.source);
    },
    onSignOut,
  });
  loadCounts.set(location, () => loads);
  location.start();
  return location;
}

const loads = (location: WorkLocationStore): number => loadCounts.get(location)?.() ?? 0;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('work location store', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('offers exactly this computer and requests nothing before a status, signed out, in safe mode or without the entitlement', async () => {
    const reads = source();
    const location = store(reads);
    for (const [next, safe] of [
      [undefined, false],
      [status('signed-out'), false],
      [status('signing-in'), false],
      [status('signed-in'), true],
      [status('signed-in', 'ws_synthetic01', false), false],
      [status('signed-in', null), false],
      [status('offline'), false],
      [status('expired'), false],
      [status('unsupported'), false],
    ] as const) {
      location.observe(next, safe);
      await flush();
      expect(location.available).toEqual([{ kind: 'local' }]);
      expect(location.view).toBe('local');
    }
    expect(loads(location)).toBe(0);
    expect(reads.reads()).toBe(0);
  });

  it('reads the context once for an eligible status and offers its cloud', async () => {
    const reads = source();
    const location = store(reads);
    const signedIn = status('signed-in');
    location.observe(signedIn, false);
    location.observe(signedIn, false);
    location.observe({ ...signedIn, revision: signedIn.revision + 1, busy: true }, false);
    await flush();
    expect(reads.reads()).toBe(1);
    reads.answer(PERSONAL);
    await flush();
    expect(location.available.map(workLocationKeyV1)).toEqual([LOCAL_LOCATION_KEY_V1, PERSONAL_KEY]);
    expect(location.cloudFence).toEqual({ location: PERSONAL_KEY, accountGeneration: 2, custodyStamp: PERSONAL.custodyStamp });
    // Offering a cloud never moves the shell there.
    expect(location.view).toBe('local');
  });

  it('drops a context answer of an older status', async () => {
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in', 'ws_synthetic01'), false);
    await flush();
    location.observe(status('signed-in', 'ws_synthetic02'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    expect(location.offered).toBeUndefined();
    reads.answer(TEAM);
    await flush();
    expect(location.cloudLocation).toEqual(TEAM.location);
  });

  it('shows a chosen cloud and returns to this computer; choosing an unoffered location does nothing', async () => {
    const reads = source();
    const location = store(reads);
    expect(location.select(PERSONAL_KEY)).toBe(false);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    const generation = location.ownerGeneration;
    const cloudGeneration = location.cloudOwnerGeneration;
    expect(location.select(PERSONAL_KEY)).toBe(true);
    expect(location.view).toBe('cloud');
    expect(location.ownerGeneration).toBe(generation + 1);
    expect(location.cloudOwnerGeneration).toBe(cloudGeneration);
    location.showLocal();
    expect(location.view).toBe('local');
    expect(location.ownerGeneration).toBe(generation + 2);
    expect(location.cloudOwnerGeneration).toBe(cloudGeneration);
    location.select(PERSONAL_KEY);
    expect(location.cloudOwnerGeneration).toBe(cloudGeneration);
    expect(reads.reads(), 'switching presentation does not read a new cloud owner').toBe(1);
  });

  it('ends cloud custody on account loss even when presentation already became local, and a later same-account context is a new owner', async () => {
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    const bound = location.cloudOwnerGeneration;
    location.observe(status('signed-in'), false);
    expect(location.cloudOwnerGeneration, 'a credit/status refresh retains the cloud owner').toBe(bound);
    expect(reads.reads()).toBe(1);
    location.observe(status('expired'), false);
    expect(location.offered).toBeUndefined();
    expect(location.cloudOwnerGeneration).toBeGreaterThan(bound);
    const ended = location.cloudOwnerGeneration;
    location.observe(status('signed-in'), false);
    await flush();
    const rotated = { ...PERSONAL, custodyStamp: 'CCCCCCCCCCCCCCCCCCCCCC' };
    reads.answer(rotated);
    await flush();
    expect(location.cloudOwnerGeneration).toBeGreaterThan(ended);
    expect(location.offered).toEqual(rotated);
    expect(location.cloudFence?.custodyStamp).toBe(rotated.custodyStamp);
  });

  it('a pending cloud restore leaves an editor that became dirty on this computer open', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'piui.location.v1:selected': JSON.stringify(PERSONAL_KEY) }));
    const reads = source();
    let dirty = false;
    const location = new WorkLocationStore({ loadClient: async () => reads.source, canRestore: () => !dirty });
    location.start();
    location.observe(status('signed-in'), false);
    await flush();
    dirty = true;
    reads.answer(PERSONAL);
    await flush();
    expect(location.offered).toEqual(PERSONAL);
    expect(location.view).toBe('local');
  });

  it('shows the cloud of the last run again only for a fresh context of exactly that owner', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'piui.location.v1:selected': JSON.stringify(PERSONAL_KEY) }));
    const reads = source();
    const location = store(reads);
    expect(location.view).toBe('local');
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(TEAM);
    await flush();
    expect(location.view, 'another owner is not restored').toBe('local');
    expect(location.offered, 'the workspace differs from the current status').toBeUndefined();

    const second = source();
    const restored = store(second);
    expect(restored.view, 'nothing is shown before the host reported the owner').toBe('local');
    restored.observe(status('signed-in'), false);
    await flush();
    second.answer(PERSONAL);
    await flush();
    expect(restored.view).toBe('cloud');
    expect(restored.cloudLocation).toEqual(PERSONAL.location);
  });

  it('does not restore the last cloud once the person navigated', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'piui.location.v1:selected': JSON.stringify(PERSONAL_KEY) }));
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in'), false);
    location.settle();
    await flush();
    reads.answer(PERSONAL);
    await flush();
    expect(location.view).toBe('local');
  });

  it('never shows the old owner when the shown cloud changes workspace: it waits for the new context', async () => {
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in', 'ws_synthetic01'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    location.select(PERSONAL_KEY);
    location.observe(status('signed-in', 'ws_synthetic02'), false);
    expect(location.view).toBe('cloud-pending');
    expect(location.offered).toBeUndefined();
    await flush();
    reads.answer(TEAM);
    await flush();
    expect(location.view).toBe('cloud');
    expect(location.cloudLocation).toEqual(TEAM.location);
  });

  it('a stale refusal reads the context again; without one the shell shows this computer', async () => {
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    location.select(PERSONAL_KEY);
    location.refreshContext();
    expect(location.view).toBe('cloud-pending');
    await flush();
    expect(reads.reads()).toBe(2);
    reads.answer(null);
    await flush();
    expect(location.view).toBe('local');
    expect(location.available).toEqual([{ kind: 'local' }]);
  });

  it('offline preserves drafts and explicit sign-out clears only the verified account across workspaces', async () => {
    const otherAccount = '["cloud","usr_other02","ws_other","prf_9"]';
    const values = {
      [locationStorageKey(PERSONAL_KEY, 'cloud.drafts')]: '{"new":"Synthetic draft"}',
      [locationStorageKey(TEAM_KEY, 'cloud.route')]: '{"name":"home"}',
      [locationStorageKey(otherAccount, 'cloud.drafts')]: '{"new":"Another account"}',
      ['piui.shell.drafts.v1']: '{"new-chat":"Local draft"}',
    };
    const storage = memoryStorage(values);
    vi.stubGlobal('localStorage', storage);
    const onSignOut = vi.fn();
    const reads = source();
    const location = store(reads, onSignOut);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    location.select(PERSONAL_KEY);
    expect(location.view).toBe('cloud');

    location.observe(status('offline'), false);
    expect(location.view).toBe('local');
    expect(onSignOut).not.toHaveBeenCalled();
    for (const [key, value] of Object.entries(values)) expect(storage.getItem(key), key).toBe(value);

    location.observe(status('signed-out'), false);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(location.offered).toBeUndefined();
    expect(location.view).toBe('local');
    expect(storage.getItem(locationStorageKey(PERSONAL_KEY, 'cloud.drafts'))).toBeNull();
    expect(storage.getItem(locationStorageKey(TEAM_KEY, 'cloud.route'))).toBeNull();
    expect(storage.getItem('piui.location.v1:selected')).toBeNull();
    for (const key of [locationStorageKey(otherAccount, 'cloud.drafts'), 'piui.shell.drafts.v1']) {
      expect(storage.getItem(key)).toBe(values[key]);
    }
  });

  it('sign-out cancels writes before removing the verified account’s selection and drafts', async () => {
    const otherAccount = '["cloud","usr_other02","ws_other","prf_9"]';
    const values = {
      [locationStorageKey(PERSONAL_KEY, 'cloud.drafts')]: '{"new":"Synthetic draft"}',
      [locationStorageKey(otherAccount, 'cloud.drafts')]: '{"new":"Another account"}',
      ['piui.shell.drafts.v1']: '{"new-chat":"Local draft"}',
    };
    const storage = memoryStorage(values);
    vi.stubGlobal('localStorage', storage);
    const onSignOut = vi.fn();
    const reads = source();
    const location = store(reads, onSignOut);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    expect(location.select(PERSONAL_KEY)).toBe(true);
    expect(location.view).toBe('cloud');
    const writes = vi.spyOn(storage, 'setItem');
    const removals = vi.spyOn(storage, 'removeItem');

    location.observe(status('signed-out'), false);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(location.view).toBe('local');
    expect(location.offered).toBeUndefined();
    expect(writes).not.toHaveBeenCalled();
    expect(removals).toHaveBeenCalledTimes(2);
    expect(storage.getItem('piui.location.v1:selected')).toBeNull();
    expect(storage.getItem(locationStorageKey(PERSONAL_KEY, 'cloud.drafts'))).toBeNull();
    for (const key of [locationStorageKey(otherAccount, 'cloud.drafts'), 'piui.shell.drafts.v1']) {
      expect(storage.getItem(key)).toBe(values[key]);
    }
  });

  it('recognizes a sign-out against a status seen before its chunk loaded and reads nothing for that status', async () => {
    // An earlier run showed this account's cloud last.
    await earlierRun();
    const storage = localStorage;
    storage.setItem('piui.location.v1:selected', JSON.stringify(PERSONAL_KEY));
    const onSignOut = vi.fn();
    const reads = source();
    const location = store(reads, onSignOut);
    location.seen(status('signed-in'));
    await flush();
    expect(reads.reads()).toBe(0);
    location.observe(status('signed-out'), false);
    await flush();
    expect(reads.reads()).toBe(0);
    expect(loads(location)).toBe(0);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    // Nothing stored is touched here: the host-verified cleanup forgets the account's values.
    expect(storage.getItem(locationStorageKey(PERSONAL_KEY, 'cloud.drafts'))).toBe(SAVED);
    expect(JSON.parse(storage.getItem('piui.location.v1:selected') ?? 'null')).toBe(PERSONAL_KEY);
  });

  it('an older status never replaces a newer one', async () => {
    const reads = source();
    const location = store(reads);
    const older = status('signed-out');
    const newer = status('signed-in');
    location.observe(newer, false);
    location.observe(older, false);
    await flush();
    expect(reads.reads()).toBe(1);
  });
});

const PERSONAL_DRAFTS = locationStorageKey(PERSONAL_KEY, 'cloud.drafts');
const SAVED = '{"new":"Synthetic draft"}';

/**
 * One earlier run of the app: the host reported this person's cloud context, a
 * draft was saved in it, and the person went back to this computer.
 */
async function earlierRun(person: Person = ME, context: CloudLocationContextV1 = PERSONAL): Promise<void> {
  const reads = source();
  const location = store(reads);
  location.observe(status('signed-in', context.location.workspaceId, true, person), false);
  await flush();
  reads.answer(context);
  await flush();
  localStorage.setItem(locationStorageKey(workLocationKeyV1(context.location), 'cloud.drafts'), SAVED);
  location.select(workLocationKeyV1(context.location));
  location.showLocal();
  location.dispose();
}

describe('work location store: sign-out after a restart', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('on this computer, a sign-out before the cloud context arrived removes nothing stored itself, and its late answer shows and asks nothing', async () => {
    await earlierRun();
    expect(localStorage.getItem(PERSONAL_DRAFTS)).toBe(SAVED);
    expect(JSON.parse(localStorage.getItem('piui.location.v1:selected') ?? 'null')).toBe(LOCAL_LOCATION_KEY_V1);
    const reads = source();
    const onSignOut = vi.fn();
    const location = store(reads, onSignOut);
    location.observe(status('signed-in'), false);
    await flush();
    expect(reads.reads(), 'the context read is pending').toBe(1);
    location.observe(status('signed-out'), false);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(PERSONAL_DRAFTS), 'no verified owner was observed this run').toBe(SAVED);
    // Its late answer shows nothing and asks nothing.
    reads.answer(PERSONAL);
    await flush();
    expect(location.offered).toBeUndefined();
    expect(reads.reads()).toBe(1);
  });

  it('removes the account record an earlier build kept for its sign-out, unread', () => {
    localStorage.setItem('piui.location.v1:confirmed-account', JSON.stringify({ origin: 'https://nano.invalid', deviceId: 'dev_synthetic01', accountId: 'usr_synthetic01' }));
    const location = store(source());
    expect(localStorage.getItem('piui.location.v1:confirmed-account')).toBeNull();
    location.dispose();
  });

  it('a new credential of the same person reads the context again', async () => {
    const reads = source();
    const location = store(reads);
    location.observe(status('signed-in'), false);
    await flush();
    reads.answer(PERSONAL);
    await flush();
    location.observe(status('signed-in', 'ws_synthetic01', true, { ...ME, device: 'dev_synthetic03' }), false);
    await flush();
    expect(reads.reads()).toBe(2);
  });

  it('a local sign-out in safe mode is recognized in memory, touches nothing stored and reads nothing', async () => {
    await earlierRun();
    localStorage.setItem('piui.location.v1:selected', JSON.stringify(PERSONAL_KEY));
    const reads = source();
    const onSignOut = vi.fn();
    const location = store(reads, onSignOut);
    location.observe(status('signed-out'), true);
    location.observe(status('signed-out'), true);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(PERSONAL_DRAFTS), 'safe mode did not verify a cloud owner').toBe(SAVED);
    expect(reads.reads()).toBe(0);
    expect(loads(location)).toBe(0);
  });
});
