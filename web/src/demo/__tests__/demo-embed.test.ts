// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetDemoFlagForTests, isDemoEmbedMode, registerDemoNavigate } from "../flag";
import { applyDemoEmbedTheme, installDemoEmbedBridge, SCENE_ROUTES } from "../embed-bridge";
import {
  handleDemoConfigSet,
  handleDemoProviderModels,
  handleDemoProviderProbe,
} from "../gateway-provider-rpc";
import { DemoStore } from "../store";

describe("demo web-embed helpers", () => {
  afterEach(() => {
    __resetDemoFlagForTests();
    window.history.replaceState(null, "", "/");
    document.documentElement.removeAttribute("data-theme");
  });

  it("detects ?embed=1 in both search and hash query strings", () => {
    expect(isDemoEmbedMode({ search: "?demo=1&embed=1", hash: "" })).toBe(true);
    expect(isDemoEmbedMode({ search: "", hash: "#/models?embed=true" })).toBe(true);
    expect(isDemoEmbedMode({ search: "?demo=1", hash: "#/models" })).toBe(false);
  });

  it("routes same-origin scene, navigate and theme messages and ignores foreign origins", () => {
    window.history.replaceState(null, "", "/?demo=1&embed=1");
    const navigated: string[] = [];
    registerDemoNavigate((path) => navigated.push(path));
    const cleanup = installDemoEmbedBridge();

    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://evil.example",
          data: { type: "hermes-demo:scene", scene: "models" },
        }),
      );
      expect(navigated).toEqual([]);

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:scene", scene: "messaging" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:scene", scene: "memory" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:scene", scene: "knowledge" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:scene", scene: "voice" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:scene", scene: "health" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "hermes-demo:navigate", path: "kanban" },
        }),
      );
      expect(navigated).toEqual([
        "/im/feishu",
        "/memory",
        "/knowledge",
        "/voice",
        "/health",
        "/kanban",
      ]);

      expect(SCENE_ROUTES).toMatchObject({
        dev: "/tasks/demo-dev-feature",
        office: "/tasks/demo-office-meeting",
        visual: "/tasks/demo-visual-cover",
        im: "/im/feishu",
        messaging: "/im/feishu",
        agents: "/agents",
        groups: "/groups/demo-room-launch",
        kanban: "/kanban",
        models: "/models",
        memory: "/memory",
        capabilities: "/capabilities",
        knowledge: "/knowledge",
        voice: "/voice",
        health: "/health",
        mcp: "/mcp",
        skills: "/skills",
        "computer-use": "/computer-use",
        cron: "/cron",
        artifacts: "/artifacts",
      });

      applyDemoEmbedTheme("dark");
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark-modern");
      applyDemoEmbedTheme("light");
      expect(document.documentElement.getAttribute("data-theme")).toBe("light-modern");
    } finally {
      cleanup();
      vi.restoreAllMocks();
    }
  });

  it("handles in-memory provider probe, models and config.set mutations", () => {
    const store = new DemoStore();
    const probe = handleDemoProviderProbe(store, { provider: "zai" });
    expect(probe.ok).toBe(true);
    expect(probe.sample_models.length).toBeGreaterThan(0);

    const listed = handleDemoProviderModels(store, { provider: "zai" });
    expect(listed.ok).toBe(true);
    expect(listed.models.length).toBeGreaterThan(0);

    const updated = handleDemoConfigSet(store, { key: "model", value: "zai/glm-5.4" });
    expect(updated.status).toBe("ok");
    expect(store.modelInfo.provider).toBe("zai");
    expect(store.modelInfo.model).toBe("glm-5.4");
  });
});
