import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloudAccountOf, forgetCloudStorage } from './cloudStorageCleanup';
import {
  forgetConfirmedAccount,
  locationStorageKey,
  readSelectedLocation,
  writeSelectedLocation,
} from './locationStorage';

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

const CLOUD = '["cloud","usr_synthetic01","ws_synthetic01","prf_101"]';
const OTHER = '["cloud","usr_other02","ws_other","prf_9"]';

describe('location storage', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('scopes a value by its location key', () => {
    expect(locationStorageKey(CLOUD, 'cloud.drafts')).toBe(`piui.location.v1:cloud.drafts:${CLOUD}`);
  });

  it('never copies existing local drafts or routes into cloud storage', () => {
    const initial = { 'piui.shell.route.v1': '{"name":"inbox"}', 'piui.shell.drafts.v1': '{"local":"Private"}', 'piui.language': 'ru' };
    const storage = memoryStorage(initial);
    vi.stubGlobal('localStorage', storage);
    writeSelectedLocation(CLOUD);
    expect(storage.getItem(locationStorageKey(CLOUD, 'cloud.drafts'))).toBeNull();
    expect(storage.getItem(locationStorageKey(CLOUD, 'cloud.route'))).toBeNull();
    forgetCloudStorage('usr_synthetic01');
    expect(storage.length).toBe(Object.keys(initial).length);
    for (const [key, value] of Object.entries(initial)) expect(storage.getItem(key)).toBe(value);
  });

  it('remembers the shown location and reads the account of a cloud one', () => {
    expect(readSelectedLocation()).toBeUndefined();
    writeSelectedLocation(CLOUD);
    expect(readSelectedLocation()).toBe(CLOUD);
    expect(cloudAccountOf(CLOUD)).toBe('usr_synthetic01');
    expect(cloudAccountOf('["local"]')).toBeUndefined();
    expect(cloudAccountOf('not json')).toBeUndefined();
  });

  it('removes the account record an earlier build kept, which no account cleanup touches', () => {
    const key = 'piui.location.v1:confirmed-account';
    const storage = memoryStorage({ [key]: JSON.stringify({ origin: 'https://nano.invalid', deviceId: 'dev_synthetic01', accountId: 'usr_synthetic01' }) });
    vi.stubGlobal('localStorage', storage);
    forgetCloudStorage('usr_synthetic01');
    expect(storage.getItem(key), 'not a location-scoped value').not.toBeNull();
    forgetConfirmedAccount();
    expect(storage.getItem(key)).toBeNull();
  });

  it('forgets every stored value of one account on sign-out, and nothing else', () => {
    const storage = memoryStorage({
      [locationStorageKey(CLOUD, 'cloud.drafts')]: '{}',
      [locationStorageKey('["cloud","usr_synthetic01","ws_synthetic02","prf_202"]', 'cloud.route')]: '{}',
      [locationStorageKey(OTHER, 'cloud.drafts')]: '{}',
      ['piui.shell.drafts.v1']: '{}',
      'piui.location.v1:selected': JSON.stringify(CLOUD),
    });
    vi.stubGlobal('localStorage', storage);
    forgetCloudStorage('usr_synthetic01');
    const remaining = Array.from({ length: storage.length }, (_, index) => storage.key(index)).sort();
    expect(remaining).toEqual([locationStorageKey(OTHER, 'cloud.drafts'), 'piui.shell.drafts.v1'].sort());
    expect(storage.getItem('piui.location.v1:selected')).toBeNull();

    writeSelectedLocation(OTHER);
    forgetCloudStorage('usr_synthetic01');
    expect(readSelectedLocation(), "another account's selection stays").toBe(OTHER);
  });
});
