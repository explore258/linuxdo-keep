(() => {
  try {
    const mode = window.localStorage.getItem('dokeep_theme_v1') || 'system';
    const isDark =
      mode === 'dark' ||
      (mode !== 'light' &&
        Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches));
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.style.backgroundColor = isDark ? '#10161e' : '#f8fafc';
  } catch {
    // 忽略受限环境异常，交由 React 渲染后接管主题
  }
})();
