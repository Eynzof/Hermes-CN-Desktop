// Minimal production-build server for the perf benchmark.
//
// Serves web/dist (the real `vite build` output) and forwards /api + the
// /api/ws upgrade to the Core dashboard, the same seam the Vite dev proxy uses.
// A dev server would measure Vite's on-demand transforms instead of the app,
// so the benchmark never runs against `vite dev`.
//
// `latencyMs` delays every proxied REST response (not the WebSocket), which
// is how the "one visible change per press" scenario simulates a slow backend.
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

export function startServer({ port, distDir, backendOrigin, token, latencyMs = 0 }) {
  const backend = new URL(backendOrigin);
  const root = resolve(distDir);
  const state = { latencyMs };

  const sendFile = (res, file) => {
    const type = MIME[extname(file)] ?? "application/octet-stream";
    const immutable = file.includes(`${join("assets", "")}`);
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": statSync(file).size,
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    createReadStream(file).pipe(res);
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/__hermes_token") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ token }));
      return;
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/api" || url.pathname.startsWith("/__hermes_session_log/")) {
      const forward = () => {
        const upstream = httpRequest(
          {
            host: backend.hostname,
            port: backend.port,
            method: req.method,
            path: req.url,
            headers: { ...req.headers, host: backend.host },
          },
          (up) => {
            res.writeHead(up.statusCode ?? 502, up.headers);
            up.pipe(res);
          },
        );
        upstream.on("error", (err) => {
          if (!res.headersSent) res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: err.message }));
        });
        req.pipe(upstream);
      };
      if (state.latencyMs > 0) setTimeout(forward, state.latencyMs);
      else forward();
      return;
    }
    // Static: assets resolve relative to the page (base "./"), so a deep URL
    // such as /tasks/x/assets/a.js must map back to dist/assets/a.js.
    let rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    const assetIdx = rel.indexOf("/assets/");
    if (assetIdx > 0) rel = rel.slice(assetIdx);
    let file = join(root, rel);
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(rel)) {
        res.writeHead(404).end();
        return;
      }
      file = join(root, "index.html");
    }
    sendFile(res, file);
  });

  // WebSocket: splice the raw upgrade through to the dashboard.
  server.on("upgrade", (req, socket, head) => {
    const upstream = connect(Number(backend.port), backend.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = name.toLowerCase() === "host" ? backend.host : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const close = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
  });

  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolveStart({
        url: `http://127.0.0.1:${port}`,
        setLatency(ms) {
          state.latencyMs = ms;
        },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
