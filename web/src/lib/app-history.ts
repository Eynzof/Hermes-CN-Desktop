// The app's router history: hash-based in the desktop shell, path-based in a
// browser — exactly what HashRouter/BrowserRouter create — wrapped by
// holdHistory so every push keeps the old screen while the target warms up.
import { UNSAFE_createBrowserHistory, UNSAFE_createHashHistory } from "react-router-dom";
import { holdHistory } from "./route-hold";

declare global {
  interface Window {
    /** Automation only (navigator.webdriver): in-app navigation for e2e/perf. */
    __hermesNavigate?: (to: string) => void;
  }
}

export function createAppHistory(platform: string) {
  const base = platform !== "web"
    ? UNSAFE_createHashHistory({ v5Compat: true })
    : UNSAFE_createBrowserHistory({ v5Compat: true });
  const history = holdHistory(base, { currentPathname: () => base.location.pathname });
  if (typeof navigator !== "undefined" && navigator.webdriver) {
    // Lets Playwright press "go to /models" through the same path a click takes,
    // without depending on where the sidebar puts its links.
    window.__hermesNavigate = (to: string) => history.push(to);
  }
  return history;
}
