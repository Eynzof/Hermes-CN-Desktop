import { describe, expect, it } from "vitest";
import { NAV_GUIDE, NAV_LABELS } from "./nav-labels";

describe("nav-labels", () => {
  it("keeps canonical navigation labels free of retired developer jargon", () => {
    const allValues = [...Object.values(NAV_LABELS), ...Object.values(NAV_GUIDE)];
    for (const value of allValues) {
      expect(value).not.toMatch(/PE 模式|受管内核|高级\/内核页|运行时管理|手机教程/);
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("aligns key canonical labels with the product glossary", () => {
    expect(NAV_LABELS.appearance).toBe("外观");
    expect(NAV_LABELS.kernel).toBe("内核管理");
    expect(NAV_LABELS.mobileAccess).toBe("手机访问");
    expect(NAV_LABELS.debug).toBe("调试与排障");
    expect(NAV_LABELS.envVars).toBe("密钥与环境变量");
    expect(NAV_LABELS.webSearch).toBe("联网搜索");
    expect(NAV_LABELS.maintenanceMode).toBe("维护模式");
    expect(NAV_GUIDE.kernelManagement).toBe("高级 → 引擎与连接 → 内核管理");
  });
});
