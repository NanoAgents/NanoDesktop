import type {
  NanoBusinessScopeV1, NanoCodexWindowV1, NanoConsentV1, NanoCounterSourceV1, NanoCounterV1, NanoCounterViewV1,
  NanoPracticeOfferV1, NanoPracticeRequestV1, NanoPublishCounterV1, NanoShareCodexWindowV1,
} from '../../../../../contracts/nano-business-v1';
import { DAY, HOUR, SECOND, labIso, seededIso, type LabClock } from './labClock';
import type { NanoWorkTextOfferV1, NanoWorkTextRequestV1 } from '../../../../../contracts/nano-work-text-v1';
import type { LabHandlers } from './labHandlers';
import { isCustodyStamp } from '../../shared/location/workLocation';
import { arrayOf, boolean, decodeArgument, enumOf, object, option, string, u64 } from './labSchema';
import type { LabNanoAccount } from './nanoAccountFake';

const source = enumOf(['codex', 'claude', 'pi', 'prime', 'acp', 'codex-window']);
const scope = object({ workspaceId: string, deviceId: string, custodyStamp: option(string) });
const windowShare = object({
  scope, version: string, readingId: string, usedPercent: u64, resetsAtUtc: option(string), observedAtUtc: string,
});
type ShownWindow = Extract<NanoCodexWindowV1, { status: 'available' }>;
const workAnswer = object({ scope, version: string, requestId: string, text: string });
const consent = object({ scope, source, version: string, enabled: boolean });
const snapshot = object({ scope, source, version: string, previewTokens: option(u64) });
const answer = object({
  scope, version: string, requestId: string,
  messages: arrayOf(object({ role: enumOf(['user', 'assistant']), content: string })),
});

// UI Lab fixtures deliberately cover unavailable, measured zero and a positive reading.
const samples = new Map<NanoCounterSourceV1, number | null>([['codex', 83], ['claude', null], ['pi', 0]]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The usage window is compared with real time by the host, so its server
 * clock is real time, not the seeded lab epoch. Like the server it carries
 * microseconds; the interface must send this text back unchanged. */
function serverIso(epochMs: number): string {
  return new Date(epochMs).toISOString().replace('Z', '417Z');
}

/** Whole seconds, as the host emits Codex reset times. */
function resetIso(epochMs: number): string {
  return labIso(Math.floor(epochMs / SECOND) * SECOND);
}

interface AccountFixture {
  sources: Map<NanoCounterSourceV1, NanoCounterV1>;
  receipts: Set<string>;
  workReceipts: Set<string>;
  workTermsChanged?: boolean;
  version: string;
  revision: number;
  /** The last synthetic usage-window reading, single use. */
  window?: ShownWindow;
}

/** Only in the browser lab with ?nano=signed-in&nanoBusiness=ready (or uncertain).
 * No model or account calls. The fake retains operation IDs but never messages.
 * `&codexWindow=ready|zero|unavailable|renewed` adds the synthetic Codex usage
 * window; `renewed` starts connected with a shared value whose limit has reset. */
export function createLabNanoBusiness(account: LabNanoAccount, clock: LabClock, safeMode: () => boolean): LabHandlers {
  const mode = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('nanoBusiness');
  const workScenario = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('workText');
  const windowScenario = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('codexWindow');
  const workspaces = new Map<string, AccountFixture>();
  let readings = 0;
  const realNow = (): number => clock.timers.now();

  /** The server's view of a row. Only the usage window uses real server time;
   * like the server, it reports a shared value whose reset has passed as
   * unavailable, keeping that reset time and dropping the percent. */
  function served(row: NanoCounterV1): NanoCounterV1 {
    if (row.source !== 'codex-window') return { ...row, serverUtc: clock.iso() };
    const now = realNow();
    const last = row.snapshot;
    const ended = !!last?.expiresAtUtc && Date.parse(last.expiresAtUtc) <= now;
    return {
      ...row, serverUtc: serverIso(now),
      snapshot: last && ended ? { ...last, status: 'unavailable', used: null, remaining: null } : last,
    };
  }

  function seedRenewed(fixture: AccountFixture): void {
    const row = fixture.sources.get('codex-window');
    if (windowScenario !== 'renewed' || !row) return;
    const now = realNow();
    Object.assign(row, {
      enabled: true, version: String(++fixture.revision), sinceUtc: serverIso(now - 6 * HOUR),
      snapshot: {
        observedAtUtc: serverIso(now - 2 * HOUR), status: 'available', unit: 'percent', used: 37, remaining: 63,
        expiresAtUtc: resetIso(now - HOUR),
      },
    } satisfies Partial<NanoCounterV1>);
  }

  function active(request: { workspaceId: string; deviceId: string; custodyStamp?: string | null }): AccountFixture {
    if (mode !== 'ready' && mode !== 'uncertain') throw { code: 'feature-unavailable' };
    if (safeMode()) throw { code: 'safe-mode' };
    const current = account.status();
    if (
      current.state !== 'signed-in'
      || current.selectedWorkspaceId !== request.workspaceId
      || current.device?.id !== request.deviceId
      || !isCustodyStamp(current.businessCustodyStamp)
      || !isCustodyStamp(request.custodyStamp)
      || request.custodyStamp !== current.businessCustodyStamp
    ) {
      throw { code: 'sign-in-required' };
    }
    const key = JSON.stringify([account.generation(), request.workspaceId, request.deviceId]);
    let value = workspaces.get(key);
    if (!value) {
      value = { version: 'terms-' + key, receipts: new Set(), workReceipts: new Set(), sources: new Map(), revision: 0 };
      const names: NanoCounterSourceV1[] = [...samples.keys()];
      if (windowScenario) names.push('codex-window');
      for (const name of names) {
        value.sources.set(name, {
          source: name, enabled: false, available: true, serverUtc: clock.iso(), version: 'initial',
          sinceUtc: null, snapshot: null,
        });
      }
      seedRenewed(value);
      workspaces.set(key, value);
    }
    return value;
  }

  function selected(fixture: AccountFixture, request: NanoConsentV1 | NanoPublishCounterV1): NanoCounterV1 {
    const row = fixture.sources.get(request.source);
    if (!row || row.version !== request.version) throw { code: 'invalid' };
    return row;
  }

  return {
    nano_work_text_offer_v1(args): NanoWorkTextOfferV1 {
      const fixture = active(decodeArgument<NanoBusinessScopeV1>(args, 'request', scope));
      const remaining = workScenario === 'limit' ? 0 : 4 - fixture.workReceipts.size;
      return {
        workspaceMemberId: 1, payer: 'UI Lab · Work', periodStartUtc: seededIso(0), periodEndUtc: seededIso(DAY),
        personalLimitCredits: 4, personalAvailableCredits: remaining,
        personalReservedCredits: mode === 'uncertain' ? fixture.workReceipts.size : 0,
        status: remaining > 0 ? 'ready' : 'limit',
        version: remaining > 0 ? (fixture.workTermsChanged ? 'updated-' : 'work-') + fixture.version : null,
        recipients: { gatewayOperator: 'Lab Gateway', gatewayRegion: 'A', providerOperator: 'Lab Model',
          providerRegion: fixture.workTermsChanged ? 'C' : 'B' },
      };
    },
    async nano_work_text_answer_v1(args): Promise<string | null> {
      const request = decodeArgument<NanoWorkTextRequestV1>(args, 'request', workAnswer);
      const fixture = active(request.scope);
      if (workScenario === 'changed') fixture.workTermsChanged = true;
      const current = (fixture.workTermsChanged ? 'updated-' : 'work-') + fixture.version;
      if (workScenario === 'limit' || fixture.workReceipts.size >= 4 || request.version !== current) return null;
      if (!request.requestId || !request.text.trim() || fixture.workReceipts.has(request.requestId)) {
        throw { code: 'feature-unavailable' };
      }
      fixture.workReceipts.add(request.requestId);
      if (workScenario === 'deferred') {
        await new Promise<void>(resolve => window.addEventListener('lab-work-text-release', () => resolve(), { once: true }));
      }
      if (mode === 'uncertain') throw { code: 'offline' };
      return '✓ UI Lab · Work result';
    },
    nano_business_counters_v1(args): NanoCounterViewV1[] {
      const fixture = active(decodeArgument<NanoBusinessScopeV1>(args, 'request', scope));
      return Array.from(fixture.sources.values(), row => ({
        state: served(row), counting: row.enabled && row.source !== 'codex-window',
        previewTokens: row.enabled ? samples.get(row.source) ?? null : null,
      }));
    },
    nano_business_consent_v1(args): NanoCounterV1 {
      const request = decodeArgument<NanoConsentV1>(args, 'request', consent);
      const fixture = active(request.scope);
      const row = selected(fixture, request);
      if (request.source === 'codex-window') fixture.window = undefined;
      if (request.enabled !== row.enabled) {
        row.enabled = request.enabled;
        row.version = String(++fixture.revision);
        row.sinceUtc = !row.enabled ? null : request.source === 'codex-window' ? serverIso(realNow()) : clock.iso();
        row.snapshot = null;
      }
      return served(row);
    },
    nano_business_snapshot_v1(args): NanoCounterV1 {
      const request = decodeArgument<NanoPublishCounterV1>(args, 'request', snapshot);
      const fixture = active(request.scope);
      if (request.source === 'codex-window') throw { code: 'feature-unavailable' };
      const row = selected(fixture, request);
      const used = request.previewTokens ?? null;
      if (!row.enabled || samples.get(request.source) !== used) throw { code: 'invalid' };
      row.snapshot = {
        observedAtUtc: clock.iso(), used, unit: 'tokens', remaining: null, expiresAtUtc: null,
        status: used === null ? 'unavailable' : 'available',
      };
      return { ...row, serverUtc: clock.iso() };
    },
    nano_business_codex_window_v1(args): NanoCodexWindowV1 {
      const fixture = active(decodeArgument<NanoBusinessScopeV1>(args, 'request', scope));
      fixture.window = undefined;
      const row = fixture.sources.get('codex-window');
      if (!row?.enabled || !row.available || !row.sinceUtc) throw { code: 'feature-unavailable' };
      if (windowScenario === 'unavailable') return { status: 'unavailable', reason: 'no-running-codex' };
      const usedPercent = windowScenario === 'zero' ? 0 : 37;
      // Like the host: a UUID reading id, the server time of the consent row
      // fetched for this read and a reset in whole seconds.
      const now = realNow();
      fixture.window = {
        status: 'available', readingId: '00000000-0000-4000-8000-' + (++readings).toString(16).padStart(12, '0'),
        version: row.version, usedPercent, remainingPercent: 100 - usedPercent,
        resetsAtUtc: windowScenario === 'zero' ? null : resetIso(now + 5 * HOUR), observedAtUtc: serverIso(now),
      };
      return fixture.window;
    },
    nano_business_codex_window_share_v1(args): NanoCounterV1 {
      const request = decodeArgument<NanoShareCodexWindowV1>(args, 'request', windowShare);
      const fixture = active(request.scope);
      const shown = fixture.window;
      fixture.window = undefined;
      // The host refuses a reading id that is not a UUID before anything else.
      if (!uuid.test(request.readingId) || /^[0-]+$/.test(request.readingId)) throw { code: 'invalid' };
      const row = fixture.sources.get('codex-window');
      if (!shown || !row?.enabled || !row.available || shown.readingId !== request.readingId
        || shown.version !== request.version || row.version !== request.version
        || shown.usedPercent !== request.usedPercent || shown.resetsAtUtc !== (request.resetsAtUtc ?? null)
        || shown.observedAtUtc !== request.observedAtUtc
        || (shown.resetsAtUtc !== null && Date.parse(shown.resetsAtUtc) <= realNow())) {
        throw { code: 'busy' };
      }
      row.snapshot = {
        observedAtUtc: shown.observedAtUtc, status: 'available', unit: 'percent', used: shown.usedPercent,
        remaining: shown.remainingPercent, expiresAtUtc: shown.resetsAtUtc,
      };
      return served(row);
    },
    nano_business_practice_v1(args): NanoPracticeOfferV1 {
      const fixture = active(decodeArgument<NanoBusinessScopeV1>(args, 'request', scope));
      return {
        version: fixture.version, payer: 'UI Lab · DEMO', processors: 'UI Lab · offline', workspaceMemberId: 1,
        periodStartUtc: seededIso(0), periodEndUtc: seededIso(DAY), funding: 'pool',
        confirmedCredits: fixture.receipts.size, reservedCredits: 0,
      };
    },
    nano_business_answer_v1(args): string {
      const request = decodeArgument<NanoPracticeRequestV1>(args, 'request', answer);
      const fixture = active(request.scope);
      if (fixture.receipts.has(request.requestId)) throw { code: 'feature-unavailable' };
      if (request.version !== fixture.version || !request.requestId
        || request.messages.length % 2 !== 1 || request.messages.some((message, index) =>
          message.role !== (index % 2 ? 'assistant' : 'user') || !message.content.trim())) throw { code: 'invalid' };
      fixture.receipts.add(request.requestId);
      if (mode === 'uncertain') throw { code: 'offline' };
      return '✓ UI Lab · DEMO';
    },
  };
}
