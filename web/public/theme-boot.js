(function () {
  try {
    var qsTheme = new URLSearchParams(window.location.search).get("theme");
    var hasQsTheme = qsTheme === "dark" || qsTheme === "light";
    var raw = hasQsTheme ? qsTheme : localStorage.getItem("hermes-theme-paint");
    var t;
    if (!raw) {
      t = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark-modern"
        : "light-modern";
    } else {
      var key = raw.trim().toLowerCase();
      if (key === "light-modern" || key === "light") {
        t = "light-modern";
      } else if (
        key === "dark-modern" ||
        key === "dark" ||
        key === "dracula" ||
        key === "catppuccin-mocha" ||
        key === "catppuccin"
      ) {
        t = "dark-modern";
      } else {
        t = "light-modern";
      }
      if (!hasQsTheme && raw !== t) {
        try {
          localStorage.setItem("hermes-theme-paint", t);
        } catch (_) {}
      }
    }
    var bg = t === "dark-modern" ? "#0a0a0a" : "#f4f4f3";
    document.documentElement.setAttribute("data-theme", t);
    document.documentElement.style.backgroundColor = bg;
  } catch (_) {}
})();
