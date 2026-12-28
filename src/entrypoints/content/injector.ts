import { sendMessage } from '@/core/messaging/protocol';
import { extractPostFromArticle, findPostElements, isDiscourseTopicPage } from './extractor';

const STYLE_ID = 'dokeep-content-style';
const BTN_ATTR = 'data-dokeep-save-btn';
const TOAST_ID = 'dokeep-toast';

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .dokeep-save-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 10px;
      margin-left: 6px;
      border-radius: 6px;
      border: 1px solid rgba(15, 118, 110, 0.35);
      background: rgba(15, 118, 110, 0.1);
      color: #0f766e;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.4;
      cursor: pointer;
      white-space: nowrap;
      vertical-align: middle;
      transition: all 140ms ease;
    }
    @media (prefers-color-scheme: dark) {
      .dokeep-save-btn {
        color: #2dd4bf;
        border-color: rgba(45, 212, 191, 0.35);
        background: rgba(20, 184, 166, 0.12);
      }
    }
    .dokeep-save-btn:hover {
      background: rgba(15, 118, 110, 0.2);
      border-color: rgba(15, 118, 110, 0.65);
    }
    .dokeep-save-btn[data-saved="true"] {
      background: #0f766e;
      color: #ffffff;
      border-color: #0f766e;
    }
    .dokeep-save-btn:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    #${TOAST_ID} {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483647;
      max-width: 420px;
      padding: 10px 14px;
      border-radius: 10px;
      background: #0f172a;
      color: #f8fafc;
      font-size: 13px;
      line-height: 1.45;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.32);
      display: flex;
      align-items: center;
      gap: 8px;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity 160ms ease, transform 160ms ease;
    }
    #${TOAST_ID}[data-visible="true"] {
      opacity: 1;
      transform: translateY(0);
    }
    #${TOAST_ID} button {
      background: rgba(255, 255, 255, 0.14);
      color: #f8fafc;
      border: none;
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    #${TOAST_ID} button:hover {
      background: rgba(255, 255, 255, 0.24);
    }
  `;
  document.head.appendChild(style);
}

export function showToast(message: string, bookmarkId?: string): void {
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

  if (bookmarkId) {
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
      void sendMessage('openFullPage', { bookmarkId });
    });
    toast.appendChild(fullBtn);
  }

  requestAnimationFrame(() => {
    toast?.setAttribute('data-visible', 'true');
  });

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast?.setAttribute('data-visible', 'false');
  }, 3600);
}

function updateButtonState(btn: HTMLButtonElement, saved: boolean, postNumber: number): void {
  btn.dataset.saved = saved ? 'true' : 'false';
  const suffix = postNumber > 1 ? ` #${postNumber}` : '';
  btn.textContent = saved ? `★ 已收藏${suffix}` : `☆ 收藏${suffix}`;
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

  btn.disabled = true;
  try {
    const res = await sendMessage('saveBookmark', extracted);
    updateButtonState(btn, true, extracted.postNumber);
    const kb = (res.snapshotBytes / 1024).toFixed(1);
    const prefix = res.duplicated ? '已更新快照' : '已收藏到 DoKeep';
    showToast(
      `${prefix}（${extracted.postNumber > 1 ? `#${extracted.postNumber}楼` : '主楼'} · 快照 ${kb} KB）`,
      res.bookmarkId,
    );
  } catch (err) {
    showToast(`收藏失败：${(err as Error).message}`);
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
