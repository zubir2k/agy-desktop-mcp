#!/usr/bin/env node
// agy-desktop-mcp: talks to the running Antigravity Desktop language server
// via ConversationService (Connect HTTP+JSON). Tools: list, status, read, create, send, ask.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const HOME = os.homedir();
// Optional fallback credentials file (see env.example.json). Live daemon hub files are tried first.
const ENV_PATH = process.env.AGY_DESKTOP_ENV || "";
const BRAIN_DIR =
  process.env.AGY_DESKTOP_BRAIN || path.join(HOME, ".gemini", "antigravity", "brain");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Re-read on every call: address and token change whenever Antigravity restarts.
function loadEnv() {
  if (!ENV_PATH) throw new Error("AGY_DESKTOP_ENV is not set");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(ENV_PATH, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read ${ENV_PATH}: ${e.message}`);
  }
  const address = raw.ANTIGRAVITY_LS_ADDRESS;
  const token = raw.ANTIGRAVITY_CSRF_TOKEN;
  if (!address || !token) throw new Error("env.json is missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN");
  return { address, token };
}

const DAEMON_DIR =
  process.env.AGY_DESKTOP_DAEMON || path.join(HOME, ".gemini", "antigravity", "daemon");
const LS_EXE =
  process.env.AGY_DESKTOP_LS_EXE ||
  path.join(HOME, "AppData", "Local", "Programs", "antigravity", "resources", "bin", "language_server.exe");

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: "127.0.0.1", port, timeout: 500 });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("timeout", () => { s.destroy(); resolve(false); });
    s.once("error", () => resolve(false));
  });
}

// Live connection candidates: Antigravity's daemon hub files first (always fresh), env.json as fallback.
async function candidates() {
  const out = [];
  try {
    const files = fs.readdirSync(DAEMON_DIR)
      .filter((f) => /^hub_.*\.json$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(DAEMON_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(DAEMON_DIR, f), "utf8"));
        const port = Number(d.httpPort || 0);
        const token = String(d.csrfToken || "").trim();
        if (port && token && (await portOpen(port))) out.push({ address: `localhost:${port}`, token, source: "daemon" });
      } catch { /* skip unreadable hub file */ }
    }
  } catch { /* no daemon dir */ }
  try { out.push({ ...loadEnv(), source: "env.json" }); } catch { /* no env.json */ }
  return out;
}

async function rpc(method, body = {}) {
  const cands = await candidates();
  if (!cands.length) throw new Error("No Antigravity connection found (no live daemon hub file and no usable env.json). Is Antigravity Desktop running?");
  let lastErr;
  for (const { address, token, source } of cands) {
    let res;
    try {
      res = await fetch(`http://${address}/product.v1.ConversationService/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-antigravity-csrf-token": token },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      lastErr = new Error(`Cannot reach Antigravity at ${address} via ${source} (${e.cause?.code || e.message})`);
      continue;
    }
    const text = await res.text();
    if ([401, 403, 404].includes(res.status)) {
      lastErr = new Error(`${method} rejected via ${source}: HTTP ${res.status} ${text.slice(0, 200)}`);
      continue;
    }
    if (!res.ok) throw new Error(`${method} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }
  throw lastErr;
}

function runLs(args, env) {
  return new Promise((resolve) => {
    const p = spawn(LS_EXE, args, { env, windowsHide: true });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill(), 30000);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message) }); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}
const brief = (c) => ({
  id: c.id,
  title: c.annotations?.title || c.state?.summary || "",
  runState: c.state?.runState,
  updated: c.state?.updateTime,
  pinned: c.annotations?.pinned || false,
  archived: c.annotations?.archived || false,
  tags: c.annotations?.tags || c.metadata?.tags || [],
});
const ok = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });

const server = new McpServer({ name: "agy-desktop-mcp", version: "0.3.1" });

server.tool(
  "desktop_list",
  "List conversations in the Antigravity Desktop sidebar (metadata only, no message content), most recent first.",
  {
    pageSize: z.number().int().min(1).max(100).default(20).describe("Maximum number of conversations to return (1-100)."),
    includeArchived: z.boolean().default(false).describe("Include archived conversations in the list."),
  },
  async ({ pageSize, includeArchived }) => {
    try {
      const r = await rpc("ListConversations", { pageSize, includeArchived });
      return ok({ conversations: (r.conversations || []).map(brief), nextPageToken: r.nextPageToken || null });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "desktop_status",
  "Poll a Desktop conversation's live runState (RUN_STATE_IDLE, RUN_STATE_RUNNING, RUN_STATE_CANCELLING) and auto-summary via RPC. Does not read transcript messages.",
  {
    conversationId: z.string().regex(UUID).describe("Target Desktop conversation UUID."),
  },
  async ({ conversationId }) => {
    try {
      const r = await rpc("GetConversation", { conversationId });
      const c = r.conversation || r;
      return ok({ ...brief(c), summary: c.state?.summary || "" });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "desktop_read",
  "Read past user inputs and agent replies from a Desktop conversation's local transcript.jsonl on disk. Read-only; use desktop_status if you only need live runState.",
  {
    conversationId: z.string().regex(UUID).describe("Target Desktop conversation UUID."),
    maxSteps: z.number().int().min(1).max(50).default(10).describe("Maximum number of most recent message steps to return (1-50)."),
    maxChars: z.number().int().min(100).max(8000).default(2000).describe("Maximum characters per message before truncation (100-8000)."),
  },
  async ({ conversationId, maxSteps, maxChars }) => {
    try {
      const file = path.join(BRAIN_DIR, conversationId, ".system_generated", "logs", "transcript.jsonl");
      if (!fs.existsSync(file)) throw new Error(`No transcript at ${file}. If this conversation was started by the agy CLI it lives under .gemini\\antigravity-cli instead.`);
      const rows = [];
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line);
          const content = (o.content || "").trim();
          if (!content) continue;
          rows.push({ step: o.step_index, type: o.type, at: (o.created_at || "").slice(0, 19), content: content.length > maxChars ? content.slice(0, maxChars) + " …[truncated]" : content });
        } catch { /* skip malformed line */ }
      }
      return ok({ conversationId, totalMessages: rows.length, messages: rows.slice(-maxSteps) });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "desktop_create",
  "Create a new conversation in the Antigravity Desktop window list. With no prompt it is created empty and idle; with a prompt, the agent starts running immediately (uses model quota).",
  {
    title: z.string().min(1).max(120).optional().describe("Optional display title shown in the Desktop sidebar."),
    prompt: z.string().min(1).max(8000).optional().describe("Optional initial prompt; if set, starts an agent run immediately."),
    model: z.enum(["flash_lite", "flash", "pro"]).optional().describe("Model tier for the initial run (defaults to flash)."),
    tags: z.array(z.string().max(40)).max(10).optional().describe("Optional metadata tags for the conversation."),
  },
  async ({ title, prompt, model, tags }) => {
    try {
      const body = {};
      if (title) body.title = title;
      if (model) body.model = model;
      if (tags?.length) body.tags = tags;
      if (prompt) body.prompt = [{ text: prompt }];
      const r = await rpc("CreateConversation", body);
      const c = r.conversation || r;
      return ok({ created: brief(c), startedRun: Boolean(prompt) });
    } catch (e) { return fail(e); }
  }
);

function transcriptRows(conversationId) {
  const file = path.join(BRAIN_DIR, conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(file)) return null;
  const rows = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      rows.push({ step: Number(o.step_index), type: o.type, content: (o.content || "").trim() });
    } catch { /* skip malformed line */ }
  }
  return rows;
}

async function sendToConversation(conversationId, message) {
  const prompt = `[Message from Claude via agy-desktop-mcp]\n${message}`;
  const cands = await candidates();
  if (!cands.length) throw new Error("No Antigravity connection found. Is Antigravity Desktop running?");
  let last = "";
  for (const c of cands) {
    const env = { ...process.env, ANTIGRAVITY_LS_ADDRESS: c.address, ANTIGRAVITY_CSRF_TOKEN: c.token };
    const r = await runLs(["agentapi", "send-message", conversationId, prompt], env);
    const clean = (s) => String(s).split(c.token).join("<redacted>").trim();
    if (r.code === 0 && !/"error"/i.test(r.out)) return { via: c.source, output: clean(r.out).slice(0, 500) };
    last = `via ${c.source}: code=${r.code} stdout=${clean(r.out).slice(0, 300)} stderr=${clean(r.err).slice(0, 300)}`;
  }
  throw new Error(`send-message failed (${last})`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

server.tool(
  "desktop_send",
  "Send a message into an EXISTING, already-run Antigravity Desktop conversation and start an agent run (uses model quota). By default waits for the agent to finish and returns its reply (set wait=false to return immediately after queuing). Requires confirm=true.",
  {
    conversationId: z.string().regex(UUID).describe("Target Desktop conversation UUID (must have run at least once)."),
    message: z.string().min(1).max(8000).describe("Message text to send to the Desktop agent."),
    confirm: z.literal(true).describe("Must be true to confirm sending a message and consuming model quota."),
    wait: z.boolean().default(true).describe("If true (default), wait for RUN_STATE_IDLE and return the agent's reply; if false, return immediately after queuing."),
    timeoutSeconds: z.number().int().min(5).max(600).default(120).describe("Max seconds to wait for a reply when wait=true (5-600)."),
    maxChars: z.number().int().min(200).max(20000).default(4000).describe("Max characters of reply text to return when wait=true (200-20000)."),
  },
  async ({ conversationId, message, wait, timeoutSeconds, maxChars }) => {
    try {
      if (!wait) {
        const { via, output } = await sendToConversation(conversationId, message);
        return ok({ sent: true, via, output });
      }
      const before = transcriptRows(conversationId);
      if (!before) {
        throw new Error(
          "This conversation has no transcript yet (it has never run), so a sent message would stay undelivered. " +
            "Start it with desktop_create and a prompt instead."
        );
      }
      const baseline = before.reduce((m, r) => (Number.isFinite(r.step) && r.step > m ? r.step : m), -1);
      const { via } = await sendToConversation(conversationId, message);

      const deadline = Date.now() + timeoutSeconds * 1000;
      let idleStreak = 0;
      let replies = [];
      while (Date.now() < deadline) {
        await sleep(2000);
        const rows = transcriptRows(conversationId) || [];
        replies = rows.filter((r) => r.step > baseline && r.type === "PLANNER_RESPONSE" && r.content);
        let state = "";
        try {
          const r = await rpc("GetConversation", { conversationId });
          state = (r.conversation || r).state?.runState || "";
        } catch { /* transient; try again */ }
        // done = a new agent reply exists AND the run has been idle for two consecutive polls
        idleStreak = replies.length && state === "RUN_STATE_IDLE" ? idleStreak + 1 : 0;
        if (idleStreak >= 2) break;
      }
      const timedOut = idleStreak < 2;
      let text = replies.map((r) => r.content).join("\n\n");
      if (text.length > maxChars) text = text.slice(0, maxChars) + " …[truncated]";
      return ok({ conversationId, via, finished: !timedOut, timedOut, reply: text || null });
    } catch (e) { return fail(e); }
  }
);

await server.connect(new StdioServerTransport());
