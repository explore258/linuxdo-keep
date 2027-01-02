import { sendMessage } from '@/core/messaging/protocol';
import { extractPostFromArticle, findPostElements, isDiscourseTopicPage } from './extractor';

const STYLE_ID = 'dokeep-content-style';
const BTN_ATTR = 'data-dokeep-save-btn';
const TOAST_ID = 'dokeep-toast';

let toastTimer: ReturnType<typeof setTimeout> | null = null;

// Discourse applies its own foreground and focus styles to buttons in the post action bar.
// 方案 A · 原生融合：无边框透明底 + 预留三字宽防抖动 + 19px 描边/实心书签 SVG + 跟随回复按钮主题色
const B = `button[${BTN_ATTR}]`;
const SAVE_BUTTON_CSS =
  `${B}{color-scheme:var(--scheme-type,light dark);` +
  '--dk-fg:light-dark(#666,#aaa);' +
  '--dk-g:light-dark(#32816b,#8ac7ae);' +
  '--dk-w:light-dark(#e3f0ea,color-mix(in srgb,var(--dk-g) 22%,#0000));' +
  '--d-post-control-background--hover:var(--dk-w);' +
  'display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;' +
  'box-sizing:border-box;min-width:calc(3em + 43px);padding:7px 9px;margin-inline-start:4px;' +
  'border:0;border-radius:7px;background:0 0;' +
  'color:var(--dk-fg)!important;font:inherit;line-height:1.2;' +
  'cursor:pointer;white-space:nowrap;vertical-align:middle;transition:color .16s,background-color .16s;' +
  '& svg{width:19px;height:19px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linejoin:round}' +
  '&[data-dk-dark="1"]{color-scheme:dark}' +
  '&[data-saved="true"]{color:var(--dk-g)!important;& svg{fill:currentColor}}' +
  '&:hover:enabled{background:var(--dk-w)!important;color:var(--dk-g)!important}' +
  '&:focus-visible{outline:2px solid var(--dk-g)!important;outline-offset:2px}' +
  '&:disabled{opacity:.55;cursor:wait}}' +
  `:is(.dark-theme,:root[data-color-scheme="dark"]) ${B}{color-scheme:dark}` +
  `:root[data-color-scheme="light"] ${B}:not([data-dk-dark="1"]){color-scheme:light}` +
  `@media(forced-colors:active){${B}{--dk-fg:ButtonText;--dk-g:Highlight;border:1px solid ButtonText}}`;

const INJECTED_CSS =
  SAVE_BUTTON_CSS +
  `#${TOAST_ID}{position:fixed;right:20px;bottom:20px;z-index:2147483647;max-width:420px;padding:10px 14px;border-radius:12px;border:1px solid #fff2;background:#1a2230;color:#eef2f6;font-size:12px;line-height:1.45;box-shadow:0 12px 32px #0006;display:flex;align-items:center;gap:8px;opacity:0;transform:translateY(8px);transition:.2s ease-out;` +
  '&[data-visible="true"]{opacity:1;transform:none}' +
  '& button{background:#fff2;color:#eef2f6;border:1px solid #fff1;border-radius:8px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:.12s ease-out;' +
  '&:hover{background:#fff3}&:active{transform:scale(.97)}}}' +
  `@media(prefers-reduced-motion:reduce){${B},#${TOAST_ID},#${TOAST_ID} button{transition:none!important}}`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = INJECTED_CSS;
  document.head.appendChild(style);
}

export function showToast(
  message: string,
  options?: { bookmarkId?: string; undoAction?: () => void },
): void {
  ensureStyles();
  let toast = document.getElementById(TOAST_ID);
  if (!toast) {
    toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.setAttribute('role', 'status');
    document.body.appendChild(toast);
  }

  toast.textContent = '';
  const textSpan = document.createElement('span');
  textSpan.textContent = message;
  toast.appendChild(textSpan);

  const addBtn = (text: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    toast?.appendChild(b);
  };

  if (options?.undoAction) addBtn('撤销', () => options.undoAction?.());
  if (options?.bookmarkId) {
    const targetId = options.bookmarkId;
    addBtn('侧边栏', () => void sendMessage('openSidePanel', undefined));
    addBtn('大屏阅读', () => void sendMessage('openFullPage', { bookmarkId: targetId }));
  }

  requestAnimationFrame(() => {
    toast?.setAttribute('data-visible', 'true');
  });

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast?.setAttribute('data-visible', 'false');
  }, 3800);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function parseRgb(raw: string): [number, number, number, number] | null {
  if (!raw.startsWith('rgb')) return null;
  const n = raw.match(/[\d.]+/g)?.map(Number);
  return n && n.length >= 3 ? [n[0]!, n[1]!, n[2]!, n[3] ?? 1] : null;
}

function relLum([r, g, b]: [number, number, number, number]): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

/** 采样同级“回复”等原生按钮计算色与真实背景明暗，适配第三方自定义主题样式 */
export function syncButtonTheme(actionsEl: HTMLElement, btn: HTMLButtonElement): void {
  let bgLum: number | null = null;
  for (let el: HTMLElement | null = actionsEl; el; el = el.parentElement) {
    const c = parseRgb(getComputedStyle(el).backgroundColor);
    if (c && c[3] >= 0.5) {
      bgLum = relLum(c);
      break;
    }
  }
  if (bgLum !== null && bgLum < 0.2) btn.dataset.dkDark = '1';
  else delete btn.dataset.dkDark;

  const replyBtn = actionsEl.querySelector<HTMLElement>('button.reply,button.create');
  const refBtn = replyBtn ?? actionsEl.querySelector<HTMLElement>(`button:not([${BTN_ATTR}])`);
  if (refBtn?.matches(':hover,:focus')) return;

  let nextFg = '';
  if (refBtn) {
    const raw = getComputedStyle(
      refBtn.querySelector<HTMLElement>('.d-button-label') ?? refBtn,
    ).color.trim();
    if (raw && raw !== 'transparent') {
      const fg = parseRgb(raw);
      if (!fg) {
        if (replyBtn) nextFg = raw;
      } else if (fg[3] >= 0.5) {
        const fgLum = relLum(fg);
        if (
          bgLum === null ||
          (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05) >= 3
        ) {
          nextFg = raw;
        }
      }
    }
  }
  if (nextFg) btn.style.setProperty('--dk-fg', nextFg);
  else btn.style.removeProperty('--dk-fg');
}

/** 主题/样式表动态切换时批量刷新页面中所有已挂载收藏按钮的前景色与暗底标识 */
export function syncAllButtonThemes(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(`button[${BTN_ATTR}="1"]`)) {
    if (btn.parentElement) syncButtonTheme(btn.parentElement, btn);
  }
}

function ensureButtonContent(btn: HTMLButtonElement): HTMLSpanElement {
  let labelEl = btn.querySelector<HTMLSpanElement>(':scope > span');
  if (!labelEl) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M6 3.5h12a1 1 0 011 1V21l-7-4.6L5 21V4.5a1 1 0 011-1Z');
    svg.appendChild(path);
    labelEl = document.createElement('span');
    btn.replaceChildren(svg, labelEl);
  }
  return labelEl;
}

function updateButtonState(btn: HTMLButtonElement, saved: boolean, postNumber: number): void {
  const floor = postNumber > 1 ? `第 ${postNumber} 楼` : '主楼';
  btn.dataset.saved = String(saved);
  btn.setAttribute('aria-pressed', String(saved));
  btn.setAttribute('aria-label', `收藏${floor}到 DoKeep`);
  const label = saved ? '已收藏' : '收藏';
  const labelEl = ensureButtonContent(btn);
  if (labelEl.textContent !== label) labelEl.textContent = label;
  btn.title = saved ? `取消收藏${floor}（将移入回收站）` : `收藏${floor}并保存离线快照`;
}

const ACTION_SELECTORS = [
  '.post-controls .actions',
  '.post-controls',
  '.post-menu-area .actions',
  '.post-menu-area',
  '.topic-meta-data',
];

function findActionsContainer(article: HTMLElement): HTMLElement | null {
  for (const sel of ACTION_SELECTORS) {
    const el = article.querySelector<HTMLElement>(sel);
    if (el) return el;
  }
  return null;
}

async function handleSaveClick(btn: HTMLButtonElement, article: HTMLElement): Promise<void> {
  const extracted = extractPostFromArticle(article);
  if (!extracted) {
    showToast('无法识别当前帖子信息');
    return;
  }

  const bookmarkId = `${extracted.topicId}:${extracted.postNumber}`;
  const isCurrentlySaved = btn.dataset.saved === 'true';

  btn.disabled = true;
  try {
    if (isCurrentlySaved) {
      await sendMessage('removeBookmark', { bookmarkId });
      updateButtonState(btn, false, extracted.postNumber);
      showToast('已取消收藏（移入回收站）', {
        undoAction: () => {
          void sendMessage('restoreBookmark', { bookmarkId }).then((res) => {
            if (res.ok) {
              updateButtonState(btn, true, extracted.postNumber);
              showToast('已恢复收藏到 DoKeep', { bookmarkId });
            }
          });
        },
      });
      return;
    }

    const res = await sendMessage('saveBookmark', extracted);
    updateButtonState(btn, true, extracted.postNumber);
    const floorLabel = extracted.postNumber > 1 ? `#${extracted.postNumber}楼` : '主楼';
    const reason = res.snapshotSkippedDetail || res.snapshotSkippedReason;
    const msg = res.snapshotSkippedReason
      ? res.snapshotBytes > 0
        ? `已保留旧版快照（${floorLabel} · ${reason}）`
        : `已保存收藏，正文未保存（${floorLabel} · ${reason}，可在收藏库补抓）`
      : res.snapshotDisabled
        ? `${res.duplicated ? '已更新收藏元数据' : '已收藏到 DoKeep'}（${floorLabel} · 未开启自动保存正文）`
        : `${res.duplicated ? '已更新快照' : '已收藏到 DoKeep'}（${floorLabel} · 快照 ${(res.snapshotBytes / 1024).toFixed(1)} KB）`;
    showToast(msg, { bookmarkId: res.bookmarkId });
  } catch (err) {
    showToast(`${isCurrentlySaved ? '取消收藏失败' : '收藏失败'}：${(err as Error).message}`);
  } finally {
    btn.disabled = false;
  }
}

/** 幂等扫描当前页面中的所有 Discourse 帖子/楼层节点并挂载轻量收藏按钮 */
export async function scanAndInjectButtons(): Promise<void> {
  if (!isDiscourseTopicPage()) return;
  ensureStyles();

  const articles = findPostElements(document);
  if (articles.length === 0) return;

  const topicMap = new Map<number, Array<{ postNumber: number; btn: HTMLButtonElement }>>();

  for (const article of articles) {
    const actionsEl = findActionsContainer(article);
    if (!actionsEl) continue;

    const extracted = extractPostFromArticle(article);
    if (!extracted) continue;

    let btn = actionsEl.querySelector<HTMLButtonElement>(`button[${BTN_ATTR}="1"]`);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dokeep-save-btn';
      btn.setAttribute(BTN_ATTR, '1');
      btn.dataset.topicId = String(extracted.topicId);
      btn.dataset.postNumber = String(extracted.postNumber);
      updateButtonState(btn, false, extracted.postNumber);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleSaveClick(btn!, article);
      });
      actionsEl.appendChild(btn);
    }
    syncButtonTheme(actionsEl, btn);

    const list = topicMap.get(extracted.topicId) ?? [];
    list.push({ postNumber: extracted.postNumber, btn });
    topicMap.set(extracted.topicId, list);
  }

  // 批量查询当前页各楼层收藏状态（每个 topic 仅一次 IPC，无重复开销）
  for (const [topicId, entries] of topicMap.entries()) {
    try {
      const statuses = await sendMessage('getBookmarkStatuses', {
        topicId,
        postNumbers: entries.map((e) => e.postNumber),
      });
      for (const entry of entries) {
        updateButtonState(entry.btn, Boolean(statuses[entry.postNumber]), entry.postNumber);
      }
    } catch {
      // 忽略扩展重载瞬间的通道中断
    }
  }
}
