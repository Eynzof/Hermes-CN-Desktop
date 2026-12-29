import { describe, expect, it } from "vitest";
import { extractRouteFromUpdatedEvent } from "./session-route";

describe("session route updates", () => {
  const existing = {
    model: "current", provider: "local", token: "server-token", revision: 3,
    source: "session_pick", conflict: null,
    pending: { model: "next", provider: "local", token: "pending-token", state: "queued" },
  } as const;

  it("keeps the committed wire token authoritative when clearing a refused pending route", () => {
    const result = extractRouteFromUpdatedEvent({ status: "refused", target_model: "next" }, existing);
    expect(result?.route).toEqual({ ...existing, pending: null });
    expect(result?.fromWireRouteView).toBe(true);
    expect(existing.pending.model).toBe("next");
  });

  it("retains confirmation authority only when reusing the committed wire route", () => {
    const update = { status: "confirmation_required", payload: { model: "next", provider: "local" } };
    const reused = extractRouteFromUpdatedEvent(update, existing);
    expect(reused?.fromWireRouteView).toBe(true);
    expect(reused?.route?.pending?.state).toBe("awaiting_confirm");
    const changed = extractRouteFromUpdatedEvent({ ...update, committed_model: "different" }, existing);
    expect(changed?.route?.model).toBe("different");
    expect(changed?.fromWireRouteView).toBe(false);
    expect(extractRouteFromUpdatedEvent(update, { ...existing, token: "" })?.fromWireRouteView).toBe(false);
  });

  it("does not promote a synthesized fallback or a tokenless route to wire authority", () => {
    expect(extractRouteFromUpdatedEvent({ status: "refused", model: "other" }, existing)?.fromWireRouteView).toBe(false);
    expect(extractRouteFromUpdatedEvent({ status: "refused" }, { ...existing, token: "" })?.fromWireRouteView).toBe(false);
  });
});
