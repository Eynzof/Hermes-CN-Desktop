import { useEffect, useState } from "react";
import {
  BUNDLED_COMMUNITY_FEED,
  fetchCommunityFeed,
  readCachedCommunityFeed,
  writeCachedCommunityFeed,
  type CommunityFeed,
} from "@/lib/community-feed";

// One refresh per app session, shared by the settings page and the guide.
let pending: Promise<CommunityFeed | null> | null = null;
let latest: CommunityFeed | null = null;

function withBundledImages(feed: CommunityFeed): CommunityFeed {
  const bundled = new Map(BUNDLED_COMMUNITY_FEED.channels.map((channel) => [channel.id, channel.image]));
  return { ...feed, channels: feed.channels.map((channel) => ({ ...channel, image: channel.image ?? bundled.get(channel.id) })) };
}

function initialFeed(): CommunityFeed {
  if (latest) return latest;
  const cached = readCachedCommunityFeed();
  return cached ? withBundledImages(cached) : BUNDLED_COMMUNITY_FEED;
}

function refreshOnce(): Promise<CommunityFeed | null> {
  pending ??= fetchCommunityFeed()
    .then((feed) => {
      latest = feed;
      writeCachedCommunityFeed(feed);
      return feed;
    })
    .catch(() => null);
  return pending;
}

/** Community join entries: cached/bundled immediately, then the site's live list. */
export function useCommunityFeed(): CommunityFeed {
  const [feed, setFeed] = useState(initialFeed);
  useEffect(() => {
    let alive = true;
    void refreshOnce().then((fresh) => {
      if (alive && fresh) setFeed(fresh);
    });
    return () => { alive = false; };
  }, []);
  return feed;
}

export function __resetCommunityFeedForTests() {
  pending = null;
  latest = null;
}
