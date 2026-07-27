#!/usr/bin/env node
/**
 * Manual stall probe — exercises plugin path without full OpenCode TUI.
 * Usage:
 *   node scripts/manual-stall-probe.mjs              # report-only
 *   node scripts/manual-stall-probe.mjs --recover     # abort-resume-parent
 */
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

// Load compiled dist
const { resolveOptions } = await import(pathToFileURL(path.join(root, "dist/config.js")).href);
const { createState } = await import(pathToFileURL(path.join(root, "dist/state.js")).href);
const { createHooks } = await import(pathToFileURL(path.join(root, "dist/hooks.js")).href);
const { stopIdleHeartbeat } = await import(pathToFileURL(path.join(root, "dist/heartbeat.js")).href);

const recover = process.argv.includes("--recover");
const action = recover ? "abort-resume-parent" : "report";

const calls = [];
const lines = [];
const sessions = new Map([
  ["parent-1", { id: "parent-1", status: "idle" }],
  ["child-1", { id: "child-1", parentID: "parent-1", status: "busy" }],
  ["child-B", { id: "child-B", parentID: "parent-1", status: "busy" }],
]);

const client = {
  session: {
    get: async ({ path: p }) => {
      calls.push({ op: "get", id: p.id });
      const s = sessions.get(p.id);
      return s
        ? { data: { id: s.id, parentID: s.parentID, title: s.id, projectID: "p", directory: ".", version: "0", time: { created: 0, updated: 0 } } }
        : { data: undefined, error: true };
    },
    abort: async ({ path: p }) => {
      calls.push({ op: "abort", id: p.id });
      const s = sessions.get(p.id);
      if (s) s.status = "idle";
      return { data: true };
    },
    prompt: async ({ path: p, body }) => {
      calls.push({ op: "prompt", id: p.id, body });
      return { data: {} };
    },
    promptAsync: async ({ path: p, body }) => {
      calls.push({ op: "promptAsync", id: p.id, body });
      return { data: {} };
    },
  },
};

const options = resolveOptions({
  stallMs: 2000,
  abortWaitMs: 500,
  childStallAction: action,
  intervalMs: 60_000,
  maxStallRecoveries: 2,
});

const state = createState(options, {
  write: (line) => {
    lines.push(line.trim());
    return true;
  },
  onceDrain: () => {},
  now: () => Date.now(),
});

const hooks = createHooks({ client }, state);

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseHeartbeats() {
  return lines.map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

console.log(`\n=== Manual stall probe (childStallAction=${action}) ===\n`);

// Seed child A + B
await hooks.event({
  event: {
    type: "session.created",
    properties: { info: { id: "child-1", parentID: "parent-1" } },
  },
});
await hooks.event({
  event: {
    type: "session.created",
    properties: { info: { id: "child-B", parentID: "parent-1" } },
  },
});
await hooks.event({
  event: {
    type: "session.status",
    properties: { sessionID: "child-1", status: { type: "busy" } },
  },
});
await hooks.event({
  event: {
    type: "session.status",
    properties: { sessionID: "child-B", status: { type: "busy" } },
  },
});

// Keep B noisy so only A stalls
const noisy = setInterval(() => {
  hooks.event({
    event: {
      type: "message.part.updated",
      properties: { part: { sessionID: "child-B" } },
    },
  });
}, 400);

console.log("Waiting ~2.5s for child-1 stall (child-B kept noisy)...");
await wait(2500);
clearInterval(noisy);
// allow recovery async to finish
await wait(800);

stopIdleHeartbeat(state);

const hbs = parseHeartbeats();
const stalls = hbs.filter((h) => h.properties?.trigger === "stall");
const recoveries = hbs.filter((h) => h.properties?.trigger === "stall.recovery");
const aborts = calls.filter((c) => c.op === "abort");
const prompts = calls.filter((c) => c.op === "prompt" || c.op === "promptAsync");

console.log("\n--- Results ---");
console.log("stall heartbeats:", stalls.map((s) => ({
  sessionID: s.properties.sessionID,
  parentID: s.properties.parentID,
  trigger: s.properties.trigger,
})));
console.log("recovery heartbeats:", recoveries.map((s) => ({
  sessionID: s.properties.sessionID,
  recoveryAction: s.properties.recoveryAction,
  attempt: s.properties.recoveryAttempt,
  error: s.properties.error,
})));
console.log("client.abort calls:", aborts);
console.log("client.prompt* calls:", prompts.map((p) => ({
  op: p.op,
  id: p.id,
  textPreview: p.body?.parts?.[0]?.text?.slice(0, 120),
})));

// Assertions for exit code
let ok = true;
const fail = (msg) => {
  console.error("FAIL:", msg);
  ok = false;
};

if (!stalls.some((s) => s.properties.sessionID === "child-1")) {
  fail("expected stall for child-1");
}
if (stalls.some((s) => s.properties.sessionID === "child-B")) {
  fail("child-B should NOT stall (was noisy)");
}
if (recover) {
  if (!aborts.some((a) => a.id === "child-1")) fail("expected abort(child-1)");
  if (aborts.some((a) => a.id === "child-B")) fail("must not abort child-B");
  if (!prompts.some((p) => p.id === "parent-1")) fail("expected prompt on parent-1");
  if (prompts.some((p) => p.id === "child-1")) fail("must not prompt child directly");
  const text = prompts.find((p) => p.id === "parent-1")?.body?.parts?.[0]?.text ?? "";
  if (!text.includes("task_id: child-1")) fail("parent nudge missing task_id: child-1");
} else {
  if (aborts.length) fail("report mode must not abort");
  if (prompts.length) fail("report mode must not prompt");
}

console.log(ok ? "\nPASS ✓\n" : "\nFAIL ✗\n");
process.exit(ok ? 0 : 1);
