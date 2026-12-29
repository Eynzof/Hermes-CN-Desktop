import { describe, expect, it } from "vitest";
import {
  formatOfficialSkillInstallError,
  formatSkillContentSaveError,
  formatSkillDeleteError,
  formatSkillLockError,
  isUnsupportedLockEndpointError,
  parseSkillHttpError,
} from "./skill-errors";

describe("skill-errors formatting", () => {
  it("extracts JSON detail/message from HTTP errors", () => {
    expect(parseSkillHttpError(new Error('HTTP 409: {"detail":"Skill is locked"}'))).toEqual({
      status: 409,
      detail: "Skill is locked",
    });
    expect(
      parseSkillHttpError(new Error('HTTP 400: {"detail":{"message":"required skill locked"}}')),
    ).toEqual({
      status: 400,
      detail: "required skill locked",
    });
  });

  it("formats offline official install errors across 404/405/501, 409, and 422", () => {
    expect(
      formatOfficialSkillInstallError("demo", new Error('HTTP 404: {"detail":"Not Found"}')),
    ).toContain("Core cn.17");
    expect(
      formatOfficialSkillInstallError("demo", new Error("HTTP 405: Method Not Allowed")),
    ).toContain("Core cn.17");
    expect(
      formatOfficialSkillInstallError("demo", new Error('HTTP 409: {"detail":"Already exists"}')),
    ).toContain("Already exists");
    expect(
      formatOfficialSkillInstallError("demo", new Error('HTTP 422: {"detail":"upstream stub"}')),
    ).toContain("upstream stub");
  });

  it("formats skill delete errors across 405/501 older Core, 404 gone, 403 protected, and 409 conflict", () => {
    expect(formatSkillDeleteError("demo", new Error('HTTP 405: {"detail":"Method Not Allowed"}'))).toEqual({
      message: expect.stringContaining("Core cn.17"),
      shouldRefetch: false,
    });
    expect(formatSkillDeleteError("demo", new Error('HTTP 404: {"detail":"Not Found"}'))).toEqual({
      message: expect.stringContaining("Core cn.17"),
      shouldRefetch: false,
    });
    expect(formatSkillDeleteError("demo", new Error('HTTP 404: {"detail":"Skill \'demo\' not found."}'))).toEqual({
      message: expect.stringContaining("已不存在"),
      shouldRefetch: true,
    });
    expect(formatSkillDeleteError("demo", new Error('HTTP 403: {"detail":"External skill"}'))).toEqual({
      message: expect.stringContaining("External skill"),
      shouldRefetch: false,
    });
    expect(formatSkillDeleteError("demo", new Error('HTTP 409: {"detail":"Skill is pinned"}'))).toEqual({
      message: expect.stringContaining("Skill is pinned"),
      shouldRefetch: false,
    });
  });

  it("formats PUT /api/skills/lock errors with graceful older-Core 404/405 degradation", () => {
    expect(isUnsupportedLockEndpointError(new Error('HTTP 404: {"detail":"Not Found"}'))).toBe(true);
    expect(isUnsupportedLockEndpointError(new Error("HTTP 405: Method Not Allowed"))).toBe(true);
    expect(isUnsupportedLockEndpointError(new Error("HTTP 501: Not Implemented"))).toBe(true);
    expect(isUnsupportedLockEndpointError(new Error('HTTP 404: {"detail":"Skill \'demo\' not found."}'))).toBe(false);

    expect(formatSkillLockError("demo", true, new Error('HTTP 404: {"detail":"Not Found"}'))).toEqual({
      message: expect.stringContaining("不支持"),
      unsupported: true,
      shouldRefetch: false,
    });
    expect(formatSkillLockError("demo", false, new Error("HTTP 405: Method Not Allowed"))).toEqual({
      message: expect.stringContaining("不支持"),
      unsupported: true,
      shouldRefetch: false,
    });
    expect(
      formatSkillLockError("demo", true, new Error('HTTP 404: {"detail":"Skill \'demo\' not found."}')),
    ).toEqual({
      message: expect.stringContaining("已不存在"),
      unsupported: false,
      shouldRefetch: true,
    });
    expect(
      formatSkillLockError("demo", true, new Error('HTTP 500: {"detail":"usage.json damaged"}')),
    ).toEqual({
      message: expect.stringContaining("usage.json damaged"),
      unsupported: false,
      shouldRefetch: false,
    });
  });

  it("formats PUT /api/skills/content errors across 400 validation, 404 missing, 405 unsupported, and 500 write failure", () => {
    expect(
      formatSkillContentSaveError(
        "demo",
        new Error('HTTP 400: {"detail":"Frontmatter must include \'description\' field."}'),
      ),
    ).toEqual({
      message: expect.stringContaining("Frontmatter must include 'description' field."),
      shouldRefetch: false,
      unsupported: false,
    });
    expect(
      formatSkillContentSaveError("demo", new Error('HTTP 404: {"detail":"Skill \'demo\' not found."}')),
    ).toEqual({
      message: expect.stringContaining("已不存在"),
      shouldRefetch: true,
      unsupported: false,
    });
    expect(
      formatSkillContentSaveError("demo", new Error("HTTP 405: Method Not Allowed")),
    ).toEqual({
      message: expect.stringContaining("不支持"),
      shouldRefetch: false,
      unsupported: true,
    });
    expect(
      formatSkillContentSaveError("demo", new Error('HTTP 500: {"detail":"disk full"}')),
    ).toEqual({
      message: expect.stringContaining("disk full"),
      shouldRefetch: false,
      unsupported: false,
    });
  });
});
