import { browser } from 'wxt/browser';
import { scanAndInjectButtons, syncAllButtonThemes } from './injector';
import { schedulePiggybackSync } from './piggyback-sync';
import { syncSidebarNavEntry } from './sidebar-nav';

const SETTINGS_KEY = 'dokeep_settings_v1';

export default defineContentScript({
  matches: ['https://linux.do/*', 'http://127.0.0.1/*', 'http://localhost/*'],
  runAt: 'document_idle',
  main() {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let themeSyncRaf: number | null = null;
    let lastHref = window.location.href;
    let showSidebarNavEntry = true;

    const runScan = () => {
      void scanAndInjectButtons();
      syncSidebarNavEntry(showSidebarNavEntry);
    };

    const scheduleScan = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runScan, 150);
    };

    const scheduleThemeSync = () => {
      if (themeSyncRaf !== null) return;
      themeSyncRaf = requestAnimationFrame(() => {
        themeSyncRaf = null;
        syncAllButtonThemes();
      });
    };

    // 读取左侧栏快捷入口开关并监听实时变更（关闭后立即移出，无需刷新论坛页面）
    void browser.storage?.local
      ?.get(SETTINGS_KEY)
      .then((res) => {
        const raw = res?.[SETTINGS_KEY] as { showSidebarNavEntry?: boolean } | undefined;
        showSidebarNavEntry = raw?.showSidebarNavEntry !== false;
        syncSidebarNavEntry(showSidebarNavEntry);
      })
      .catch(() => undefined);

    browser.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[SETTINGS_KEY]) return;
      const next = changes[SETTINGS_KEY]?.newValue as { showSidebarNavEntry?: boolean } | undefined;
      showSidebarNavEntry = next?.showSidebarNavEntry !== false;
      syncSidebarNavEntry(showSidebarNavEntry);
    });

    // 初次扫描 + 若开启低频顺风车单向同步，在页面空闲后静默检查手机端新增书签
    scheduleScan();
    schedulePiggybackSync();

    // 监听 Discourse Ember/Glimmer SPA 路由变更与无限滚动新楼层加载
    const observer = new MutationObserver(() => {
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // 监听站点或第三方样式插件（如 Stylus / Dark Reader）动态切换配色与样式表
    const themeObserver = new MutationObserver(scheduleThemeSync);
    const attrOpt = {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-color-scheme', 'data-theme'],
    };
    themeObserver.observe(document.documentElement, attrOpt);
    themeObserver.observe(document.body, attrOpt);
    if (document.head) themeObserver.observe(document.head, { childList: true });
    window
      .matchMedia?.('(prefers-color-scheme: dark)')
      .addEventListener?.('change', scheduleThemeSync);

    // 隔离世界中主世界的 history.pushState 不会触发重写，补充低开销 URL 变化检测与 popstate
    window.addEventListener('popstate', scheduleScan);
    setInterval(() => {
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        scheduleScan();
      }
    }, 600);
  },
});
