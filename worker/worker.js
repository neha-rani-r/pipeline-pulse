/**
 * PipelinePulse API proxy — Cloudflare Worker
 *
 * Holds the Anthropic API key as a secret so it never ships in
 * frontend code. Forwards chat requests to /v1/messages, pins the
 * model and caps max_tokens to limit abuse of the public endpoint.
 *
 * Deploy:
 *   cd worker
 *   npx wrangler login
 *   npx wrangler secret put ANTHROPIC_API_KEY
 *   npx wrangler deploy
 *
 * Then set VITE_API_PROXY_URL to the deployed worker URL
 * (e.g. https://pipeline-pulse-proxy.<you>.workers.dev).
 */

const ALLOWED_MODEL = "claude-sonnet-4-6";
const MAX_TOKENS_CAP = 1024;
const MAX_BODY_BYTES = 200_000; // ~200 KB of pasted logs is plenty

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "POST") {
      return json({ error: { message: "POST only" } }, 405, cors);
    }

    let raw;
    try {
      raw = await request.text();
    } catch {
      return json({ error: { message: "Unreadable body" } }, 400, cors);
    }
    if (raw.length > MAX_BODY_BYTES) {
      return json({ error: { message: "Request too large" } }, 413, cors);
    }

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: { message: "Body must be JSON" } }, 400, cors);
    }

    // Pin what this proxy is allowed to do.
    body.model = ALLOWED_MODEL;
    body.max_tokens = Math.min(Number(body.max_tokens) || MAX_TOKENS_CAP, MAX_TOKENS_CAP);
    delete body.tools;
    delete body.mcp_servers;

    const upstream = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });

    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
