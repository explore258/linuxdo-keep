import {
  BookOpen,
  Cloud,
  ExternalLink,
  FolderCog,
  HelpCircle,
  Keyboard,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Badge, Button } from '@/ui/components/ui/primitives';

export interface HelpCenterPanelProps {
  appVersion: string;
  onJumpTab?: (tab: 'review' | 'folders' | 'tags' | 'llm' | 'sync') => void;
}

const SHORTCUT_GROUPS = [
  {
    group: '全局快捷键',
    items: [
      { keys: 'Alt + Shift + L', desc: '快速呼出 / 收起 DoKeep 侧边栏' },
      { keys: 'Alt + Shift + V', desc: '打开独立宽屏精读页' },
      { keys: 'Alt + K', desc: '呼出全库命令面板（搜标题、摘要、个人批注与分类）' },
    ],
  },
  {
    group: '大屏精读键盘流',
    items: [
      { keys: 'J / K 或 ↓ / ↑', desc: '切换下一篇 / 上一篇收藏' },
      { keys: 'F', desc: '开启 / 退出专注阅读模式（隐藏左栏与中栏）' },
      { keys: 'S', desc: '当前帖子加星标 / 取消星标' },
      { keys: 'R', desc: '当前帖子标记已读 / 未读' },
      { keys: 'O', desc: '在新标签页打开原帖（同步触发自动已读）' },
      { keys: 'Esc', desc: '退出专注模式、关闭目录、更多菜单或弹窗' },
    ],
  },
  {
    group: '中间栏批量多选',
    items: [
      { keys: 'Shift + 点击', desc: '快速进入多选并连续区间勾选' },
      { keys: 'Ctrl / Cmd + 点击', desc: '快速进入多选并逐条勾选' },
      { keys: 'Ctrl / Cmd + A', desc: '多选模式下全选当前筛选列表' },
    ],
  },
];

const FEATURE_CARDS = [
  {
    icon: BookOpen,
    title: '离线快照与图片灯箱',
    desc: '收藏时以 gzip 压缩正文 Markdown 存入本地冷表，原帖 404 后仍可离线精读；图片按需加载，支持登录态代理重试、全屏放大及「无图极速模式」。',
  },
  {
    icon: Sparkles,
    title: '幕后 AI 整理与审核台',
    desc: '配置任意 OpenAI 兼容接口（或本地 Ollama）后，自动生成一句话摘要、归类与归一化标签；低置信度或新建目录建议统一进「AI 审核台」把关。',
  },
  {
    icon: ShieldCheck,
    title: '隐私板块脱敏防线',
    desc: '命中深海 / 搞七捻三 / 内板等隐私板块时，默认仅发送标题元数据或自动路由到本地 Ollama，绝不静默上传敏感正文；所有导出与同步强制剥离密钥。',
  },
  {
    icon: Trash2,
    title: '原地 3 秒撤销与回收站',
    desc: '删除卡片时原地变成 3 秒进度条撤销卡（撤销零落库）；到期后进入回收站保留快照，可随时恢复、按周期（默认 30 天）自动清理或一键清空。',
  },
];

const FAQ_ITEMS = [
  {
    q: '为什么刚安装收藏帖子时没有自动 AI 分类？',
    a: '为避免静默发送无效请求，远程大模型端点需在「模型与隐私」填写 API Key 后才启用自动分类；若使用本机 Ollama（localhost / 127.0.0.1），API Key 可留空。',
  },
  {
    q: '「未读待看」里我看完一篇帖子怎么没有立刻消失？',
    a: '这是防跳动设计：在大屏精读停留 3 秒或打开原帖后，系统已自动将其标为已读并扣减未读计数，但当前会话中会暂时留在列表里避免阅读中途跳走，切走视图后自动清出。',
  },
  {
    q: '如何把收藏迁移到另一台电脑或做长期备份？',
    a: '在「同步与空间」可一键导出脱敏 JSON（可选含离线快照）、CSV 或 Obsidian Markdown；也可以配置坚果云等 WebDAV 或 GitHub 私有 Gist 实现多端增量合并同步。',
  },
  {
    q: '手机端用 Linux.do App 收藏的书签，怎么同步进 DoKeep？',
    a: '在「导入与巡检」中点击「自动识别账号」即可免填用户名，首次可使用「开始导入原生书签」全量迁移（自动补齐真实板块名、手机端备注与完整离线快照），之后开启「顺风车自动同步」（默认 24 小时冷却）或随时点击大屏左上角「同步原站」即可单向增量拉取手机新增书签。',
  },
  {
    q: '想取消某篇帖子的收藏怎么办？',
    a: '在 Linux.do 原帖再次点击「★ 已收藏」按钮即可取消（移入回收站并附撤销提示）；也可在侧边栏或大屏列表卡片右上角点删除图标。',
  },
];

export function HelpCenterPanel({ appVersion, onJumpTab }: HelpCenterPanelProps) {
  return (
    <div data-testid="help-center-panel" className="space-y-5 text-xs">
      {/* 1. 三步快速上手 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-[var(--accent-text)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              3 步快速上手 DoKeep
            </h2>
          </div>
          <Badge tone="teal">本地优先 · 轻量开源</Badge>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">
              01 · 帖内一键存
            </div>
            <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
              在 Linux.do 任意帖子主楼或单楼层点击 <strong>☆ 收藏</strong>
              ，自动抓取纯净离线 Markdown 快照；再点一次即可取消收藏。
            </p>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">
              02 · 侧栏快查 / 大屏精读
            </div>
            <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
              点扩展图标用侧边栏快速检索，点 <strong>大屏</strong>{' '}
              进入三栏宽屏精读，支持个人批注、专注模式、长文目录与多选批量整理。
            </p>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">
              03 · 可选 AI 整理与同步
            </div>
            <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
              按需配置 OpenAI 兼容模型或本地 Ollama
              自动归类打标，也可在「分类管理」中填写分类说明提升 AI 归类准确度。
            </p>
          </div>
        </div>

        {onJumpTab && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="xs" onClick={() => onJumpTab('folders')}>
              <FolderCog className="h-3 w-3" />
              去管理分类与图标
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('llm')}>
              <ShieldCheck className="h-3 w-3" />
              去配置模型与隐私
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('sync')}>
              <Cloud className="h-3 w-3" />
              去配置备份与云同步
            </Button>
          </div>
        )}
      </section>

      {/* 2. 快捷键速查 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-2">
          <Keyboard className="h-4 w-4 text-[var(--accent-text)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">快捷键速查</h2>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
          {SHORTCUT_GROUPS.map((section) => (
            <div key={section.group} className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                {section.group}
              </div>
              <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                {section.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-start justify-between gap-2 px-2.5 py-2"
                  >
                    <kbd className="shrink-0 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                      {item.keys}
                    </kbd>
                    <span className="text-right text-[11px] leading-snug text-[var(--text-secondary)]">
                      {item.desc}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. 核心机制一览 */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {FEATURE_CARDS.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.title}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                <Icon className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                <span>{card.title}</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-[var(--text-secondary)]">{card.desc}</p>
            </div>
          );
        })}
      </section>

      {/* 4. 常见问题 FAQ */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">常见问题 (FAQ)</h2>
        <div className="mt-3 divide-y divide-[var(--border-subtle)]">
          {FAQ_ITEMS.map((item) => (
            <div key={item.q} className="py-2.5 first:pt-0 last:pb-0">
              <div className="font-medium text-[var(--text-primary)]">Q：{item.q}</div>
              <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">{item.a}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 5. 开源信息与问题反馈 */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[11px] text-[var(--text-muted)]">
        <div>
          <span className="font-semibold text-[var(--text-primary)]">DoKeep v{appVersion}</span>
          <span className="mx-2">·</span>
          <span>MIT 开源协议 · 非 Linux.do 官方扩展，所有数据默认仅保存在本地浏览器</span>
        </div>
        <div className="flex items-center gap-3">
          <a
            href="https://github.com/explore258/linuxdo-keep"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[var(--accent-text)] hover:underline"
          >
            GitHub 仓库
            <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href="https://github.com/explore258/linuxdo-keep/issues"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[var(--accent-text)] hover:underline"
          >
            反馈建议
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </section>
    </div>
  );
}
