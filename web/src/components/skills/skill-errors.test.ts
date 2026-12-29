import { describe, expect, it } from "vitest";
import {
  formatOfficialSkillInstallError,
  formatSkillDeleteError,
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
});
