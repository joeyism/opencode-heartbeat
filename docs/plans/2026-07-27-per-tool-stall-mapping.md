# Per-Tool Stall Mapping (`toolStallMsByTool`) + Keepalive Fix — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Detect hung **fast** tools (`glob` / `grep` / `read`, etc.) via an explicit per-tool stall map, abort-resume child sessions when configured, without treating long `bash` (e.g. `npm install`) as hung at 60s — and without tool keepalive masking stalls.

**Architecture:** (1) Keepalive continues to emit `tool.running` heartbeats but **never** calls `noteProgress`. (2) Stall budget is `effectiveStallMs(session)` = if the session has any in-flight tools that appear in `toolStallMsByTool`, use the **minimum** mapped ms among those active tools; else use global `stallMs` only when there is **no** unmapped in-flight tool blocking the short fuse — see rules below. (3) Recovery unchanged: stall → optional `abort-resume-parent` → abort child → nudge parent with `task_id`.

**Tech Stack:** TypeScript, Vitest, existing `createPluginHarness` / `createFakeClient` / injectable `HeartbeatRuntime`. Prefer real timers for integration; fake timers for exact boundaries. **No `vi.mock` of `src/*`.**

**Evidence this targets (eval 2026-07-24/25):** hangs were tools stuck `status=running` (`glob`, `grep`, `read`), not proven bare provider stream stalls. Long `bash` must not share the short fuse.

**Baseline:** `npm test` → 119 green. Child stall recovery already exists (`sessions.ts`, `recover.ts`, `childStallAction`).

---

## Design lock-ins

### Stall clock — what counts as progress

| Event | Resets `lastProgressAt`? |
|-------|---------------------------|
| `session.status` → busy (edge) | Yes |
| message/stream parts for session | Yes |
| `tool.execute.before` | Yes (once at start) |
| `tool.execute.after` | Yes |
| Keepalive `tool.running` interval | **No** |
| Our own heartbeat writes | **No** |

### Effective stall budget

```ts
/**
 * Returns the stall budget (ms) for a busy session, or null if stall
 * should not arm purely from tool silence (unmapped tools in flight).
 */
function effectiveStallBudget(state: HeartbeatState, sessionID: string): number | null {
  const active = activeToolsForSession(state, sessionID); // from state.activeTools
  if (active.length === 0) {
    return state.options.stallMs; // stream / model silence
  }

  const mapped = active
    .map((t) => state.options.toolStallMsByTool[normalizeToolName(t.tool)])
    .filter((ms): ms is number => ms !== undefined);

  if (mapped.length > 0) {
    // Strictest fuse among mapped active tools (glob+grep both hung → min)
    return Math.min(...mapped);
  }

  // Only unmapped tools in flight (e.g. bash npm install):
  // do NOT stall on tool silence alone — wait for after/stream progress
  // or worker wall timeout outside this plugin.
  return null;
}
```

**Arming rules:**

- If `effectiveStallBudget` returns `number` → arm/rearm timer from `lastProgressAt` with that budget.
- If `null` (only unmapped tools running) → **disarm** stall watch for that session (or don't arm). When last unmapped tool gets `after`, re-evaluate (likely arm with `stallMs` if still busy and quiet).
- Mixed active tools: `glob` (mapped 60s) + `bash` (unmapped) → **still use min(mapped) = 60s**. Rationale: a hung glob should not be excused because bash also started. Document this.
- Optional escape hatch later: `unmappedToolBlocksFastStall: true` default false — **out of scope**; mixed = fast fuse wins.

### Tool name normalization

```ts
function normalizeToolName(tool: string): string {
  return tool.trim().toLowerCase();
}
```

Config keys are matched case-insensitively after normalize. Unknown tools → unmapped.

### Default map (library defaults)

Ship sensible defaults matching observed OpenCode tool names from eval sessions:

```ts
export const DEFAULT_TOOL_STALL_MS_BY_TOOL: Record<string, number> = {
  glob: 60_000,
  grep: 60_000,
  read: 60_000,
  list: 60_000,       // if present in runtime
  // intentionally NO bash, edit, write, etc.
};
```

User can override/extend via options merge:

```ts
toolStallMsByTool: {
  ...DEFAULT_TOOL_STALL_MS_BY_TOOL,
  ...userNormalizedMap(options.toolStallMsByTool),
}
```

Empty user map `{}` means **clear defaults** or **keep defaults**?  
**Lock-in:** omit key → defaults; pass `toolStallMsByTool: {}` → **no mapped tools** (disable fast-tool stalls); pass partial → defaults **overridden per key**, other defaults remain unless `toolStallMsByToolMode: "replace" | "merge"` .

Simpler lock-in for v1:

| Input | Result |
|-------|--------|
| `undefined` | use `DEFAULT_TOOL_STALL_MS_BY_TOOL` |
| `{ grep: 30_000 }` | defaults merged, `grep` → 30s |
| `{ bash: 600_000 }` | defaults + bash 10 min (bash becomes mapped) |
| Explicit disable defaults | `toolStallMsByTool: { glob: 0 }` invalid → clamp; use `disableDefaultToolStalls: true` + custom map |

Even simpler v1:

- Always start from defaults.
- User map **merges** (user wins on key conflict).
- To disable a default tool, set that key to a very large number or add `toolStallMsByTool: { glob: null }` — support `null` to **unmap** default.

```ts
// user: { glob: null, bash: 600_000 }
// result: no glob mapping, bash 600s, grep/read/list still default
```

### Keepalive

```ts
// ensureKeepaliveTimer — REMOVE noteProgress
requestHeartbeat(state, state.lastRunningSignal); // only
```

### abort-resume-parent

Unchanged. Still opt-in via `childStallAction`. Example config uses 60s map + abort-resume.

### Parallel plugin

Docs only: abort may unblock `session.prompt`; scheduler retry separate; parent nudge for TUI task path; eval must load plugin in workspace `opencode.json`.

---

## Mocking policy

| Allowed | Forbidden |
|---------|-----------|
| `createFakeClient` + flags (`failAbort`, pending prompt until abort) | `vi.mock("../src/...")` |
| `runtimeOverrides` (write capture, now, timers) | Mocking recover internals |
| `vi.useFakeTimers()` for unit boundaries | Real OpenCode server / network |
| Real `setTimeout` in integration tests | |

---

## File layout (delta)

| File | Role |
|------|------|
| `src/types.ts` | `toolStallMsByTool?: Record<string, number \| null>` |
| `src/config.ts` | Defaults, merge, normalize, clamp ms ≥ 1000; null unmaps |
| `src/tools.ts` **new** | `normalizeToolName`, `activeToolsForSession`, `effectiveStallBudget` |
| `src/sessions.ts` | Use budget; `null` → disarm; always reschedule on arm |
| `src/heartbeat.ts` | Remove keepalive `noteProgress`; on finishTool re-arm stall via exported hook |
| `src/hooks.ts` | before/after still `noteProgress`; after finish call `rearmStallWatch` |
| `tests/helpers/plugin-harness.ts` | Inject client; `output: "none"` + capture lines; optional clock |
| `tests/helpers/fake-client.ts` | Pending prompt until abort; failAbort/failPrompt flags |
| `tests/config.test.ts` | Map merge / null / clamp |
| `tests/tools-budget.test.ts` **new** | Pure budget unit tests |
| `tests/tool-stall-integration.test.ts` **new** | Real-timer A1 repro, bash long, mixed tools |
| `tests/stall-integration.test.ts` | Ensure existing still pass; add cross-links if needed |
| `tests/worker-await-abort.test.ts` **new** | prompt waiter unblocked by abort |
| `README.md` + `opencode.json` | Document map + example |

---

## Test matrix (every row = a named test)

### A. Config

| ID | Case | Expected |
|----|------|----------|
| A1 | no options | default map has glob/grep/read/list @ 60000 |
| A2 | `{ toolStallMsByTool: { grep: 30_000 } }` | grep 30s, glob still 60s |
| A3 | `{ toolStallMsByTool: { Glob: 15_000 } }` | key normalizes → glob 15s |
| A4 | `{ toolStallMsByTool: { glob: null } }` | glob unmapped; grep remains |
| A5 | `{ toolStallMsByTool: { glob: 500 } }` | clamped to 1000 |
| A6 | `{ toolStallMsByTool: { bash: 600_000 } }` | bash mapped 600s + defaults |
| A7 | invalid non-object map | ignored → defaults |
| A8 | `childStallAction: "abort-resume-parent"` | preserved |

### B. Pure budget helper (`effectiveStallBudget`)

| ID | Case | Expected |
|----|------|----------|
| B1 | no active tools | `stallMs` |
| B2 | active glob only | map[glob] |
| B3 | active bash only (unmapped) | `null` |
| B4 | active glob + grep (60s, 30s) | `30_000` (min) |
| B5 | active glob + bash | `map[glob]` (fast wins) |
| B6 | active bash + edit unmapped | `null` |
| B7 | after glob finishes, only bash left | `null` |
| B8 | tool name `Grep` normalizes | mapped |

### C. Keepalive must not mask (A1 root bug)

| ID | Case | Expected |
|----|------|----------|
| C1 | busy + glob before; intervalMs=100; wait > glob budget | **stall** + abort if configured |
| C2 | same; keepalive lines include `tool.running` | ≥1 before stall |
| C3 | glob before + after before deadline | no stall |
| C4 | stream-only busy (no tools); wait stallMs | stall |
| C5 | bash before only; wait 2× stallMs | **no** stall (unmapped) |
| C6 | bash before; wait; bash after; then silence stallMs | stall after after |

### D. Per-tool integration (real timers)

| ID | Case | Expected |
|----|------|----------|
| D1 | **A1 repro:** child + glob hung | stall @ ~map[glob], abort+parent nudge |
| D2 | **A1 dual:** glob+grep both before, no after | stall @ min(map) |
| D3 | **npm install:** bash only, 1.5s with budgets glob=200ms stallMs=200ms | no stall within 1.5s |
| D4 | read hung | stalls at map[read] |
| D5 | custom map only bash 300ms; bash hung | stalls (user mapped bash) |
| D6 | sibling A glob hung, B message noise | only A aborted |
| D7 | waitingForUser during hung glob | no stall until cleared, then can stall |
| D8 | report-only action | stall heartbeat, no abort |
| D9 | abort-resume max recoveries | stops after N |
| D10 | mixed glob+bash | stalls on glob budget (fast wins) |

### E. Recovery / fake client (no module mocks)

| ID | Case | Expected |
|----|------|----------|
| E1 | abort then promptAsync parent with task_id | order + text |
| E2 | abort fails (flag) | inFlight cleared; error path |
| E3 | no parentID, get returns parent | works |
| E4 | no parentID, get fails | no abort |
| E5 | primary session | no abort |
| E6 | double onStall | single recovery |

### F. Worker-await model

| ID | Case | Expected |
|----|------|----------|
| F1 | `prompt(worker)` pending until `abort(worker)` | promise settles |
| F2 | full hook path hung glob → abort → pending prompt settles | integration |

### G. armStallWatch correctness

| ID | Case | Expected |
|----|------|----------|
| G1 | progress event reschedules deadline (not stuck on old timer) | stall only after full budget from **last** progress |
| G2 | tool after switches budget from mapped→stallMs/null correctly | rearm on finishTool |
| G3 | unmapped tool start disarms existing stream stall timer | no false stall mid-bash |

### H. Docs

| ID | Case | Expected |
|----|------|----------|
| H1 | README: keepalive, map, null unmap, mixed tools, bash, parallel notes | review |
| H2 | opencode.json example with map + abort-resume @ 60s | file |

---

## Pitfalls (must be tested or documented)

| Pitfall | Coverage |
|---------|----------|
| Keepalive noteProgress masks hung glob | C1 |
| npm install false positive at 60s | C5 D3 |
| Wrong tool name casing | A3 B8 |
| Dual hung glob+grep | B4 D2 |
| glob+bash mixed | B5 D10 |
| Unmapped-only silence never stalls via heartbeat | C5 + docs (wall timeout) |
| armStallWatch early-return stale timer | G1 |
| finishTool doesn't rearm | G2 G3 |
| Default map surprise | A1 docs |
| null unmap | A4 |
| Parent nudge ≠ scheduler retry | README |
| Plugin not in workspace | README |
| vi.mock hides bugs | policy |

---

### Task 1: Config — `toolStallMsByTool` merge / normalize / null

**Files:**
- Modify: `src/types.ts`, `src/config.ts`
- Test: `tests/config.test.ts`

**Step 1: Failing tests A1–A8**

```ts
import { DEFAULT_TOOL_STALL_MS_BY_TOOL } from "../src/config.js";

it("A1: default map includes glob/grep/read", () => {
  const o = resolveOptions();
  expect(o.toolStallMsByTool.glob).toBe(60_000);
  expect(o.toolStallMsByTool.grep).toBe(60_000);
  expect(o.toolStallMsByTool.read).toBe(60_000);
  expect(o.toolStallMsByTool.bash).toBeUndefined();
});

it("A2: user partial merge overrides one key", () => {
  const o = resolveOptions({ toolStallMsByTool: { grep: 30_000 } });
  expect(o.toolStallMsByTool.grep).toBe(30_000);
  expect(o.toolStallMsByTool.glob).toBe(60_000);
});

it("A3: normalizes tool key case", () => {
  const o = resolveOptions({ toolStallMsByTool: { Glob: 15_000 } as any });
  expect(o.toolStallMsByTool.glob).toBe(15_000);
  expect(o.toolStallMsByTool.Glob).toBeUndefined();
});

it("A4: null unmaps default tool", () => {
  const o = resolveOptions({ toolStallMsByTool: { glob: null } });
  expect(o.toolStallMsByTool.glob).toBeUndefined();
  expect(o.toolStallMsByTool.grep).toBe(60_000);
});

it("A5: clamps per-tool ms to min 1000", () => {
  expect(resolveOptions({ toolStallMsByTool: { glob: 50 } }).toolStallMsByTool.glob).toBe(1000);
});
```

**Step 2:** `npm test -- tests/config.test.ts` → FAIL

**Step 3: Implement**

```ts
// types
toolStallMsByTool?: Record<string, number | null | undefined>;

// ResolvedOptions
toolStallMsByTool: Record<string, number>; // only positive entries

// config
export const DEFAULT_TOOL_STALL_MS_BY_TOOL = { glob: 60_000, grep: 60_000, read: 60_000, list: 60_000 };

function resolveToolStallMap(input?: Record<string, number | null | undefined>): Record<string, number> {
  const out: Record<string, number> = { ...DEFAULT_TOOL_STALL_MS_BY_TOOL };
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input)) {
    const key = k.trim().toLowerCase();
    if (!key) continue;
    if (v === null || v === undefined) {
      delete out[key];
      continue;
    }
    if (!Number.isFinite(v)) continue;
    out[key] = Math.max(1_000, Math.floor(v));
  }
  return out;
}
```

**Step 4:** PASS → commit  
`feat(config): toolStallMsByTool defaults and merge with null unmap`

---

### Task 2: Pure budget module

**Files:**
- Create: `src/tools.ts`
- Create: `tests/tools-budget.test.ts`

**Step 1: Failing tests B1–B8**

```ts
import { createState } from "../src/state.js";
import { resolveOptions } from "../src/config.js";
import { effectiveStallBudget, activeToolsForSession } from "../src/tools.js";
import { startToolHeartbeat, finishToolHeartbeat } from "../src/heartbeat.js";

function stateWith(opts = {}) {
  return createState(resolveOptions({ output: "none", stallMs: 120_000, ...opts }), {
    write: () => true,
  });
}

it("B3: bash only → null", () => {
  const state = stateWith();
  startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "1" });
  expect(effectiveStallBudget(state, "s")).toBeNull();
});

it("B5: glob+bash → glob budget", () => {
  const state = stateWith();
  startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
  startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "2" });
  expect(effectiveStallBudget(state, "s")).toBe(60_000);
});
```

**Step 2: Implement `src/tools.ts`**

```ts
export function normalizeToolName(tool: string): string {
  return tool.trim().toLowerCase();
}

export function activeToolsForSession(state: HeartbeatState, sessionID: string): ActiveTool[] {
  return [...state.activeTools.values()].filter((t) => t.sessionID === sessionID);
}

export function effectiveStallBudget(state: HeartbeatState, sessionID: string): number | null {
  const active = activeToolsForSession(state, sessionID);
  if (active.length === 0) return state.options.stallMs;

  const mapped: number[] = [];
  for (const t of active) {
    const ms = state.options.toolStallMsByTool[normalizeToolName(t.tool)];
    if (ms !== undefined) mapped.push(ms);
  }
  if (mapped.length === 0) return null;
  return Math.min(...mapped);
}
```

**Step 3:** PASS → commit  
`feat: effectiveStallBudget for per-tool stall map`

---

### Task 3: Keepalive stops calling `noteProgress`

**Files:**
- Modify: `src/heartbeat.ts`
- Create: `tests/tool-stall-integration.test.ts` (C1–C2 first)

**Step 1: Failing C1** (real timers, short map)

```ts
it("C1: hung glob stalls despite keepalive", async () => {
  const { hooks, client, parseLines } = createPluginHarness({
    options: {
      output: "none",
      intervalMs: 100,
      stallMs: 5_000, // stream budget high so only tool path matters
      toolStallMsByTool: { glob: 500, grep: 500, read: 500, list: 500 },
      childStallAction: "abort-resume-parent",
      abortWaitMs: 30,
    },
  });
  // created child parentID, status busy, tool.execute.before glob
  await wait(900);
  expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
  expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
}, 5000);
```

**Today this FAILS** because keepalive refreshes progress.

**Step 2: Fix keepalive**

```ts
// remove noteProgress from ensureKeepaliveTimer body
requestHeartbeat(state, state.lastRunningSignal);
```

**Step 3:** C1 may still fail until Task 4 wires budget — if stall uses only stallMs=5000, hung glob would wait 5s from before. Set stallMs=500 too for C1 interim, or implement Task 4 same commit if needed.

**Prefer:** Task 3 only removes noteProgress; use stallMs=500 and glob in map 500 so either path stalls. Task 4 makes bash-null correct.

**Step 4:** commit  
`fix(heartbeat): keepalive must not reset stall progress`

---

### Task 4: Wire budget into `armStallWatch` + rearm on tool lifecycle

**Files:**
- Modify: `src/sessions.ts`
- Modify: `src/hooks.ts` / `src/heartbeat.ts` to call rearm
- Test: C3–C6, G1–G3, D3

**Step 1: Failing C5**

```ts
it("C5: hung bash (unmapped) does not stall on tool silence", async () => {
  const h = createPluginHarness({
    options: {
      output: "none",
      intervalMs: 100,
      stallMs: 400,
      // defaults map glob etc; bash unmapped
      childStallAction: "abort-resume-parent",
    },
  });
  // busy + bash before
  await wait(1000);
  expect(h.client.calls.some((c) => c.op === "abort")).toBe(false);
  expect(h.parseLines().some((p) => p.properties.trigger === "stall")).toBe(false);
}, 5000);
```

**Step 2: Implement sessions**

```ts
function armStallWatch(state, sessionID) {
  const session = get...;
  if (!session || session.status !== "busy" || session.waitingForUser) return;

  disarmStallWatch(state, session);

  const budget = effectiveStallBudget(state, sessionID);
  if (budget === null) {
    return; // unmapped tools only — do not arm
  }

  const remaining = budget - (state.runtime.now() - session.lastProgressAt);
  if (remaining <= 0) handleStall(...);
  else session.stallTimer = state.runtime.setTimeout(() => { ... handleStall }, remaining);
}

function handleStall(...) {
  // re-check budget null and actualElapsed >= budget
  const budget = effectiveStallBudget(...);
  if (budget === null) return;
  if (now - lastProgressAt < budget) { armStallWatch(...); return; }
  state.onStall?.(sessionID);
}
```

Export `rearmStallWatch = armStallWatch` and call from `finishToolHeartbeat` and `startToolHeartbeat` after activeTools update (hooks already noteProgress then start/finish — order:

```ts
// tool.execute.before
noteProgress(state, { sessionID });
startToolHeartbeat(state, input); // adds tool
rearmStallWatch(state, input.sessionID);

// tool.execute.after  
finishToolHeartbeat(...); // removes tool
noteProgress(...);
rearmStallWatch(...);
```

**Step 3:** Full related tests PASS → commit  
`feat(sessions): per-tool stall budget; disarm while only unmapped tools run`

---

### Task 5: Harness + fake-client upgrades

**Files:**
- `tests/helpers/plugin-harness.ts`
- `tests/helpers/fake-client.ts`
- `tests/helpers/harness.smoke.test.ts`

**Requirements:**

```ts
createPluginHarness({
  options,
  client?: FakeClient,  // inject shared client for F1
  seedSessions?,
})
// always capture lines via runtime write
// resolveOptions({ output: "none", ...options })
```

Fake client:

```ts
failAbort?: boolean
failPrompt?: boolean
// prompt(id) returns Promise that resolves when abort(id) called (or completePrompt)
pendingPromptResolvers: Map<string, Array<(v)=>void>>
```

**Tests:** smoke that inject works; prompt waits for abort.

**Commit:** `test: harness client inject and prompt-until-abort fake client`

---

### Task 6: Integration suite — A1, dual tools, bash, mixed, siblings

**Files:**
- `tests/tool-stall-integration.test.ts`

Implement D1, D2, D3, D4, D6, D8, D10 with real `wait()`.

```ts
async function seedBusyChild(hooks, id = "child", parent = "parent") {
  await hooks.event({ event: { type: "session.created", properties: { info: { id, parentID: parent } } } });
  await hooks.event({ event: { type: "session.status", properties: { sessionID: id, status: { type: "busy" } } } });
}
```

Use short ms in tests (300–800) for speed; production defaults stay 60s.

**Commit:** `test(stall): A1 hung-tool map, bash exemption, mixed tools`

---

### Task 7: Recovery edges + worker await (E*, F*)

**Files:**
- `tests/recover.test.ts` (prefer flags over vi.fn)
- `tests/worker-await-abort.test.ts`

F2 path:

```ts
const client = createFakeClient([...]);
const workerWait = client.session.prompt({ path: { id: "child" }, body: {} });
const h = createPluginHarness({ client, options: { ... abort-resume, glob: 300 } });
// drive hung glob via h.hooks
await wait(500);
await expect(workerWait).resolves.toBeTruthy();
expect(client.calls).toContainEqual abort + promptAsync parent
```

**Commit:** `test: recovery edges and abort unblocks prompt waiter`

---

### Task 8: Regression full suite

```bash
cd /Users/joey/Programming/node-playground/opencode-heartbeat
npm test
npm run build
```

Fix any breakage in existing `stall-integration.test.ts` (they use stall without tools — still valid; stream path uses stallMs).

If old tests assumed keepalive prevented stall with tools, update them.

**Commit** only if fixes needed.

---

### Task 9: README + opencode.json example

Document:

1. Keepalive ≠ progress  
2. `toolStallMsByTool` defaults + merge + `null` unmap  
3. Unmapped in-flight tools (bash) do not tool-stall  
4. Mixed mapped+unmapped → min(mapped)  
5. Example:

```json
{
  "plugin": [
    ["file:///Users/joey/Programming/node-playground/opencode-heartbeat/", {
      "intervalMs": 10000,
      "stallMs": 60000,
      "childStallAction": "abort-resume-parent",
      "maxStallRecoveries": 3,
      "abortWaitMs": 15000,
      "toolStallMsByTool": {
        "glob": 60000,
        "grep": 60000,
        "read": 60000,
        "list": 60000
      }
    }]
  ]
}
```

6. Parallel-builds interaction paragraph  
7. Eval must list plugin in workspace config  

**Commit:** `docs: per-tool stall map and abort-resume configuration`

---

### Task 10: Final checklist

```bash
npm test && npm run build
rg -n "toolStallMsByTool|effectiveStallBudget|C5:|D1|keepalive must not" tests/ src/
```

Manually confirm test IDs A–H represented.

---

## Example timelines (acceptance narrative)

### Hung glob (A1) — WITH design

```text
t=0   busy
t=1   tool.before glob     progress; budget=60s (map)
t=1…  keepalive tool.running every 10s  (no progress reset)
t=61  stall → abort child → nudge parent
```

### npm install — WITH design

```text
t=0   busy
t=1   tool.before bash     progress; budget=null → stall disarmed
t=1…180  install running, keepalive only
t=180 tool.after bash      progress; budget=stallMs again if still busy
```

### WITHOUT keepalive fix (today)

```text
glob before + keepalive noteProgress forever → never stall
```

---

## Out of scope (YAGNI)

- Generic single `toolStallMs` for all tools  
- Coupling to opencode-parallel-builds scheduler  
- Per-tool abort actions  
- Streaming tool-output progress  
- Changing library default `childStallAction` to abort-resume  
- OpenCode server e2e  

---

## Execution order

1. Config map  
2. Budget helper  
3. Keepalive fix  
4. Sessions wire-up + rearm  
5. Harness/fake-client  
6. Integration matrix  
7. Recover + worker-await  
8. Full regression  
9. Docs  
10. Verify  

**Each task: failing test → implement → pass → commit.**

---

## Supersedes

This plan **replaces** the generic-`toolStallMs` approach in  
`docs/plans/2026-07-27-tool-hang-stall-abort-resume.md`  
for stall budgeting. Keepalive fix and abort-resume testing intent carry over; do **not** implement blanket `toolStallMs`.
