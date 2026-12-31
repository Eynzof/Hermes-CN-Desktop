import { describe, expect, it } from "vitest";
import {
  HttpError,
  httpErrorDetailOf,
  httpStatusOf,
  isHttpStatus,
  isRouteUnsupportedError,
  parseHttpErrorBody,
} from "./http-error";

describe("parseHttpErrorBody", () => {
  it("parses FastAPI string detail envelopes", () => {
    expect(parseHttpErrorBody('{"detail":"Server already exists"}')).toEqual({
      detail: "Server already exists",
      errorCode: undefined,
    });
  });

  it("parses FastAPI object detail envelopes with code", () => {
    expect(
      parseHttpErrorBody('{"detail":{"message":"Conflict detected","code":"revision_conflict"}}'),
    ).toEqual({
      detail: "Conflict detected",
      errorCode: "revision_conflict",
    });
  });

  it("parses FastAPI 422 validation error lists", () => {
    expect(
      parseHttpErrorBody(
        '{"detail":[{"loc":["body","base_url"],"msg":"must include scheme and host"}]}',
      ),
    ).toEqual({
      detail: "base_url: must include scheme and host",
      errorCode: "validation_error",
    });
  });

  it("ignores raw HTML error pages", () => {
    expect(parseHttpErrorBody("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>")).toEqual(
      {},
    );
  });
});

describe("HttpError & status helpers", () => {
  it("preserves byte-compatible HTTP NNN: body message for legacy regex callers", () => {
    const err = new HttpError({
      status: 404,
      method: "GET",
      path: "/api/plugins",
      rawBody: '{"detail":"Not Found"}',
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('HTTP 404: {"detail":"Not Found"}');
    expect(err.status).toBe(404);
    expect(err.detail).toBe("Not Found");
    expect(httpStatusOf(err)).toBe(404);
    expect(isHttpStatus(err, 404, 405)).toBe(true);
    expect(isRouteUnsupportedError(err)).toBe(true);
  });

  it("extracts status and body detail from legacy plain Error mocks too", () => {
    const legacy = new Error('HTTP 501: {"detail":"not implemented"}');
    expect(httpStatusOf(legacy)).toBe(501);
    expect(httpErrorDetailOf(legacy)).toBe("not implemented");
    expect(isRouteUnsupportedError(legacy)).toBe(true);
    expect(httpStatusOf(new Error("max 512 tokens"))).toBeNull();
    expect(httpErrorDetailOf(new Error("max 512 tokens"))).toBeUndefined();
  });
});
