// Vercel serverless: GET /api/config/:id
import { handleConfig, stringify } from "../../lib/ammora.js";

export default async function handler(req, res) {
  try {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.status(200).send(stringify(await handleConfig(req.query.id)));
  } catch (e) {
    res.status(500).json({ error: e.message || "internal error" });
  }
}
