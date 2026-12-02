# BUILD.md — Ammora Pad

## What it is

A minimal but real launchpad web app for the Ammora Season 2 builder
mission ("Ship an exchange or launchpad with the Ammora SDK"), built with
`@ammora-protocol/sdk@0.3.9` + viem on GIWA Sepolia (chain 91342).

Location: `~/workspace/giwa-farm/ammora-launchpad/`

- `server.mjs` — Node server (ESM, no build step). Serves the static UI from
  `public/` and runs the SDK server-side for all Ammora reads.
- `public/index.html`, `public/app.js`, `public/styles.css` — single-page
  launchpad UI (vanilla JS; wallet connect is MetaMask only, address +
  network check, no signing).
- `runtime-pins.giwa.json` — reviewed runtime pins copied from the official
  examples (`ammora-examples/src/quickstart/runtime-pins.giwa.json`); the
  SDK's built-in deployment pins omit one legacy-compat contract, so the
  pins file must be passed explicitly to `verifyAmmoraDeploymentRuntime`.
- `package.json` — `main: server.mjs`, `start: node server.mjs`,
  deps `@ammora-protocol/sdk@0.3.9`, `viem`. Node ≥ 22.

## Features (all read-only; no keys, no sends)

| Feature | Endpoint | Verified |
|---|---|---|
| Deployment verification (30 runtime contracts) | `GET /api/deployment` | ✓ block 42868952, slot `v4-auto-route-20260917`, protocol v4 |
| Config templates (154 on-chain; Config 6 excluded) | `GET /api/configs` | ✓ |
| One Config in full | `GET /api/config/:id` | ✓ (#10); #6 refused with quarantine message |
| Author/preview launch Config | `POST /api/preview-config` | ✓ template #10, 1M-token sale, 0.002 WETH threshold → total supply 1.5M, migration base 500k, reviewHash `0x8337…`, 2,212-byte create calldata to the registry |
| Quote a live V4 curve | `POST /api/quote` | ✓ live curve `0x627c91…0c31e` (AMD, config #114): 0.001 WETH → 13,023,792,902,816 raw base, status active |
| Live $tAMM market (graduated pool) | `GET /api/tamm` | ✓ 0.001 WETH → 0.267796 tAMM |
| Wallet connect (MetaMask) | browser | code only — not tested in a live browser here (subagent has no browser); standard `eth_requestAccounts` + chain 91342 check/switch |

## How to run

```bash
cd ~/workspace/giwa-farm/ammora-launchpad
npm install
npm start            # http://localhost:3000 (set PORT to change)
```

Env (all optional, GIWA Sepolia defaults): `AMMORA_RPC_URL`
(default `https://sepolia-rpc.giwa.io`), `AMMORA_CHAIN_ID=91342`,
`AMMORA_GIWA_GENERATION=auto-route`, `PORT=3000`.

## Local verification (2026-12-02, Node v24.22.1)

SDK validated first from the official examples
(`~/workspace/giwa-farm/ammora-examples/`, 373 files, `npm ci` clean):

- `npm run quickstart:verify` — 30 runtime contracts verified, block 42868324.
- `npm run quickstart:configs` — configs 1–10 listed (6 disabled/quarantined).
- `npm run launch:get-config -- 10` — full config detail (9 decimals,
  threshold 5×10¹⁴, migrationBaseThreshold 0, concentrated mode).
- `npm run launch:quote` on the legacy tAMM curve `0x1FD82a…` — correctly
  rejected: "curve is not bound to the reviewed V4 factory and fee policy"
  (the SDK's own safety check; legacy curves predate the V4 factory).
- `npm run routing:quote` on the graduated pool — correctly rejected:
  "input or output token requires aggregation policy review" (tAMM is not in
  the auto-route catalog; the SDK's policy gate working as designed).

Then the app's own server was verified endpoint by endpoint (see table
above). The frontend JS passes `node --check`; the UI was not clicked in a
live browser in this session.

## Two findings worth knowing

1. **Examples' team-config preview is broken for current GIWA templates.**
   `deriveConfigFromTemplate()` asserts the derived Config *before* the
   team recipients are applied, and every GIWA template ships
   `leftoverReceiver = 0x0` — so the SDK assertion
   ("fee, recipient, vesting, or migration policy is invalid") rejects it.
   The app works around this by applying the user's recipients FIRST and
   only then calling `assertAmmoraV4Config` + `buildCreateAmmoraV4Config`
   (same SDK functions, correct order). Verified: the preview returns a
   valid Config + calldata + reviewHash.
2. **Quote math for template #10:** `buildSingleSegmentCurve` needs
   `quoteThreshold / saleSupply > 1` (raw units) for its
   `startSqrtPrice = 2^64`. The app's defaults (1M tokens / 0.002 WETH,
   ratio 2) satisfy this; a 1:1 ratio fails with "initial price is too high".

## What the app deliberately does NOT do

- No token launch, no Config creation, no swap, no spend. The "Create
  on-chain" button is disabled in the UI; the preview returns calldata +
  review hash for the user to review and execute from their own wallet in a
  later step.
- Config 6 (registry `0x6d04…`, hash
  `0x604890…`) is refused everywhere per the graduation-readiness notice.
- No private key / seed / mnemonic anywhere in code, config, or logs.

## Deploy steps (for the parent agent — NOT done yet)

1. User creates an empty GitHub repo in their browser (GitHub App cannot
   create repos).
2. Push this folder to it (same pattern as `pabal-agent`).
3. Vercel → Continue with GitHub → Import repo → Deploy (Hobby, free).
   Keep `server.mjs` + `package.json` `main`/`start` — removing the server
   entrypoint breaks the Vercel build ("No entrypoint found", as seen on
   pabal-agent). No build step, no env vars required (GIWA defaults are
   baked in; `AMMORA_RPC_URL` can be overridden).
4. Verify live: `GET https://<project>.vercel.app/health` → 200,
   `/api/deployment` → verified, and the page loads + previews a Config.
5. Builder-mission submission (after deploy): project name + website URL +
   X post URL, per the mission steps on the Ammora waitlist page.

## Suggested project names

1. **Ammora Pad** (used in the app already — clear, short, on-brand)
2. **Padmora** (shorter alternative if a distinct handle is wanted)

## Reference material

- Official examples: `~/workspace/giwa-farm/ammora-examples/`
  (source: `https://docs.ammora.org/examples/setup.mjs`, SDK 0.3.9,
  source commit `0f3a73158fa5d86ed9f24ae1b2320e351e0e91e6`).
- Docs: https://ammora-docs.vercel.app/guides/src-launch-readme (launchpad),
  https://ammora-docs.vercel.app/guides/vesting,
  https://ammora-docs.vercel.app/guides/fee-sharing,
  https://ammora-docs.vercel.app/guides/src-portable-readme,
  https://docs.ammora.org/#launchpad-builder.
- Related work: `~/workspace/giwa-farm/pabal-agent/` (Vercel deploy pattern),
  `~/workspace/giwa-farm/ammora.py` (Season 2 API client), pool ABI at
  `~/workspace/giwa-farm/arl-pool-abi.json`.

## Vercel fix (2026-12-02 ~19:45 WIB)

First deploy served the static UI but every `/api/*` route returned Vercel's
generic 404: Vercel treated the project as static-only because there was no
`api/` directory and no `vercel.json` — the standalone `server.mjs` never runs
on Vercel. (The pabal-agent project works at root routes only because its
`api/` + `vercel.json` make Vercel treat it as a Node project; do not rely on
`server.mjs` running on Vercel.)

Fix: the SDK logic moved to `lib/ammora.js` (shared, exported handlers);
`server.mjs` is now a thin local-dev wrapper; each API route is a Vercel
serverless function under `api/` (`health`, `deployment`, `configs`,
`config/[id]`, `tamm`, `preview-config`, `quote`) plus `vercel.json`
(maxDuration 60 for the slow reads, 30/10 for the rest, memory 128).
`public/` is still served statically by Vercel.

Also: `handleConfigs` now reads in parallel batches of 8 — the sequential
version took ~45s cold (too close to the 60s serverless limit); batched it
takes ~18s cold, and warm calls hit the 5-min cache.

Verified 2026-12-02 via a mock req/res harness over all 7 api/ wrappers:
health/deployment/tamm/config/10/configs/preview-config → 200, config/6 →
500 quarantine, bad curve → 500. Same handlers as the standalone server,
which was re-verified with `curl` after the refactor.
