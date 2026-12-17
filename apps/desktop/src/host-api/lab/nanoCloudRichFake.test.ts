import { describe, expect, it } from 'vitest';
import type { HostFenceV1, RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import { createDesktopRichPort } from '../../app/cloud-rich/desktopRichPort';
import { createOutgoing, createBranchModel } from '../../shared/cloud-conversations/turnTools';
import { createUploadTray } from '../../shared/cloud-transfer/uploadTray';
import { requestFence } from '../../shared/location/workLocation';
import { createNanoCloudRichClient } from '../nanoCloudRichClient';
import type { HostInvoke } from '../transport';
import { LAB_RICH_POLICY, LAB_RICH_REPLY, createLabNanoCloudRich } from './nanoCloudRichFake';

const HOST: HostFenceV1 = { location: '["cloud","usr_synthetic01","ws_synthetic01","prf_1"]', accountGeneration: 3 };

/** The fake behind the real client, adapter and shared models. */
function setup(state: { safeMode?: boolean; signedIn?: boolean; families?: { id: string; version: number }[] } = {}) {
  let host: HostFenceV1 | undefined = state.signedIn === false ? undefined : HOST;
  const families = state.families ?? [{ id: 'conversations', version: 1 }, { id: 'conversations', version: 2 }];
  const fake = createLabNanoCloudRich({ fence: () => host, safeMode: () => state.safeMode === true, families: () => families });
  const invoke: HostInvoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    const handler = fake.handlers[command];
    if (handler === undefined) throw new Error(`command ${command} not found`);
    return handler(args ?? {}) as T;
  };
  let owner: RequestFenceV1 | undefined = host === undefined ? undefined : requestFence(host, 1);
  const port = createDesktopRichPort(createNanoCloudRichClient(invoke), { key: 'lab-owner', fence: () => owner });
  const move = (next: HostFenceV1) => {
    host = next;
    owner = requestFence(next, 2);
  };
  return { fake, port, move, fence: () => owner ?? requestFence(HOST, 1), client: createNanoCloudRichClient(invoke) };
}

describe('Lab rich fake', () => {
  it('uploads, resumes a lost chunk without sending it again, sends once and offers the server file', async () => {
    const { fake, port } = setup();
    const policy = await port.policy();
    expect(policy).toEqual(LAB_RICH_POLICY);
    const picked = await port.transfer.pick();
    if (picked.outcome !== 'picked') throw new Error('picked');
    expect(picked.files.map((file) => [file.name, file.route, file.mimeType])).toEqual([
      ['photo.png', 'inline', null],
      ['table.csv', 'upload', 'text/csv'],
      ['report.docx', 'upload', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ]);
    const tray = createUploadTray(port.transfer);
    tray.add(picked.files);
    const [, csv, docx] = picked.files.map((file) => file.file);
    const writesOf = (name: string) => fake.chunkWrites.filter((write) => write.name === name);
    // The first step (table.csv, one chunk) reaches the server but its answer is lost.
    fake.loseNextAnswer('uploadStep');
    await tray.startPending();
    expect(tray.get().map((item) => item.upload.state)).toEqual(['inline', 'paused', 'uploaded']);
    await tray.startPending();
    expect(writesOf('table.csv')).toHaveLength(1);
    await tray.resume(csv);
    expect(tray.get().map((item) => item.upload.state)).toEqual(['inline', 'uploaded', 'uploaded']);
    // The resume read the server's offset; the chunk was not sent again.
    expect(writesOf('table.csv')).toEqual([{ name: 'table.csv', offset: 0, bytes: 10 }]);
    expect(fake.requests.filter((request) => request === 'GET chat/uploads/sessions/{id}')).toHaveLength(1);
    const offsets = writesOf('report.docx').map((write) => write.offset);
    expect(new Set(offsets).size).toBe(offsets.length);
    expect(writesOf('report.docx').reduce((sum, write) => sum + write.bytes, 0)).toBe(9_000_000);

    const taken = tray.take(policy.attachments);
    if (!taken.ok) throw new Error(taken.code);
    const outgoing = createOutgoing(port, { clientMessageId: 'cm_lab01', sessionId: 'sess_lab_report', message: 'Here are the files', model: null, files: taken.files });
    fake.loseNextAnswer('send');
    await outgoing.send();
    expect(outgoing.get()).toMatchObject({ status: 'interrupted', retryable: true });
    await outgoing.send();
    expect(outgoing.get()).toMatchObject({ status: 'answered', retryable: false });
    expect(fake.messagesOf('sess_lab_report')?.filter((entry) => entry.content === LAB_RICH_REPLY)).toHaveLength(1);
    await expect(port.transfer.uploadStep(docx)).rejects.toMatchObject({ code: 'handle-unknown' });

    const history = await port.history('sess_lab_report', {});
    const ref = history.files.find((file) => file.file !== null)!;
    expect(history.page.messages[ref.message].attachments[ref.attachment].name).toBe('report.docx');
    await expect(port.transfer.save(ref.file!)).resolves.toEqual({ outcome: 'saved', bytes: 2048 });
    expect(fake.saved).toEqual([{ target: 'C:/Lab/Downloads/report.docx', bytes: 2048 }]);
  });

  it('steers only a running turn, branches without touching the source and decides linked conversations explicitly', async () => {
    const { fake, port } = setup();
    const turnId = fake.startTurn('sess_lab_report');
    await expect(port.steer(turnId, '  Use the CSV  ')).resolves.toMatchObject({ outcome: 'steered' });
    await expect(port.deleteConversation('sess_lab_report')).rejects.toMatchObject({ code: 'turn-busy' });
    fake.finishTurn(turnId);
    await expect(port.steer(turnId, 'again')).rejects.toMatchObject({ code: 'turn-not-running' });

    const before = structuredClone(fake.messagesOf('sess_lab_report'));
    const branch = await createBranchModel(port).branch('sess_lab_report', 'b41', 41);
    expect(branch).toMatchObject({ kind: 'branched', branch: { parentSessionId: 'sess_lab_report', draft: 'Here is the table' } });
    expect(fake.messagesOf('sess_lab_report')).toEqual(before);

    const linked = await port.linked();
    expect(linked.linked.map((item) => item.state)).toEqual(['proposed', 'idle']);
    await expect(port.decideLinked(5, 'accept')).rejects.toMatchObject({ code: 'proposal-closed' });
    await expect(port.decideLinked(7, 'accept')).resolves.toMatchObject({ outcome: 'decided', linked: { state: 'queued' } });
    const hits = await port.search(' quarterly report ', null);
    expect(hits).toMatchObject({ query: 'quarterly report' });
    expect(hits.hits.map((hit) => hit.sessionId)).toContain('sess_lab_report');
    await expect(port.deleteConversation('sess_lab_notes')).resolves.toBe('deleted');
    await expect(port.deleteConversation('sess_lab_notes')).resolves.toBe('already-gone');
  });

  it('refuses safe mode, signed-out and a location without the family before any Nano request', async () => {
    for (const state of [{ safeMode: true }, { signedIn: false }, { families: [{ id: 'conversations', version: 1 }] }]) {
      const { fake, client, fence } = setup(state);
      const codes: string[] = [];
      for (const call of [() => client.policy(fence()), () => client.pickFiles(fence()), () => client.search(fence(), 'quarterly', null), () => client.uploadStep(fence(), 'AAAAAAAAAAAAAAAAAAAAAA')]) {
        try {
          await call();
          codes.push('answered');
        } catch (error) {
          codes.push((error as { code: string }).code);
        }
      }
      expect(new Set(codes).size, JSON.stringify(state)).toBe(1);
      expect(['safe-mode', 'stale-fence', 'feature-unavailable']).toContain(codes[0]);
      expect(fake.requests).toEqual([]);
    }
  });

  it('drops the handles of another location', async () => {
    const { port, move } = setup();
    const picked = await port.transfer.pick();
    if (picked.outcome !== 'picked') throw new Error('picked');
    move({ location: '["cloud","usr_synthetic01","ws_synthetic02","prf_2"]', accountGeneration: 3 });
    await expect(port.transfer.uploadStep(picked.files[1].file)).rejects.toMatchObject({ code: 'handle-unknown' });
    await expect(port.transfer.release(picked.files.map((file) => file.file))).resolves.toBe(0);
  });
});
