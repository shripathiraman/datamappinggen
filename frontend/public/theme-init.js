// US-1202: apply the saved theme before first paint, so there is no flash of the wrong theme.
// A static file (not inline) because the CSP allows no inline script. Kept tiny and dependency-free;
// src/theme.ts holds the same rules for changes after load.
(function () {
  var pref = "system";
  try {
    var saved = window.localStorage.getItem("dmg.theme");
    if (saved === "light" || saved === "dark") pref = saved;
  } catch (e) {
    // storage blocked: follow the OS
  }
  var dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.setAttribute("data-theme", dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
})();
