import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { devRuntimeRoot, runtimeRootEnv } from "./dev-runtime-root.mjs";

test("the dev launcher and installer use only the selected runtime override", () => {
  const env = { HERMES_DESKTOP_RUNTIME_ROOT: "first" };
  assert.equal(runtimeRootEnv(env), "HERMES_DESKTOP_RUNTIME_ROOT");
  assert.equal(devRuntimeRoot(env), resolve("first"));

  env.HERMES_DESKTOP_RUNTIME_ROOT_ENV = "TEST_DESKTOP_RUNTIME_ROOT";
  assert.equal(runtimeRootEnv(env), "TEST_DESKTOP_RUNTIME_ROOT");
  assert.equal(devRuntimeRoot(env), devRuntimeRoot({}));
  env.TEST_DESKTOP_RUNTIME_ROOT = "second";
  assert.equal(devRuntimeRoot(env), resolve("second"));
});
