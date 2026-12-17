import type {
  NanoBusinessScopeV1, NanoConsentV1, NanoCounterSourceV1, NanoCounterV1, NanoCounterViewV1,
  NanoPracticeOfferV1, NanoPracticeRequestV1, NanoPublishCounterV1,
} from '../../../../../contracts/nano-business-v1';
import { DAY, seededIso, type LabClock } from './labClock';
import type { LabHandlers } from './labHandlers';
import { arrayOf, boolean, decodeArgument, enumOf, object, option, string, u64 } from './labSchema';
import type { LabNanoAccount } from './nanoAccountFake';

const source = enumOf(['codex', 'claude', 'pi', 'prime', 'acp']);
const scope = object({ workspaceId: string, deviceId: string });
const consent = object({ scope, source, version: string, enabled: boolean });
const snapshot = object({ scope, source, version: string, previewTokens: option(u64) });
const answer = object({
  scope, version: string, requestId: string,
  messages: arrayOf(object({ role: enumOf(['user', 'assistant']), content: string })),
});

// UI Lab fixtures deliberately cover unavailable, measured zero and a positive reading.
const samples = new Map<NanoCounterSourceV1, number | null>([['codex', 83], ['claude', null], ['pi', 0]]);

interface AccountFixture {
  sources: Map<NanoCounterSourceV1, NanoCounterV1>;
  receipts: Set<string>;
  version: string;
  revision: number;
}

/** Only in the browser lab with ?nano=signed-in&nanoBusiness=ready (or uncertain).
 * No model or account calls. The fake retains operation IDs but never messages. */
export function createLabNanoBusiness(account: LabNanoAccount, clock: LabClock, safeMode: () => boolean): LabHandlers {
  const mode = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('nanoBusiness');
  const workspaces = new Map<string, AccountFixture>();

  function active(request: NanoBusinessScopeV1): AccountFixture {
    if (mode !== 'ready' && mode !== 'uncertain') throw { code: 'feature-unavailable' };
    if (safeMode()) throw { code: 'safe-mode' };
    const current = account.status();
    if (current.state !== 'signed-in' || current.selectedWorkspaceId !== request.workspaceId || current.device?.id !== request.deviceId) {
      throw { code: 'sign-in-required' };
    }
    const key = JSON.stringify([account.generation(), request.workspaceId, request.deviceId]);
    let value = workspaces.get(key);
    if (!value) {
      value = { version: 'terms-' + key, receipts: new Set(), sources: new Map(), revision: 0 };
      for (const name of samples.keys()) {
        value.sources.set(name, {
          source: name, enabled: false, available: true, serverUtc: clock.iso(), version: 'initial',
          sinceUtc: null, snapshot: null,
        });
      }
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
    nano_business_counters_v1(args): NanoCounterViewV1[] {
      const fixture = active(decodeArgument<NanoBusinessScopeV1>(args, 'request', scope));
      return Array.from(fixture.sources.values(), row => ({
        state: { ...row, serverUtc: clock.iso() }, counting: row.enabled,
        previewTokens: row.enabled ? samples.get(row.source) ?? null : null,
      }));
    },
    nano_business_consent_v1(args): NanoCounterV1 {
      const request = decodeArgument<NanoConsentV1>(args, 'request', consent);
      const fixture = active(request.scope);
      const row = selected(fixture, request);
      if (request.enabled !== row.enabled) {
        row.enabled = request.enabled;
        row.version = String(++fixture.revision);
        row.sinceUtc = row.enabled ? clock.iso() : null;
        row.snapshot = null;
      }
      return { ...row, serverUtc: clock.iso() };
    },
    nano_business_snapshot_v1(args): NanoCounterV1 {
      const request = decodeArgument<NanoPublishCounterV1>(args, 'request', snapshot);
      const row = selected(active(request.scope), request);
      const used = request.previewTokens ?? null;
      if (!row.enabled || samples.get(request.source) !== used) throw { code: 'invalid' };
      row.snapshot = {
        observedAtUtc: clock.iso(), used, unit: 'tokens', remaining: null, expiresAtUtc: null,
        status: used === null ? 'unavailable' : 'available',
      };
      return { ...row, serverUtc: clock.iso() };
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
