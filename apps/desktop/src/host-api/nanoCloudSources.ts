/**
 * Owner-fenced IPC for confirmed company sources of an open case
 * (`businesssources` 1, `contracts/nano-cloud-sources-v1.ts`). Answers are
 * read strictly; nothing is stored, cached or logged here.
 */
import { CASE_ISSUES } from '../../../../contracts/nano-cloud-cases-v2';
import {
  NANO_CLOUD_SOURCES_COMMANDS_V1 as commands, SOURCE_KINDS, SOURCE_SCOPES,
  type SourceAccess, type SourceBundle, type SourceConflict, type SourceDiscrepancy, type SourceKind,
  type SourceQuestion, type SourceRef, type SourceRequests, type SourceScope, type VerifiedSource,
} from '../../../../contracts/nano-cloud-sources-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { isCustodyStamp } from '../shared/location/workLocation';
import { caseProjection } from './nanoCloudCases';
import { CaseFailure } from './nanoCloudCasesV2';
import { nanoCloudError } from './nanoCloudErrors';
import { acceptNanoCloudFence, cloudFields, cloudItems, nanoCloudFencedRequest } from './nanoCloudWire';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

const { guid, text, decimal } = caseProjection;
const REF_KEYS = ['kind', 'publicationId', 'publishedRowId', 'documentId', 'revision', 'policyVersion', 'receiptId', 'fileId', 'position'] as const;
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const string = (value: unknown): value is string => typeof value === 'string';
const day = (value: unknown): value is string => string(value) && /^\d{4}-\d\d-\d\d$/.test(value);
const optional = <T>(value: unknown, guard: (v: unknown) => v is T): value is T | null => value === null || guard(value);

function failure(error: unknown): CaseFailure {
  let raw = error;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) as unknown; } catch { return new CaseFailure('unknown'); }
  }
  const fields = cloudFields(raw, ['code']);
  return new CaseFailure(CASE_ISSUES.find((issue) => issue === fields?.code) ?? nanoCloudError(error).code);
}

function invalid(): never { throw new CaseFailure('invalid-answer'); }

/** The closed coordinate: only the known members, each of its type. The host checks the shape rule. */
export function sourceRef(value: unknown): SourceRef | undefined {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return;
  const keys = Reflect.ownKeys(value);
  if (!keys.every((key) => typeof key === 'string' && (REF_KEYS as readonly string[]).includes(key))) return;
  const f = cloudFields(value, keys as string[]);
  if (!f) return;
  const kind = SOURCE_KINDS.find((item) => item === f.kind);
  if (!kind) return;
  const result: { -readonly [K in keyof SourceRef]: SourceRef[K] } = { kind: kind as SourceKind };
  for (const key of ['publicationId', 'publishedRowId', 'documentId', 'policyVersion', 'receiptId', 'fileId'] as const) {
    if (key in f) { const id = f[key]; if (!guid(id)) return; result[key] = id; }
  }
  for (const key of ['revision', 'position'] as const) {
    if (key in f) { const number = f[key]; if (!positive(number)) return; result[key] = number; }
  }
  return Object.freeze(result);
}

export function sameSourceRef(a: SourceRef, b: SourceRef): boolean {
  return REF_KEYS.every((key) => a[key] === b[key]);
}

function access(value: unknown): SourceAccess | undefined {
  const f = cloudFields(value, ['deskVersion', 'policyVersion', 'documentStamp', 'today', 'contextKey', 'allowedScopes', 'canAskModel']);
  if (!f) return;
  const scopes = cloudItems(f.allowedScopes, (item) => SOURCE_SCOPES.find((scope) => scope === item));
  const { deskVersion, policyVersion, documentStamp, today, contextKey, canAskModel } = f;
  if (!whole(deskVersion) || !guid(policyVersion) || !optional(documentStamp, text) || !day(today) || !text(contextKey)
    || typeof canAskModel !== 'boolean' || !scopes || new Set(scopes).size !== scopes.length) return;
  return Object.freeze({ deskVersion, policyVersion, documentStamp, today, contextKey, allowedScopes: scopes as readonly SourceScope[], canAskModel });
}

function source(value: unknown): VerifiedSource | undefined {
  const f = cloudFields(value, ['sourceId', 'ref', 'origin', 'accessScope', 'title', 'revision', 'locationLabel', 'approvedAtUtc',
    'expiresAtUtc', 'effectiveFrom', 'effectiveThrough', 'superseded', 'quote', 'overlap']);
  if (!f) return;
  const ref = sourceRef(f.ref);
  const { sourceId, origin, accessScope, title, revision, locationLabel, approvedAtUtc, expiresAtUtc, effectiveFrom, effectiveThrough, superseded, quote, overlap } = f;
  if (!ref || !text(sourceId) || !text(origin) || !text(accessScope) || !text(title) || !whole(revision) || !string(locationLabel)
    || !string(approvedAtUtc) || !optional(expiresAtUtc, string) || !optional(effectiveFrom, day) || !optional(effectiveThrough, day)
    || typeof superseded !== 'boolean' || !string(quote) || typeof overlap !== 'boolean') return;
  return Object.freeze({ sourceId, ref, origin, accessScope, title, revision, locationLabel, approvedAtUtc, expiresAtUtc,
    effectiveFrom, effectiveThrough, superseded, quote, overlap });
}

function discrepancy(value: unknown): SourceDiscrepancy | undefined {
  const f = cloudFields(value, ['sourceId', 'ref', 'invoiceTitle', 'lineReference', 'position', 'service', 'serviceDate',
    'quantity', 'edition', 'clause', 'rate', 'expected', 'billed', 'difference', 'currency', 'status', 'basis']);
  if (!f) return;
  const ref = sourceRef(f.ref);
  const { sourceId, invoiceTitle, lineReference, position, service, serviceDate, quantity, edition, clause, rate,
    expected, billed, difference, currency, status, basis } = f;
  if (!ref || !text(sourceId) || !text(invoiceTitle) || !string(lineReference) || !whole(position) || !string(service)
    || !day(serviceDate) || !decimal(quantity) || !optional(edition, string) || !optional(clause, string)
    || !optional(rate, decimal) || !optional(expected, decimal) || !decimal(billed) || !optional(difference, decimal)
    || !text(currency) || !text(status) || !string(basis)) return;
  return Object.freeze({ sourceId, ref, invoiceTitle, lineReference, position, service, serviceDate, quantity, edition,
    clause, rate, expected, billed, difference, currency, status, basis });
}

function conflict(value: unknown): SourceConflict | undefined {
  const f = cloudFields(value, ['code', 'summary', 'decisionPrompt', 'sourceIds']);
  const ids = f && cloudItems(f.sourceIds, (item) => (string(item) ? item : undefined));
  if (!f || !ids || !text(f.code) || !string(f.summary) || !string(f.decisionPrompt)) return;
  return Object.freeze({ code: f.code, summary: f.summary, decisionPrompt: f.decisionPrompt, sourceIds: ids });
}

function bundle(value: unknown): SourceBundle | undefined {
  const f = cloudFields(value, ['summary', 'sources', 'discrepancies', 'conflicts', 'hasStaleSources', 'needsDecision',
    'contextKey', 'policyVersion', 'documentStamp', 'today']);
  if (!f) return;
  const sources = cloudItems(f.sources, source);
  const discrepancies = cloudItems(f.discrepancies, discrepancy);
  const conflicts = cloudItems(f.conflicts, conflict);
  const { summary, hasStaleSources, needsDecision, contextKey, policyVersion, documentStamp, today } = f;
  if (!sources || !discrepancies || !conflicts || !string(summary) || typeof hasStaleSources !== 'boolean'
    || typeof needsDecision !== 'boolean' || !text(contextKey) || !guid(policyVersion)
    || !optional(documentStamp, text) || !day(today)
    || sources.some((item, index) => item.sourceId !== `И${index + 1}`)
    || discrepancies.some((item) => !sources.some((s) => s.sourceId === item.sourceId && sameSourceRef(s.ref, item.ref)))
    || conflicts.some((item) => item.sourceIds.some((id) => !sources.some((s) => s.sourceId === id)))) return;
  return Object.freeze({ summary, sources, discrepancies, conflicts, hasStaleSources, needsDecision, contextKey,
    policyVersion, documentStamp, today });
}

export function cloudSourceActions(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  async function call<K extends keyof SourceRequests>(key: K, fields: SourceRequests[K]): Promise<unknown> {
    const issued = current();
    if (!issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp) || hostRemote) {
      throw new CaseFailure('stale-fence');
    }
    const { fence } = nanoCloudFencedRequest(issued);
    let raw;
    try {
      raw = await invoke<unknown>(commands[key], { request: { ...fields, fence } });
    } catch (error) {
      if (!acceptNanoCloudFence(current(), issued, fence)) throw new CaseFailure('stale-fence');
      throw failure(error);
    }
    const result = cloudFields(raw, ['protocol', 'fence', 'data']);
    if (result?.protocol !== 2) invalid();
    // A late answer for another owner, workspace or profile is dropped unseen.
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new CaseFailure('stale-fence');
    return result.data;
  }

  return {
    async access() { return access(await call('access', {})) ?? invalid(); },
    /** Sources only: the host refuses a model answer on this route. */
    async answer(question: SourceQuestion) {
      const result = bundle(await call('answer', question));
      if (!result || (question.selected.length > 0 && (result.sources.length !== question.selected.length
        || result.sources.some((item) => !question.selected.some((ref) => sameSourceRef(ref, item.ref)))))) invalid();
      return result;
    },
    /** Re-checks rights and revisions of exactly the shown bundle. */
    async verify(shown: SourceBundle) {
      const result = access(await call('verify', {
        contextKey: shown.contextKey, policyVersion: shown.policyVersion, documentStamp: shown.documentStamp,
        refs: shown.sources.map((item) => item.ref),
      }));
      return result?.contextKey === shown.contextKey ? result : invalid();
    },
    async open(item: VerifiedSource, shown: SourceBundle) {
      if (!shown.sources.includes(item)) throw new CaseFailure('invalid');
      const result = source(await call('open', { ref: item.ref, policyVersion: shown.policyVersion, documentStamp: shown.documentStamp }));
      return result && result.sourceId === 'И1' && sameSourceRef(result.ref, item.ref) ? result : invalid();
    },
  };
}

export type SourceActions = ReturnType<typeof cloudSourceActions>;
