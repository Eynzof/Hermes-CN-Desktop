import { describe, expect, it } from "vitest";
import { redact, redactSummary, redactUserPaths } from "./debug-redact";

describe("redact", () => {
  it("masks nested webapp and gateway credentials without replacing status flags", () => {
    const data = {
      rendererRuntime: {
        sessionToken: "privateSession",
        wsUrl: "wss://host/ws?ticket=privateWs",
        webappBasicAuth: { username: "privateUser", passwordHash: "privateHash" },
        items: [{ gatewayTicket: "privateTicket", FEISHU_ENCRYPT_KEY: "privateEnv" }],
        sessionTokenPresent: false,
      },
    };
    const out = redact(data);
    expect(JSON.stringify(out)).not.toContain("private");
    expect(out.rendererRuntime.sessionTokenPresent).toBe(false);
    expect(data.rendererRuntime.sessionToken).toBe("privateSession");
  });

  it("never returns raw subtrees at the depth limit or on cycles", () => {
    const deep = { a: [{ b: [{ c: [{ d: { sessionToken: "privateDeep" } }] }] }] };
    const cyclic: Record<string, unknown> = { deep };
    cyclic.self = cyclic;
    expect(JSON.stringify(redact(cyclic))).not.toContain("privateDeep");
  });

  it("masks command arguments and standalone Basic credentials", () => {
    const out = redact({
      commandLine: "gateway --token privateArg --api-key 'private key' --port 9120",
      commandArgs: ["--token", "privateArg", "--api-key", "private key", "--port", "9120"],
      message: "Basic dXNlcjpwYXNz Bearer privateBearer",
    });
    expect(JSON.stringify(out)).not.toMatch(/private|dXNlcjpwYXNz/);
    expect(out.commandArgs.at(-1)).toBe("9120");
  });

  it("masks sensitive top-level keys", () => {
    const out = redact({ api_key: "sk-aaa", baseUrl: "https://x" }) as Record<string, unknown>;
    expect(out.api_key).toBe("***");
    expect(out.baseUrl).toBe("https://x");
  });

  it("masks case-insensitive variants and nested objects", () => {
    const out = redact({
      headers: {
        Authorization: "Bearer secret123",
        "X-Hermes-Session-Token": "tok",
      },
      apiKey: "leak",
      payload: { session_token: "abc" },
    }) as Record<string, any>;
    expect(out.headers.Authorization).toBe("***");
    expect(out.headers["X-Hermes-Session-Token"]).toBe("***");
    expect(out.apiKey).toBe("***");
    expect(out.payload.session_token).toBe("***");
  });

  it("scrubs Bearer tokens and provider-specific token shapes inside string values", () => {
    const out = redact({
      message: "request failed: Bearer abcdefghij returned 401",
      detail: "key=sk-abcdefghijklmnop1234567890 not allowed",
    }) as Record<string, string>;
    expect(out.message).toContain("Bearer ***");
    expect(out.message).not.toContain("abcdefghij");
    expect(out.detail).toContain("***");
    expect(out.detail).not.toContain("sk-abcdefghijklmnop1234567890");
  });

  it("walks arrays and preserves non-sensitive primitives", () => {
    const out = redact([
      { user: "claw", password: "pw" },
      { token: 42, foo: "bar" },
    ]) as any[];
    expect(out[0].user).toBe("claw");
    expect(out[0].password).toBe("***");
    expect(out[1].token).toBe("***");
    expect(out[1].foo).toBe("bar");
  });

  it("does not blow up on cycles or oversized depth", () => {
    const a: any = { name: "root" };
    a.self = a;
    expect(() => redact(a)).not.toThrow();
  });

  it("preserves null / undefined / numbers / booleans", () => {
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
    expect(redact(42)).toBe(42);
    expect(redact(true)).toBe(true);
  });
});

describe("redactSummary", () => {
  it("masks compound assignments, including quoted values with spaces and escaped quotes", () => {
    const text = [
      'OPENAI_API_KEY=privateOpenAI FEISHU_APP_SECRET="private one two"',
      "FEISHU_ENCRYPT_KEY='private three four' API_SERVER_KEY=privateApi",
      'export ANTHROPIC_API_KEY="private \\"five\\" six" FOO_PASSWORD=privatePw',
      '{"HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH":"privateHash","APP_TOKEN_BACKUP":"privateBackup","port":9120}',
    ].join("\n");
    const out = redactSummary(text);
    expect(out).not.toMatch(/private|one|two|three|four|five|six/);
    expect(out).toContain('FEISHU_APP_SECRET="***"');
    expect(out).toContain('"port":9120');
  });

  it("masks proxy credentials, repeated URL parameters, headers and WS subprotocols", () => {
    const text = [
      "https://privateUser:p%40ss@host/p?token=privateA&profile=dev&token=privateB&api_key=privateC",
      "ALL_PROXY=socks5h://privateProxy:privatePass@proxy:1080",
      "Authorization: Basic cHJpdmF0ZQ==\nAuthorization: Bearer short",
      "X-Hermes-Gateway-Ticket: privateHeader",
      "Sec-WebSocket-Protocol: hermes-gateway-v1, hermes-gateway-ticket.privateWs, hermes-plugin-ticket.privatePlugin",
    ].join("\n");
    const out = redactSummary(text);
    expect(out).not.toMatch(/private|p%40ss|cHJpdmF0ZQ|short/);
    expect(out).toContain("host/p?token=***&profile=dev&token=***&api_key=***");
    expect(out).toContain("proxy:1080");
    expect(redactSummary(out)).toBe(out);
  });

  it("keeps ordinary labels, token statistics and non-secret URL parameters", () => {
    const plain = "Basic settings: status=ok keyboard=us monkey=1 tokenizer=fast max_tokens=2048 token_count=42 https://host/p?profile=dev&limit=3";
    expect(redactSummary(plain)).toBe(plain);
  });

  it("handles escaped parameter names, punctuation and truncated quoted values", () => {
    expect(redactSummary("url=?%74oken=private;value,tail&mode=dev&token=<private>"))
      .toBe("url=?%74oken=***&mode=dev&token=***");
    expect(redactSummary('FOO_SECRET="private value\\')).toBe('FOO_SECRET="***"');
  });

  it("masks Bearer in human summaries", () => {
    expect(redactSummary("PUT /api/x → 401 (Bearer abcdefghij)")).toContain("Bearer ***");
  });
  it("leaves plain summaries untouched", () => {
    expect(redactSummary("message.complete · sid=abc")).toBe("message.complete · sid=abc");
  });
  it("masks sensitive key-value fragments in log text", () => {
    expect(redactSummary("gateway failed token=secret-value api_key='sk-abcdefghijklmnop1234567890'"))
      .toBe("gateway failed token=*** api_key='***'");
  });
  it("masks quoted JSON keys and their complete values", () => {
    const summary = 'console marker {"api_key":"e2e-debug-panel-secret","password":"two words","token":1234,"safe":"visible"}';
    const out = redactSummary(summary);

    expect(out).toBe('console marker {"api_key":"***","password":"***","token":***,"safe":"visible"}');
    expect(out).not.toContain("e2e-debug-panel-secret");
    expect(out).not.toContain("two words");
  });
});

describe("cloud diagnostics", () => {
  it.each([
    "sk-ant-0123456789ABCDE-",
    "AIza" + "X".repeat(34) + "-",
    "AKIA1234567890ABCDEF",
    "ASIA1234567890ABCDEF",
    "eyJ0123456789.aBcDeFGhIJ.kLMnoPqrS-",
    "https://open.feishu.cn/open-apis/bot/v2/hook/private-code",
    "https://open.larksuite.com/open-apis/bot/v2/hook/private-code",
    "https://oapi.dingtalk.com/robot/send?access_token=private&timestamp=123&sign=private",
    "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private",
  ])("masks standalone secrets and webhooks in text, object keys and values (%#)", (secret) => {
    expect(redactSummary("error " + secret + " failed")).toBe("error *** failed");
    expect(redact({ [secret]: secret })).toEqual({ "***": "***" });
    const escaped = JSON.stringify({ nested: JSON.stringify({ value: secret }) });
    expect(JSON.parse(JSON.parse(redactSummary(escaped)).nested)).toEqual({ value: "***" });
  });

  it("masks exact homes and user components without matching a partial username", () => {
    const paths = "/Users/alice/x /Users/alice2/y /home/bob/file C:\\Users\\carol\\log";
    const safe = "<HOME>/x /Users/<USER>/y /home/<USER>/file C:\\Users\\<USER>\\log";
    expect(redactUserPaths(paths, "/Users/alice")).toBe(safe);
    expect(redactUserPaths(safe, "/Users/alice")).toBe(safe);
    expect(redactSummary(paths)).not.toMatch(/alice|bob|carol/);
    expect(redactSummary("C:\\Users\\Jane Doe\\log https://example.org/home/docs"))
      .toBe("C:\\Users\\<USER>\\log https://example.org/home/docs");
    expect(redactSummary("C:\\\\Users\\\\carol\\\\log")).not.toContain("carol");
  });
});

it.each(["hermes-task-scheduler-worker", "disk-space-monitor-warning", "ask-clarify-tool-response",
  "mask-diagnostic-authorization"])("does not mistake %s for a bare API key", (word) => {
  expect(redactSummary(word)).toBe(word);
});

it.each([
  ["Error reading /Users/alice while loading config.yaml", "Error reading /Users/<USER> while loading config.yaml"],
  ["Cannot copy /Users/alice to sub/dir", "Cannot copy /Users/<USER> to sub/dir"],
  ["Opening /home/bob failed with error", "Opening /home/<USER> failed with error"],
  ["Cannot copy C:\\Users\\alice to sub\\dir", "Cannot copy C:\\Users\\<USER> to sub\\dir"],
])("keeps prose after a home directory in %s", (text, expected) => {
  expect(redactSummary(text)).toBe(expected);
});
