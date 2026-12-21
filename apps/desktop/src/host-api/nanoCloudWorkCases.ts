/**
 * Strict, owner-fenced IPC client for regular work cases without CSV
 * (`businesswork@1`, contracts/nano-cloud-work-cases-v1.ts).
 *
 * Refuses remote viewers, stale fences, missing custody stamps, unknown fields,
 * unredacted unavailable references and mismatched receipts. Picked file
 * handles stay bound to the owner that picked them and are disposed on
 * teardown or after a late picker answer.
 */
import {
  NANO_CLOUD_WORK_CASES_COMMANDS_V1 as commands,
  WORK_ACTIONS,
  WORK_ENTRY_KINDS,
  WORK_ENTRY_ORIGINS,
  WORK_ENTRY_STATUSES,
  WORK_REFERENCE_KINDS,
  type WorkAction,
  type WorkAppendCommand,
  type WorkCaseFeed,
  type WorkCaseRequests,
  type WorkCreateCommand,
  type WorkEntry,
  type WorkEntryKind,
  type WorkEntryOrigin,
  type WorkEntryStatus,
  type WorkMaterial,
  type WorkPickedMaterial,
  type WorkReferenceInput,
  type WorkReferenceKind,
  type WorkReferenceView,
  type WorkReport,
} from '../../../../contracts/nano-cloud-work-cases-v1';
import { CASE_ISSUES, type CaseReceipt, type CaseRow, type CaseScope, type CaseSource } from '../../../../contracts/nano-cloud-cases-v2';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { isCustodyStamp } from '../shared/location/workLocation';
import { acceptNanoCloudFence, cloudFields, cloudItems, nanoCloudFencedRequest } from './nanoCloudWire';
import { nanoCloudError } from './nanoCloudErrors';
import { caseProjection } from './nanoCloudCases';
import * as caseViews from './nanoCloudCaseViews';
import { CaseFailure } from './nanoCloudCasesV2';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

const { guid, text, count, decimal } = caseProjection;
const positive = (value: unknown): value is number => count(value) && value > 0;
const when = (value: unknown): value is string => text(value) && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const day = (value: unknown): value is string => text(value) && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));
const digest = (value: unknown): value is string => text(value) && /^[a-f0-9]{64}$/i.test(value);
const handleId = (value: unknown): value is string => text(value) && /^[\w-]{22}$/.test(value);
const optional = <T>(value: unknown, guard: (v: unknown) => v is T): value is T | null => value === null || guard(value);
const scopeOf = (value: unknown): value is CaseScope => value === 'case' || value === 'department' || value === 'restricted';

function safeName(value: unknown): value is string {
  if (!text(value)) return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value || trimmed === '.' || trimmed === '..') return false;
  if (/[/\\:\u0000-\u001f\u007f]/.test(value)) return false;
  const lower = value.toLowerCase();
  if (lower === '.hermes' || lower.startsWith('.nanoagent')) return false;
  return new TextEncoder().encode(value).length <= 255;
}

function row(value: unknown): CaseRow | undefined {
  const f = cloudFields(value, ['reference', 'date', 'service', 'quantity', 'billed', 'rate', 'expected', 'difference', 'clause', 'edition', 'status']);
  if (!f) return;
  const { reference, date, service, quantity, billed, rate, expected, difference, clause, edition, status } = f;
  if (!text(reference) || !day(date) || !text(service) || !decimal(quantity) || !decimal(billed)
    || !optional(rate, decimal) || !optional(expected, decimal) || !optional(difference, decimal)
    || !optional(clause, text) || !optional(edition, text) || !text(status)) return;
  return { reference, date, service, quantity, billed, rate, expected, difference, clause, edition, status };
}

function fact(value: unknown): CaseSource['fact'] | undefined {
  const f = cloudFields(value, ['service', 'from', 'through', 'reference', 'edition', 'clause', 'quantity', 'billed', 'rate']);
  if (!f) return;
  const { service, from, through, reference, edition, clause, quantity, billed, rate } = f;
  if (!text(service) || !day(from) || !optional(through, day) || !optional(reference, text)
    || !optional(edition, text) || !optional(clause, text) || !optional(quantity, decimal)
    || !optional(billed, decimal) || !optional(rate, decimal)) return;
  return { service, from, through, reference, edition, clause, quantity, billed, rate };
}

function report(value: unknown): WorkReport | undefined {
  const f = cloudFields(value, ['rows', 'billed', 'verifiedBilled', 'expected', 'difference', 'unresolved', 'currency']);
  if (!f) return;
  const rows = cloudItems(f.rows, row);
  const { billed, verifiedBilled, expected, difference, unresolved, currency } = f;
  if (!rows || !decimal(billed) || !decimal(verifiedBilled) || !decimal(expected) || !decimal(difference)
    || !count(unresolved) || !text(currency)) return;
  return { rows, billed, verifiedBilled, expected, difference, unresolved, currency };
}

function material(value: unknown): WorkMaterial | undefined {
  const f = cloudFields(value, ['id', 'revision', 'isOwnAuthor', 'name', 'contentType', 'sizeBytes', 'sha256', 'atUtc']);
  if (!f) return;
  const { id, revision, isOwnAuthor, name, contentType, sizeBytes, sha256, atUtc } = f;
  if (!guid(id) || !positive(revision) || typeof isOwnAuthor !== 'boolean' || !safeName(name)
    || !text(contentType) || !contentType.trim() || !positive(sizeBytes) || !digest(sha256) || !when(atUtc)) return;
  return { id, revision, isOwnAuthor, name, contentType, sizeBytes, sha256, atUtc };
}

function reference(value: unknown): WorkReferenceView | undefined {
  const f = cloudFields(value, [
    'originKind', 'id', 'revision', 'position', 'status', 'title', 'text',
    'format', 'from', 'through', 'sourceHash', 'row', 'fact', 'report',
  ]);
  if (!f) return;
  const originKind = WORK_REFERENCE_KINDS.find((item) => item === f.originKind);
  const status = WORK_ENTRY_STATUSES.find((item) => item === f.status);
  if (!originKind || !status) return;
  const { id, revision, position, title, text: bodyText, format, from, through, sourceHash } = f;
  const parsedRow = f.row === null ? null : row(f.row);
  const parsedFact = f.fact === null ? null : fact(f.fact);
  const parsedReport = f.report === null ? null : report(f.report);
  if (parsedRow === undefined || parsedFact === undefined || parsedReport === undefined) return;
  if (status === 'unavailable') {
    if (id !== null || revision !== null || position !== null || title !== null || bodyText !== null
      || format !== null || from !== null || through !== null || sourceHash !== null
      || parsedRow !== null || parsedFact !== null || parsedReport !== null) return;
    return {
      originKind, id: null, revision: null, position: null, status,
      title: null, text: null, format: null, from: null, through: null,
      sourceHash: null, row: null, fact: null, report: null,
    };
  }
  if (!guid(id) || !optional(revision, positive) || !optional(position, positive)
    || !optional(title, text) || !optional(bodyText, text) || !optional(format, text)
    || !optional(from, day) || !optional(through, day) || !optional(sourceHash, digest)) return;
  return {
    originKind, id, revision, position, status,
    title, text: bodyText, format, from, through, sourceHash,
    row: parsedRow, fact: parsedFact, report: parsedReport,
  };
}

function entry(value: unknown): WorkEntry | undefined {
  const f = cloudFields(value, [
    'id', 'sequence', 'caseVersion', 'revision', 'isOwnAuthor', 'entryKind',
    'originKind', 'accessScope', 'status', 'atUtc', 'body', 'reference', 'material',
  ]);
  if (!f) return;
  const entryKind: WorkEntryKind | undefined = WORK_ENTRY_KINDS.find((item) => item === f.entryKind);
  const originKind: WorkEntryOrigin | undefined = WORK_ENTRY_ORIGINS.find((item) => item === f.originKind);
  const status: WorkEntryStatus | undefined = WORK_ENTRY_STATUSES.find((item) => item === f.status);
  const { id, sequence, caseVersion, revision, isOwnAuthor, accessScope, atUtc, body } = f;
  if (!guid(id) || !positive(sequence) || !positive(caseVersion) || !positive(revision)
    || typeof isOwnAuthor !== 'boolean' || !entryKind || !originKind || !scopeOf(accessScope)
    || !status || !when(atUtc) || !optional(body, text)) return;
  const parsedRef = f.reference === null ? null : reference(f.reference);
  const parsedMat = f.material === null ? null : material(f.material);
  if (parsedRef === undefined || parsedMat === undefined) return;
  if (entryKind === 'message' && (originKind !== 'manual' || status !== 'available' || !body?.trim() || parsedRef !== null || parsedMat !== null)) return;
  if (entryKind === 'reference' && (parsedMat !== null || !parsedRef || parsedRef.originKind !== originKind || parsedRef.status !== status)) return;
  if (entryKind === 'material' && (originKind !== 'case_material' || parsedRef !== null || (status === 'available' ? !parsedMat : parsedMat !== null))) return;
  return {
    id, sequence, caseVersion, revision, isOwnAuthor, entryKind,
    originKind, accessScope, status, atUtc, body, reference: parsedRef, material: parsedMat,
  };
}

export function decodeWorkFeed(value: unknown): WorkCaseFeed | undefined {
  const f = cloudFields(value, [
    'caseId', 'deskVersion', 'version', 'revision', 'kind', 'scope', 'state',
    'isCreator', 'isSubstitute', 'untilUtc', 'entries', 'materials', 'actions',
  ]);
  if (!f) return;
  const { caseId, deskVersion, version, revision, kind, scope, state, isCreator, isSubstitute, untilUtc } = f;
  const entries = cloudItems(f.entries, entry);
  const materials = cloudItems(f.materials, material);
  const actions = cloudItems(f.actions, (item): WorkAction | undefined => WORK_ACTIONS.find((allowed) => item === allowed));
  if (!guid(caseId) || !count(deskVersion) || !positive(version) || !positive(revision)
    || kind !== 'work' || !scopeOf(scope) || !text(state) || !state
    || typeof isCreator !== 'boolean' || typeof isSubstitute !== 'boolean'
    || !optional(untilUtc, when) || !entries || !materials || !actions) return;
  const materialIds = new Set(materials.map((item) => item.id));
  if (materialIds.size !== materials.length || new Set(actions).size !== actions.length) return;
  if (materials.some((item) => item.revision > revision)) return;
  const entryIds = new Set<string>();
  let lastSequence = 0;
  for (const item of entries) {
    if (item.sequence <= lastSequence || entryIds.has(item.id)
      || item.caseVersion > version || item.revision > revision) return;
    if (item.material && !materialIds.has(item.material.id)) return;
    lastSequence = item.sequence;
    entryIds.add(item.id);
  }
  return {
    caseId, deskVersion, version, revision, kind: 'work', scope, state,
    isCreator, isSubstitute, untilUtc, entries, materials, actions,
  };
}

export function decodeWorkPick(value: unknown): WorkPickedMaterial | null | undefined {
  if (value === null) return null;
  const f = cloudFields(value, ['handle', 'name', 'size']);
  if (!f) return;
  const { handle, name, size } = f;
  if (!handleId(handle) || !safeName(name) || !positive(size)) return;
  return { handle, name, size };
}

export function validWorkReferenceInput(input: WorkReferenceInput): boolean {
  switch (input.kind) {
    case 'department_document':
      return guid(input.id) && positive(input.revision) && positive(input.position) && guid(input.policyVersion);
    case 'department_publication':
      return guid(input.id) && (input.position === undefined || positive(input.position));
    case 'department_source_row':
      return guid(input.id) && guid(input.policyVersion);
    case 'department_guide':
      return guid(input.id) && positive(input.revision);
    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
}

export function validWorkReceipt(
  command:
    | { readonly action: 'work-create'; readonly requestId: string }
    | { readonly action: 'work-append'; readonly requestId: string; readonly id: string; readonly version: number },
  result: CaseReceipt,
): boolean {
  if (result.requestId !== command.requestId || result.state !== 'open' || result.receiptId !== null) return false;
  return command.action === 'work-create'
    ? result.version === 1
    : result.caseId === command.id && result.version === command.version + 1;
}

export function formatWorkBytes(bytes: number, locale: string): string {
  const ru = locale === 'ru';
  if (bytes < 1024) return `${bytes} ${ru ? 'Б' : 'B'}`;
  const formatter = new Intl.NumberFormat(ru ? 'ru-RU' : 'en-US', { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${formatter.format(bytes / 1024)} ${ru ? 'КБ' : 'KB'}`;
  return `${formatter.format(bytes / (1024 * 1024))} ${ru ? 'МБ' : 'MB'}`;
}

function failure(error: unknown): CaseFailure {
  let raw = error;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) as unknown; } catch { return new CaseFailure('unknown'); }
  }
  const fields = cloudFields(raw, ['code']);
  return new CaseFailure(CASE_ISSUES.find((issue) => issue === fields?.code) ?? nanoCloudError(error).code);
}

function invalid(): never { throw new CaseFailure('invalid-answer'); }

function compactReference(input: WorkReferenceInput): WorkReferenceInput {
  switch (input.kind) {
    case 'department_document':
      return {
        kind: 'department_document',
        id: input.id,
        revision: input.revision,
        position: input.position,
        policyVersion: input.policyVersion,
      };
    case 'department_publication':
      return input.position === undefined
        ? { kind: 'department_publication', id: input.id }
        : { kind: 'department_publication', id: input.id, position: input.position };
    case 'department_source_row':
      return { kind: 'department_source_row', id: input.id, policyVersion: input.policyVersion };
    case 'department_guide':
      return { kind: 'department_guide', id: input.id, revision: input.revision };
    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
}

export function cloudWorkCaseActions(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  const selected = new Map<string, { owner: RequestFenceV1; uploading?: Promise<unknown> }>();

  async function drop(owner: RequestFenceV1, handle: string) {
    if (hostRemote || owner.accountGeneration === null || !isCustodyStamp(owner.custodyStamp)) return;
    const { fence } = nanoCloudFencedRequest(owner);
    const response = await invoke<unknown>(commands.release, { request: { fence, handle } });
    const reply = cloudFields(response, ['protocol', 'fence', 'data']);
    if (reply?.protocol !== 1 || reply.data !== null || !acceptNanoCloudFence(owner, owner, reply.fence)) invalid();
  }

  async function call<K extends keyof WorkCaseRequests>(key: K, fields: WorkCaseRequests[K]): Promise<unknown> {
    const issued = current();
    if (!issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp) || hostRemote) {
      throw new CaseFailure('stale-fence');
    }
    const { fence } = nanoCloudFencedRequest(issued);
    let raw: unknown;
    try {
      raw = await invoke<unknown>(commands[key], { request: { ...fields, fence } });
    } catch (error) {
      if (!acceptNanoCloudFence(current(), issued, fence)) throw new CaseFailure('stale-fence');
      throw failure(error);
    }
    const result = cloudFields(raw, ['protocol', 'fence', 'data']);
    if (result?.protocol !== 1) invalid();
    if (!acceptNanoCloudFence(current(), issued, result.fence)) {
      const orphan = key === 'pick' && acceptNanoCloudFence(issued, issued, result.fence) && decodeWorkPick(result.data);
      if (orphan) void drop(issued, orphan.handle).catch(() => undefined);
      throw new CaseFailure('stale-fence');
    }
    return result.data;
  }

  return {
    async feed(id: string): Promise<WorkCaseFeed> {
      if (!guid(id)) throw new CaseFailure('invalid');
      const result = decodeWorkFeed(await call('feed', { id }));
      return result?.caseId === id ? result : invalid();
    },

    async create(command: WorkCreateCommand): Promise<CaseReceipt> {
      const title = command.title.trim();
      const message = command.message?.trim() ? command.message : undefined;
      if (!guid(command.requestId) || !count(command.deskVersion) || !title || /[\u0000-\u001f\u007f]/.test(title)
        || !scopeOf(command.scope) || (command.reference && command.materialHandle)
        || (command.reference && command.scope === 'case')
        || (!message && !command.reference && !command.materialHandle)
        || (command.reference && !validWorkReferenceInput(command.reference))
        || (command.materialHandle !== undefined && !handleId(command.materialHandle))) {
        throw new CaseFailure('invalid-case');
      }
      const payload: WorkCreateCommand = {
        requestId: command.requestId,
        deskVersion: command.deskVersion,
        title,
        scope: command.scope,
        ...(message !== undefined ? { message } : {}),
        ...(command.reference !== undefined ? { reference: compactReference(command.reference) } : {}),
        ...(command.materialHandle !== undefined ? { materialHandle: command.materialHandle } : {}),
      };
      const uploading = call('create', payload);
      if (command.materialHandle) {
        const selection = selected.get(command.materialHandle);
        if (selection) selection.uploading = uploading;
      }
      const result = caseViews.receipt(await uploading);
      if (!result || !validWorkReceipt({ action: 'work-create', requestId: command.requestId }, result)) {
        throw new CaseFailure('unconfirmed');
      }
      return result;
    },

    async append(command: WorkAppendCommand): Promise<CaseReceipt> {
      const message = command.message?.trim() ? command.message : undefined;
      if (!guid(command.id) || !guid(command.requestId) || !count(command.deskVersion) || !positive(command.version)
        || (command.reference && command.materialHandle)
        || (!message && !command.reference && !command.materialHandle)
        || (command.reference && !validWorkReferenceInput(command.reference))
        || (command.materialHandle !== undefined && !handleId(command.materialHandle))) {
        throw new CaseFailure('invalid-case');
      }
      const payload: WorkAppendCommand = {
        id: command.id,
        requestId: command.requestId,
        deskVersion: command.deskVersion,
        version: command.version,
        ...(message !== undefined ? { message } : {}),
        ...(command.reference !== undefined ? { reference: compactReference(command.reference) } : {}),
        ...(command.materialHandle !== undefined ? { materialHandle: command.materialHandle } : {}),
      };
      const uploading = call('append', payload);
      if (command.materialHandle) {
        const selection = selected.get(command.materialHandle);
        if (selection) selection.uploading = uploading;
      }
      const result = caseViews.receipt(await uploading);
      if (!result || !validWorkReceipt({
        action: 'work-append',
        requestId: command.requestId,
        id: command.id,
        version: command.version,
      }, result)) {
        throw new CaseFailure('unconfirmed');
      }
      return result;
    },

    async pick(): Promise<WorkPickedMaterial | null> {
      const owner = current();
      const result = decodeWorkPick(await call('pick', {}));
      if (owner && result) selected.set(result.handle, { owner });
      return result === undefined ? invalid() : result;
    },

    async release(handle: string): Promise<void> {
      const selection = selected.get(handle);
      if (!selection) return;
      selected.delete(handle);
      await selection.uploading?.catch(() => undefined);
      await drop(selection.owner, handle);
    },

    async saveMaterial(workFeed: WorkCaseFeed, item: WorkMaterial): Promise<boolean> {
      // A feed entry and the file list decode to separate objects: match the listed file by value.
      const listed = workFeed.materials.find((candidate) => candidate.id === item.id);
      if (!listed || listed.sha256 !== item.sha256 || listed.revision !== item.revision) throw new CaseFailure('invalid');
      const result = await call('save', {
        id: workFeed.caseId,
        materialId: listed.id,
        version: workFeed.version,
        sha256: listed.sha256,
      });
      return typeof result === 'boolean' ? result : invalid();
    },
  };
}

export type WorkCaseActions = ReturnType<typeof cloudWorkCaseActions>;
