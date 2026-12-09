import { skipToken, useQuery, type QueryClient } from "@tanstack/react-query";

export const PROVIDER_LIST_TTL_MS = 15 * 60_000;
const listingKey = ["explicit-provider-listings"] as const;
type SavedEntry = Record<string, unknown>;
type Listing = { request: symbol; missing?: WeakMap<SavedEntry, ReadonlySet<string>>; expiresAt?: number };
type Listings = Record<string, Listing>;
const empty: Listings = {};

export function providerListingRoute(backend: string, profile: string, provider: string, baseUrl?: string) {
  return JSON.stringify([backend, profile, provider, baseUrl?.trim().replace(/\/+$/, "")]);
}

export function useProviderListings() {
  const { data } = useQuery<Listings>({ queryKey: listingKey, queryFn: skipToken, gcTime: PROVIDER_LIST_TTL_MS });
  return data ?? empty;
}

export function clearProviderListings(client: QueryClient) {
  client.setQueriesData<Listings>({ queryKey: listingKey }, () => empty);
  void client.resetQueries({ queryKey: ["provider-models"] });
}

export function isMissingFromListing(listings: Listings, route: string, entry: SavedEntry, id: string) {
  const listing = listings[route];
  return Boolean(listing?.expiresAt && listing.expiresAt > Date.now() && listing.missing?.get(entry)?.has(id));
}

/** A failed, superseded or pre-save request cannot restore an earlier badge. */
export async function recordProviderListing(
  client: QueryClient, route: string, entry: SavedEntry, fetchIds: () => Promise<string[]>,
) {
  const request = Symbol();
  client.setQueryData<Listings>(listingKey, old => ({ ...old, [route]: { request } }));
  function replaceCurrent(next?: Listing) {
    client.setQueryData<Listings>(listingKey, old => {
      if (old?.[route]?.request !== request) return old;
      const updated = { ...old };
      if (next) updated[route] = next;
      else delete updated[route];
      return updated;
    });
  }

  try {
    const listed = new Set(await fetchIds());
    const configured = entry.models && typeof entry.models === "object" && !Array.isArray(entry.models)
      ? Object.keys(entry.models) : [];
    for (const model of [entry.model, entry.default_model]) {
      if (typeof model === "string" && model) configured.push(model);
    }
    const missingIds = new Set(configured.filter(id => !listed.has(id)));
    if (missingIds.size && client.getQueryData<Listings>(listingKey)?.[route]?.request === request) {
      // Only this saved config entry can use the result, even when two accounts share a URL.
      replaceCurrent({ request, missing: new WeakMap([[entry, missingIds]]), expiresAt: Date.now() + PROVIDER_LIST_TTL_MS });
      setTimeout(() => replaceCurrent(), PROVIDER_LIST_TTL_MS);
    } else {
      replaceCurrent();
    }
  } catch {
    // The discovery query presents the error. Remove its previous successful evidence.
    replaceCurrent();
  }
}
