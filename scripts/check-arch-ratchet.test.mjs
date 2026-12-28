import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkArchBoundaries, computeBaseline, runArchCheck } from "./check-arch-ratchet.mjs";

test("rejects direct useAtomValue(chatRuntimeBySessionAtom) subscriptions", () => {
  const violations = checkArchBoundaries(
    "web/src/components/example.tsx",
    'import { useAtomValue } from "jotai";\nconst map = useAtomValue(chatRuntimeBySessionAtom);\n',
  );
  assert.equal(violations.length, 1);
  assert.match(violations[0], /chatRuntimeBySessionAtom/);
});

test("rejects raw fetch() outside transport.ts allowlist but allows transport.ts and comments", () => {
  const bad = checkArchBoundaries(
    "web/src/hooks/use-demo.ts",
    'export async function load() { return fetch("/api/demo"); }\n',
  );
  assert.equal(bad.length, 1);
  assert.match(bad[0], /transport\.ts/);

  const okTransport = checkArchBoundaries(
    "web/src/lib/transport.ts",
    'export async function req() { return fetch("/api/demo"); }\n',
  );
  assert.equal(okTransport.length, 0);

  const okComment = checkArchBoundaries(
    "web/src/hooks/use-demo.ts",
    '// never call fetch("/api/demo") directly\nexport const x = obj.fetch();\n',
  );
  assert.equal(okComment.length, 0);
});

test("rejects direct getGatewayClient imports in all routes (including detail.tsx)", () => {
  const bad = checkArchBoundaries(
    "web/src/routes/detail.tsx",
    'import { getGatewayClient } from "@/lib/gateway-client";\ngetGatewayClient().connect();\n',
  );
  assert.equal(bad.length, 1);
  assert.match(violationsText(bad), /getGatewayClient/);

  const okReconnect = checkArchBoundaries(
    "web/src/routes/backup.tsx",
    'import { forceExistingGatewayReconnect } from "@/lib/gateway-client";\nforceExistingGatewayReconnect("backup");\n',
  );
  assert.equal(okReconnect.length, 0);
});

test("rejects reverse dependency from packages/shared-ui into web/src", () => {
  const bad = checkArchBoundaries(
    "packages/shared-ui/src/components/demo.tsx",
    'import { foo } from "@/lib/foo";\nexport const x = foo;\n',
  );
  assert.equal(bad.length, 1);
  assert.match(bad[0], /reverse dependency/);
});

function violationsText(list) {
  return list.join("\n");
}

test("retired files, symbols, imports and IPC names stay banned in Rust and TS", () => {
  const names = [
    "ws_proxy", "gateway_ws_open", "gateway-relay-socket", "gateway-socket-path",
    "HERMES_WS_PATH_LEARNED", "gateway-canonical", "gateway-handshake",
    "gateway-reconnect", "hasPromptReceipt",
    "do_switch_profile", "LegacyOwnedChild", "port_lock", "gateway_stop",
    ["HERMES_DESKTOP_LEGACY", "DASHBOARD"].join("_"), ["gateway", "watchdog"].join("_"),
  ];
  for (const name of names) {
    for (const ext of ["rs", "ts", "tsx"]) {
      assert.equal(checkArchBoundaries(`src/${name}.${ext}`, "").length, 1, name);
      assert.equal(checkArchBoundaries(`src/client.${ext}`, `"${name}"`).length, 1, name);
    }
  }
  assert.equal(checkArchBoundaries("web/src/a.ts", 'import "./gateway-canonical-rpc";').length, 1);
  assert.deepEqual(checkArchBoundaries("src/lib.rs", "pub mod gateway_link;"), []);
});

test("Rust caps include small lifecycle files and the scanner visits shared TS packages", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-arch-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function put(file, source) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), source);
  }
  const file = "src/process/lifecycle.rs";
  put(file, "fn probe() {}\n");
  const baseline = computeBaseline(cwd);
  assert.deepEqual(runArchCheck(cwd, baseline).violations, []);
  put(file, "fn probe() {}\nfn extra() {}\n");
  put("src/commands/ws_proxy.rs", "");
  put("packages/gateway-client/src/session.ts", 'invoke("gateway_ws_open")');
  const errors = runArchCheck(cwd, baseline).violations;
  assert.equal(errors.length, 3);
  assert.match(violationsText(errors), /lifecycle\.rs: .*ratchet cap/);
  assert.match(violationsText(errors), /forbidden .*ws_proxy/);
  assert.match(violationsText(errors), /forbidden .*gateway_ws_open/);
});
