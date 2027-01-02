(() => {
  try {
    const raw = window.localStorage.getItem('dokeep_theme_v1') || 'charcoal';
    const normalized = raw === 'dark' ? 'classic-dark' : raw;
    const dayValid = ['light', 'paper', 'sage', 'mist'];
    const nightValid = ['charcoal', 'classic-dark', 'warm-night', 'forest', 'oled', 'nord', 'dusk'];
    const valid = ['system', ...dayValid, ...nightValid];
    const mode = valid.includes(normalized) ? normalized : 'charcoal';
    const rawDay = window.localStorage.getItem('dokeep_day_theme_v1') || 'light';
    const dayTheme = dayValid.includes(rawDay) ? rawDay : 'light';
    const rawNight = window.localStorage.getItem('dokeep_night_theme_v1') || 'charcoal';
    const nightTheme = nightValid.includes(rawNight) ? rawNight : 'charcoal';
    const prefersDark = Boolean(
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
    );
    const resolved = mode === 'system' ? (prefersDark ? nightTheme : dayTheme) : mode;
    const isDark = nightValid.includes(resolved);
    const bgMap = {
      charcoal: '#1c1e20',
      'classic-dark': '#10161e',
      'warm-night': '#221f1a',
      forest: '#141d1a',
      oled: '#0b0d0f',
      nord: '#2b313e',
      dusk: '#1d1b29',
      paper: '#e9dfca',
      light: '#f8fafc',
      sage: '#edf4ef',
      mist: '#eef3f9',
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
