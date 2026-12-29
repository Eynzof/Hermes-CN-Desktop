// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelDiagnosticsPanel } from "./model-diagnostics-panel";

const props = {
  providerId: "custom:relay", apiMode: "chat_completions" as const,
  baseUrl: "https://relay.test/v1", apiKey: "sk-not-for-copy", model: "demo",
};
const list = { data: [{ id: "demo" }] };
const chat = { choices: [{ message: { content: "private text" } }] };
const send = vi.fn();
const writeText = vi.fn();
const response = (body: unknown, status = 200) => ({
  ok: status === 200, status, body: JSON.stringify(body), headers: {},
});
const start = () => fireEvent.click(screen.getByRole("button", { name: "开始诊断" }));

beforeEach(() => {
  send.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  window.hermesDesktop = { windowType: "tauri", request: vi.fn(), externalRequest: send };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("ModelDiagnosticsPanel", () => {
  it("shows cost up front, reports a partial failure and copies the request ID alone", async () => {
    send.mockResolvedValueOnce(response(list)).mockResolvedValueOnce(response(chat)).mockResolvedValueOnce(
      response({ error: { request_id: "req_81bb76", message: "unsupported tools " + props.apiKey } }, 400));
    render(<ModelDiagnosticsPanel {...props} />);
    expect(screen.getByText(/2–3 次.*微量费用/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    start();
    expect(await screen.findByText("req_81bb76")).toBeTruthy();
    expect(screen.getAllByText("通过")).toHaveLength(2);
    expect(screen.getByText(/工具.*格式/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/sk-not-for-copy|private text|unsupported tools/);
    fireEvent.click(screen.getByRole("button", { name: "复制请求编号" }));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(writeText.mock.calls).toEqual([["req_81bb76"]]);
  });

  it("does not offer a clipboard action for a reflected secret, and marks paid stages as not run", async () => {
    send.mockResolvedValueOnce(response({ request_id: "req-" + props.apiKey }, 401));
    render(<ModelDiagnosticsPanel {...props} />);
    start();
    expect(await screen.findByText(/401/)).toBeTruthy();
    expect(screen.getAllByText("未执行")).toHaveLength(2);
    expect(document.body.textContent).not.toContain(props.apiKey);
    expect(screen.queryByRole("button", { name: "复制请求编号" })).toBeNull();
  });

  it("never renders or copies a request number containing a fragment of a key", async () => {
    send.mockResolvedValueOnce(response({ request_id: "req_example-key-9384" }, 401));
    render(<ModelDiagnosticsPanel {...props} apiKey="sk-example-key-9384" />);
    start();
    expect(await screen.findByText(/401/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("example-key-9384");
    expect(screen.queryByRole("button", { name: "复制请求编号" })).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("explains the probe's small output budget for reasoning-only replies", async () => {
    send.mockResolvedValueOnce(response(list)).mockResolvedValueOnce(response({
      choices: [{ message: { reasoning_content: "internal reasoning" } }],
    }));
    render(<ModelDiagnosticsPanel {...props} />);
    start();
    expect((await screen.findByRole("alert")).textContent).toMatch(/诊断请求.*输出.*思考.*正文/);
    expect(document.body.textContent).not.toContain("internal reasoning");
  });

  it.each([
    { providerId: "custom:other" }, { baseUrl: "https://other.test" },
    { model: "other" }, { apiMode: "anthropic_messages" as const }, { apiKey: "another" },
  ])("clears old rows and ignores late responses after a form change (%#)", async change => {
    let resolve!: (r: ReturnType<typeof response>) => void;
    send.mockResolvedValueOnce(response({ ...list, request_id: "req_123" }))
      .mockReturnValueOnce(new Promise(r => { resolve = r; }))
      .mockResolvedValueOnce(response({ request_id: "req_456" }, 403));
    const { rerender } = render(<ModelDiagnosticsPanel {...props} />);
    start();
    expect(await screen.findByText("req_123")).toBeTruthy();
    rerender(<ModelDiagnosticsPanel {...props} {...change} />);
    expect(screen.queryByText("req_123")).toBeNull();
    rerender(<ModelDiagnosticsPanel {...props} />);
    start();
    expect(await screen.findByText("req_456")).toBeTruthy();
    await act(async () => { resolve(response(chat)); });
    expect(send).toHaveBeenCalledTimes(3);
    expect(screen.getByText("req_456")).toBeTruthy();
    expect(screen.queryByText("req_123")).toBeNull();
  });

  it("drops a pending credential lookup before it can send a request to a stale endpoint", async () => {
    let resolve!: (key: string) => void;
    const resolveApiKey = () => new Promise<string>(r => { resolve = r; });
    const { rerender } = render(<ModelDiagnosticsPanel {...props} apiKey="" resolveApiKey={resolveApiKey} />);
    start();
    rerender(<ModelDiagnosticsPanel {...props} apiKey="" resolveApiKey={resolveApiKey} baseUrl="https://another.test" />);
    await act(async () => { resolve("stale-secret"); });
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByText(/stale-secret/)).toBeNull();
  });

  it.each([1, 2])("retains %i completed steps on stop and clears them on restart", async completed => {
    send.mockResolvedValueOnce(response({ ...list, request_id: "req_78cc" }));
    if (completed === 2) send.mockResolvedValueOnce(response(chat));
    send.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(response({}, 403));
    render(<ModelDiagnosticsPanel {...props} />);
    start();
    expect(await screen.findByText("req_78cc")).toBeTruthy();
    expect(screen.getAllByText("通过")).toHaveLength(completed);
    fireEvent.click(screen.getByRole("button", { name: "停止诊断" }));
    expect(screen.getByRole("button", { name: "开始诊断" })).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(completed + 1);
    expect(screen.getAllByText("通过")).toHaveLength(completed);
    expect(screen.getAllByText("未执行")).toHaveLength(3 - completed);
    expect(screen.getByText("req_78cc")).toBeTruthy();
    start();
    expect(screen.queryByText("req_78cc")).toBeNull();
    expect(await screen.findByText(/403/)).toBeTruthy();
  });
});
