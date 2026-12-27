import { describe, expect, it } from "vitest";
import {
  BUILTIN_PROVIDER_CATALOG,
  buildCurrentModelConfigUpdate,
  buildProviderConfigUpdate,
  fetchRemoteProviderCatalog,
  mergeProviderCatalog,
  providerHasSavedCredentials,
} from "@/lib/provider-catalog";
import {
  buildCurrentModelConfigUpdate as subBuildCurrentModel,
  buildProviderConfigUpdate as subBuildProvider,
  providerHasSavedCredentials as subHasCreds,
} from "@/lib/provider-catalog-parts/config-updates";
import {
  fetchRemoteProviderCatalog as subFetchRemote,
  mergeProviderCatalog as subMergeCatalog,
} from "@/lib/provider-catalog-parts/remote";
import {
  AboutSection,
  ConfigSection,
  CronSection,
  GeneralSection,
  KernelSection,
  LogsSection,
  NotificationSection,
  SkillsSection,
  ThemeSection,
} from "@/routes/settings";
import { GeneralSection as subGeneral, NotificationSection as subNotify } from "@/routes/settings-sections/general-and-approval";
import { ThemeSection as subTheme } from "@/routes/settings-sections/theme-section";
import {
  ConfigSection as subConfig,
  CronSection as subCron,
  LogsSection as subLogs,
  SkillsSection as subSkills,
} from "@/routes/settings-sections/config-skills-cron-logs";
import { AboutSection as subAbout, KernelSection as subKernel } from "@/routes/settings-sections/kernel-and-about";

describe("Phase 3.3 — Monolith facade re-export identity", () => {
  it("preserves exact export identity across provider-catalog facade", () => {
    expect(BUILTIN_PROVIDER_CATALOG.providers.length).toBeGreaterThan(25);
    expect(buildCurrentModelConfigUpdate).toBe(subBuildCurrentModel);
    expect(buildProviderConfigUpdate).toBe(subBuildProvider);
    expect(providerHasSavedCredentials).toBe(subHasCreds);
    expect(fetchRemoteProviderCatalog).toBe(subFetchRemote);
    expect(mergeProviderCatalog).toBe(subMergeCatalog);
  });

  it("preserves exact export identity across settings.tsx facade", () => {
    expect(GeneralSection).toBe(subGeneral);
    expect(NotificationSection).toBe(subNotify);
    expect(ThemeSection).toBe(subTheme);
    expect(ConfigSection).toBe(subConfig);
    expect(SkillsSection).toBe(subSkills);
    expect(CronSection).toBe(subCron);
    expect(LogsSection).toBe(subLogs);
    expect(KernelSection).toBe(subKernel);
    expect(AboutSection).toBe(subAbout);
  });
});
