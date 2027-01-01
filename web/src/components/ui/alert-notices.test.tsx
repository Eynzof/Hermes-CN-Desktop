// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConfigSchemaResponse } from "@hermes/protocol";
import { Alert } from "@hermes/shared-ui";
import { RouteConflictBanner } from "@/components/chat/route-guard-banners";
import { voiceProviderOptions, voiceSettingsDraftFromConfig } from "@/lib/voice-config";
import { VoiceSettingsView } from "@/routes/voice-view";

const WEB_SRC = resolve(__dirname, "../..");
const readWebCss = (rel: string) => readFileSync(resolve(WEB_SRC, rel), "utf8");

afterEach(cleanup);

const voiceSchema: ConfigSchemaResponse = {
  category_order: ["stt", "tts", "voice"],
  fields: {
    "stt.provider": {
      type: "select",
      description: "STT",
      category: "stt",
      options: ["local", "openai"],
    },
    "tts.provider": {
      type: "select",
      description: "TTS",
      category: "tts",
      options: ["edge", "openai"],
    },
    "tts.edge.voice": {
      type: "string",
      description: "Edge voice",
      category: "tts",
    },
  },
};

describe("H265 unified Alert & migrated warning notices", () => {
  it("renders shared Alert default icon and inline layout from @hermes/shared-ui", () => {
    const { container } = render(
      <Alert tone="warning" layout="inline" actions={<button type="button">切换主模型</button>}>
        <p>当前主模型可能不支持原图输入。</p>
      </Alert>,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("data-has-icon")).toBe("true");
    expect(root.querySelector('svg[data-hermes-icon="sys-warn"]')).toBeTruthy();
  });

  it("migrates /voice Edge TTS notice to shared Alert with >= 12px top spacing and warning icon", () => {
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge", edge: { voice: "en-US-AriaNeural" } },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });

    render(
      <VoiceSettingsView
        draft={draft}
        schema={voiceSchema}
        sttProviders={voiceProviderOptions("stt", voiceSchema, draft.sttProvider)}
        ttsProviders={voiceProviderOptions("tts", voiceSchema, draft.ttsProvider)}
      />,
    );

    const notice = screen.getByTestId("voice-provider-notice");
    expect(notice.getAttribute("data-tone")).toBe("warning");
    expect(notice.getAttribute("data-size")).toBe("sm");
    expect(notice.getAttribute("data-has-icon")).toBe("true");
    expect(notice.querySelector('svg[data-hermes-icon="sys-warn"]')).toBeTruthy();
    expect(notice.textContent).toContain("Edge TTS 不是 macOS");
    expect(Number.parseInt(notice.style.marginTop || "0", 10)).toBeGreaterThanOrEqual(12);
  });

  it("uses restrained neutral surfaces with semantic left accent borders across migrated warning banners", () => {
    const migratedBanners: Array<[string, string]> = [
      ["routes/groups.module.css", '.banner[data-tone="warn"]'],
      ["routes/mcp.module.css", '.notice[data-tone="warn"]'],
      ["routes/plugins.module.css", '.notice[data-tone="warn"]'],
      ["components/mobile-access/mobile-access.module.css", ".cautionBox"],
      ["components/notifications/notification-enhanced-settings.module.css", ".dndActiveBar"],
      ["components/persona/soul-workbench.module.css", '.banner[data-tone="warn"]'],
    ];

    for (const [rel, selector] of migratedBanners) {
      const css = readWebCss(rel);
      const block = css.split(`${selector} {`)[1]?.split("}")[0] ?? "";
      expect(block, `${rel} ${selector} should use restrained var(--h-bg-soft)`).toContain(
        "background: var(--h-bg-soft);",
      );
      expect(block, `${rel} ${selector} should use warning left accent`).toMatch(
        /border-left(?:-color)?:\s*(?:3px solid )?var\(--h-status-warning-dot\);/,
      );
      expect(css, `${rel} should not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    // RouteGuardBanners now render shared <Alert tone="warning" layout="inline"> directly,
    // inheriting var(--h-bg-soft) & var(--h-status-warning-dot) from shared-ui.
    render(
      <RouteConflictBanner
        conflict={{ dropped_model: "old-model", reason: "unavailable" }}
        activeModel="new-model"
        onDismiss={() => {}}
      />,
    );
    const routeBanner = screen.getByTestId("route-conflict-banner");
    expect(routeBanner.getAttribute("data-tone")).toBe("warning");
    expect(routeBanner.getAttribute("data-layout")).toBe("inline");
    expect(routeBanner.getAttribute("data-has-icon")).toBe("true");
    expect(readWebCss("components/chat/route-guard-banners.module.css")).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
