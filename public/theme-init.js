(() => {
  try {
    const raw = window.localStorage.getItem('dokeep_theme_v1') || 'charcoal';
    const normalized = raw === 'dark' ? 'classic-dark' : raw;
    const valid = ['system', 'charcoal', 'classic-dark', 'warm-night', 'paper', 'light'];
    const mode = valid.includes(normalized) ? normalized : 'charcoal';
    const rawDay = window.localStorage.getItem('dokeep_day_theme_v1') || 'light';
    const dayTheme = rawDay === 'paper' ? 'paper' : 'light';
    const rawNight = window.localStorage.getItem('dokeep_night_theme_v1') || 'charcoal';
    const nightTheme =
      rawNight === 'classic-dark' || rawNight === 'warm-night' ? rawNight : 'charcoal';
    const prefersDark = Boolean(
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
    );
    const resolved = mode === 'system' ? (prefersDark ? nightTheme : dayTheme) : mode;
    const isDark =
      resolved === 'charcoal' || resolved === 'classic-dark' || resolved === 'warm-night';
    const bgMap = {
      charcoal: '#1c1e20',
      'classic-dark': '#10161e',
      'warm-night': '#221f1a',
      paper: '#e9dfca',
      light: '#f8fafc',
    };
    const root = document.documentElement;
    root.dataset.appTheme = resolved;
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.style.backgroundColor = bgMap[resolved] || '#1c1e20';
  } catch {
    // 忽略受限环境异常，交由 React 渲染后接管主题
  }
})();
