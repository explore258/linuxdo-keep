import { sendMessage } from '@/core/messaging/protocol';
import { extractPostFromArticle, findPostElements, isDiscourseTopicPage } from './extractor';

const STYLE_ID = 'dokeep-content-style';
const BTN_ATTR = 'data-dokeep-save-btn';
const TOAST_ID = 'dokeep-toast';

let toastTimer: ReturnType<typeof setTimeout> | null = null;

// Discourse applies its own foreground and focus styles to buttons in the post action bar.
const SAVE_BUTTON_CSS =
  'button.dokeep-save-btn[data-dokeep-save-btn]{' +
  'color-scheme:var(--scheme-type,light dark);' +
  '--dokeep-save-bg:light-dark(#eaf0e9,#363e38);' +
  '--dokeep-save-hover:light-dark(#dfe9df,#445247);' +
  '--dokeep-save-active:light-dark(#d3e2d5,#4c5c51);' +
  '--dokeep-save-fg:light-dark(#253d32,#ecf6ef);--dokeep-save-edge:light-dark(#ccd8cd,#566458);' +
  '--d-post-control-background--hover:var(--dokeep-save-hover);' +
  '--dokeep-save-focus:light-dark(#197653,#9bd9b1);' +
  'display:inline-flex;align-items:center;justify-content:center;gap:7px;flex:none;' +
  'box-sizing:border-box;width:86px;height:36px;padding:0 10px;margin-inline-start:6px;' +
  'border:0;border-radius:7px;box-shadow:inset 0 0 0 1px var(--dokeep-save-edge);background:var(--dokeep-save-bg);' +
  'color:var(--dokeep-save-fg)!important;font-family:inherit;font-size:13px;font-weight:650;' +
  'line-height:1;cursor:pointer;white-space:nowrap;vertical-align:middle;transition:background-color 130ms ease-out}' +
  ':is(html.dark-theme,body.dark-theme,:root[data-color-scheme="dark"]) button.dokeep-save-btn[data-dokeep-save-btn]{color-scheme:dark}' +
  ':root[data-color-scheme="light"] button.dokeep-save-btn[data-dokeep-save-btn]{color-scheme:light}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]::before{content:"";flex:none;width:13px;height:16px;' +
  'background:currentColor;border-radius:2px 2px 0 0;' +
  'clip-path:polygon(evenodd,0 0,100% 0,100% 100%,50% 74%,0 100%,0 0,12% 10%,12% 80%,50% 62%,88% 80%,88% 10%,12% 10%)}' +
  'button.dokeep-save-btn[data-dokeep-save-btn][data-saved="true"]{' +
  '--dokeep-save-bg:light-dark(#e4f2e9,#263e32);--dokeep-save-hover:light-dark(#d4eadc,#304e3e);' +
  '--dokeep-save-active:light-dark(#c9e3d2,#375743);' +
  '--dokeep-save-fg:light-dark(#144d36,#b6e9cb);--dokeep-save-edge:light-dark(#bed9c9,#426451)}' +
  'button.dokeep-save-btn[data-dokeep-save-btn][data-saved="true"]::before{clip-path:polygon(0 0,100% 0,100% 100%,50% 74%,0 100%)}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]:hover:enabled{background:var(--dokeep-save-hover)}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]:active:enabled{--d-post-control-background--hover:var(--dokeep-save-active);background:var(--dokeep-save-active)}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]:focus-visible{outline:2px solid var(--dokeep-save-focus)!important;outline-offset:3px}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]:disabled{opacity:.55;cursor:wait}' +
  '@media(forced-colors:active){button.dokeep-save-btn[data-dokeep-save-btn]{--dokeep-save-fg:ButtonText;border:1px solid ButtonText}' +
  'button.dokeep-save-btn[data-dokeep-save-btn]::before{background:ButtonText;forced-color-adjust:none}}';

const INJECTED_CSS =
  SAVE_BUTTON_CSS +
  `#${TOAST_ID}{position:fixed;right:20px;bottom:20px;z-index:2147483647;max-width:420px;padding:10px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.1);background:#1a2230;color:#eef2f6;font-size:12px;line-height:1.45;box-shadow:0 12px 32px rgba(0,0,0,.36);display:flex;align-items:center;gap:8px;opacity:0;transform:translateY(8px);transition:200ms ease-out}` +
  `#${TOAST_ID}[data-visible="true"]{opacity:1;transform:none}` +
  `#${TOAST_ID} button{background:rgba(255,255,255,.1);color:#eef2f6;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:4px 9px;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:120ms ease-out}` +
  `#${TOAST_ID} button:hover{background:rgba(255,255,255,.18)}` +
  `#${TOAST_ID} button:active{transform:scale(.97)}` +
  `@media(prefers-reduced-motion:reduce){button.dokeep-save-btn[data-dokeep-save-btn],#${TOAST_ID},#${TOAST_ID} button{transition:none!important}}`;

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

  if (options?.undoAction) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.textContent = '撤销';
    undoBtn.addEventListener('click', () => {
      options.undoAction?.();
    });
    toast.appendChild(undoBtn);
  }

  if (options?.bookmarkId) {
    const targetId = options.bookmarkId;
    const sideBtn = document.createElement('button');
    sideBtn.type = 'button';
    sideBtn.textContent = '侧边栏';
    sideBtn.addEventListener('click', () => {
      void sendMessage('openSidePanel', undefined);
    });
    toast.appendChild(sideBtn);

    const fullBtn = document.createElement('button');
    fullBtn.type = 'button';
    fullBtn.textContent = '大屏阅读';
    fullBtn.addEventListener('click', () => {
      void sendMessage('openFullPage', { bookmarkId: targetId });
    });
    toast.appendChild(fullBtn);
  }

  requestAnimationFrame(() => {
    toast?.setAttribute('data-visible', 'true');
  });

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast?.setAttribute('data-visible', 'false');
  }, 3800);
}

function updateButtonState(btn: HTMLButtonElement, saved: boolean, postNumber: number): void {
  const floor = postNumber > 1 ? `第 ${postNumber} 楼` : '主楼';
  btn.dataset.saved = String(saved);
  btn.setAttribute('aria-pressed', String(saved));
  btn.setAttribute('aria-label', `收藏${floor}到 DoKeep`);
  const label = saved ? '已收藏' : '收藏';
  if (btn.textContent !== label) btn.textContent = label;
  btn.title = saved ? `取消收藏${floor}（将移入回收站）` : `收藏${floor}并保存离线快照`;
}

function findActionsContainer(article: HTMLElement): HTMLElement | null {
  return (
    article.querySelector<HTMLElement>('.post-controls .actions') ??
    article.querySelector<HTMLElement>('.post-controls') ??
    article.querySelector<HTMLElement>('.post-menu-area .actions') ??
    article.querySelector<HTMLElement>('.post-menu-area') ??
    article.querySelector<HTMLElement>('.topic-meta-data')
  );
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
    if (res.snapshotSkippedReason) {
      const reason = res.snapshotSkippedDetail || res.snapshotSkippedReason;
      const msg =
        res.snapshotBytes > 0
          ? `已保留旧版快照（${floorLabel} · ${reason}）`
          : `已保存收藏，正文未保存（${floorLabel} · ${reason}，可在收藏库补抓）`;
      showToast(msg, { bookmarkId: res.bookmarkId });
    } else if (res.snapshotDisabled) {
      const prefix = res.duplicated ? '已更新收藏元数据' : '已收藏到 DoKeep';
      showToast(`${prefix}（${floorLabel} · 未开启自动保存正文）`, { bookmarkId: res.bookmarkId });
    } else {
      const kb = (res.snapshotBytes / 1024).toFixed(1);
      const prefix = res.duplicated ? '已更新快照' : '已收藏到 DoKeep';
      showToast(`${prefix}（${floorLabel} · 快照 ${kb} KB）`, { bookmarkId: res.bookmarkId });
    }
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
