import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendMessage } from '@/core/messaging/protocol';
import { removeSidebarNavEntries, syncSidebarNavEntry } from '@/entrypoints/content/sidebar-nav';

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: vi.fn().mockResolvedValue({ ok: true }),
}));

const SAMPLE_SIDEBAR_HTML = `
<div class="sidebar-sections">
  <div class="sidebar-section sidebar-section-wrapper" data-section-name="community">
    <ul class="sidebar-section-content">
      <li class="sidebar-section-link-wrapper" data-list-item-name="everything">
        <a class="sidebar-section-link sidebar-row" href="/latest">
          <span class="sidebar-section-link-content-text">话题</span>
        </a>
      </li>
      <li class="sidebar-section-link-wrapper" data-list-item-name="my-posts">
        <a class="sidebar-section-link sidebar-row" href="/my/activity">
          <span class="sidebar-section-link-content-text">我的帖子</span>
        </a>
      </li>
      <li class="sidebar-section-link-wrapper" data-list-item-name="my-messages">
        <a class="sidebar-section-link sidebar-row" href="/my/messages">
          <span class="sidebar-section-link-content-text">我的消息</span>
        </a>
      </li>
      <li class="sidebar-section-link-wrapper" data-list-item-name="kanban">
        <a class="sidebar-section-link sidebar-row" href="/kanban">
          <span class="sidebar-section-link-content-text">看板</span>
        </a>
      </li>
    </ul>
  </div>
  <div class="sidebar-section sidebar-section-wrapper" data-section-name="categories">
    <ul class="sidebar-section-content">
      <li class="sidebar-section-link-wrapper" data-list-item-name="develop">
        <a class="sidebar-section-link sidebar-row" href="/c/develop/4">
          <span class="sidebar-section-link-content-text">开发调优</span>
        </a>
      </li>
    </ul>
  </div>
</div>
`;

describe('Linux.do 左侧导航栏极简入口 (sidebar-nav)', () => {
  beforeEach(() => {
    document.body.innerHTML = SAMPLE_SIDEBAR_HTML;
    vi.clearAllMocks();
  });

  it('精准挂载在「我的消息」紧下方，不污染分类区段，且幂等不重复插入', () => {
    syncSidebarNavEntry(true, document);
    syncSidebarNavEntry(true, document);

    const communityList = document.querySelector(
      '[data-section-name="community"] ul.sidebar-section-content',
    )!;
    const itemNames = Array.from(communityList.children).map((el) =>
      el.getAttribute('data-list-item-name'),
    );
    expect(itemNames).toEqual(['everything', 'my-posts', 'my-messages', 'dokeep-vault', 'kanban']);

    // 不误注入其他区段
    const catList = document.querySelector(
      '[data-section-name="categories"] ul.sidebar-section-content',
    )!;
    expect(catList.querySelector('[data-dokeep-nav="1"]')).toBeNull();
  });

  it('点击入口调用 openFullPage，关闭开关后立即移除 DOM 节点', () => {
    syncSidebarNavEntry(true, document);
    const link = document.querySelector<HTMLAnchorElement>('[data-dokeep-nav-link="1"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe('DoKeep 收藏');

    link?.click();
    expect(sendMessage).toHaveBeenCalledWith('openFullPage', undefined);

    syncSidebarNavEntry(false, document);
    expect(document.querySelector('[data-dokeep-nav="1"]')).toBeNull();

    // 重新开启可再次挂载，removeSidebarNavEntries 可直接清理
    syncSidebarNavEntry(true, document);
    expect(document.querySelectorAll('[data-dokeep-nav="1"]')).toHaveLength(1);
    removeSidebarNavEntries(document);
    expect(document.querySelectorAll('[data-dokeep-nav="1"]')).toHaveLength(0);
  });

  it('未登录无「我的消息」时温和回退挂载在「话题」下方', () => {
    document.body.innerHTML = `
      <div class="sidebar-sections">
        <div class="sidebar-section" data-section-name="community">
          <ul class="sidebar-section-content">
            <li data-list-item-name="everything"><a href="/latest">话题</a></li>
            <li data-list-item-name="kanban"><a href="/kanban">看板</a></li>
          </ul>
        </div>
      </div>
    `;

    syncSidebarNavEntry(true, document);
    const list = document.querySelector('ul.sidebar-section-content')!;
    const itemNames = Array.from(list.children).map((el) => el.getAttribute('data-list-item-name'));
    expect(itemNames).toEqual(['everything', 'dokeep-vault', 'kanban']);
  });
});
