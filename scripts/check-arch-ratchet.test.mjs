import assert from "node:assert/strict";
import test from "node:test";
import { checkArchBoundaries } from "./check-arch-ratchet.mjs";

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
