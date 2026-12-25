import { describe, expect, it } from 'vitest';
import { operatorInstructions, type OperatorAccessClient, type OperatorAccessV1 } from '../../host-api/operatorAccessClient';
import { OperatorAccessSetting } from './operatorAccess.svelte';

const off: OperatorAccessV1 = { protocol: 1, enabled: false, readOnly: false, external: false };
const on: OperatorAccessV1 = { ...off, enabled: true, connectionFile: 'C:\\data\\operator-api\\connection.json' };

describe('operator access setting', () => {
  it('copies instructions that name the connection file only once the access is on', async () => {
    const copied: string[] = [];
    let state = off;
    const client: OperatorAccessClient = {
      state: async () => state,
      set: async (enabled) => (state = enabled ? on : off),
    };
    const setting = new OperatorAccessSetting(client, async (text) => void copied.push(text));
    await setting.load();
    await setting.copyInstructions();
    expect(copied).toEqual([]);
    await setting.set(true);
    await setting.copyInstructions();
    expect(setting.copied).toBe(true);
    expect(copied).toEqual([operatorInstructions(on.connectionFile as string)]);
    expect(copied[0]).toContain('"C:\\\\data\\\\operator-api\\\\connection.json"');
    expect(copied[0]).toContain('"protocol": 3');
  });

  it('keeps the real state and says why after a refusal', async () => {
    const client: OperatorAccessClient = {
      state: async () => ({ ...off, readOnly: true }),
      set: async () => {
        throw { code: 'read-only' };
      },
    };
    const setting = new OperatorAccessSetting(client);
    await setting.load();
    await setting.set(true);
    expect(setting.value?.enabled).toBe(false);
    expect(setting.error).toBe('Safe mode keeps this setting read-only.');
  });
});
