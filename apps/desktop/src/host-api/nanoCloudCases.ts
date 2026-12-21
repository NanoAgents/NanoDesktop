import {
  NANO_CLOUD_CASE_ID, NANO_CLOUD_TRANSFER_ID, NANO_CLOUD_CASES_COMMANDS_V1 as commands,
  type NanoCloudCaseCardV1, type NanoCloudCaseEventV1, type NanoCloudCaseFileV1,
  type NanoCloudCaseSummaryV1, type NanoCloudCaseDetailV1, type NanoCloudTargetRequestV1,
} from '../../../../contracts/nano-cloud-cases-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { isCustodyStamp } from '../shared/location/workLocation';
import { acceptNanoCloudFence, cloudFields, cloudItems, nanoCloudFencedRequest } from './nanoCloudWire';
import { NanoCloudOperationError, nanoCloudError } from './nanoCloudErrors';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

const text = (value: unknown): value is string => typeof value === 'string' && !/\p{Cs}/u.test(value);
const guid = (value: unknown): value is string => text(value) && NANO_CLOUD_CASE_ID.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const decimal = (value: unknown): value is string => text(value) && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value);

const CARD_BASE = ['id', 'title', 'version', 'revision', 'state', 'updatedAtUtc', 'canDecide', 'independent'] as const;
const CARD_OPTIONAL = ['responsibility', 'question', 'kind'] as const;

function card(raw: unknown): NanoCloudCaseCardV1 | undefined {
  if (typeof raw !== 'object' || raw === null) return;
  const present = Reflect.ownKeys(raw);
  const f = cloudFields(raw, [...CARD_BASE, ...CARD_OPTIONAL.filter((key) => present.includes(key))]);
  if (!f) return;
  const { id, title, version, revision, state, updatedAtUtc, canDecide, independent, responsibility, question, kind } = f;
  if (!guid(id) || !text(title) || !count(version) || !count(revision) || !text(state) || !text(updatedAtUtc)
    || typeof canDecide !== 'boolean' || typeof independent !== 'boolean') return;
  const role = responsibility === 'owner' || responsibility === 'substitute' ? responsibility : undefined;
  if (responsibility !== undefined && role === undefined) return;
  const prompt = question !== undefined && text(question) && question.trim() ? question : undefined;
  if (question !== undefined && prompt === undefined) return;
  const caseKind = kind === 'delivery' || kind === 'work' ? kind : undefined;
  if (kind !== undefined && caseKind === undefined) return;
  return Object.freeze({
    id, title, version, revision, state, updatedAtUtc, canDecide, independent,
    ...(role !== undefined ? { responsibility: role } : {}),
    ...(prompt !== undefined ? { question: prompt } : {}),
    ...(caseKind !== undefined ? { kind: caseKind } : {}),
  });
}

function event(raw: unknown): NanoCloudCaseEventV1 | undefined {
  const f = cloudFields(raw, ['version', 'atUtc', 'action', 'revision']);
  if (!f) return;
  const { version, atUtc, action, revision } = f;
  if (!count(version) || !text(atUtc) || !text(action) || !count(revision)) return;
  return Object.freeze({ version, atUtc, action, revision });
}

function file(raw: unknown): NanoCloudCaseFileV1 | undefined {
  const f = cloudFields(raw, ['id', 'kind', 'name', 'revision', 'sha256', 'atUtc']);
  if (!f) return;
  const { id, kind, name, revision, sha256, atUtc } = f;
  if (!guid(id) || !text(kind) || !text(name) || !count(revision) || !text(sha256) || !/^[a-f0-9]{64}$/i.test(sha256) || !text(atUtc)) return;
  return Object.freeze({ id, kind, name, revision, sha256, atUtc });
}

function summary(raw: unknown): NanoCloudCaseSummaryV1 | undefined {
  const f = cloudFields(raw, ['billed', 'verifiedBilled', 'expected', 'difference', 'unresolved', 'currency']);
  if (!f) return;
  const { billed, verifiedBilled, expected, difference, unresolved, currency } = f;
  if (!decimal(billed) || !decimal(verifiedBilled) || !decimal(expected) || !decimal(difference) || !count(unresolved) || !text(currency)) return;
  return Object.freeze({ billed, verifiedBilled, expected, difference, unresolved, currency });
}

function detail(raw: unknown): NanoCloudCaseDetailV1 | undefined {
  const f = cloudFields(raw, ['card', 'history', 'files', 'summary', 'question', 'receiptId']);
  if (!f) return;
  const { question, receiptId } = f;
  const record = card(f.card);
  const history = cloudItems(f.history, event);
  const files = cloudItems(f.files, file);
  const amounts = f.summary === null ? null : summary(f.summary);
  if (!record || !history || !files || amounts === undefined || !(question === null || text(question))
    || !(receiptId === null || guid(receiptId))) return;
  return Object.freeze({ card: record, history, files, summary: amounts, question, receiptId });
}

/** v2 reuses only the original, exact projection fields. */
export const caseProjection = { card, file, guid, text, count, decimal, summary };

export function cloudCaseClient(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  async function call(command: keyof typeof commands, request: Readonly<Record<string, string>>) {
    const issued = current();
    if (!issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp) || hostRemote) {
      throw new NanoCloudOperationError('stale-fence');
    }
    const { fence } = nanoCloudFencedRequest(issued);
    let raw;
    try {
      raw = await invoke<unknown>(commands[command], { request: { fence, ...request } });
    } catch (error) {
      throw nanoCloudError(error);
    }
    const keys = command === 'openTarget' ? [] : [command];
    const result = cloudFields(raw, ['protocol', 'fence', ...keys]);
    if (result?.protocol !== 1) throw new NanoCloudOperationError('invalid-answer');
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new NanoCloudOperationError('stale-fence');
    return result;
  }

  return {
    async list(): Promise<readonly NanoCloudCaseCardV1[]> {
      const result = cloudItems((await call('cases', {})).cases, card);
      if (!result || new Set(result.map((item) => item.id)).size !== result.length) throw new NanoCloudOperationError('invalid-answer');
      return result;
    },
    async read(id: string): Promise<NanoCloudCaseDetailV1> {
      if (!guid(id)) throw new NanoCloudOperationError('invalid');
      const result = detail((await call('detail', { id })).detail);
      if (result?.card.id !== id) throw new NanoCloudOperationError('invalid-answer');
      return result;
    },
    async open(kind: NanoCloudTargetRequestV1['kind'], id: string): Promise<void> {
      if (!(kind === 'business' ? guid(id) : kind === 'context' && NANO_CLOUD_TRANSFER_ID.test(id))) throw new NanoCloudOperationError('invalid');
      await call('openTarget', { kind, id });
    },
  };
}
