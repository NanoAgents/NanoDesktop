import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import conversations from '../../../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json';
import { NANO_MODE_IDS } from '../../../../contracts/nano-server-v1';
import type { HostFenceV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { requestFence } from '../shared/location/workLocation';
import {
  NANO_CLOUD_RICH_CODES,
  NANO_CLOUD_RICH_COMMANDS_V1,
  NANO_CLOUD_RICH_FAMILY,
  decodeNanoCloudRichAnswer,
  decodeNanoCloudRichError,
  isNanoCloudHandle,
  nanoCloudBranchRequest,
  nanoCloudDecideLinkedRequest,
  nanoCloudDeleteRequest,
  nanoCloudFileRequest,
  nanoCloudReleaseFilesRequest,
  nanoCloudRichFencedRequest,
  nanoCloudRichHistoryRequest,
  nanoCloudSearchRequest,
  nanoCloudSendRichRequest,
  nanoCloudSteerRequest,
  type NanoCloudRichCommandKeyV1,
} from './nanoCloudRichWire';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const CONTRACT = read('../../../../contracts/nano-cloud-rich-v1.ts');
/** The Tauri commands of the host (`cloud_commands/rich.rs`). */
const TAURI = read('../../src-tauri/src/nano/cloud_commands/rich.rs');

/** The string members of `export type <name> = ... | 'a' | 'b';` (as the Rust test reads them). */
function union(name: string): string[] {
  const start = CONTRACT.indexOf(`export type ${name} =`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = CONTRACT.slice(start, CONTRACT.indexOf(';', start));
  return body.split("'").filter((_, index) => index % 2 === 1);
}

const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const withStamp = <T extends Record<string, unknown>>(value: T): T =>
  ({ ...value, fence: { ...(value.fence as Record<string, unknown>), custodyStamp: STAMP } });
const FENCE: HostFenceV1 = { ...(fixture.fence as HostFenceV1), custodyStamp: STAMP };
const issued: RequestFenceV1 = requestFence(FENCE, 9);
const [HANDLE, OTHER] = fixture.handles.valid;
const TURN = fixture.steer.answerWire.turnId;
const SESSION = fixture.steer.answerWire.sessionId;
const answer = (rest: Record<string, unknown>) => ({ protocol: 1, ...rest, fence: FENCE });
const clone = <T>(value: T): T => structuredClone(value);

/** A v1 history answer of the conversations fixture, as the rich family answers it with file references. */
const v1History = conversations.hostAnswers.valid.find((entry) => entry.command === 'history')!.value as {
  readonly fence: Record<string, unknown>;
  readonly page: { readonly messages: readonly { readonly attachments: readonly unknown[] }[] };
};
const historyAnswer = (files: unknown[]) => ({ protocol: 1, fence: { ...v1History.fence, custodyStamp: STAMP }, page: clone(v1History.page), files });
const fileRef = { message: 1, attachment: 0, file: HANDLE, document: null, source: 'Hermes workspace' };

/** Every answer the host may give, one per outcome, each decoding as it is. */
const VALID: readonly { readonly command: NanoCloudRichCommandKeyV1; readonly value: Record<string, unknown> }[] = [
  { command: 'policy', value: answer({ policy: fixture.policy.host }) },
  { command: 'steer', value: withStamp(fixture.steer.hostAnswer) },
  { command: 'steer', value: answer({ outcome: 'unconfirmed' }) },
  { command: 'search', value: withStamp(fixture.search.hostAnswer) },
  { command: 'delete', value: answer({ outcome: 'deleted' }) },
  { command: 'delete', value: answer({ outcome: 'already-gone' }) },
  { command: 'delete', value: answer({ outcome: 'unconfirmed' }) },
  { command: 'branch', value: withStamp(fixture.branch.hostAnswer) },
  { command: 'branch', value: answer({ outcome: 'branched', branch: { ...fixture.branch.hostAnswer.branch, draft: null } }) },
  { command: 'branch', value: answer({ outcome: 'unconfirmed' }) },
  { command: 'linked', value: withStamp(fixture.linked.hostAnswer) },
  { command: 'decideLinked', value: withStamp(fixture.linked.decideHostAnswer) },
  { command: 'decideLinked', value: answer({ outcome: 'unconfirmed' }) },
  { command: 'history', value: historyAnswer([fileRef]) },
  { command: 'history', value: historyAnswer([]) },
  {
    command: 'pickFiles',
    value: answer({
      outcome: 'picked',
      files: [
        { file: HANDLE, name: 'table.csv', size: 10, route: 'inline', mimeType: null },
        { file: OTHER, name: 'отчёт "1".docx', size: 0, route: 'upload', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      ],
    }),
  },
  { command: 'pickFiles', value: answer({ outcome: 'cancelled' }) },
  { command: 'releaseFiles', value: answer({ released: 0 }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'inline', size: 10 } }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'pending', size: 10 } }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'uploading', sent: 4, size: 10 } }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'uploaded', size: 10 } }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'paused', reason: 'interrupted', sent: null, size: 10 } }) },
  { command: 'uploadStep', value: answer({ file: HANDLE, upload: { state: 'paused', reason: 'busy', sent: 10, size: 10 } }) },
  { command: 'cancelUpload', value: answer({ file: HANDLE, outcome: 'cancelled' }) },
  { command: 'cancelUpload', value: answer({ file: HANDLE, outcome: 'unconfirmed' }) },
  ...conversations.hostAnswers.valid.filter((entry) => entry.command === 'send').map((entry) => ({ command: 'send' as const, value: withStamp(entry.value as unknown as Record<string, unknown>) })),
  { command: 'saveFile', value: answer({ outcome: 'saved', bytes: 0 }) },
  { command: 'saveFile', value: answer({ outcome: 'cancelled' }) },
  { command: 'saveFile', value: answer({ outcome: 'interrupted' }) },
];

describe('the contract', () => {
  it('names the family the server declares and one host command per decoder', () => {
    expect(NANO_CLOUD_RICH_FAMILY).toEqual(fixture.family);
    expect(fixture.context.families).toContainEqual(fixture.family);
    expect(fixture.context.withoutRich).not.toContainEqual(fixture.family);
    const names = Object.values(NANO_CLOUD_RICH_COMMANDS_V1);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(VALID.map((entry) => entry.command))).toEqual(new Set(Object.keys(NANO_CLOUD_RICH_COMMANDS_V1)));
  });

  it('names exactly the Tauri commands the host registers', () => {
    const host = [...TAURI.matchAll(/pub (?:async )?fn (nano_cloud_[a-z_]+_v1)\(/g)].map((match) => match[1]);
    expect(new Set(host)).toEqual(new Set(Object.values(NANO_CLOUD_RICH_COMMANDS_V1)));
  });

  it('decodes exactly the codes the contract adds, besides the v1 codes', () => {
    expect([...NANO_CLOUD_RICH_CODES].sort()).toEqual(union('NanoCloudRichErrorCodeV1').sort());
    for (const code of [...NANO_CLOUD_RICH_CODES, 'offline', 'stale-fence', 'safe-mode', 'invalid']) {
      expect(decodeNanoCloudRichError({ code })).toEqual({ code });
    }
    // A refusal the host turns into an outcome (`unconfirmed`, `already-gone`, a pause) has no code.
    const codes = fixture.refusals.flatMap((refusal) => ('code' in refusal && typeof refusal.code === 'string' ? [refusal.code] : []));
    expect(codes.length).toBeGreaterThan(20);
    for (const code of codes) expect(decodeNanoCloudRichError({ code })).toEqual({ code });
    for (const value of [{ code: 'turn_busy' }, { code: 'invalid-answer' }, { code: 'unknown' }, { code: 'turn-busy', message: 'x' }, 'turn-busy', null]) {
      expect(decodeNanoCloudRichError(value)).toBeUndefined();
    }
  });

  it('keeps handles to 128-bit base64url', () => {
    for (const handle of fixture.handles.valid) expect(isNanoCloudHandle(handle)).toBe(true);
    for (const handle of fixture.handles.invalid) expect(isNanoCloudHandle(handle)).toBe(false);
  });
});

describe('host answers', () => {
  it('decodes every answer as it is', () => {
    for (const { command, value } of VALID) expect(decodeNanoCloudRichAnswer(command, clone(value)), command).toEqual(value);
  });

  it('refuses an answer with a member more or less, another protocol or another fence', () => {
    for (const { command, value } of VALID) {
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), extra: true }), command).toBeUndefined();
      for (const key of Object.keys(value)) {
        const missing: Record<string, unknown> = clone(value);
        delete missing[key];
        expect(decodeNanoCloudRichAnswer(command, missing), `${command} without ${key}`).toBeUndefined();
      }
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), protocol: 2 }), command).toBeUndefined();
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), fence: { ...FENCE, accountGeneration: null } }), command).toBeUndefined();
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), fence: { location: '["local"]', accountGeneration: null } }), command).toBeUndefined();
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), fence: { ...FENCE, ownerGeneration: 9 } }), command).toBeUndefined();
      expect(decodeNanoCloudRichAnswer(command, { ...clone(value), fence: { location: FENCE.location, accountGeneration: FENCE.accountGeneration } }), `${command} unstamped`).toBeUndefined();
    }
    for (const command of Object.keys(NANO_CLOUD_RICH_COMMANDS_V1) as NanoCloudRichCommandKeyV1[]) {
      for (const value of [null, undefined, 'x', [], {}]) expect(decodeNanoCloudRichAnswer(command, value), command).toBeUndefined();
    }
  });

  it('refuses a policy whose limits contradict themselves', () => {
    const policy = fixture.policy.host;
    const broken = [
      { ...policy, attachments: { ...policy.attachments, uploadChunkBytes: policy.attachments.maxUploadChunkBytes + 1 } },
      { ...policy, attachments: { ...policy.attachments, maxCount: 0 } },
      { ...policy, attachments: { ...policy.attachments, imageExtensions: ['.PNG'] } },
      { ...policy, attachments: { ...policy.attachments, imageExtensions: [...policy.attachments.imageExtensions, policy.attachments.documents[0].extension] } },
      { ...policy, attachments: { ...policy.attachments, documents: [{ extension: '.csv', mimeType: '' }] } },
      { ...policy, search: { minQueryLength: 5, maxQueryLength: 4 } },
      { ...policy, steer: { maxTextLength: 0 } },
    ];
    for (const value of broken) expect(decodeNanoCloudRichAnswer('policy', answer({ policy: value }))).toBeUndefined();
  });

  it('keeps a decoded answer apart from what the host sent', () => {
    const kept = withStamp({ ...fixture.search.hostAnswer, query: '\ufeffreport' });
    expect(decodeNanoCloudRichAnswer('search', kept)?.query).toBe(kept.query);
    expect(decodeNanoCloudRichAnswer('search', { ...kept, query: '\u0085report' })).toBeUndefined();
    const value = withStamp(clone(fixture.search.hostAnswer));
    const decoded = decodeNanoCloudRichAnswer('search', value)!;
    value.hits[0].snippet = 'changed';
    expect(decoded.hits[0].snippet).toBe(fixture.search.hostAnswer.hits[0].snippet);
    expect(Object.isFrozen(decoded) && Object.isFrozen(decoded.hits) && Object.isFrozen(decoded.hits[0])).toBe(true);
  });

  it('refuses records outside the contract', () => {
    const turn = fixture.steer.hostAnswer.turn;
    const branch = fixture.branch.hostAnswer.branch;
    const [proposal] = fixture.linked.hostAnswer.linked;
    const refused: readonly [NanoCloudRichCommandKeyV1, unknown][] = [
      ['steer', answer({ outcome: 'steered', turn: { ...turn, turnId: 'not-a-turn' } })],
      ['steer', answer({ outcome: 'unconfirmed', turn })],
      ['steer', answer({ outcome: 'steered' })],
      ['search', answer({ ...fixture.search.hostAnswer, query: ' padded ' })],
      ['search', answer({ ...fixture.search.hostAnswer, query: '' })],
      ['search', answer({ ...fixture.search.hostAnswer, hits: [{ sessionId: '', snippet: 'x' }] })],
      ['search', answer({ ...fixture.search.hostAnswer, indexing: 'yes' })],
      ['delete', answer({ outcome: 'gone' })],
      ['branch', answer({ outcome: 'branched', branch: { ...branch, parentSessionId: '' } })],
      ['branch', answer({ outcome: 'branched', branch: { ...branch, agentId: -1 } })],
      ['branch', answer({ outcome: 'unconfirmed', branch })],
      ['linked', answer({ ...fixture.linked.hostAnswer, linked: [{ ...proposal, id: 0 }] })],
      ['linked', answer({ ...fixture.linked.hostAnswer, linked: [{ ...proposal, id: 2 ** 31 }] })],
      ['linked', answer({ ...fixture.linked.hostAnswer, linked: [{ ...proposal, state: '' }] })],
      ['linked', answer({ ...fixture.linked.hostAnswer, linked: [{ ...proposal, isProposal: true }] })],
      ['linked', answer({ ...fixture.linked.hostAnswer, activeSessionIds: [''] })],
      ['decideLinked', answer({ outcome: 'decided', linked: { ...proposal, title: 1 } })],
      ['history', historyAnswer([{ ...fileRef, attachment: 1 }])],
      ['history', historyAnswer([{ ...fileRef, message: 5 }])],
      ['history', historyAnswer([fileRef, fileRef])],
      ['history', historyAnswer([{ ...fileRef, file: 'not-a-handle' }])],
      ['history', historyAnswer([{ ...fileRef, document: '' }])],
      ['pickFiles', answer({ outcome: 'picked', files: [] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: 'a/b.csv', size: 1, route: 'inline', mimeType: null }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: 'a\\b.csv', size: 1, route: 'inline', mimeType: null }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: ' ', size: 1, route: 'inline', mimeType: null }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: 'a.csv', size: 1, route: 'inline', mimeType: 'text/csv' }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: 'a.csv', size: 1, route: 'upload', mimeType: null }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [{ file: HANDLE, name: 'a.csv', size: 1, route: 'stream', mimeType: null }] })],
      ['pickFiles', answer({ outcome: 'picked', files: [1, 2].map(() => ({ file: HANDLE, name: 'a.csv', size: 1, route: 'inline', mimeType: null })) })],
      ['releaseFiles', answer({ released: -1 })],
      ['uploadStep', answer({ file: HANDLE, upload: { state: 'uploading', sent: 10, size: 10 } })],
      ['uploadStep', answer({ file: HANDLE, upload: { state: 'paused', reason: 'interrupted', sent: 11, size: 10 } })],
      ['uploadStep', answer({ file: HANDLE, upload: { state: 'paused', reason: 'offline', sent: null, size: 10 } })],
      ['uploadStep', answer({ file: HANDLE, upload: { state: 'uploaded', size: 10, sent: 10 } })],
      ['uploadStep', answer({ file: HANDLE, upload: { state: 'done', size: 10 } })],
      ['uploadStep', answer({ file: 'x', upload: { state: 'inline', size: 10 } })],
      ['cancelUpload', answer({ file: HANDLE, outcome: 'deleted' })],
      ['send', answer({ outcome: 'streaming' })],
      ['saveFile', answer({ outcome: 'saved' })],
      ['saveFile', answer({ outcome: 'saved', bytes: -1 })],
      ['saveFile', answer({ outcome: 'cancelled', bytes: 0 })],
    ];
    for (const [command, value] of refused) expect(decodeNanoCloudRichAnswer(command, value), JSON.stringify(value)).toBeUndefined();
  });
});

describe('requests', () => {
  const host = { location: FENCE.location, accountGeneration: FENCE.accountGeneration, custodyStamp: STAMP };

  it('sends the host part of the fence only', () => {
    expect(nanoCloudRichFencedRequest(issued)).toEqual({ fence: host });
    expect(nanoCloudDeleteRequest(issued, SESSION)).toEqual({ fence: host, sessionId: SESSION });
    expect(nanoCloudRichHistoryRequest(issued, SESSION, { offset: 0, limit: 50 })).toEqual({ fence: host, sessionId: SESSION, offset: 0, limit: 50 });
    for (const request of [nanoCloudRichFencedRequest(issued), nanoCloudFileRequest(issued, HANDLE)]) {
      expect(Object.keys(request.fence).sort()).toEqual(['accountGeneration', 'custodyStamp', 'location']);
    }
  });

  it('leaves trimming a correction or a query to the host and refuses blank ones', () => {
    expect(nanoCloudSteerRequest(issued, TURN, fixture.steer.input)).toEqual({ fence: host, turnId: TURN, text: fixture.steer.input });
    expect(() => nanoCloudSteerRequest(issued, TURN, ' \n\t ')).toThrow(TypeError);
    expect(() => nanoCloudSteerRequest(issued, 'turn', 'x')).toThrow(TypeError);
    expect(nanoCloudSearchRequest(issued, fixture.search.input, null)).toEqual({ fence: host, query: fixture.search.input, sessionIds: null });
    expect(nanoCloudSearchRequest(issued, 'q', [SESSION])).toEqual({ fence: host, query: 'q', sessionIds: [SESSION] });
    expect(() => nanoCloudSearchRequest(issued, '   ', null)).toThrow(TypeError);
    expect(() => nanoCloudSearchRequest(issued, 'q', [''])).toThrow(TypeError);
  });

  it('names a branch point and a linked decision exactly', () => {
    expect(nanoCloudBranchRequest(issued, SESSION, fixture.branch.wire.messageId)).toEqual({ fence: host, sessionId: SESSION, messageId: 41 });
    for (const id of [0, -1, 1.5, Number.NaN]) expect(() => nanoCloudBranchRequest(issued, SESSION, id)).toThrow(TypeError);
    expect(() => nanoCloudBranchRequest(issued, '', 41)).toThrow(TypeError);
    for (const decision of ['accept', 'dismiss', 'stop'] as const) {
      expect(nanoCloudDecideLinkedRequest(issued, 7, decision)).toEqual({ fence: host, id: 7, decision });
    }
    expect(() => nanoCloudDecideLinkedRequest(issued, 7, 'run' as never)).toThrow(TypeError);
    expect(() => nanoCloudDecideLinkedRequest(issued, 2 ** 31, 'accept')).toThrow(TypeError);
  });

  it('names files only by the handles the host issued', () => {
    for (const handle of fixture.handles.valid) expect(nanoCloudFileRequest(issued, handle)).toEqual({ fence: host, file: handle });
    for (const handle of fixture.handles.invalid) {
      expect(() => nanoCloudFileRequest(issued, handle)).toThrow(TypeError);
      expect(() => nanoCloudReleaseFilesRequest(issued, [HANDLE, handle])).toThrow(TypeError);
    }
    expect(nanoCloudReleaseFilesRequest(issued, [])).toEqual({ fence: host, files: [] });
  });

  it('sends a message with files once each and a mode only from the closed set', () => {
    const base = { clientMessageId: 'cm_synthetic01', sessionId: null, message: 'Here is the table', model: null, files: [HANDLE] };
    expect(nanoCloudSendRichRequest(issued, base)).toEqual({ fence: host, ...base });
    expect(nanoCloudSendRichRequest(issued, { ...base, message: '', sessionId: SESSION, model: NANO_MODE_IDS[0] })).toEqual({
      fence: host, ...base, message: '', sessionId: SESSION, model: NANO_MODE_IDS[0],
    });
    const refused = [
      { ...base, message: ' ', files: [] },
      { ...base, files: [HANDLE, HANDLE] },
      { ...base, files: ['x'] },
      { ...base, model: 'gpt-5' },
      { ...base, sessionId: '' },
      { ...base, clientMessageId: 'cm with spaces' },
    ];
    for (const send of refused) expect(() => nanoCloudSendRichRequest(issued, send as never), JSON.stringify(send)).toThrow(TypeError);
  });
});
