#!/usr/bin/env node
/**
 * Ammora Pad — minimal launchpad on GIWA Sepolia, built with the Ammora SDK.
 *
 * Read-only by design. This server never holds a private key, never signs,
 * and never sends a transaction. It serves the static launchpad UI and exposes
 * JSON endpoints that run @ammora-protocol/sdk@0.3.9 read calls against the
 * public GIWA Sepolia RPC:
 *
 *   GET  /health                 liveness
 *   GET  /api/deployment         SDK deployment verification (cached 5 min)
 *   GET  /api/configs            V4 Config templates (cached 5 min)
 *   GET  /api/config/:id         one Config in full (cached 5 min)
 *   POST /api/preview-config     derive + validate a launch Config from a
 *                                template + team recipients; returns the
 *                                economics, the create calldata and the
 *                                review hash. NOTHING is sent on-chain.
 *   POST /api/quote              quote a trade on a live V4 ALC curve
 *   GET  /api/tamm               live $tAMM market on the graduated pool
 *
 * Config 6 (hash 0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667)
 * is quarantined per the Ammora graduation-readiness notice and is excluded
 * from the template list. Do not use it for new launches.
 *
 * Env (all optional, GIWA Sepolia defaults):
 *   AMMORA_RPC_URL, AMMORA_CHAIN_ID=91342, AMMORA_GIWA_GENERATION=auto-route, PORT=3000
 */
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, defineChain, encodeAbiParameters, getAddress, http, keccak256, zeroAddress } from "viem";
import {
  AMMORA_FEE_POLICY_VERSION,
  AmmoraV4LaunchCurveClient,
  ammoraLaunchFactoryV4Abi,
  assertAmmoraV4Config,
  buildCreateAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedDepositQuote,
  getAmmoraV4ConfigAtBlock,
  getAmmoraV4NextConfigId,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  giwaSepoliaLegacyNativeCompatibility,
  giwaSepoliaPermissionless,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
  verifyAmmoraDeploymentRuntime,
} from "@ammora-protocol/sdk";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const PUBLIC_DIR = join(__dirname, "public");
const PORT = Number(process.env.PORT || "3000");
const CHAIN_ID = Number(process.env.AMMORA_CHAIN_ID || "91342");
const RPC_URL = process.env.AMMORA_RPC_URL?.trim() || "https://sepolia-rpc.giwa.io";
const QUARANTINED_CONFIG_ID = 6n; // graduation-readiness notice: never a template

const deployment = giwaSepoliaAutoRouteDeployment;
const chain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [RPC_URL] } },
});
const client = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 1 }) });
const launch = deployment.contracts.launch;

// --- tiny helpers -----------------------------------------------------------
const json = (res, status, obj) => {
  const body = JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(body);
};
const bad = (res, status, message) => json(res, status, { error: message });
const isAddress = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && v.toLowerCase() !== zeroAddress;
const parseRaw = (v, name) => {
  if (typeof v !== "string" || !/^\d+$/.test(v)) throw new Error(`${name} must be a non-negative integer string`);
  const n = BigInt(v);
  if (n <= 0n) throw new Error(`${name} must be positive`);
  return n;
};

// In-memory cache for slow RPC reads (deployment/configs change rarely).
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Reviewed runtime pins (same file the official examples verify against).
// The SDK's built-in deployment pins omit one legacy-compat contract, so the
// pins file must be passed explicitly to verifyAmmoraDeploymentRuntime.
function loadRuntimePins() {
  const snapshot = JSON.parse(readFileSync(join(__dirname, "runtime-pins.giwa.json"), "utf8"));
  const object = (v) => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("bad runtime-pin object"); return v; };
  const root = object(snapshot);
  const profile = object(object(root.deployments)["auto-route"]);
  if (root.schemaVersion !== 1 || root.chainId !== String(deployment.chain.id)
    || profile.slot !== deployment.slot || profile.sourceCommit !== deployment.sourceCommit) {
    throw new Error("runtime-pin snapshot does not match the selected chain and SDK deployment");
  }
  const pins = {};
  for (const [address, hash] of Object.entries(object(profile.runtimeCodeHashes))) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("malformed runtime pin");
    pins[address.toLowerCase()] = hash;
  }
  for (const address of Object.values(deployment.contracts).flatMap(function walk(v) { return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? [v.toLowerCase()] : v && typeof v === "object" ? Object.values(v).flatMap(walk) : []; })) {
    if (!pins[address]) throw new Error(`missing reviewed runtime pin for ${address}`);
  }
  if (deployment === giwaSepoliaPermissionless) {
    const compat = giwaSepoliaLegacyNativeCompatibility;
    for (const [address, expected] of [[compat.executionRegistry, compat.executionRegistryRuntimeCodeHash], [compat.nativeRouter, compat.nativeRouterRuntimeCodeHash]]) {
      pins[address.toLowerCase()] = expected;
    }
  }
  return pins;
}
const RUNTIME_PINS = loadRuntimePins();

async function finalizedHead() {
  return resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
}
async function verifyCore(blockNumber) {
  await verifyAmmoraV4CoreAtBlock(client, {
    configRegistry: launch.configRegistry,
    launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter,
    feePolicy: launch.feePolicy,
  }, blockNumber);
}

// --- API handlers -----------------------------------------------------------
async function handleDeployment() {
  return cached("deployment", 5 * 60 * 1000, async () => {
    const blockNumber = await finalizedHead();
    const verified = await verifyAmmoraDeploymentRuntime(client, deployment, blockNumber, RUNTIME_PINS);
    return {
      chainId: CHAIN_ID,
      chainName: deployment.chain.name,
      slot: deployment.slot,
      protocolVersion: deployment.contracts.launch.protocolVersion,
      sourceCommit: deployment.sourceCommit,
      blockNumber: blockNumber.toString(),
      runtimeContractsVerified: verified.runtimeContractsVerified,
      registry: launch.configRegistry,
      factory: launch.factory,
      rpcUrl: RPC_URL,
    };
  });
}

async function handleConfigs() {
  return cached("configs", 5 * 60 * 1000, async () => {
    const blockNumber = await finalizedHead();
    await verifyCore(blockNumber);
    const nextId = await getAmmoraV4NextConfigId(client, launch.configRegistry, blockNumber);
    const list = [];
    for (let id = 1n; id < nextId; id++) {
      if (id === QUARANTINED_CONFIG_ID) continue; // graduation-readiness notice
      const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, id, blockNumber);
      list.push({
        configId: entry.configId.toString(),
        enabled: entry.enabled,
        configHash: entry.configHash,
        owner: entry.identity.owner,
        feeClaimer: entry.identity.feeClaimer,
        quoteToken: entry.config.quoteToken,
        tokenDecimals: entry.config.tokenDecimals,
        migrationMode: entry.config.migrationMode,
        migrationQuoteThreshold: entry.config.migrationQuoteThreshold.toString(),
        totalSupply: entry.config.totalSupply.toString(),
        segments: entry.segments.length,
      });
    }
    return { chainId: CHAIN_ID, registry: launch.configRegistry, blockNumber: blockNumber.toString(), configs: list };
  });
}

async function handleConfig(idRaw) {
  const id = parseRaw(idRaw, "configId");
  if (id === QUARANTINED_CONFIG_ID) throw new Error("Config 6 is quarantined by the graduation-readiness notice");
  return cached(`config:${id}`, 5 * 60 * 1000, async () => {
    const blockNumber = await finalizedHead();
    await verifyCore(blockNumber);
    const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, id, blockNumber);
    return { configId: entry.configId.toString(), enabled: entry.enabled, configHash: entry.configHash, blockNumber: blockNumber.toString(), config: entry.config, segments: entry.segments };
  });
}

/**
 * Derive a launch Config from a template + team recipients.
 * The official examples call deriveConfigFromTemplate() before the policy
 * recipients are applied; every GIWA template ships leftoverReceiver = 0x0,
 * so the SDK assertion rejects the derived Config. We apply the team's
 * recipients FIRST (same SDK functions, correct order) and only then assert.
 */
async function handlePreviewConfig(body) {
  const templateId = parseRaw(String(body.templateId ?? ""), "templateId");
  if (templateId === QUARANTINED_CONFIG_ID) throw new Error("Config 6 is quarantined by the graduation-readiness notice");
  const saleSupply = parseRaw(String(body.saleSupplyRaw ?? ""), "saleSupplyRaw");
  const quoteThreshold = parseRaw(String(body.quoteThresholdRaw ?? ""), "quoteThresholdRaw");
  for (const f of ["configOwner", "partnerRecipient", "liquidityPartner", "leftoverReceiver"]) {
    if (!isAddress(body[f])) throw new Error(`${f} must be a nonzero address`);
  }
  const blockNumber = await finalizedHead();
  await verifyCore(blockNumber);
  const template = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, templateId, blockNumber);
  if (!template.enabled) throw new Error(`Template Config ${templateId} is disabled`);
  if (body.templateHash && String(body.templateHash).toLowerCase() !== template.configHash.toLowerCase()) {
    throw new Error("templateHash does not match the on-chain template");
  }
  const curve = buildSingleSegmentCurve(template.config.startSqrtPrice, saleSupply, quoteThreshold);
  const segment = curve[0];
  const range = { sqrtPriceX64: segment.upperSqrtPrice, sqrtMinPriceX64: segment.lowerSqrtPrice, sqrtMaxPriceX64: segment.upperSqrtPrice * 2n };
  const quoteFee = quoteThreshold * BigInt(template.config.migrationQuoteFeeBps) / 10_000n;
  const quoteAfterFee = quoteThreshold - quoteFee;
  const destination = concentratedDepositQuote(range, { quoteAmount: quoteAfterFee });
  const vesting = template.config.lockedBaseVesting;
  const lockedBase = vesting.cliffUnlockAmount + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
  const config = {
    ...template.config,
    totalSupply: saleSupply + destination.baseAmount + lockedBase,
    migrationQuoteThreshold: quoteThreshold,
    migrationBaseThreshold: destination.baseAmount,
    postMigrationSqrtMinPrice: range.sqrtMinPriceX64,
    postMigrationSqrtMaxPrice: range.sqrtMaxPriceX64,
    postMigrationLiquidity: destination.liquidity,
    partnerRecipient: getAddress(body.partnerRecipient),
    leftoverReceiver: getAddress(body.leftoverReceiver),
    liquidityDistribution: { ...template.config.liquidityDistribution, partner: getAddress(body.liquidityPartner) },
  };
  assertAmmoraV4Config(config, curve);
  const built = buildCreateAmmoraV4Config(config, curve, getAddress(body.configOwner));
  const transaction = { to: launch.configRegistry, data: built.data, value: "0" };
  const reviewHash = keccak256(encodeAbiParameters(
    [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }],
    [BigInt(CHAIN_ID), transaction.to, 0n, transaction.data],
  ));
  return {
    mode: "UNSIGNED_PREVIEW",
    chainId: CHAIN_ID,
    registry: launch.configRegistry,
    blockNumber: blockNumber.toString(),
    templateId: templateId.toString(),
    templateHash: template.configHash,
    config, curve,
    economics: {
      saleAllocationRaw: saleSupply.toString(),
      grossMigrationBaseRaw: destination.baseAmount.toString(),
      grossMigrationQuoteRaw: destination.quoteAmount.toString(),
      migrationQuoteFeeRaw: quoteFee.toString(),
      quoteSurplusToProtocolRaw: (quoteAfterFee - destination.quoteAmount).toString(),
      lockedBaseRaw: lockedBase.toString(),
      totalSupplyRaw: config.totalSupply.toString(),
    },
    transaction, reviewHash,
    note: "Preview only. No token or Config was created. Review the calldata and reviewHash in your wallet before any on-chain step; this server never sends transactions.",
  };
}

async function handleQuote(body) {
  const curveAddr = body.curve;
  if (!isAddress(curveAddr)) throw new Error("curve must be a nonzero address");
  const direction = body.direction;
  if (direction !== undefined && direction !== "buy" && direction !== "sell") throw new Error('direction must be "buy" or "sell"');
  const request = direction ? { amountIn: parseRaw(String(body.amountInRaw ?? ""), "amountInRaw"), baseForQuote: direction === "sell" } : undefined;
  const blockNumber = await finalizedHead();
  const core = { configRegistry: launch.configRegistry, launchFactory: launch.factory, graduationAdapter: launch.graduationAdapter, feePolicy: launch.feePolicy };
  await verifyCore(blockNumber);
  const code = await client.getCode({ address: getAddress(curveAddr), blockNumber });
  if (!code || code === "0x") throw new Error(`No curve at snapshot block ${blockNumber}`);
  const sdk = new AmmoraV4LaunchCurveClient(client, getAddress(curveAddr), core);
  const state = await sdk.getStateAtBlock(blockNumber);
  if (state.asOfBlock !== blockNumber) throw new Error("curve state is from a different block");
  let quote = null, fill = null;
  if (request && state.status === 1) {
    quote = await sdk.quoteExactInputAtBlock(request.amountIn, request.baseForQuote, blockNumber);
    if (quote.asOfBlock !== blockNumber) throw new Error("curve quote is from a different block");
  }
  const factoryToken = await client.readContract({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: "tokenForCurve", args: [getAddress(curveAddr)], blockNumber });
  if (factoryToken === zeroAddress || factoryToken.toLowerCase() !== state.baseToken.toLowerCase()
    || state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
    || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) {
    throw new Error("curve is not bound to the reviewed V4 factory and fee policy");
  }
  return { curve: getAddress(curveAddr), blockNumber: blockNumber.toString(), direction: direction ?? null, state, quote, fill,
    note: state.status === 1 ? "Read-only snapshot. Re-quote and simulate before signing; partial sells remain strict." : "Curve is not active; no curve trade quoted. After graduation use the canonical pool." };
}

// Live $tAMM market on the graduated compounding pool (ARLCompoundingPoolV4).
const POOL = "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8";
const TAMM = "0x10b3cc2fc981277ada576891cf649d0aba768b06";
const WETH = "0x4200000000000000000000000000000000000006";
const poolAbi = [
  { name: "baseToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "quoteToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "quoteExactIn", type: "function", stateMutability: "view", inputs: [{ name: "tokenIn", type: "address" }, { name: "amountIn", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { name: "reserveQuote", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "sqrtPrice", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint160" }] },
];
const erc20Abi = [
  { name: "name", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "symbol", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "decimals", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { name: "totalSupply", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
];
async function handleTamm() {
  return cached("tamm", 60 * 1000, async () => {
    const [baseToken, quoteToken, quoteOut, reserveQuote, sqrtPrice, name, symbol, decimals, totalSupply] = await Promise.all([
      client.readContract({ address: POOL, abi: poolAbi, functionName: "baseToken" }),
      client.readContract({ address: POOL, abi: poolAbi, functionName: "quoteToken" }),
      client.readContract({ address: POOL, abi: poolAbi, functionName: "quoteExactIn", args: [WETH, 1_000_000_000_000_000n] }),
      client.readContract({ address: POOL, abi: poolAbi, functionName: "reserveQuote" }),
      client.readContract({ address: POOL, abi: poolAbi, functionName: "sqrtPrice" }),
      client.readContract({ address: TAMM, abi: erc20Abi, functionName: "name" }),
      client.readContract({ address: TAMM, abi: erc20Abi, functionName: "symbol" }),
      client.readContract({ address: TAMM, abi: erc20Abi, functionName: "decimals" }),
      client.readContract({ address: TAMM, abi: erc20Abi, functionName: "totalSupply" }),
    ]);
    return { pool: POOL, baseToken, quoteToken, token: { address: TAMM, name, symbol, decimals, totalSupply: totalSupply.toString() },
      quote: { inRaw: "1000000000000000", inHuman: "0.001 WETH", outRaw: quoteOut.toString(), outHuman: `${Number(quoteOut) / 1e6} tAMM` },
      reserveQuote: reserveQuote.toString(), sqrtPrice: sqrtPrice.toString(),
      note: "Post-graduation market. Quote only — no trade is executed by this server." };
  });
}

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
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, chainId: CHAIN_ID, slot: deployment.slot });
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

server.listen(PORT, () => console.log(`Ammora Pad listening on :${PORT} (chain ${CHAIN_ID}, rpc ${RPC_URL})`));
