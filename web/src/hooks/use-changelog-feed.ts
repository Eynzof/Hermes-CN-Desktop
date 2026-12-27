import { useEffect, useState } from "react";
import {
  BUNDLED_CHANGELOG_FEED,
  fetchChangelogFeed,
  readCachedChangelogFeed,
  writeCachedChangelogFeed,
  type ChangelogFeed,
} from "@/lib/changelog-feed";

// Stale-while-revalidate: serve bundled/cached release history immediately, then
// refresh silently in the background once per session.
let pending: Promise<ChangelogFeed | null> | null = null;
let latest: ChangelogFeed | null = null;

function initialFeed(): ChangelogFeed {
  if (latest) return latest;
  return readCachedChangelogFeed() ?? BUNDLED_CHANGELOG_FEED;
}

function refreshOnce(): Promise<ChangelogFeed | null> {
  pending ??= fetchChangelogFeed()
    .then((feed) => {
      latest = feed;
      writeCachedChangelogFeed(feed);
      return feed;
    })
    .catch(() => null);
  return pending;
}

/** Release history for `/updates`: instant bundled/cached list + silent cloud refresh. */
export function useChangelogFeed(): ChangelogFeed {
  const [feed, setFeed] = useState<ChangelogFeed>(initialFeed);
  useEffect(() => {
    let alive = true;
    void refreshOnce().then((fresh) => {
      if (alive && fresh) setFeed(fresh);
    });
    return () => {
      alive = false;
    };
  }, []);
  return feed;
}

export function __resetChangelogFeedForTests() {
  pending = null;
  latest = null;
}
