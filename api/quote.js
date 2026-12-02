// Vercel serverless: POST /api/quote
import { handleQuote, stringify } from "../lib/ammora.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.status(200).send(stringify(await handleQuote(body)));
  } catch (e) {
    res.status(500).json({ error: e.message || "internal error" });
  }
}
