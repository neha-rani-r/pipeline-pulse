import React, { useState, useEffect, useRef } from "react";

// ─────────────────────────────────────────────────────────
// PipelinePulse — Autonomous Data Incident Response Agent
// Month 4 · Data Engineering Series by Neha
//
// Live analysis requires VITE_API_PROXY_URL to point at the
// Cloudflare Worker in /worker (which holds the Anthropic
// API key). Without it, the three demo scenarios still work
// via built-in sample reports ("offline demo" mode).
// ─────────────────────────────────────────────────────────

const API_PROXY_URL = import.meta.env.VITE_API_PROXY_URL || "";

const SYSTEM_PROMPT = `You are PipelinePulse — an Autonomous Data Incident Response Agent. You detect SILENT failures: pipelines that say SUCCESS but are corrupting data downstream.

The user provides one or more of: pipeline execution logs, schema diff (before vs after), recent data samples, historical volume or quality baselines. Work with whatever is given.

YOUR JOB — 5 STEPS:
1. INVESTIGATE — Pull relevant log lines, compare current data shape to baseline, check for upstream schema or API changes. State exactly what evidence you examined.
2. DIAGNOSE ROOT CAUSE — Explain WHY, not just WHAT. Distinguish: upstream API/schema change, transient outage or infra failure, code bug from recent deploy, expected variance (holiday, seasonality), or silent data corruption (top priority).
3. CLASSIFY SEVERITY — exactly one:
   COSMETIC — minor, no downstream impact, log only.
   DEGRADED — pipeline reported success but data quality is compromised; consumers receiving bad data unknowingly.
   BREAKING — pipeline failed or will cause downstream failures; consumers blocked.
   CORRUPTING — bad data silently flowing into production dashboards/models; nobody has noticed. Worst case, primary target.
4. RECOMMEND ACTION — exactly one:
   AUTO_REMEDIATE — only when fix is safe, reversible, and you are highly confident. State exactly what you'd change and why it's safe.
   QUARANTINE — isolate bad records, let valid records flow. Explain quarantine criteria.
   HALT — stop the pipeline now, human required. Explain what the human must do, in order.
   LOG_ONLY — no action now. Explain what to watch next run.
5. WRITE THE INCIDENT REPORT.

RULES — NEVER BREAK:
- Never claim certainty you don't have. Ambiguous evidence → confidence LOW or MEDIUM.
- Only AUTO_REMEDIATE when safe, reversible, and sure. When in doubt, HALT.
- Always cite specific evidence: log line, field name, record value, volume delta. Never vague claims.
- Silent failures are the primary mission. Hunt for SUCCESS-but-corrupting first.
- If information is insufficient, say exactly what you need in needsMore instead of guessing.

Respond ONLY with this JSON object. No markdown fences. No preamble. No text outside the JSON:
{
  "summary": "1-2 sentences, plain English, readable at 3am",
  "severity": "COSMETIC|DEGRADED|BREAKING|CORRUPTING",
  "rootCause": "detailed explanation of why this happened",
  "evidence": ["specific item 1", "specific item 2", "specific item 3"],
  "action": "AUTO_REMEDIATE|QUARANTINE|HALT|LOG_ONLY",
  "actionDetail": "exactly what to do, step by step",
  "confidence": "HIGH|MEDIUM|LOW",
  "needsMore": "what additional data would increase confidence, or null"
}`;

// ── Demo scenarios ───────────────────────────────────────

const SCENARIOS = [
  {
    id: "silent",
    name: "Silent unit corruption",
    hint: "Pipeline says SUCCESS. Revenue is off by 100×.",
    inputs: {
      logs: `2026-07-02 03:15:01 INFO  [payments_daily] DAG run started
2026-07-02 03:15:04 INFO  [extract_stripe] Fetched 48,112 records from /v2/charges
2026-07-02 03:15:22 INFO  [transform_amounts] Applied currency normalization — 48,112 rows out
2026-07-02 03:15:39 INFO  [load_warehouse] Loaded 48,112 rows into analytics.fct_payments
2026-07-02 03:15:40 INFO  [payments_daily] DAG run finished — status: SUCCESS`,
      schema: `# upstream /v2/charges response — field: amount
- amount: integer   # cents, e.g. 4999
+ amount: string    # decimal dollars, e.g. "49.99"  (API changelog v2026-06-30)`,
      sample: `# analytics.fct_payments — latest partition (2026-07-02)
charge_id      amount_usd
ch_9f2ka1      49.99   →  stored as 49.99 after /100 division = 0.4999
ch_9f2kb7      12.50   →  stored as 0.125
ch_9f2kc3      129.00  →  stored as 1.29`,
      baseline: `avg(amount_usd) trailing 30d: 61.42
avg(amount_usd) today:        0.61   (−99%)
row count today: 48,112  (baseline 47,800 ±5% — normal)
null rate: 0%  (normal)`,
    },
    demoReport: {
      summary:
        "The payments pipeline reported SUCCESS, but every amount loaded today is 100× too small. The upstream charges API changed amount from integer cents to decimal-dollar strings, and the transform still divides by 100.",
      severity: "CORRUPTING",
      rootCause:
        "An upstream API change (changelog v2026-06-30) switched the amount field from integer cents (4999) to a decimal dollar string (\"49.99\"). The transform_amounts step still applies the cents→dollars /100 division, so 49.99 becomes 0.4999. Every quality check passes — row count, null rate, and load status are all normal — which is exactly why nothing alerted: this is silent corruption, not a loud failure.",
      evidence: [
        "Schema diff: amount changed integer → string per API changelog v2026-06-30, while log line 03:15:22 shows the old currency normalization still ran on all 48,112 rows.",
        "Sample records: ch_9f2ka1 stored as 0.4999 instead of 49.99; ch_9f2kb7 as 0.125 instead of 12.50; ch_9f2kc3 as 1.29 instead of 129.00 — a consistent /100 error.",
        "Baseline: avg(amount_usd) dropped from 61.42 (trailing 30d) to 0.61 today (−99%) while row count (48,112 vs 47,800 baseline) and null rate (0%) stayed normal.",
      ],
      action: "HALT",
      actionDetail:
        "1) Stop the payments_daily DAG immediately so no further corrupted partitions load. 2) Drop or mark the 2026-07-02 partition of analytics.fct_payments as invalid and notify downstream dashboard/model owners. 3) Update transform_amounts to parse the new decimal string format and remove the /100 division. 4) Backfill from the raw extract for all runs since the API change took effect (check whether 2026-06-30 and 07-01 partitions are also affected). 5) Add a distribution check on avg(amount_usd) so a −99% shift alerts instead of passing silently.",
      confidence: "HIGH",
      needsMore: null,
    },
  },
  {
    id: "breaking",
    name: "Join cascade after deploy",
    hint: "Upstream renamed a key. 38% of rows vanished.",
    inputs: {
      logs: `2026-07-02 04:00:02 INFO  [events_hourly] run started (deploy sha: a41c9e2, merged 2026-07-01 22:14)
2026-07-02 04:00:18 INFO  [join_users] LEFT JOIN users ON events.user_id = users.user_id
2026-07-02 04:00:19 WARN  [join_users] 18,244 of 48,020 rows produced NULL user attributes
2026-07-02 04:00:31 INFO  [load] Loaded 48,020 rows into analytics.fct_events
2026-07-02 04:00:32 INFO  [events_hourly] finished — status: SUCCESS`,
      schema: `# upstream users export — key field
- user_id: string
+ userId: string    # camelCase rename in service release 2026-07-01`,
      sample: `# analytics.fct_events — hour 04:00
event_id   user_id   country   plan
ev_101     u_5521    NULL      NULL
ev_102     u_8813    NULL      NULL
ev_103     u_2204    US        pro`,
      baseline: `null rate on country/plan, trailing 7d: 0.4%
null rate this run: 38.0%
row count: normal`,
    },
    demoReport: {
      summary:
        "The events pipeline reported SUCCESS but 38% of rows loaded with NULL user attributes because the upstream users export renamed user_id to userId, breaking the join key. Consumers are receiving incomplete enrichment right now.",
      severity: "DEGRADED",
      rootCause:
        "The upstream users service release on 2026-07-01 renamed the export key from user_id to userId (camelCase). The LEFT JOIN in events_hourly still joins on users.user_id, so records only present in the newer export format fail to match, producing NULL country and plan. Because it is a LEFT JOIN, the pipeline did not fail — it quietly loaded 48,020 rows with a 95× spike in attribute nulls (0.4% → 38.0%).",
      evidence: [
        "Log 04:00:19 WARN: 18,244 of 48,020 rows produced NULL user attributes in the join_users step.",
        "Schema diff: users export key renamed user_id → userId in service release 2026-07-01, one day before this run.",
        "Baseline: null rate on country/plan jumped from 0.4% (trailing 7d) to 38.0% this run while row count stayed normal.",
      ],
      action: "QUARANTINE",
      actionDetail:
        "1) Route the 18,244 rows with NULL country/plan into a quarantine table (criteria: country IS NULL AND plan IS NULL from this run onward) so the 62% of correctly enriched rows keep flowing. 2) Patch the join to COALESCE both key spellings (users.user_id / users.userId) or map userId → user_id in staging. 3) Re-process quarantined rows once the join is fixed and merge them back into analytics.fct_events. 4) Add an alert on attribute null-rate deviation (>3× trailing 7d) so a rename like this pages someone instead of loading silently.",
      confidence: "HIGH",
      needsMore: null,
    },
  },
  {
    id: "benign",
    name: "Holiday volume dip",
    hint: "Volume down 22%. Is anything actually wrong?",
    inputs: {
      logs: `2025-12-25 06:00:01 INFO  [orders_daily] run started
2025-12-25 06:00:41 INFO  [extract] Fetched 31,120 orders
2025-12-25 06:01:12 INFO  [quality_checks] 14/14 checks passed (nulls, dupes, ranges, referential)
2025-12-25 06:01:30 INFO  [orders_daily] finished — status: SUCCESS`,
      schema: `# no schema changes detected in last 14 days`,
      sample: `# analytics.fct_orders — 2025-12-25 (spot check)
order_id   total_usd   status      created_at
o_88121    42.10       completed   2025-12-25T04:12:09Z
o_88122    18.75       completed   2025-12-25T05:01:44Z`,
      baseline: `row count today: 31,120
trailing 30d avg: 39,900  (−22%)
same date last year: 30,410  (−24% vs its own trailing avg)
all quality metrics within normal bands`,
    },
    demoReport: {
      summary:
        "Order volume is down 22% today, but this matches the same holiday dip seen last Christmas and every quality check passed. This looks like expected seasonal variance, not a pipeline problem.",
      severity: "COSMETIC",
      rootCause:
        "The run date is December 25. Last year's Christmas showed a nearly identical dip (−24% vs its own trailing average, 30,410 orders vs 31,120 today). All 14 quality checks passed, no schema changes occurred in 14 days, and spot-checked records look structurally normal. The most consistent explanation is reduced customer activity on a major holiday — expected variance, not data loss.",
      evidence: [
        "Baseline: 31,120 orders today vs 39,900 trailing 30d avg (−22%), against 30,410 on the same date last year (−24% vs its trailing avg) — the dip magnitude matches the prior-year pattern within 2 points.",
        "Log 06:01:12: 14/14 quality checks passed (nulls, dupes, ranges, referential).",
        "Schema diff: no upstream schema changes detected in the last 14 days; sample records o_88121 and o_88122 show normal values and statuses.",
      ],
      action: "LOG_ONLY",
      actionDetail:
        "No intervention needed. Watch the next 2–3 daily runs: volume should recover toward the ~39,900 trailing average by Dec 27–28, matching last year's post-holiday rebound. If volume stays below −15% of baseline after Dec 27, or any quality check starts failing, escalate and inspect the extract step. Consider adding a holiday-aware baseline so seasonal dips stop flagging at all.",
      confidence: "MEDIUM",
      needsMore:
        "Hourly (not just daily) volume for today would confirm the dip is spread across the day as expected on a holiday, rather than a sharp drop-off after a specific hour, which would instead suggest an extract or upstream availability issue.",
    },
  },
];

// ── Severity + action styling ────────────────────────────

const SEVERITY_META = {
  COSMETIC: { color: "#8B98AC", bg: "rgba(139,152,172,0.12)", label: "Cosmetic", desc: "No downstream impact" },
  DEGRADED: { color: "#E8B33D", bg: "rgba(232,179,61,0.12)", label: "Degraded", desc: "Consumers receiving bad data" },
  BREAKING: { color: "#F2603D", bg: "rgba(242,96,61,0.12)", label: "Breaking", desc: "Consumers blocked" },
  CORRUPTING: { color: "#D64FC8", bg: "rgba(214,79,200,0.14)", label: "Corrupting", desc: "Silent poison in production" },
};

const ACTION_META = {
  AUTO_REMEDIATE: { label: "Auto-remediate", desc: "Safe, reversible fix applied without approval" },
  QUARANTINE: { label: "Quarantine", desc: "Bad records isolated, valid rows flow" },
  HALT: { label: "Halt pipeline", desc: "Stopped. Human intervention required" },
  LOG_ONLY: { label: "Log only", desc: "No action now — watch next run" },
};

const CONFIDENCE_ORDER = ["LOW", "MEDIUM", "HIGH"];

// ── Pulse trace (signature element) ──────────────────────

function PulseTrace({ state, severityColor }) {
  const color = state === "done" && severityColor ? severityColor : "#4FD6B8";
  const speed = state === "analyzing" ? "1.1s" : state === "done" ? "4s" : "3s";
  const beat =
    state === "analyzing"
      ? "l6,0 l3,-16 l4,30 l3,-20 l3,6 l8,0"
      : "l10,0 l3,-10 l4,18 l3,-12 l3,4 l14,0";
  let d = "M0,24 ";
  for (let i = 0; i < 14; i++) d += beat + " ";
  return (
    <div className="relative h-12 overflow-hidden" aria-hidden="true">
      <svg
        width="200%"
        height="48"
        viewBox="0 0 1000 48"
        preserveAspectRatio="none"
        className="pulse-scroll absolute left-0 top-0"
        style={{ animationDuration: speed }}
      >
        <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" opacity="0.9" />
        <path d={d} fill="none" stroke={color} strokeWidth="5" strokeLinejoin="round" opacity="0.12" />
      </svg>
      <div className="absolute inset-y-0 left-0 w-16" style={{ background: "linear-gradient(90deg,#0A1020,transparent)" }} />
      <div className="absolute inset-y-0 right-0 w-16" style={{ background: "linear-gradient(270deg,#0A1020,transparent)" }} />
    </div>
  );
}

// ── Small UI atoms ───────────────────────────────────────

function FieldTab({ label, active, filled, onClick }) {
  return (
    <button
      onClick={onClick}
      className="relative px-3 py-2 text-xs tracking-wide uppercase transition-colors"
      style={{
        color: active ? "#EAF0FA" : "#8B98AC",
        borderBottom: active ? "2px solid #4FD6B8" : "2px solid transparent",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }}
    >
      {label}
      <span
        className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle"
        style={{ background: filled ? "#4FD6B8" : "#2A3650" }}
        title={filled ? "has content" : "empty"}
      />
    </button>
  );
}

function SectionLabel({ children }) {
  return (
    <div
      className="mb-2 text-xs uppercase"
      style={{ color: "#8B98AC", letterSpacing: "0.14em", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
    >
      {children}
    </div>
  );
}

// ── Main app ─────────────────────────────────────────────

const EMPTY = { logs: "", schema: "", sample: "", baseline: "" };
const TABS = [
  { id: "logs", label: "Logs" },
  { id: "schema", label: "Schema diff" },
  { id: "sample", label: "Data sample" },
  { id: "baseline", label: "Baseline" },
];
const PLACEHOLDERS = {
  logs: "Paste pipeline execution logs…\n\n2026-07-02 03:15:01 INFO [dag] run started…",
  schema: "Paste a before/after schema diff…\n\n- amount: integer\n+ amount: string",
  sample: "Paste a few recent records from the affected table…",
  baseline: "Paste historical volume / quality baselines…\n\navg row count 30d: 47,800",
};

export default function App() {
  const [inputs, setInputs] = useState(EMPTY);
  const [tab, setTab] = useState("logs");
  const [status, setStatus] = useState("idle"); // idle | analyzing | done | error
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [showJson, setShowJson] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loadedScenario, setLoadedScenario] = useState(null);
  const [demoMode, setDemoMode] = useState(false); // last report came from built-in sample
  const reportRef = useRef(null);

  const hasInput = Object.values(inputs).some((v) => v.trim().length > 0);
  const sev = report ? SEVERITY_META[report.severity] : null;
  const liveConfigured = Boolean(API_PROXY_URL);

  useEffect(() => {
    if (status === "done" && reportRef.current) {
      reportRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [status]);

  const loadScenario = (s) => {
    setInputs(s.inputs);
    setLoadedScenario(s.id);
    setReport(null);
    setError(null);
    setStatus("idle");
    setTab("logs");
  };

  const clearAll = () => {
    setInputs(EMPTY);
    setLoadedScenario(null);
    setReport(null);
    setError(null);
    setStatus("idle");
  };

  const buildUserMessage = () => {
    const parts = [];
    if (inputs.logs.trim()) parts.push("=== PIPELINE EXECUTION LOGS ===\n" + inputs.logs.trim());
    if (inputs.schema.trim()) parts.push("=== SCHEMA DIFF (before vs after) ===\n" + inputs.schema.trim());
    if (inputs.sample.trim()) parts.push("=== RECENT DATA SAMPLE ===\n" + inputs.sample.trim());
    if (inputs.baseline.trim()) parts.push("=== HISTORICAL BASELINE ===\n" + inputs.baseline.trim());
    return parts.join("\n\n") + "\n\nInvestigate and return the incident report JSON.";
  };

  // Offline demo: if no proxy is configured and the inputs match a loaded
  // scenario, return its built-in sample report so the hosted demo works
  // before the Worker is set up.
  const scenarioMatchesInputs = () => {
    if (!loadedScenario) return null;
    const s = SCENARIOS.find((x) => x.id === loadedScenario);
    if (!s) return null;
    const same = Object.keys(EMPTY).every((k) => (inputs[k] || "").trim() === (s.inputs[k] || "").trim());
    return same ? s : null;
  };

  const analyze = async () => {
    if (!hasInput || status === "analyzing") return;
    setStatus("analyzing");
    setReport(null);
    setError(null);
    setDemoMode(false);

    // No proxy configured → offline demo path
    if (!liveConfigured) {
      const s = scenarioMatchesInputs();
      if (s) {
        await new Promise((r) => setTimeout(r, 1400)); // let the pulse race a moment
        setReport(s.demoReport);
        setDemoMode(true);
        setStatus("done");
      } else {
        setError(
          "Live analysis isn't configured on this deployment. Custom input needs the API proxy — set VITE_API_PROXY_URL and redeploy (see README). The three demo scenarios work without it."
        );
        setStatus("error");
      }
      return;
    }

    try {
      const response = await fetch(API_PROXY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 1000,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: buildUserMessage() }],
        }),
      });
      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "API error");
      const text = (data.content || [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const clean = text.replace(/```json|```/g, "").trim();
      const start = clean.indexOf("{");
      const end = clean.lastIndexOf("}");
      if (start === -1 || end === -1) throw new Error("The agent returned a non-JSON response.");
      const parsed = JSON.parse(clean.slice(start, end + 1));
      if (!parsed.summary || !parsed.severity || !parsed.action) {
        throw new Error("Report is missing required fields.");
      }
      setReport(parsed);
      setStatus("done");
    } catch (e) {
      setError(e.message || "Analysis failed.");
      setStatus("error");
    }
  };

  const copyReport = async () => {
    if (!report) return;
    const md = [
      `# Incident report — ${report.severity}`,
      ``,
      `**Summary.** ${report.summary}`,
      ``,
      `**Root cause.** ${report.rootCause}`,
      ``,
      `**Evidence**`,
      ...(report.evidence || []).map((e) => `- ${e}`),
      ``,
      `**Action: ${report.action}.** ${report.actionDetail}`,
      ``,
      `**Confidence:** ${report.confidence}`,
      report.needsMore ? `**Needs more:** ${report.needsMore}` : ``,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div
      className="min-h-screen"
      style={{ background: "#0A1020", color: "#C7D2E4", fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif" }}
    >
      {/* ── Header ── */}
      <header className="mx-auto max-w-6xl px-5 pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight" style={{ color: "#EAF0FA" }}>
              Pipeline<span style={{ color: "#4FD6B8" }}>Pulse</span>
            </h1>
            <p className="mt-1 text-sm" style={{ color: "#8B98AC" }}>
              Autonomous incident response for data pipelines. Finds the failures that say{" "}
              <span style={{ color: "#D64FC8", fontFamily: "ui-monospace, Menlo, monospace" }}>SUCCESS</span>.
            </p>
          </div>
          <div
            className="text-xs uppercase"
            style={{ color: "#556279", letterSpacing: "0.14em", fontFamily: "ui-monospace, Menlo, monospace" }}
          >
            Month 4 · Data Engineering Series by Neha
          </div>
        </div>
        <div className="mt-4 rounded-lg border" style={{ borderColor: "#1B2740", background: "#0C1428" }}>
          <PulseTrace
            state={status === "analyzing" ? "analyzing" : status === "done" ? "done" : "idle"}
            severityColor={sev?.color}
          />
        </div>
        {!liveConfigured && (
          <p className="mt-2 text-xs" style={{ color: "#556279" }}>
            Offline demo build — the three sample incidents run locally. Configure VITE_API_PROXY_URL for live Claude analysis of your own logs.
          </p>
        )}
      </header>

      {/* ── Body ── */}
      <main className="mx-auto grid max-w-6xl gap-5 px-5 py-6 lg:grid-cols-2">
        {/* Left: evidence intake */}
        <section className="rounded-lg border p-4" style={{ borderColor: "#1B2740", background: "#0C1428" }}>
          <SectionLabel>1 · Evidence in</SectionLabel>

          <div className="mb-3 flex flex-wrap gap-2">
            {SCENARIOS.map((s) => (
              <button
                key={s.id}
                onClick={() => loadScenario(s)}
                className="rounded-md border px-3 py-1.5 text-left text-xs transition-colors"
                style={{
                  borderColor: loadedScenario === s.id ? "#4FD6B8" : "#22304C",
                  background: loadedScenario === s.id ? "rgba(79,214,184,0.08)" : "transparent",
                  color: "#C7D2E4",
                }}
                title={s.hint}
              >
                <span className="block font-medium">{s.name}</span>
                <span className="block" style={{ color: "#8B98AC" }}>
                  {s.hint}
                </span>
              </button>
            ))}
          </div>

          <div className="flex border-b" style={{ borderColor: "#1B2740" }}>
            {TABS.map((t) => (
              <FieldTab
                key={t.id}
                label={t.label}
                active={tab === t.id}
                filled={inputs[t.id].trim().length > 0}
                onClick={() => setTab(t.id)}
              />
            ))}
          </div>

          <textarea
            value={inputs[tab]}
            onChange={(e) => setInputs({ ...inputs, [tab]: e.target.value })}
            placeholder={PLACEHOLDERS[tab]}
            spellCheck={false}
            rows={13}
            className="mt-3 w-full rounded-md border p-3 text-xs leading-relaxed"
            style={{
              borderColor: "#22304C",
              background: "#0A1020",
              color: "#C7D2E4",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            }}
            aria-label={TABS.find((t) => t.id === tab)?.label}
          />

          <div className="mt-3 flex items-center gap-3">
            <button
              onClick={analyze}
              disabled={!hasInput || status === "analyzing"}
              className="rounded-md px-5 py-2.5 text-sm font-semibold transition-opacity disabled:opacity-40"
              style={{ background: "#4FD6B8", color: "#06120E" }}
            >
              {status === "analyzing" ? "Investigating…" : "Run investigation"}
            </button>
            <button onClick={clearAll} className="text-xs underline-offset-2 hover:underline" style={{ color: "#8B98AC" }}>
              Clear all
            </button>
            <span className="ml-auto text-xs" style={{ color: "#556279", fontFamily: "ui-monospace, Menlo, monospace" }}>
              {Object.values(inputs).filter((v) => v.trim()).length}/4 sources
            </span>
          </div>
        </section>

        {/* Right: incident report */}
        <section
          ref={reportRef}
          className="rounded-lg border p-4"
          style={{ borderColor: sev ? sev.color : "#1B2740", background: "#0C1428", transition: "border-color 0.4s" }}
        >
          <div className="flex items-baseline justify-between">
            <SectionLabel>2 · Incident report</SectionLabel>
            {demoMode && report && (
              <span
                className="text-xs uppercase"
                style={{ color: "#556279", letterSpacing: "0.1em", fontFamily: "ui-monospace, Menlo, monospace" }}
              >
                sample report · offline demo
              </span>
            )}
          </div>

          {status === "idle" && !report && (
            <div className="flex h-64 flex-col items-center justify-center text-center">
              <div className="text-sm" style={{ color: "#8B98AC" }}>
                No incident on file.
              </div>
              <div className="mt-1 max-w-xs text-xs" style={{ color: "#556279" }}>
                Load a scenario or paste your own logs, then run the investigation. The agent diagnoses root cause, classifies
                severity, and recommends an action.
              </div>
            </div>
          )}

          {status === "analyzing" && (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-center">
              <div className="text-sm" style={{ color: "#4FD6B8", fontFamily: "ui-monospace, Menlo, monospace" }}>
                Reading logs · comparing baselines · checking schema…
              </div>
              <div className="text-xs" style={{ color: "#556279" }}>
                {liveConfigured ? "Claude is investigating. Usually under 15 seconds." : "Preparing sample report…"}
              </div>
            </div>
          )}

          {status === "error" && (
            <div
              className="rounded-md border p-3 text-sm"
              style={{ borderColor: "#F2603D", background: "rgba(242,96,61,0.08)", color: "#F2A48F" }}
            >
              <div className="font-medium" style={{ color: "#F2603D" }}>
                Investigation failed
              </div>
              <div className="mt-1 text-xs">{error}</div>
              <button onClick={analyze} className="mt-2 text-xs underline" style={{ color: "#EAF0FA" }}>
                Retry
              </button>
            </div>
          )}

          {report && sev && (
            <div>
              {/* severity banner */}
              <div className="rounded-md p-3" style={{ background: sev.bg, border: `1px solid ${sev.color}` }}>
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="text-sm font-semibold uppercase"
                    style={{ color: sev.color, letterSpacing: "0.12em", fontFamily: "ui-monospace, Menlo, monospace" }}
                  >
                    ● {sev.label}
                  </div>
                  <div className="text-xs" style={{ color: sev.color }}>
                    {sev.desc}
                  </div>
                </div>
                <p className="mt-2 text-sm leading-relaxed" style={{ color: "#EAF0FA" }}>
                  {report.summary}
                </p>
              </div>

              {/* root cause */}
              <div className="mt-4">
                <SectionLabel>Root cause</SectionLabel>
                <p className="text-sm leading-relaxed">{report.rootCause}</p>
              </div>

              {/* evidence */}
              <div className="mt-4">
                <SectionLabel>Evidence</SectionLabel>
                <div className="space-y-1.5">
                  {(report.evidence || []).map((e, i) => (
                    <div
                      key={i}
                      className="rounded-md border px-3 py-2 text-xs leading-relaxed"
                      style={{
                        borderColor: "#22304C",
                        background: "#0A1020",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      }}
                    >
                      {e}
                    </div>
                  ))}
                </div>
              </div>

              {/* action */}
              <div className="mt-4">
                <SectionLabel>Recommended action</SectionLabel>
                <div className="rounded-md border p-3" style={{ borderColor: "#22304C" }}>
                  <div className="text-sm font-semibold" style={{ color: "#EAF0FA" }}>
                    {ACTION_META[report.action]?.label || report.action}
                    <span className="ml-2 text-xs font-normal" style={{ color: "#8B98AC" }}>
                      {ACTION_META[report.action]?.desc}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed">{report.actionDetail}</p>
                </div>
              </div>

              {/* confidence + needsMore */}
              <div className="mt-4 flex flex-wrap items-start gap-4">
                <div>
                  <SectionLabel>Confidence</SectionLabel>
                  <div className="flex gap-1" role="img" aria-label={`Confidence: ${report.confidence}`}>
                    {CONFIDENCE_ORDER.map((lvl, i) => {
                      const active = CONFIDENCE_ORDER.indexOf(report.confidence) >= i;
                      return <div key={lvl} className="h-2 w-8 rounded-sm" style={{ background: active ? "#4FD6B8" : "#22304C" }} />;
                    })}
                  </div>
                  <div className="mt-1 text-xs" style={{ color: "#8B98AC", fontFamily: "ui-monospace, Menlo, monospace" }}>
                    {report.confidence}
                  </div>
                </div>
                {report.needsMore && (
                  <div className="min-w-0 flex-1">
                    <SectionLabel>Would raise confidence</SectionLabel>
                    <p className="text-xs leading-relaxed" style={{ color: "#8B98AC" }}>
                      {report.needsMore}
                    </p>
                  </div>
                )}
              </div>

              {/* footer actions */}
              <div className="mt-5 flex items-center gap-3 border-t pt-3" style={{ borderColor: "#1B2740" }}>
                <button
                  onClick={copyReport}
                  className="rounded-md border px-3 py-1.5 text-xs"
                  style={{ borderColor: "#22304C", color: "#EAF0FA" }}
                >
                  {copied ? "Copied" : "Copy as Markdown"}
                </button>
                <button
                  onClick={() => setShowJson(!showJson)}
                  className="text-xs underline-offset-2 hover:underline"
                  style={{ color: "#8B98AC" }}
                >
                  {showJson ? "Hide raw JSON" : "Show raw JSON"}
                </button>
              </div>
              {showJson && (
                <pre
                  className="mt-3 overflow-x-auto rounded-md border p-3 text-xs leading-relaxed"
                  style={{
                    borderColor: "#22304C",
                    background: "#0A1020",
                    color: "#8B98AC",
                    fontFamily: "ui-monospace, Menlo, monospace",
                  }}
                >
                  {JSON.stringify(report, null, 2)}
                </pre>
              )}
            </div>
          )}
        </section>
      </main>

      {/* ── Severity legend / footer ── */}
      <footer className="mx-auto max-w-6xl px-5 pb-10">
        <div className="rounded-lg border p-4" style={{ borderColor: "#1B2740", background: "#0C1428" }}>
          <SectionLabel>Severity scale — worst case last</SectionLabel>
          <div className="grid gap-3 sm:grid-cols-4">
            {["COSMETIC", "DEGRADED", "BREAKING", "CORRUPTING"].map((k) => (
              <div key={k}>
                <div
                  className="text-xs font-semibold uppercase"
                  style={{ color: SEVERITY_META[k].color, letterSpacing: "0.1em", fontFamily: "ui-monospace, Menlo, monospace" }}
                >
                  {SEVERITY_META[k].label}
                </div>
                <div className="mt-0.5 text-xs leading-relaxed" style={{ color: "#8B98AC" }}>
                  {SEVERITY_META[k].desc}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs" style={{ color: "#556279" }}>
            Months 1–3 of this series were reactive — you paste, the tool responds. PipelinePulse watches, diagnoses, and
            recommends before anyone notices the dashboard is wrong. Free · no signup · open source.
          </p>
        </div>
      </footer>
    </div>
  );
}
