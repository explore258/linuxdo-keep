import { sendMessage } from '@/core/messaging/protocol';

const NAV_ATTR = 'data-dokeep-nav';
const LIST_SEL = 'ul.sidebar-section-content';
const BOOKMARK_SVG =
  '<svg class="fa d-icon svg-icon svg-string" aria-hidden="true" viewBox="0 0 24 24" style="width:1em;height:1em;fill:currentColor"><path d="M6 2a2 2 0 0 0-2 2v17.5a.5.5 0 0 0 .79.41L12 17.1l7.21 4.81a.5.5 0 0 0 .79-.41V4a2 2 0 0 0-2-2H6z"/></svg>';

function findCommunityLists(doc: Document): HTMLElement[] {
  const lists = Array.from(
    doc.querySelectorAll<HTMLElement>(
      `[data-section-name="community"] ${LIST_SEL},.sidebar-section-community ${LIST_SEL}`,
    ),
  );
  if (lists.length > 0) return lists;
  return Array.from(
    doc.querySelectorAll<HTMLElement>(
      `.sidebar-sections ${LIST_SEL},.sidebar-hamburger-dropdown ${LIST_SEL}`,
    ),
  ).filter((el) =>
    Boolean(
      el.querySelector(
        '[data-list-item-name="my-messages"],[data-list-item-name="my-posts"],[data-list-item-name="everything"],a[href*="/my/messages"],a[href*="/my/activity"]',
      ),
    ),
  );
}

function findAnchor(list: HTMLElement): HTMLLIElement | null {
  const items = Array.from(list.children).filter(
    (el): el is HTMLLIElement => el.tagName === 'LI' && el.getAttribute(NAV_ATTR) !== '1',
  );
  const match = (names: string[], hrefs: string[], texts: string[]) =>
    items.find((li) => {
      const a = li.querySelector<HTMLAnchorElement>('a[href]');
      const n = (li.getAttribute('data-list-item-name') || '').toLowerCase();
      const ln = (a?.getAttribute('data-link-name') || '').toLowerCase();
      const h = (a?.getAttribute('href') || '').toLowerCase();
      const t = ((li.querySelector('.sidebar-section-link-content-text') ?? li).textContent || '')
        .trim()
        .toLowerCase();
      return (
        names.includes(n) ||
        names.includes(ln) ||
        hrefs.some((p) => h.includes(p)) ||
        texts.includes(t)
      );
    });

  return (
    match(
      ['my-messages', 'messages'],
      ['/my/messages', '/messages'],
      ['我的消息', 'my messages', 'messages'],
    ) ??
    match(
      ['my-posts', 'everything'],
      ['/my/activity', '/latest'],
      ['我的帖子', 'my posts', '话题', 'topics'],
    ) ??
    null
  );
}

function buildNavItem(doc: Document): HTMLLIElement {
  const li = doc.createElement('li');
  li.className = 'sidebar-section-link-wrapper';
  li.setAttribute('data-list-item-name', 'dokeep-vault');
  li.setAttribute(NAV_ATTR, '1');
  li.innerHTML = `<a href="#dokeep" class="sidebar-section-link sidebar-row" title="打开 DoKeep 离线收藏库" data-dokeep-nav-link="1"><span class="sidebar-section-link-prefix icon">${BOOKMARK_SVG}</span><span class="sidebar-section-link-content-text">DoKeep 收藏</span></a>`;
  li.firstElementChild?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void sendMessage('openFullPage', undefined);
  });
  return li;
}

/** 移除页面中全部已挂载的左侧导航入口（用户在设置中关闭开关时实时生效） */
export function removeSidebarNavEntries(doc: Document = document): void {
  for (const el of doc.querySelectorAll(`li[${NAV_ATTR}="1"]`)) {
    el.remove();
  }
}

/** 幂等将极简「DoKeep 收藏」入口挂载在 Discourse 左侧栏「我的消息」下方，100% 跟随论坛原生主题 */
export function syncSidebarNavEntry(enabled: boolean, doc: Document = document): void {
  if (!enabled) {
    removeSidebarNavEntries(doc);
    return;
  }

  for (const list of findCommunityLists(doc)) {
    const anchor = findAnchor(list);
    let existing = list.querySelector<HTMLLIElement>(`:scope > li[${NAV_ATTR}="1"]`);
    if (existing) {
      if (anchor && anchor.nextElementSibling !== existing) {
        anchor.insertAdjacentElement('afterend', existing);
      }
      continue;
    }
    existing = buildNavItem(doc);
    if (anchor) {
      anchor.insertAdjacentElement('afterend', existing);
    } else {
      list.appendChild(existing);
    }
  }
}
