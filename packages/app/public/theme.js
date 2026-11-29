// Runs before first paint: the saved theme, else the OS preference.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('tessera-theme'); } catch (e) {}
  var dark = saved ? saved === 'dark' : window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
