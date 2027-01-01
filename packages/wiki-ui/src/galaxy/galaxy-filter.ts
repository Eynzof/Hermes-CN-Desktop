import type { GalaxyOptions, Page, Topology } from "./galaxy-types";

/** A null selection is unfiltered. An empty set is a search with no hits. */
export function filterPages(
  { pages }: Topology,
  { filterMode, matchSet }: Pick<GalaxyOptions, "filterMode" | "matchSet">,
) {
  if (filterMode === "all" && matchSet === null) return null;
  const matches = new Set<Page>();
  for (const page of pages.values()) {
    if (matchSet && !matchSet.has(page.uid)) continue;
    if (filterMode === "pinned" && !page.node?.isNorthStar) continue;
    if (filterMode === "clarify" && !page.node?.clarifyCount) continue;
    matches.add(page);
  }
  return matches;
}

/** One byte per vertex, uploaded only when the selection or graph changes.
 * A fact inherits the visibility of its page without changing birth order. */
export function vertexMask({ vertices }: Topology, matches: ReadonlySet<Page> | null) {
  if (!matches) return null;
  return Uint8Array.from(vertices, (v) => (matches.has(v.page) ? 0 : 1));
}
