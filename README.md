# Ammora Pad — Launchpad on GIWA Sepolia

A minimal but real launchpad built with the Ammora SDK
(`@ammora-protocol/sdk@0.3.9` + viem) on GIWA Sepolia (chain 91342).

**Read-only by design.** No private keys, no signing, no on-chain sends.
The server runs the SDK against the public GIWA RPC and serves the UI;
the browser only connects MetaMask to prefill addresses and check the network.

## What it does

- **Deployment status** — SDK deployment verification (slot
  `v4-auto-route-20260917`, protocol v4, runtime contracts verified).
- **Live $tAMM market** — quote on the graduated compounding pool
  (`0x1EF92A…`, ARLCompoundingPoolV4): 0.001 WETH → ~0.268 tAMM.
- **Config templates** — reviewed V4 Configs from the on-chain registry
  (Config 6 excluded — quarantined by the graduation-readiness notice).
- **Author a launch Config (preview only)** — pick a template, set the four
  team recipients + sale supply + graduation threshold; the server derives
  the full Config with the SDK, validates it, and returns the economics,
  the create calldata (2,212 bytes) and the review hash. Nothing is sent.
- **Quote a live curve** — buy/sell quotes on live V4 ALC curves, with the
  SDK's factory + fee-policy binding check.

## Run locally

```bash
npm install
npm start          # http://localhost:3000 (PORT env to change)
```

## Deploy

GitHub repo + Vercel Hobby, same shape as `pabal-agent` (server entrypoint
`server.mjs` + `package.json` main/start; no build step). See `BUILD.md`.
