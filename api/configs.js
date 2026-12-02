// Vercel serverless: GET /api/configs
import { handleConfigs, stringify } from "../lib/ammora.js";

export default async function handler(_req, res) {
  try {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.status(200).send(stringify(await handleConfigs()));
  } catch (e) {
    res.status(500).json({ error: e.message || "internal error" });
  }
}
