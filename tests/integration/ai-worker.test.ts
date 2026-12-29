// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifySingleBookmark } from '@/core/ai/classifier';
import { createVaultDb, type VaultDatabase } from '@/core/db';
import {
  deleteBookmark,
  importNativeBookmarkRecord,
  restoreBookmark,
  softDeleteBookmark,
  upsertBookmarkWithSnapshot,
} from '@/core/db/repository';
import { AiQueueWorker } from '@/entrypoints/background/ai-worker';
import { type AppSettings, DEFAULT_SETTINGS } from '@/types';
import llmFixtures from '../fixtures/llm-responses.json';

const capturedPayloads: Array<{ url: string; body: string }> = [];
let mockMode: 'valid' | 'newFolder' | 'failOnce' = 'valid';
let failOnceCount = 0;

const server = setupServer(
  http.post('https://mock-llm.local/v1/chat/completions', async ({ request }) => {
    const bodyText = await request.text();
    capturedPayloads.push({ url: request.url, body: bodyText });

    if (mockMode === 'failOnce') {
      failOnceCount++;
      if (failOnceCount === 1) {
        return new HttpResponse('Internal Error', { status: 500 });
      }
      return HttpResponse.json(llmFixtures.valid);
    }

    if (mockMode === 'newFolder') {
      return HttpResponse.json(llmFixtures.newFolderLowConfidence);
    }

    return HttpResponse.json(llmFixtures.valid);
  }),
);

describe('AI 异步队列、隐私脱敏防线与崩溃恢复 (ai-worker)', () => {
  let db: VaultDatabase;

  const baseSettings: AppSettings = {
    ...DEFAULT_SETTINGS,
    llm: {
      ...DEFAULT_SETTINGS.llm,
      baseUrl: 'https://mock-llm.local/v1',
      apiKey: 'sk-test-123',
      model: 'mock-model',
    },
  };

  it.each(['review', 'auto'] as const)(
    '等待 AI 时保留用户修改，忽略已删除记录 (%s)',
    async (mode) => {
      for (const [index, action] of ['edit', 'trash', 'delete', 'note', 'restore'].entries()) {
        const { bookmark } = await upsertBookmarkWithSnapshot(
          {
            topicId: 900 + index,
            postNumber: 1,
            title: '测试',
            url: 'https://linux.do/t/topic/900',
            author: 'test',
            discourseCategory: '开发',
            discourseTags: [],
          },
          db,
        );
        const id = bookmark.id;
        const result = await classifySingleBookmark({
          bookmarkId: id,
          mode,
          db,
          settings: baseSettings,
          fetchImpl: async () => {
            await db.bookmarks.update(id, {
              note: '新批注',
              starred: true,
              ...(action === 'note' ? {} : { folderId: 'tools', tags: ['手动'] }),
            });
            if (action === 'trash' || action === 'restore') await softDeleteBookmark(id, db);
            if (action === 'restore') await restoreBookmark(id, db);
            if (action === 'delete') await deleteBookmark(id, db);
            return Response.json(llmFixtures.valid);
          },
        });
        const saved = await db.bookmarks.get(id);
        if (action === 'note') {
          expect(saved).toMatchObject({
            note: '新批注',
            starred: true,
            aiStatus: mode === 'auto' ? 'done' : 'review',
          });
          if (mode === 'auto') expect(saved?.folderId).toBe('guides');
          continue;
        }
        if (action === 'restore') {
          expect(saved?.deletedAt).toBeUndefined();
          expect(saved?.aiStatus).toBe('skipped');
        }
        if (action === 'delete') expect(saved).toBeUndefined();
        else {
          expect(saved).toMatchObject({
            note: '新批注',
            starred: true,
            folderId: 'tools',
            tags: ['手动'],
          });
          if (action === 'trash') expect(saved?.deletedAt).toBeTruthy();
        }
        if (action !== 'edit') expect(result.status).toBe('skipped');
        else expect(result.status).toBe('review');
      }
    },
  );

  beforeAll(() => server.listen());
  afterAll(() => server.close());

  beforeEach(() => {
    db = createVaultDb(`test_ai_worker_${crypto.randomUUID()}`);
    capturedPayloads.length = 0;
    mockMode = 'valid';
    failOnceCount = 0;
  });

  afterEach(async () => {
    server.resetHandlers();
    await db.delete();
  });

  it('高置信度命中现有目录时自动完成分类并清理队列', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 101,
        postNumber: 1,
        url: 'https://linux.do/t/topic/101',
        title: 'Cloudflare R2 图床指南',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['cloudflare'],
        snapshotMarkdown: '详细部署步骤与 Wrangler 命令',
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['101:1'], 'auto');
    const processed = await worker.processAll();

    expect(processed).toBe(1);
    const updated = await db.bookmarks.get('101:1');
    expect(updated?.aiStatus).toBe('done');
    expect(updated?.folderId).toBe('guides');
    expect(updated?.tags).toContain('Cloudflare');
    expect(await db.aiQueue.count()).toBe(0);
  });

  it('低置信度或建议新建分类时进入 review 审核台，不自动乱建目录', async () => {
    mockMode = 'newFolder';
    await upsertBookmarkWithSnapshot(
      {
        topicId: 102,
        postNumber: 1,
        url: 'https://linux.do/t/topic/102',
        title: '迷你主机改水冷实测',
        author: 'maker',
        discourseCategory: '硬件',
        discourseTags: [],
        snapshotMarkdown: '温控数据实测记录',
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['102:1'], 'auto');
    await worker.processAll();

    const updated = await db.bookmarks.get('102:1');
    expect(updated?.aiStatus).toBe('review');
    expect(updated?.aiSuggestion?.folderName).toBe('硬件折腾');
    expect(updated?.aiSuggestion?.isNewFolder).toBe(true);
    // 确认未私自自动创建新文件夹
    const rogue = await db.folders.where('name').equals('硬件折腾').first();
    expect(rogue).toBeUndefined();
  });

  it('【隐私安全审计】隐私板块在 title-only 策略下绝不向云端发送正文内容', async () => {
    const secretPayload = 'TOP_SECRET_PRIVATE_BODY_DO_NOT_LEAK_998877';
    await upsertBookmarkWithSnapshot(
      {
        topicId: 103,
        postNumber: 1,
        url: 'https://linux.do/t/topic/103',
        title: '普通讨论标题',
        author: 'insider',
        discourseCategory: '深海',
        discourseTags: [],
        snapshotMarkdown: secretPayload,
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => ({
        ...baseSettings,
        privacy: { ...baseSettings.privacy, strategy: 'title-only' },
      }),
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['103:1'], 'auto');
    await worker.processAll();

    expect(capturedPayloads).toHaveLength(1);
    expect(capturedPayloads[0]!.body).not.toContain(secretPayload);
    expect(capturedPayloads[0]!.body).toContain('普通讨论标题');
    expect(capturedPayloads[0]!.body).not.toMatch(/insider|深海|教程攻略|主楼/);
  });

  it('原生导入补齐私信标记，重复收藏不会降级，继承目录不进入请求', async () => {
    const item = {
      topicId: 913,
      postNumber: 1,
      title: '共享标题',
      url: 'https://linux.do/t/topic/913',
      author: 'privateAuthor',
      discourseCategory: '开发调优',
      discourseTags: ['共享标签'],
      snapshotMarkdown: 'privateBody',
    };
    await upsertBookmarkWithSnapshot({ ...item, folderId: 'guides' }, db);
    const reply = { ...item, postNumber: 2 };
    await upsertBookmarkWithSnapshot(reply, db);
    await importNativeBookmarkRecord(
      {
        ...reply,
        isPrivateMessage: true,
        readStatus: 'read',
        source: 'native-import',
        aiStatus: 'pending',
        createdAt: Date.now(),
      },
      db,
    );
    await upsertBookmarkWithSnapshot({ ...reply, isPrivateMessage: false }, db);
    expect((await db.bookmarks.get('913:2'))?.isPrivateMessage).toBe(true);
    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      intervalMs: 0,
      sleepFn: async () => undefined,
    });
    await worker.enqueue(['913:2'], 'auto');
    await worker.processAll();
    expect(capturedPayloads).toHaveLength(1);
    const body = capturedPayloads[0]!.body;
    expect(body).toContain('共享标题');
    expect(body).toContain('共享标签');
    expect(body).not.toMatch(/privateAuthor|privateBody|开发调优|教程攻略|913|#2楼/);
  });

  it('命中 skipAi 本地前置规则时零 API 调用直接完成分类', async () => {
    await upsertBookmarkWithSnapshot(
      {
        topicId: 104,
        postNumber: 1,
        url: 'https://linux.do/t/topic/104',
        title: '限时白嫖 100 美元免费额度',
        author: 'hunter',
        discourseCategory: '福利羊毛',
        discourseTags: [],
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => ({
        ...baseSettings,
        rules: [
          {
            id: 'r1',
            name: '羊毛直达',
            enabled: true,
            matchCategory: '福利羊毛',
            targetFolderId: 'deals',
            addTags: ['羊毛'],
            skipAi: true,
          },
        ],
      }),
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['104:1'], 'auto');
    await worker.processAll();

    expect(capturedPayloads).toHaveLength(0);
    const updated = await db.bookmarks.get('104:1');
    expect(updated?.folderId).toBe('deals');
    expect(updated?.aiStatus).toBe('done');
  });

  it('MV3 Service Worker 休眠中断后能自动恢复 running 任务并重试瞬时 500 错误', async () => {
    mockMode = 'failOnce';
    await upsertBookmarkWithSnapshot(
      {
        topicId: 105,
        postNumber: 1,
        url: 'https://linux.do/t/topic/105',
        title: '崩溃恢复测试帖',
        author: 'ops',
        discourseCategory: '开发调优',
        discourseTags: [],
      },
      db,
    );

    // 模拟上次 Service Worker 被强杀遗留的 running 状态任务
    await db.aiQueue.add({
      bookmarkId: '105:1',
      mode: 'auto',
      status: 'running',
      attempts: 0,
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
    });

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      maxAttempts: 2,
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    const processed = await worker.processAll();
    expect(processed).toBe(2); // 第一次 500 失败 + 第二次重试成功
    const updated = await db.bookmarks.get('105:1');
    expect(updated?.aiStatus).toBe('done');
    expect(await db.aiQueue.count()).toBe(0);
  });

  it('aiTagMode 为 strict 时仅保留已有标签库中的标签并自动对齐大小写', async () => {
    // 预先种下一条带已有规范标签 `cloudflare`（小写）的收藏
    await upsertBookmarkWithSnapshot(
      {
        topicId: 106,
        postNumber: 1,
        url: 'https://linux.do/t/topic/106',
        title: '已有标签种子帖',
        author: 'seed',
        discourseCategory: '开发调优',
        discourseTags: [],
        tags: ['cloudflare'],
        aiStatus: 'done',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 107,
        postNumber: 1,
        url: 'https://linux.do/t/topic/107',
        title: '严格标签过滤测试帖',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: 'Cloudflare Workers 教程',
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => ({
        ...baseSettings,
        llm: { ...baseSettings.llm, aiTagMode: 'strict' },
      }),
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['107:1'], 'auto');
    await worker.processAll();

    const updated = await db.bookmarks.get('107:1');
    // llmFixtures.valid 返回 ["Cloudflare", "图床", "Workers"]；严格模式下仅命中已有库 `cloudflare` 并对齐大小写
    expect(updated?.aiStatus).toBe('done');
    expect(updated?.tags).toEqual(['cloudflare']);
  });

  it('同帖主楼已有归类时，新增回复楼层 AI 分类自动锁定同帖分类绝不拆散（即便 LLM 建议新建低置信分类）', async () => {
    mockMode = 'newFolder';
    // 主楼已归类到 guides
    await upsertBookmarkWithSnapshot(
      {
        topicId: 108,
        postNumber: 1,
        url: 'https://linux.do/t/topic/108',
        title: '同帖防拆散测试',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        folderId: 'guides',
        aiStatus: 'done',
      },
      db,
    );
    // 新收藏同帖 #14 楼
    await upsertBookmarkWithSnapshot(
      {
        topicId: 108,
        postNumber: 14,
        url: 'https://linux.do/t/topic/108/14',
        title: '同帖防拆散测试',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '14楼补充了额外的散热与脚本方案',
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['108:14'], 'auto');
    await worker.processAll();

    // Prompt 中携带了同帖已归属分类上下文
    expect(capturedPayloads[0]?.body).toContain('同帖已归属分类：教程攻略');
    // 落库结果锁定归入主楼所在的 guides，不被 LLM 的「硬件折腾」新分类建议拆散
    const updated = await db.bookmarks.get('108:14');
    expect(updated?.aiStatus).toBe('done');
    expect(updated?.folderId).toBe('guides');
  });

  it('跨帖有界并发提速且同帖严格串行：主楼先落库后同帖回复再执行并自动继承分类，且附带 max_tokens 与 JSON 模式', async () => {
    let activeRequests = 0;
    let maxConcurrent = 0;
    const events: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];

    server.use(
      http.post('https://concurrent-llm.local/v1/chat/completions', async ({ request }) => {
        const body = (await request.json()) as {
          messages: Array<{ role: string; content: string }>;
          max_tokens?: number;
          response_format?: { type: string };
        };
        bodies.push(body as unknown as Record<string, unknown>);
        const userText = body.messages[1]?.content ?? '';
        const tag = userText.includes('T201-OP')
          ? '201:1'
          : userText.includes('T201-R14')
            ? '201:14'
            : userText.includes('T202-OP')
              ? '202:1'
              : '203:1';

        activeRequests++;
        maxConcurrent = Math.max(maxConcurrent, activeRequests);
        events.push(`start:${tag}`);
        await new Promise((r) => setTimeout(r, 45));
        events.push(`end:${tag}`);
        activeRequests--;

        // 对 201:14 故意返回低置信新分类，验证主楼先完成后回复仍被锁定归入 guides
        if (tag === '201:14') {
          return HttpResponse.json(llmFixtures.newFolderLowConfidence);
        }
        return HttpResponse.json(llmFixtures.valid);
      }),
    );

    // 刻意先放同帖回复 201:14，再放主楼 201:1，验证调度器依然优先调度主楼 #1
    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 14,
        url: 'https://linux.do/t/topic/201/14',
        title: 'T201-R14 同帖回复',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '14楼补充',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 201,
        postNumber: 1,
        url: 'https://linux.do/t/topic/201',
        title: 'T201-OP 同帖主楼',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '主楼正文',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 202,
        postNumber: 1,
        url: 'https://linux.do/t/topic/202',
        title: 'T202-OP 独立帖子A',
        author: 'c',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '正文A',
      },
      db,
    );
    await upsertBookmarkWithSnapshot(
      {
        topicId: 203,
        postNumber: 1,
        url: 'https://linux.do/t/topic/203',
        title: 'T203-OP 独立帖子B',
        author: 'd',
        discourseCategory: '开发调优',
        discourseTags: [],
        snapshotMarkdown: '正文B',
      },
      db,
    );

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => ({
        ...baseSettings,
        llm: {
          ...baseSettings.llm,
          baseUrl: 'https://concurrent-llm.local/v1',
          concurrency: 3,
        },
      }),
      intervalMs: 0,
      sleepFn: async () => undefined,
    });

    await worker.enqueue(['201:14', '201:1', '202:1', '203:1'], 'auto');
    const processed = await worker.processAll();

    expect(processed).toBe(4);
    // 跨帖 201/202/203 真实达到 3 路并发
    expect(maxConcurrent).toBe(3);
    // 同帖主楼 201:1 必须在回复 201:14 启动前彻底完成，避免同帖竞态
    expect(events.indexOf('end:201:1')).toBeLessThan(events.indexOf('start:201:14'));

    // 校验所有分类请求均携带小输出预算与 JSON Mode
    for (const reqBody of bodies) {
      expect(reqBody.max_tokens).toBe(380);
      expect(reqBody.response_format).toEqual({ type: 'json_object' });
    }

    // 校验 201:14 继承了主楼 201:1 刚落库的 guides 分类，未被拆散
    const op = await db.bookmarks.get('201:1');
    const reply = await db.bookmarks.get('201:14');
    expect(op?.folderId).toBe('guides');
    expect(reply?.folderId).toBe('guides');
    expect(reply?.aiStatus).toBe('done');
  });

  it('开启真实错峰 intervalMs > 0 且接口极速返回时，所有排队任务精确各处理 1 次绝不重复领取或遗漏', async () => {
    for (const topicId of [301, 302, 303]) {
      await upsertBookmarkWithSnapshot(
        {
          topicId,
          postNumber: 1,
          url: `https://linux.do/t/topic/${topicId}`,
          title: `极速错峰测试 ${topicId}`,
          author: 'tester',
          discourseCategory: '开发调优',
          discourseTags: [],
          snapshotMarkdown: '正文',
        },
        db,
      );
    }

    const worker = new AiQueueWorker({
      db,
      getSettingsFn: async () => baseSettings,
      intervalMs: 30,
    });

    await worker.enqueue(['301:1', '302:1', '303:1'], 'review');
    const processed = await worker.processAll();

    expect(processed).toBe(3);
    expect(capturedPayloads).toHaveLength(3);
    expect(await db.aiQueue.count()).toBe(0);
    for (const id of ['301:1', '302:1', '303:1']) {
      expect((await db.bookmarks.get(id))?.aiStatus).toBe('review');
    }
  });
});
