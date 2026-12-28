import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = "d0a20b7e5eb8d88d7e63d99941e9a7676524d15b";
const digests = {
  "json-rpc-channel.ts": "637f2254c393deb94d97028ef7ed488ca10d947cfd1792eca43aa485cce80a33",
  "gateway-contract.generated.ts": "fe355d8384d80a32c3004a32eac8f48459302b24ec13b74c76b8fadb47eea0ed",
  "gateway-events.ts": "0c44bbb5b2c76a5b355654438d0cb7a77bfe85b592b7fb89d17b3f25d271ed00",
  "gateway-liveness-policy.ts": "0cbc621709332e94447c223cc37442bab04ebc6a41ec5431aca958e776464f37",
  "user-device.ts": "22543ed3364087e2f749d525a1d8e99d827d21ca598b7d989bd2917089be419d"
};
for (const [name, digest] of Object.entries(digests)) {
  it(`matches Core ${source} / ${name}`, () => {
    const [license, origin, ...body] = readFileSync(new URL(`./src/core/${name}`, import.meta.url), "utf8").split("\n");
    expect(license).toContain("SPDX-License-Identifier: MIT");
    expect(origin).toBe(`// Hermes-CN-Core ${source} apps/shared/src/${name}`);
    expect(createHash("sha256").update(body.join("\n")).digest("hex")).toBe(digest);
  });
}
