/* Universal site-wide theme rule (shared across main site and blog) */
(function () {
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function applyTheme(isDark) {
    const theme = isDark ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }

  applyTheme(mediaQuery.matches);
  mediaQuery.addEventListener('change', (event) => applyTheme(event.matches));
})();
