import {
  Activity,
  BookOpen,
  BookOpenText,
  Cloud,
  ExternalLink,
  Filter,
  FolderCog,
  HelpCircle,
  Keyboard,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Badge, Button } from '@/ui/components/ui/primitives';

export type HelpJumpTarget =
  'general' | 'reading' | 'review' | 'folders' | 'tags' | 'llm' | 'rules' | 'import' | 'sync';

export interface HelpCenterPanelProps {
  appVersion: string;
  onJumpTab?: (tab: HelpJumpTarget) => void;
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
      { keys: 'Esc', desc: '逐层退出专注模式、关闭目录、更多菜单、排版面板或设置弹窗' },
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
    title: '离线快照、Aa 排版与分级大纲',
    desc: 'gzip 压缩正文存入本地冷表，原帖 404 后仍可离线精读；阅读栏提供 Aa 排版（字体/字号/行距/段距/版宽/暖纸主题）与多级目录大纲，并持久化到「阅读与收藏」。',
  },
  {
    icon: Sparkles,
    title: '三栏 AI 审核工作台与批改保护',
    desc: '左栏「AI 待审核」直达免弹窗三栏对照视图，支持逐字段改后采纳、仅采纳已有分类、目录去重预告、并发校验与未提交草稿保护；原有表格审核入口继续保留。',
  },
  {
    icon: ShieldCheck,
    title: '隐私板块脱敏与前置规则',
    desc: '命中深海 / 搞七捻三 / 内板等隐私板块时，严格按仅发标题、完全跳过或仅走本机 Ollama 策略执行，绝不回退上传敏感正文；所有导出与云同步强制剔除密钥。',
  },
  {
    icon: Trash2,
    title: '原地 3 秒撤销与回收站安全确认',
    desc: '删除卡片后原地变为 3 秒撤销条；到期进入回收站保留快照，可恢复、按周期自动清理。清空快照与清空回收站均需显式确认并展示受影响数量。',
  },
];

const RELEASE_HIGHLIGHTS = [
  {
    tag: '界面重构',
    text: '全新深浅外观、清晰分组的设置中心，支持未保存提醒与失败重试。',
  },
  {
    tag: '精读体验',
    text: '阅读区独立暖纸/浅色/夜间主题、Aa 排版调节、分级目录大纲、专注模式与位置记忆。',
  },
  {
    tag: 'AI 审核',
    text: '三栏审核工作台支持当前与建议对照、改后采纳及未提交修改保护；审核本身不额外调用模型。',
  },
];

const SETTINGS_GUIDE_ROWS = [
  {
    key: 'general' as const,
    label: '通用设置',
    desc: '应用主题、论坛左侧入口、按帖聚合与权限边界',
  },
  {
    key: 'reading' as const,
    label: '阅读与收藏',
    desc: '快照抓取、显图/无图模式、自动已读与 Aa 排版',
  },
  { key: 'llm' as const, label: 'AI 助手', desc: '接口参数、连通测试、标签策略与隐私板块防线' },
  {
    key: 'rules' as const,
    label: '自动整理规则',
    desc: '零 Token 本地预分类规则、启用顺序与隐私关系',
  },
  { key: 'import' as const, label: '原站同步', desc: '三步历史书签导入、正文补抓、增量同步与巡检' },
  {
    key: 'sync' as const,
    label: '数据与备份',
    desc: '冷热空间统计、回收站、WebDAV/Gist 与脱敏导出',
  },
];

const FAQ_ITEMS = [
  {
    q: '为什么刚安装收藏帖子时没有自动 AI 分类？',
    a: '为避免静默发送无效请求，远程大模型端点需在「AI 助手」填写 API Key 后才启用自动分类；若使用本机 Ollama（localhost / 127.0.0.1），API Key 可留空。',
  },
  {
    q: '阅读区「暖纸主题」和全局「深浅主题」有什么区别？',
    a: '「通用设置」里的应用主题控制整个界面的深浅外观；「阅读与收藏」或工具栏 Aa 面板里的阅读主题（跟随/夜间/暖纸/浅色）仅作用于正文阅读区，互不覆盖。',
  },
  {
    q: '「显图模式」和「无图极速模式」如何对应？',
    a: '在「阅读与收藏」开启「自动渲染在线图片」时会正常加载图片；关闭即为无图极速模式，不再发起远程图片请求。工具栏「更多」菜单与此处共享同一偏好。',
  },
  {
    q: '切换 WebDAV / GitHub Gist 服务会清空另一项已填配置吗？',
    a: '不会。切换云同步方式时仅变更当前启用的服务类型，另一项已保存的地址、路径或 Token 会保留在本地，切回即可继续使用。',
  },
  {
    q: '「未读待看」里我看完一篇帖子怎么没有立刻消失？',
    a: '这是防跳动设计：在大屏精读区实际可见并停留 3 秒（或打开原帖）后，系统已将其标为已读并扣减未读计数，但当前会话暂时留在列表中避免阅读中途跳走。',
  },
  {
    q: '手机端用 Linux.do App 收藏的书签，怎么同步进 DoKeep？',
    a: '在「原站同步」识别账号并点击「扫描并预览」，核对数量后确认导入，再按需分批补抓正文和提交 AI 审核。日常可开启访问论坛时的顺风车自动同步。',
  },
];

export function HelpCenterPanel({ appVersion, onJumpTab }: HelpCenterPanelProps) {
  return (
    <div data-testid="help-center-panel" className="space-y-4 text-xs">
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
              点扩展图标用侧边栏快速检索，点 <strong>大屏</strong> 进入三栏精读，使用{' '}
              <strong>Aa</strong> 排版、分级大纲、专注模式与楼层批注。
            </p>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">
              03 · AI 审核与多端备份
            </div>
            <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
              在「AI 助手」配置 OpenAI 兼容模型或本地 Ollama，建议统一进入三栏「AI 待审核」把关；
              「数据与备份」支持脱敏导出与 WebDAV / Gist 合并同步。
            </p>
          </div>
        </div>

        {onJumpTab && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="xs" onClick={() => onJumpTab('general')}>
              <SlidersHorizontal className="h-3 w-3" />
              通用设置
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('reading')}>
              <BookOpenText className="h-3 w-3" />
              阅读与排版
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('folders')}>
              <FolderCog className="h-3 w-3" />
              去管理分类与图标
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('llm')}>
              <ShieldCheck className="h-3 w-3" />
              去配置模型与隐私
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('import')}>
              <Activity className="h-3 w-3" />
              原站同步
            </Button>
            <Button variant="outline" size="xs" onClick={() => onJumpTab('sync')}>
              <Cloud className="h-3 w-3" />
              去配置备份与云同步
            </Button>
          </div>
        )}
      </section>

      {/* 2. 七页设置导航说明 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-[var(--accent-text)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">设置中心结构导览</h2>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {SETTINGS_GUIDE_ROWS.map((row) => (
            <button
              key={row.key}
              type="button"
              disabled={!onJumpTab}
              onClick={() => onJumpTab?.(row.key)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:cursor-default cursor-pointer"
            >
              <div className="font-semibold text-[var(--text-primary)]">{row.label}</div>
              <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                {row.desc}
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 3. 快捷键速查 */}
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

      {/* 4. 核心机制一览 */}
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

      {/* 5. 常见问题 FAQ */}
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

      {/* 6. 当前版本亮点与开源信息 */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              DoKeep v{appVersion}
            </span>
            <Badge tone="indigo">v1.5.0 阶段预览（当前包版本 {appVersion}）</Badge>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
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
        </div>
        <div className="space-y-1.5">
          {RELEASE_HIGHLIGHTS.map((item) => (
            <div
              key={item.tag}
              className="flex items-start gap-2 text-[11px] leading-relaxed text-[var(--text-secondary)]"
            >
              <Badge tone="neutral" className="mt-0.5 shrink-0">
                {item.tag}
              </Badge>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
        <p className="border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
          MIT 开源协议 · 非 Linux.do
          官方扩展，所有收藏、快照与密钥默认仅保存在本地浏览器，不设远端收集服务。
        </p>
      </section>
    </div>
  );
}
