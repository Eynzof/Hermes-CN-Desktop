import { useEffect, useState } from "react";
import {
  BUNDLED_ABOUT_CONFIG,
  fetchAboutConfig,
  readCachedAboutConfig,
  writeCachedAboutConfig,
  type AboutConfig,
} from "@/lib/about-config";

// Stale-while-revalidate: serve memory/cached/bundled immediately, then silently
// refresh once per app session without ever surfacing network errors to users.
let pending: Promise<AboutConfig | null> | null = null;
let latest: AboutConfig | null = null;

function initialConfig(): AboutConfig {
  if (latest) return latest;
  return readCachedAboutConfig() ?? BUNDLED_ABOUT_CONFIG;
}

function refreshOnce(): Promise<AboutConfig | null> {
  pending ??= fetchAboutConfig()
    .then((config) => {
      latest = config;
      writeCachedAboutConfig(config);
      return config;
    })
    .catch(() => null);
  return pending;
}

/** `/about` page configuration: instant bundled/cached snapshot + silent cloud refresh. */
export function useAboutConfig(): AboutConfig {
  const [config, setConfig] = useState<AboutConfig>(initialConfig);
  useEffect(() => {
    let alive = true;
    void refreshOnce().then((fresh) => {
      if (alive && fresh) setConfig(fresh);
    });
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

export function __resetAboutConfigForTests() {
  pending = null;
  latest = null;
}
