import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { vaultDb } from '@/core/db';
import { nativeKey } from '@/core/sync/native-migration';
import {
  getActiveNativeSyncProgress,
  NATIVE_IMPORT_PROGRESS_KEY,
  resolveResumeCapability,
  stopActiveNativeSync,
} from '@/entrypoints/background/native-sync';
import { DEFAULT_SETTINGS, type NativeImportProgress } from '@/types';

vi.mock('@/core/settings/store', () => ({
  getSettings: vi.fn(async () => ({
    ...DEFAULT_SETTINGS,
    nativeSync: {
      ...DEFAULT_SETTINGS.nativeSync,
      baseOrigin: 'https://linux.do',
      username: 'alice',
    },
  })),
  patchSettings: vi.fn(async () => DEFAULT_SETTINGS),
}));

function makeProgress(overrides: Partial<NativeImportProgress>): NativeImportProgress {
  return {
    running: false,
    mode: 'full',
    phase: 'paused',
    message: 'paused',
    pagesFetched: 1,
    discoveredCount: 10,
    importedCount: 0,
    skippedCount: 0,
    skippedNonPostCount: 0,
    snapshotDone: 0,
    snapshotTotal: 0,
    snapshotFailedCount: 0,
    queuedAiCount: 0,
    updatedAt: Date.now(),
    batchBaseOrigin: 'https://linux.do',
    batchUsername: 'alice',
    ...overrides,
  };
}

describe('resolveResumeCapability 恢复契约', () => {
  const key = nativeKey('https://linux.do', 'alice');

  beforeEach(async () => {
    await vaultDb.nativeTasks.clear();
  });

  afterEach(async () => {
    await vaultDb.nativeTasks.clear();
  });

  it('full 模式仅在 scan / write 断点时允许继续，无断点或 preview 不显示继续按钮', async () => {
    expect(await resolveResumeCapability(makeProgress({ mode: 'full' }))).toMatchObject({
      canResume: false,
    });

    await vaultDb.nativeTasks.put({
      key,
      phase: 'preview',
      paths: ['/u/alice/bookmarks.json'],
      scanned: 5,
      nonPost: 0,
      imported: 0,
      existing: 0,
      ignored: 0,
      written: 0,
    });
    expect(await resolveResumeCapability(makeProgress({ mode: 'full' }))).toMatchObject({
      canResume: false,
    });

    await vaultDb.nativeTasks.put({
      key,
      phase: 'scan',
      paths: ['/u/alice/bookmarks.json'],
      next: '/u/alice/bookmarks.json?page=1',
      scanned: 20,
      nonPost: 0,
      imported: 0,
      existing: 0,
      ignored: 0,
      written: 0,
    });
    expect(await resolveResumeCapability(makeProgress({ mode: 'full' }))).toMatchObject({
      canResume: true,
      resumeLabel: '继续扫描',
      fullAction: 'scan',
    });

    await vaultDb.nativeTasks.put({
      key,
      phase: 'write',
      paths: ['/u/alice/bookmarks.json'],
      scanned: 20,
      nonPost: 0,
      imported: 10,
      existing: 0,
      ignored: 0,
      written: 1,
    });
    expect(await resolveResumeCapability(makeProgress({ mode: 'full' }))).toMatchObject({
      canResume: true,
      resumeLabel: '继续写入',
      fullAction: 'confirm',
    });
  });

  it('incremental 模式仅在存在 :delta 断点时允许继续同步', async () => {
    expect(await resolveResumeCapability(makeProgress({ mode: 'incremental' }))).toMatchObject({
      canResume: false,
    });

    await vaultDb.nativeTasks.put({
      key: `${key}:delta`,
      phase: 'delta',
      paths: ['/u/alice/bookmarks.json'],
      next: '/u/alice/bookmarks.json?page=1',
      scanned: 20,
      nonPost: 0,
      imported: 5,
      existing: 15,
      ignored: 0,
      written: 1,
    });
    expect(await resolveResumeCapability(makeProgress({ mode: 'incremental' }))).toMatchObject({
      canResume: true,
      resumeLabel: '继续同步',
    });
  });

  it('无活跃控制器时残留的僵尸 running=true 状态可被取消/暂停按钮与查询接口立即回收', async () => {
    const zombie = makeProgress({
      running: true,
      mode: 'incremental',
      phase: 'detecting',
      message: '正在准备书签同步…',
    });
    await browser.storage.local.set({ [NATIVE_IMPORT_PROGRESS_KEY]: zombie });

    const stopped = await stopActiveNativeSync('cancel');
    expect(stopped).toBe(true);

    const afterCancel = await getActiveNativeSyncProgress();
    expect(afterCancel?.running).toBe(false);
    expect(afterCancel?.phase).toBe('cancelled');

    // 若再次残留僵尸 running=true，直接查询进度也会自动回收为 paused
    await browser.storage.local.set({ [NATIVE_IMPORT_PROGRESS_KEY]: zombie });
    const recovered = await getActiveNativeSyncProgress();
    expect(recovered?.running).toBe(false);
  });
});
