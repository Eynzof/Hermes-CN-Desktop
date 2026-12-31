import { describe, expect, it } from "vitest";
import type { RuntimeInfo } from "./channels";
import { PeRescueCommands as commands, RuntimeInfoSchema } from "./pe-rescue";

describe("offline recovery IPC", () => {
  it("keeps structured inputs under input and rejects arbitrary log paths", () => {
    const { args } = commands.read_offline_log_tail;
    expect(args.parse({ input: {} })).toEqual({ input: {} });
    expect(args.safeParse({ input: { source: "../config.yaml" } }).success).toBe(false);
    expect(args.safeParse({ input: { path: "state.db" } }).success).toBe(false);
    const build = commands.build_external_ai_rescue_prompt.args;
    for (const mode of ["local_agent", "redacted_share"]) {
      expect(build.safeParse({ input: { mode, frontendError: "加载失败", logLines: 60 } }).success).toBe(true);
    }
    expect(build.safeParse({ mode: "local_agent" }).success).toBe(false);
    expect(build.safeParse({ input: { mode: "raw" } }).success).toBe(false);
  });

  it("only accepts a top-level version for quarantine and no arguments for config operations", () => {
    const clear = commands.runtime_clear_quarantined_version;
    expect(clear.args.parse({ version: "1.2.3" })).toEqual({ version: "1.2.3" });
    expect(clear.args.safeParse({ version: " " }).success).toBe(false);
    expect(clear.result.parse(null)).toBeNull();
    for (const command of [commands.inspect_config_yaml, commands.reset_config_yaml_with_backup]) {
      expect(command.args.parse({})).toEqual({});
      expect(command.args.safeParse({ path: "config.yaml" }).success).toBe(false);
    }
  });

  it("keeps signed and zero exit codes distinct from a missing observation", () => {
    const base = {
      mode: "managed", packaged: true, platform: "win32", arch: "x64",
      runtimeRoot: "", currentRecordPath: "", versionsDir: "", downloadsDir: "",
      gatewayRuntimeDir: "", updatesConfigured: false,
    };
    const legacy: RuntimeInfo = RuntimeInfoSchema.parse(base);
    expect(legacy).toMatchObject({ supervisorPaused: false, autoRestartCount: 0, badVersions: [] });
    expect(legacy.lastExitCode).toBeUndefined();
    for (const lastExitCode of [0, -1073741515]) {
      const info = RuntimeInfoSchema.parse({
        ...base, lastExitCode, supervisorPaused: true, autoRestartCount: 3,
        badVersions: [{ runtimeVersion: "1.2.4", quarantinedAt: "2026-12-31T00:00:00Z", reason: "crash" }],
        lastGood: {
          schemaVersion: 1, runtimeVersion: "1.2.3", kernelVersion: "1.2.3", runtimeFlavor: "cn",
          runtimeRevision: 1, platform: "win32", arch: "x64", promotedAt: "2026-12-30T00:00:00Z",
        },
      });
      expect(info.lastExitCode).toBe(lastExitCode);
      expect(info.lastGood?.runtimeVersion).toBe("1.2.3");
      expect(info.badVersions[0]?.runtimeVersion).toBe("1.2.4");
    }
  });
});
