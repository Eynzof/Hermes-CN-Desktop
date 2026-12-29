import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { deleteJSON, fetchJSON, postJSON } from "@/lib/transport";
import { openExternalUrl } from "@/lib/external-links";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import { reloadMcp } from "./use-mcp";

interface McpOAuthFlow {
  flow_id: string;
  status: "starting" | "authorization_required" | "approved" | "error";
  authorization_url?: string | null;
  error?: string | null;
}
const flowPath = (id: string, profile?: string) =>
  withProfileQuery(`/api/mcp/oauth/flows/${encodeURIComponent(id)}`, profile);

export function useMcpOAuth(name: string) {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  const [phase, setPhase] = useState<"authorize" | "reload" | "cancel" | "logout" | null>(null);
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const flowId = useRef<string | null>(null);
  const flowProfile = useRef<string>(profile);
  const starting = useRef<Promise<McpOAuthFlow> | null>(null);
  const scopeRef = useRef(`${profile}:${name}`);
  const cancel = async () => {
    const run = ++generation.current;
    setPhase("cancel");
    setMessage("正在取消授权…");
    try {
      const id = flowId.current ?? (await starting.current)?.flow_id;
      const owner = flowProfile.current;
      flowId.current = null;
      if (id) await deleteJSON(flowPath(id, owner));
      if (run === generation.current) setMessage("授权已取消");
    } catch (error) {
      if (run === generation.current) setMessage(error instanceof Error ? error.message : "取消授权失败");
    } finally {
      if (run === generation.current) setPhase(null);
    }
  };
  useEffect(() => {
    const nextScope = `${profile}:${name}`;
    if (scopeRef.current !== nextScope) {
      scopeRef.current = nextScope;
      setPhase(null);
      setMessage("");
    }
    return () => {
      generation.current += 1;
      const id = flowId.current;
      const owner = flowProfile.current;
      flowId.current = null;
      starting.current = null;
      if (id) void deleteJSON(flowPath(id, owner)).catch(() => {});
    };
  }, [name, profile]);

  const authorize = async (): Promise<boolean> => {
    const run = ++generation.current;
    const owner = profile;
    flowProfile.current = owner;
    setPhase("authorize");
    setMessage("正在发起授权…");
    try {
      starting.current = postJSON<McpOAuthFlow>(
        withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}/auth`, owner),
        {},
      );
      let flow = await starting.current;
      starting.current = null;
      if (run !== generation.current) {
        await deleteJSON(flowPath(flow.flow_id, owner));
        return false;
      }
      flowId.current = flow.flow_id;
      let opened = false;
      while (run === generation.current) {
        if (flow.status === "error") throw new Error(flow.error || "授权失败");
        if (flow.status === "approved") {
          flowId.current = null;
          setPhase("reload");
          setMessage("授权已完成，正在加载工具…");
          await qc.invalidateQueries({ queryKey: ["mcp-servers-full"] });
          await reloadMcp(owner);
          if (run !== generation.current) return false;
          setMessage("授权成功");
          return true;
        }
        if (flow.authorization_url && !opened) {
          await openExternalUrl(flow.authorization_url);
          opened = true;
          setMessage("请在浏览器中完成授权");
        }
        await new Promise(resolve => window.setTimeout(resolve, 1000));
        if (run !== generation.current) return false;
        flow = await fetchJSON<McpOAuthFlow>(flowPath(flow.flow_id, owner));
      }
    } catch (error) {
      if (run === generation.current) setMessage(error instanceof Error ? error.message : "授权失败");
    } finally {
      if (run === generation.current) setPhase(null);
    }
    return false;
  };

  const logout = async () => {
    const run = ++generation.current;
    const owner = profile;
    setPhase("logout");
    try {
      await deleteJSON(withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}/auth`, owner));
      await reloadMcp(owner);
      await qc.invalidateQueries({ queryKey: ["mcp-servers-full"] });
      if (run === generation.current) setMessage("已退出登录并停用服务");
    } catch (error) {
      if (run === generation.current) setMessage(error instanceof Error ? error.message : "退出登录失败");
    } finally {
      if (run === generation.current) setPhase(null);
    }
  };
  return { busy: phase !== null, authorizing: phase === "authorize", message, authorize, cancel, logout };
}
