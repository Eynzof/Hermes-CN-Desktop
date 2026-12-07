import { describe, expect, it } from "vitest";
import { isMemoryProviderSupported, memoryProvidersForKernel } from "./memory-provider-support";

describe("memory provider support by kernel (D-0061)", () => {
  it("keeps Hindsight on the 0.21 and 0.22 kernels", () => {
    expect(memoryProvidersForKernel("0.21.0")).toEqual(["openviking", "hindsight"]);
    expect(memoryProvidersForKernel("v0.22.3-cn.5")).toEqual(["openviking", "hindsight"]);
  });

  it("hides Hindsight from the 0.23 kernel on", () => {
    expect(memoryProvidersForKernel("0.23.6")).toEqual(["openviking"]);
    expect(memoryProvidersForKernel("0.24.0")).toEqual(["openviking"]);
    expect(memoryProvidersForKernel("1.0.0")).toEqual(["openviking"]);
    expect(isMemoryProviderSupported("openviking", "0.23.6")).toBe(true);
  });

  it("keeps the full list while the kernel version is unknown", () => {
    expect(memoryProvidersForKernel(undefined)).toEqual(["openviking", "hindsight"]);
    expect(memoryProvidersForKernel("0.0.0-dev")).toEqual(["openviking", "hindsight"]);
    expect(memoryProvidersForKernel("not-a-version")).toEqual(["openviking", "hindsight"]);
  });
});
