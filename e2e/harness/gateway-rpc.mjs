// 直接问内核：开一条到 dashboard /api/ws 的 WebSocket，发一个 JSON-RPC，拿到结果就关掉。
// spec 用它核对页面之外的内核状态（groups.list / groups.state / groups.log / profiles.list 等），
// 走的是和桌面端同一个网关协议。Node 21+ 才有全局 WebSocket（CI 用 Node 22）。
import { DASHBOARD_PORT, DASHBOARD_TOKEN } from "./config.mjs";

const WS_URL = `ws://127.0.0.1:${DASHBOARD_PORT}/api/ws?token=${DASHBOARD_TOKEN}`;

export function gatewayRpc(method, params = {}, { timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const id = `e2e-${method}-${Date.now()}`;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`${method} 超时（${timeoutMs} ms）`)),
      timeoutMs,
    );
    ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    ws.onerror = () => finish(reject, new Error(`${method}：WebSocket 出错`));
    ws.onclose = () => finish(reject, new Error(`${method}：WebSocket 提前关闭`));
    ws.onmessage = (message) => {
      const frame = JSON.parse(String(message.data));
      if (frame.id !== id) return;
      if (frame.error) {
        finish(reject, new Error(`${method}：${frame.error.message ?? JSON.stringify(frame.error)}`));
      } else {
        finish(resolve, frame.result);
      }
    };
  });
}
