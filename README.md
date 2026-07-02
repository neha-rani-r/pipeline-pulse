# PipelinePulse

Autonomous incident response for data pipelines. Finds the failures that say `SUCCESS`.

**Month 4 · Data Engineering Series by Neha** — Months 1–3 were reactive (you paste, the tool responds). PipelinePulse investigates, diagnoses root cause, classifies severity, and recommends an action — the way an on-call agent would.

Live: https://neha-rani-r.github.io/pipeline-pulse/

## What it does

Paste any combination of pipeline execution logs, a schema diff, recent data samples, and historical baselines. The agent (Claude, `claude-sonnet-4-6`) returns a structured incident report:

| Field | Meaning |
|---|---|
| `summary` | 1–2 sentences, readable at 3am |
| `severity` | COSMETIC · DEGRADED · BREAKING · CORRUPTING |
| `rootCause` | why it happened, not just what |
| `evidence` | 3 specific citations — log lines, field names, deltas |
| `action` | AUTO_REMEDIATE · QUARANTINE · HALT · LOG_ONLY |
| `actionDetail` | step-by-step for the on-call engineer |
| `confidence` | HIGH / MEDIUM / LOW |
| `needsMore` | what would raise confidence |

Its primary target is **silent corruption** — pipelines that report SUCCESS while poisoning downstream dashboards and models.

## Stack

React 18 · Vite · Tailwind CSS v4 · Claude API via a Cloudflare Worker proxy · GitHub Pages

## Run locally

```bash
npm install
npm run dev
```

Without configuration this runs in **offline demo mode**: the three built-in scenarios return sample reports, and custom input shows a setup notice. That's enough to showcase the UX.

## Enable live analysis

The Anthropic API key must never ship in frontend code — anyone could read it from a public site. A tiny Cloudflare Worker holds the key and forwards requests.

1. **Deploy the Worker** (free tier is fine):

   ```bash
   cd worker
   npx wrangler login
   npx wrangler secret put ANTHROPIC_API_KEY   # paste your key when prompted
   npx wrangler deploy
   ```

   Note the URL it prints, e.g. `https://pipeline-pulse-proxy.<you>.workers.dev`.

2. **Point the frontend at it.** Locally:

   ```bash
   echo 'VITE_API_PROXY_URL=https://pipeline-pulse-proxy.<you>.workers.dev' > .env.local
   npm run dev
   ```

3. **Lock down CORS** (recommended): in `worker/wrangler.toml`, uncomment `ALLOWED_ORIGIN = "https://neha-rani-r.github.io"` and redeploy. The Worker also pins the model and caps `max_tokens`, since the endpoint is publicly reachable.

## Deploy to GitHub Pages

1. Create a repo named **`pipeline-pulse`** and push this folder to `main`.
2. Repo → **Settings → Pages** → Source: **GitHub Actions**.
3. (For live analysis) Repo → **Settings → Secrets and variables → Actions → Variables** → add `VITE_API_PROXY_URL` with your Worker URL.
4. Push — the included workflow (`.github/workflows/deploy.yml`) builds and deploys automatically.

The Vite `base` is already set to `/pipeline-pulse/`; if you rename the repo, update `vite.config.js` to match.

## Series

| Month | Project |
|---|---|
| 1 | [DataForge.ai](https://neha-rani-r.github.io/code-companion-ai) — plain English → production pipeline code |
| 2 | [Schema Drift Explainer](https://neha-rani-r.github.io/schema-drift-explainer) — paste two schemas, see what broke |
| 3 | Safarnama (सफ़रनामा) — voice entries → AI memoir |
| 4 | **PipelinePulse** — autonomous pipeline incident response |

Free · no signup · open source.
