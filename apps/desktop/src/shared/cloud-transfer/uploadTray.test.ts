import { describe, expect, it } from 'vitest';
import fixture from '../../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import type { NanoCloudAttachmentPolicyV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import { PortFailure, failureCode, type FileTransferPort, type TransferFile, type TransferUploadState } from './transferPort';
import { createUploadTray } from './uploadTray';

const POLICY = fixture.policy.host.attachments as NanoCloudAttachmentPolicyV1;
const [A, B] = fixture.handles.valid;
const CSV: TransferFile = { file: A, name: 'table.csv', size: 10, route: 'inline', mimeType: null };
const DOC: TransferFile = { file: B, name: 'report.docx', size: 12, route: 'upload', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** A port whose step answers are scripted; every call is recorded. */
function port(steps: (TransferUploadState | Error | (() => Promise<TransferUploadState>))[]) {
  const calls: string[] = [];
  const transfer: FileTransferPort = {
    pick: async () => ({ outcome: 'cancelled' }),
    async uploadStep(file) {
      calls.push(`step ${file}`);
      const next = steps.shift();
      if (next === undefined) throw new Error('no scripted step');
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next() : next;
    },
    async cancelUpload(file) {
      calls.push(`cancel ${file}`);
      return 'cancelled';
    },
    async release(files) {
      calls.push(`release ${files.join(',')}`);
      return files.length;
    },
    save: async () => ({ outcome: 'cancelled' }),
  };
  return { calls, transfer };
}

describe('upload tray', () => {
  it('uploads chunk by chunk while each step advances and then can be sent', async () => {
    const { calls, transfer } = port([
      { state: 'uploading', sent: 4, size: 12 },
      { state: 'uploading', sent: 8, size: 12 },
      { state: 'uploaded', size: 12 },
    ]);
    const tray = createUploadTray(transfer);
    tray.add([CSV, DOC, CSV]);
    expect(tray.get().map((item) => item.upload.state)).toEqual(['inline', 'pending']);
    expect(tray.sendable(POLICY)).toEqual({ ok: false, code: 'attachment-pending' });
    await tray.startPending();
    expect(calls).toEqual([`step ${B}`, `step ${B}`, `step ${B}`]);
    expect(tray.attachments(POLICY, 'composer').map((item) => [item.label, item.progress ?? null, item.presentation])).toEqual([
      ['table.csv', null, 'file'],
      ['report.docx', 100, 'file'],
    ]);
    expect(tray.take(POLICY)).toEqual({ ok: true, files: [A, B] });
    expect(tray.get()).toEqual([]);
    // Taking hands the handles over; the tray does not release them.
    expect(calls.filter((call) => call.startsWith('release'))).toEqual([]);
  });

  it('stops at a lost answer and continues only by an explicit resume, without a second chunk request', async () => {
    const { calls, transfer } = port([
      { state: 'uploading', sent: 4, size: 12 },
      { state: 'paused', reason: 'interrupted', sent: 4, size: 12 },
      { state: 'uploading', sent: 8, size: 12 },
      { state: 'uploaded', size: 12 },
    ]);
    const tray = createUploadTray(transfer);
    tray.add([DOC]);
    await tray.startPending();
    expect(calls).toHaveLength(2);
    expect(tray.get()[0].upload).toEqual({ state: 'paused', reason: 'interrupted', sent: 4, size: 12 });
    await tray.startPending();
    expect(calls).toHaveLength(2);
    await tray.resume(B);
    expect(calls).toHaveLength(4);
    expect(tray.get()[0].upload.state).toBe('uploaded');
  });

  it('ends a run whose step does not advance and keeps a refusal until an explicit resume', async () => {
    const { calls, transfer } = port([
      { state: 'uploading', sent: 4, size: 12 },
      { state: 'uploading', sent: 4, size: 12 },
      new PortFailure('upload-gone'),
    ]);
    const tray = createUploadTray(transfer);
    tray.add([DOC]);
    await tray.startPending();
    expect(calls).toHaveLength(2);
    await tray.resume(B);
    expect(calls).toHaveLength(3);
    expect(tray.get()[0].failure).toBe('upload-gone');
    expect(tray.attachments(POLICY, 'composer')[0].unavailable).toBe(true);
    expect(tray.sendable(POLICY)).toEqual({ ok: false, code: 'attachment-pending' });
  });

  it('keeps the refusal of another owner and never takes its answer for this one', async () => {
    const { transfer } = port([new PortFailure('stale')]);
    const tray = createUploadTray(transfer);
    tray.add([DOC]);
    await tray.startPending();
    expect(tray.get()[0].failure).toBe('stale');
    expect(tray.take(POLICY).ok).toBe(false);
  });

  it('removes a file after its outstanding step, cancels the partial upload and releases the handle', async () => {
    let finish: (state: TransferUploadState) => void = () => undefined;
    const { calls, transfer } = port([() => new Promise((resolve) => (finish = resolve))]);
    const tray = createUploadTray(transfer);
    tray.add([DOC, CSV]);
    const running = tray.startPending();
    await Promise.resolve();
    await tray.remove(B);
    expect(calls).toEqual([`step ${B}`]);
    finish({ state: 'uploading', sent: 4, size: 12 });
    await running;
    expect(calls).toEqual([`step ${B}`, `cancel ${B}`, `release ${B}`]);
    expect(tray.get().map((item) => item.file.file)).toEqual([A]);
    await tray.remove(A);
    expect(calls.at(-1)).toBe(`release ${A}`);
  });

  it('applies the server limits only', () => {
    const { transfer } = port([]);
    const tray = createUploadTray(transfer);
    tray.add([{ ...CSV, size: 0 }]);
    expect(tray.sendable(POLICY)).toEqual({ ok: false, code: 'attachment-empty' });
    const many = createUploadTray(transfer);
    many.add(Array.from({ length: POLICY.maxCount + 1 }, (_, index) => ({ ...CSV, file: `${'A'.repeat(20)}${String(index).padStart(2, '0')}` })));
    expect(many.sendable(POLICY)).toEqual({ ok: false, code: 'attachment-count' });
    const large = createUploadTray(transfer);
    large.add([{ ...CSV, size: POLICY.maxFileBytes + 1 }]);
    expect(large.sendable(POLICY)).toEqual({ ok: false, code: 'attachment-too-large' });
    const image = createUploadTray(transfer);
    image.add([{ ...CSV, name: 'photo.PNG' }]);
    expect(image.attachments(POLICY, 'composer')[0]).toMatchObject({ presentation: 'image', openable: false, downloadable: false });
  });

  it('releases every handle once when its owner ends and drops later answers', async () => {
    let finish: (state: TransferUploadState) => void = () => undefined;
    const { calls, transfer } = port([() => new Promise((resolve) => (finish = resolve))]);
    const tray = createUploadTray(transfer);
    tray.add([CSV, DOC]);
    const running = tray.startPending();
    await tray.dispose();
    await tray.dispose();
    finish({ state: 'uploaded', size: 12 });
    await running;
    expect(calls).toEqual([`step ${B}`, `release ${A},${B}`]);
    expect(tray.get()).toEqual([]);
  });

  it('reads the code of any rejection', () => {
    expect(failureCode(new PortFailure('handle-unknown'))).toBe('handle-unknown');
    expect(failureCode({ code: 'offline' })).toBe('offline');
    expect(failureCode(new Error('x'))).toBe('unknown');
    expect(failureCode(undefined)).toBe('unknown');
  });
});
