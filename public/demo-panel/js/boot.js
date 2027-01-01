// Runs before the page paints: applies the saved theme and colour strength, so there is no flash.
try {
  // The panel's first look used Midnight Ink unless another theme was picked. That stored default
  // gives way once to the theme the panel is set to.
  if (localStorage.getItem('webdep.look') !== '2') {
    if (localStorage.getItem('webdep.theme') === 'midnight-ink') localStorage.removeItem('webdep.theme');
    localStorage.removeItem('webdep.sidebarCollapsed');
    localStorage.setItem('webdep.look', '2');
  }
  var savedTheme = localStorage.getItem('webdep.theme');
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  var savedColour = localStorage.getItem('webdep.colour');
  if (savedColour !== null) document.documentElement.style.setProperty('--colour', String(Number(savedColour) / 100));
} catch (_) {}
