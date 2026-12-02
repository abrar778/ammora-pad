#!/usr/bin/env node
/**
 * Ammora Pad — standalone server (local dev).
 * Serves the static launchpad UI from public/ and the JSON API, both backed
 * by the shared read-only SDK logic in lib/ammora.js. On Vercel the same
 * handlers run as serverless functions (api/*.js) and public/ is served
 * statically — this file is not used there.
 */
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHAIN_ID,
  deployment,
  handleConfig,
  handleConfigs,
  handleDeployment,
  handlePreviewConfig,
  handleQuote,
  handleTamm,
  healthJson,
  stringify,
} from "./lib/ammora.js";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const PUBLIC_DIR = join(__dirname, "public");
const PORT = Number(process.env.PORT || "3000");

const json = (res, status, obj) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(stringify(obj));
};
const bad = (res, status, message) => json(res, status, { error: message });

// --- static files -----------------------------------------------------------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
function serveStatic(req, res) {
  const path = req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0];
  const file = join(PUBLIC_DIR, path);
  if (!file.startsWith(PUBLIC_DIR)) return bad(res, 403, "forbidden");
  try {
    const st = statSync(file);
    if (!st.isFile()) return bad(res, 404, "not found");
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    createReadStream(file).pipe(res);
  } catch {
    bad(res, 404, "not found");
  }
}

// --- router -----------------------------------------------------------------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 1_000_000) reject(new Error("body too large")); });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error("invalid JSON")); } });
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, healthJson());
    if (req.method === "GET" && url.pathname === "/api/deployment") return json(res, 200, await handleDeployment());
    if (req.method === "GET" && url.pathname === "/api/configs") return json(res, 200, await handleConfigs());
    if (req.method === "GET" && url.pathname.startsWith("/api/config/")) return json(res, 200, await handleConfig(url.pathname.split("/")[3]));
    if (req.method === "GET" && url.pathname === "/api/tamm") return json(res, 200, await handleTamm());
    if (req.method === "POST" && url.pathname === "/api/preview-config") return json(res, 200, await handlePreviewConfig(await readBody(req)));
    if (req.method === "POST" && url.pathname === "/api/quote") return json(res, 200, await handleQuote(await readBody(req)));
    if (req.method === "GET") return serveStatic(req, res);
    return bad(res, 404, "not found");
  } catch (e) {
    console.error(req.method, req.url, "->", e.message);
    return bad(res, 500, e.message || "internal error");
  }
});

server.listen(PORT, () => console.log(`Ammora Pad listening on :${PORT} (chain ${CHAIN_ID}, slot ${deployment.slot})`));
