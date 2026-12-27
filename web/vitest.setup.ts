// Only load @testing-library/react in DOM test environments (jsdom/happy-dom).
// Unconditional top-level import forces ~230 pure-Node unit test files to load
// React + Testing Library on every run (~42s cumulative setup overhead in CI).
if (typeof document !== "undefined") {
  const { configure } = await import("@testing-library/react");
  // Give DOM async queries headroom under concurrent CI / local CPU load so
  // timing-sensitive UI tests do not fail spuriously at the 1000ms default.
  configure({ asyncUtilTimeout: 10_000 });
}
