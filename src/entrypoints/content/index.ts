import { scanAndInjectButtons } from './injector';

export default defineContentScript({
  matches: ['https://linux.do/*', 'http://127.0.0.1/*', 'http://localhost/*'],
  runAt: 'document_idle',
  main() {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastHref = window.location.href;

    const scheduleScan = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void scanAndInjectButtons();
      }, 150);
    };

    // 初次扫描
    scheduleScan();

    // 监听 Discourse Ember/Glimmer SPA 路由变更与无限滚动新楼层加载
    const observer = new MutationObserver(() => {
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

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
