import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { SessionUsageResult } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { getGatewayClient } from "@/lib/gateway-client";

const CONFIRM_MODEL_MS = 2000;

interface Confirmation {
  mounted: boolean;
  displayed?: string;
  observed?: ComposerModelSelection;
  waiters: Set<() => void>;
  refreshOnStart?: string;
}

export function useSessionModelConfirmation(
  profile: string,
  sessionId: string | undefined,
  recorded: ComposerModelSelection | null,
  selected: ComposerModelSelection | null,
  usageModel: string | undefined,
  getUsage: (gatewayId: string) => Promise<SessionUsageResult>,
) {
  const scope = useMemo<Confirmation>(() => ({ mounted: false, waiters: new Set() }), [profile, sessionId]);
  const [observed, setObserved] = useState<{ scope: Confirmation; route: ComposerModelSelection }>();
  const [pending, setPending] = useState<{ scope: Confirmation; status: "confirming" | "unknown" }>();
  const resumed = observed?.scope === scope ? observed.route : null;
  // Keep the recorded provider when a live read only supplies the same model name.
  const name = usageModel || resumed?.model || recorded?.model;
  const model = selected ?? (recorded?.model === name && recorded?.provider ? recorded
    : resumed && resumed.model === name ? resumed : name ? { model: name } : null);

  useLayoutEffect(() => {
    scope.mounted = true;
    return () => {
      scope.mounted = false;
      scope.waiters.forEach((release) => release());
    };
  }, [scope]);

  useLayoutEffect(() => {
    scope.displayed = model?.model;
    if (scope.displayed) {
      scope.refreshOnStart = undefined;
      scope.waiters.forEach((release) => release());
    }
  }, [scope, model?.model]);

  const observe = useCallback((route: ComposerModelSelection) => {
    if (!scope.mounted || !route.model) return;
    if (scope.observed?.model === route.model && scope.observed.provider && !route.provider) return;
    scope.observed = route;
    setObserved({ scope, route });
  }, [scope]);

  const refresh = useCallback(async (gatewayId: string) => {
    try {
      const usage = await getUsage(gatewayId);
      if (usage.model) observe({ model: usage.model });
    } catch {
      // Missing metadata may be retried from the picker; Core still owns routing.
    }
  }, [getUsage, observe]);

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
      if (!scope.displayed && !scope.observed) void refresh(gatewayId);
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

  return { model, status: !model && pending?.scope === scope ? pending.status : undefined, observe, refresh, confirm };
}
