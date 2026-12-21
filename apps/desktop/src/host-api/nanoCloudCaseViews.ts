import type { CaseBookmark, CaseChanges, CaseDesk, CaseEntry, CaseReceipt, CaseRow, CaseSource, CaseSources, CaseView, CaseCsv } from '../../../../contracts/nano-cloud-cases-v2';
import { CASE_ACTIONS, type CaseAction } from '../../../../contracts/nano-cloud-cases-v2';
import { cloudFields, cloudItems } from './nanoCloudWire';
import { caseProjection } from './nanoCloudCases';

const { card, file, guid, text, count, decimal, summary } = caseProjection;
const positive = (value: unknown): value is number => count(value) && value > 0;
const when = (value: unknown): value is string => text(value) && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const day = (value: unknown): value is string => text(value) && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));
const optional = <T>(value: unknown, guard: (v: unknown) => v is T): value is T | null => value === null || guard(value);
const action = (value: unknown): CaseAction | undefined => CASE_ACTIONS.find((allowed) => value === allowed);

function currentCard(value: unknown) {
  const item = card(value);
  return item && when(item.updatedAtUtc) && positive(item.version) && positive(item.revision) ? item : undefined;
}

export function desk(value: unknown): CaseDesk | undefined {
  if (typeof value !== 'object' || value === null) return;
  const hasWork = Object.hasOwn(value, 'canCreateWork');
  const keys = hasWork
    ? ['deskVersion', 'canCreate', 'canCreateWork', 'canUseDepartment', 'cases']
    : ['deskVersion', 'canCreate', 'canUseDepartment', 'cases'];
  const f = cloudFields(value, keys);
  if (!f) return;
  const { deskVersion, canCreate, canCreateWork, canUseDepartment } = f;
  const cases = cloudItems(f.cases, currentCard);
  if (!count(deskVersion) || typeof canCreate !== 'boolean'
    || (hasWork && typeof canCreateWork !== 'boolean')
    || typeof canUseDepartment !== 'boolean' || !cases
    || new Set(cases.map((item) => item.id)).size !== cases.length) return;
  return {
    deskVersion,
    canCreate,
    ...(typeof canCreateWork === 'boolean' ? { canCreateWork } : {}),
    canUseDepartment,
    cases,
  };
}

function entry(value: unknown): CaseEntry | undefined {
  const f = cloudFields(value, ['version', 'atUtc', 'action', 'revision', 'note']);
  if (!f) return;
  const { version, atUtc, action, revision, note } = f;
  if (!positive(version) || !positive(revision) || !when(atUtc) || !text(action) || !optional(note, text)) return;
  return { version, atUtc, action, revision, note };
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

export function view(value: unknown): CaseView | undefined {
  const f = cloudFields(value, ['card', 'history', 'files', 'summary', 'question', 'receiptId', 'deskVersion', 'actions', 'decisionId', 'untilUtc', 'rows', 'credits']);
  if (!f) return;
  const { deskVersion, decisionId, question, receiptId, untilUtc, credits } = f;
  const record = currentCard(f.card);
  const files = cloudItems(f.files, file);
  const history = cloudItems(f.history, entry);
  const actions = cloudItems(f.actions, action);
  const rows = f.rows === null ? null : cloudItems(f.rows, row);
  const amounts = f.summary === null ? null : summary(f.summary);
  if (!record || !files || !history || !actions || rows === undefined || amounts === undefined
    || !optional(receiptId, guid) || !optional(decisionId, guid) || !optional(question, text)
    || !optional(credits, decimal) || !optional(untilUtc, when) || !count(deskVersion)
    || new Set(files.map((item) => item.id)).size !== files.length || new Set(actions).size !== actions.length
    || history.length !== record.version || history.some((e, index) => e.version !== index + 1 || e.revision > record.revision)
    || files.some((item) => item.revision < 1 || item.revision > record.revision)
    || (actions.some((a) => a === 'approve' || a === 'reject')
      && (!record.canDecide || record.state !== 'review' || !decisionId || !question?.trim() || !amounts || !rows?.length))
    || (actions.includes('stop') && !['queued', 'running'].includes(record.state))
    || (actions.includes('retry') && !['stopped', 'failed'].includes(record.state))) return;
  return { card: record, files, history, actions, rows, summary: amounts, question, receiptId, decisionId, deskVersion, untilUtc, credits };
}

export function changes(value: unknown): CaseChanges | undefined {
  const f = cloudFields(value, ['caseId', 'afterVersion', 'version', 'revision', 'deskVersion', 'reload', 'entries']);
  if (!f) return;
  const { caseId, afterVersion, version, revision, deskVersion, reload } = f;
  const entries = cloudItems(f.entries, entry);
  if (!guid(caseId) || !positive(afterVersion) || !positive(version) || !positive(revision) || !count(deskVersion)
    || typeof reload !== 'boolean' || !entries || (reload ? entries.length > 0 : entries.length !== version - afterVersion
      || entries.some((e, i) => e.version !== afterVersion + i + 1 || e.action !== 'comment' || e.revision !== revision))) return;
  return { caseId, afterVersion, version, revision, deskVersion, reload, entries };
}

function source(value: unknown): CaseSource | undefined {
  const f = cloudFields(value, ['position', 'fact']);
  if (!f || !positive(f.position)) return;
  const fact = cloudFields(f.fact, ['service', 'from', 'through', 'reference', 'edition', 'clause', 'quantity', 'billed', 'rate']);
  if (!fact) return;
  const { service, from, through, reference, edition, clause, quantity, billed, rate } = fact;
  if (!text(service) || !day(from) || !optional(through, day) || !optional(reference, text)
    || !optional(edition, text) || !optional(clause, text) || !optional(quantity, decimal)
    || !optional(billed, decimal) || !optional(rate, decimal)) return;
  return { position: f.position, fact: { service, from, through, reference, edition, clause, quantity, billed, rate } };
}

export function sources(value: unknown): CaseSources | undefined {
  const f = cloudFields(value, ['caseId', 'version', 'revision', 'invoice', 'tariffs']);
  if (!f) return;
  const { caseId, version, revision } = f;
  const invoice = source(f.invoice);
  const tariffs = cloudItems(f.tariffs, source);
  if (!guid(caseId) || !positive(version) || !positive(revision) || !invoice || !tariffs
    || new Set(tariffs.map((t) => t.position)).size !== tariffs.length) return;
  return { caseId, version, revision, invoice, tariffs };
}

/** Shape only; the client binds it to the card and rows on screen. */
export function bookmark(value: unknown): CaseBookmark | undefined {
  const f = cloudFields(value, ['caseId', 'version', 'revision', 'position', 'stamp']);
  if (!f) return;
  const { caseId, version, revision, position, stamp } = f;
  if (!guid(caseId) || !positive(version) || !positive(revision) || !optional(position, positive) || !guid(stamp)) return;
  return { caseId, version, revision, position, stamp };
}

export function receipt(value: unknown): CaseReceipt | undefined {
  const f = cloudFields(value, ['caseId', 'version', 'state', 'requestId', 'receiptId']);
  if (!f) return;
  const { caseId, version, state, requestId, receiptId } = f;
  if (!guid(caseId) || !positive(version) || !text(state) || !state || !guid(requestId) || !optional(receiptId, guid)) return;
  return { caseId, version, state, requestId, receiptId };
}

export function pick(value: unknown): CaseCsv | null | undefined {
  if (value === null) return null;
  const f = cloudFields(value, ['handle', 'name', 'size']);
  if (!f) return;
  const { handle, name, size } = f;
  if (!text(handle) || !/^[\w-]{22}$/.test(handle) || !text(name) || !/^[^/\\]+\.csv$/i.test(name) || !positive(size)) return;
  return { handle, name, size };
}
