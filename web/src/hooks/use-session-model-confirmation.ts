import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { SessionUsageResult } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { getGatewayClient } from "@/lib/gateway-client";

const CONFIRM_MODEL_MS = 2000;

interface Confirmation {
  mounted: boolean;
  displayed?: string;
  best?: ModelEvidence;
  waiters: Set<() => void>;
  refreshOnStart?: string;
}

type ModelEvidence = { rank: number; selection: ComposerModelSelection };

interface ModelSources {
  profile: string;
  sessionId?: string;
  detail?: ComposerModelSelection | null;
  history?: string;
  selected?: ComposerModelSelection | null;
  usage?: SessionUsageResult | null;
  refresh: (gatewayId: string) => Promise<void>;
}

export function useSessionModelConfirmation({ profile, sessionId, detail, history, selected, usage, refresh }: ModelSources) {
  const scope = useMemo<Confirmation>(() => ({ mounted: false, waiters: new Set() }), [profile, sessionId]);
  const [pending, setPending] = useState<{ scope: Confirmation; status: "confirming" | "unknown" }>();
  // A cold session.resume can advertise the profile default while Core loads the stored override.
  // Only archived detail, an initialized session's usage, and the matching History row identify this chat.
  const live = !usage?.lazy && !usage?.hydrating && usage?.model;
  let evidence: ModelEvidence | undefined;
  if (detail) evidence = { rank: 3, selection: detail };
  else if (live) evidence = { rank: 2, selection: { model: live } };
  else if (history) evidence = { rank: 1, selection: { model: history } };
  if (scope.best && (!evidence || scope.best.rank > evidence.rank)) evidence = scope.best;
  const model = selected ?? evidence?.selection ?? null;

  useLayoutEffect(() => {
    scope.mounted = true;
    return () => {
      scope.mounted = false;
      scope.waiters.forEach((release) => release());
    };
  }, [scope]);

  useLayoutEffect(() => {
    scope.best = evidence;
    scope.displayed = model?.model;
    if (scope.displayed) {
      scope.refreshOnStart = undefined;
      scope.waiters.forEach((release) => release());
    }
  });

  useEffect(() => getGatewayClient().on("message.start", (event) => {
    if (scope.refreshOnStart && event.session_id === scope.refreshOnStart) {
      scope.refreshOnStart = undefined;
      void refresh(event.session_id);
    }
  }), [refresh, scope]);

  const confirm = useCallback(async (connect: () => Promise<string>): Promise<string> => {
    if (!sessionId || !scope.mounted || scope.displayed) return connect();
    setPending({ scope, status: "confirming" });
    let finish!: () => void;
    const displayed = new Promise<void>((resolve) => { finish = resolve; });
    scope.waiters.add(finish);
    const timeout = window.setTimeout(() => {
      if (scope.mounted && !scope.displayed) setPending({ scope, status: "unknown" });
      finish();
    }, CONFIRM_MODEL_MS);
    try {
      const gatewayId = await connect();
      if (!scope.mounted || resolvePersistentSessionId(gatewayId) !== sessionId) return gatewayId;
      if (!scope.displayed) void refresh(gatewayId);
      // A layout effect releases the send after the identified model is in the DOM.
      await displayed;
      if (scope.mounted && !scope.displayed) scope.refreshOnStart = gatewayId;
      return gatewayId;
    } finally {
      window.clearTimeout(timeout);
      scope.waiters.delete(finish);
      if (scope.mounted) setPending((old) => old?.scope === scope && old.status === "confirming" ? undefined : old);
    }
  }, [refresh, scope, sessionId]);

  return { model, status: !model && pending?.scope === scope ? pending.status : undefined, confirm };
}
