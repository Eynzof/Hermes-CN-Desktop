import { configure } from "@testing-library/react";

// Give DOM async queries headroom under concurrent CI / local CPU load so
// timing-sensitive UI tests do not fail spuriously at the 1000ms default.
configure({ asyncUtilTimeout: 10_000 });
