// Vercel serverless: GET /health
import { healthJson, stringify } from "../lib/ammora.js";

export default function handler(_req, res) {
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.status(200).send(stringify(healthJson()));
}
