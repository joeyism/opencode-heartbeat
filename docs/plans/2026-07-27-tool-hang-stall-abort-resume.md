> **SUPERSEDED** by `docs/plans/2026-07-27-per-tool-stall-mapping.md` (explicit `toolStallMsByTool` instead of blanket `toolStallMs`).

# Tool-Hang Stall Detection + Abort-Resume Reliability — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make child-session stall detection fire when a tool is stuck in `running` (the A1 `glob`/`grep` hang), keep `abort-resume-parent` reliable at ~1 minute, and prove with integration-style tests (fake client + real/fake timers — no module mocks) that recovery aborts the child and nudges the parent without being masked by tool keepalive.

**Architecture:** Stall clocks advance only on **real progress** (status→busy, message/stream events, `tool.execute.before`, `tool.execute.after`). Tool **keepalive** continues to emit `tool.running` heartbeats for external watchdogs but **must not** call `noteProgress`. Optional `toolStallMs` allows a longer threshold while a tool is in-flight (defaults to `stallMs`) so operators can tune “hung glob at 60s” vs “long npm install”. Recovery path stays: stall heartbeat → `abort(child)` → wait idle → `prompt(parent)` with `task_id`. No coupling to `opencode-parallel-builds` scheduler (document the interaction only).

**Tech Stack:** TypeScript, Vitest, existing `createPluginHarness` / `createFakeClient` / injectable `HeartbeatRuntime`, real timers for integration, fake timers for exact boundaries.

**Prerequisites already landed** (do not re-implement): child stall registry (`sessions.ts`), `recover.ts`, `childStallAction`, stall-integration basics, config options. Suite baseline: **119 tests green**.

**Design lock-ins (from eval postmortem 2026-07-24/25):**

| Decision | Choice |
|----------|--------|
| Root bug | `ensureKeepaliveTimer` calls `noteProgress` every `intervalMs` while any tool is `running` → stall never fires |
| Keepalive heartbeats | **Keep** emitting `tool.running` NDJSON |
| Keepalive vs stall clock | Keepalive **must not** reset `lastProgressAt` |
| `tool.execute.before` | **Does** count as progress (tool started) |
| `tool.execute.after` | **Does** count as progress (tool finished) |
| Hung tool (before, no after) | After `toolStallMs` with no other progress → **stall** |
| Default `stallMs` | Keep library default **120_000** (safe); example + user config use **60_000** |
| Default `childStallAction` | Keep **`report`** (opt-in abort); document tuple config for abort-resume |
| New `toolStallMs` | Optional; default **`= stallMs`**; min 1000; when any tool active for session, stall deadline uses `toolStallMs` from last real progress |
| Long legitimate tools | Operator raises `toolStallMs` (e.g. 600000); not special-cased by tool name in v1 |
| Primary sessions | Report stall only; never abort |
| Parent nudge | Existing resume template with `task_id: {{sessionID}}` |
| Parallel plugin retry | Out of scope to wire scheduler; document: abort may unblock `session.prompt` await → worker failed → scheduler retry; parent nudge is for TUI `task` path |
| Mocking | **Forbidden:** `vi.mock` of `src/*`. **Allowed:** `createFakeClient`, runtime injection, `vi.useFakeTimers`, extend fake-client with failure flags (prefer over `vi.fn` on methods) |

---

## File layout (delta)

| File | Change |
|------|--------|
| `src/types.ts` | Add `toolStallMs?: number` to options + resolved |
| `src/config.ts` | Resolve `toolStallMs` defaulting to `stallMs` |
| `src/heartbeat.ts` | **Remove** `noteProgress` from keepalive interval; keep `requestHeartbeat(tool.running)` |
| `src/sessions.ts` | Stall arming uses effective stall budget (`toolStallMs` if session has active tools — needs active-tool count or flag from heartbeat/state) |
| `src/state.ts` / types | Expose per-session or global active tool count already in `activeTools` Map — filter by sessionID |
| `src/hooks.ts` | No behavior change beyond relying on fixed keepalive; ensure before/after still noteProgress |
| `tests/helpers/plugin-harness.ts` | Support injectable clock (`now`, fake timers) + `output: "none"` or capture write |
| `tests/helpers/fake-client.ts` | Optional `abortError`, `promptError`, delayed idle-on-abort |
| `tests/config.test.ts` | `toolStallMs` defaults + clamps |
| `tests/heartbeat.test.ts` or new `tests/tool-keepalive-stall.test.ts` | Keepalive does not prevent stall |
| `tests/stall-integration.test.ts` | A1-repro + siblings + report-only + max recoveries with tools |
| `tests/recover.test.ts` | Extend edge cases without `vi.mock` of modules |
| `README.md` | Document tool hang behavior, `toolStallMs`, abort-resume config snippet at 60s |
| `opencode.json` | Already `stallMs: 60000` + abort-resume; add `toolStallMs: 60000` |

---

## Effective stall budget (implement exactly)

```ts
function effectiveStallMs(state: HeartbeatState, sessionID: string): number {
  const hasActiveTool = [...state.activeTools.values()].some(
    (t) => t.sessionID === sessionID
  );
  return hasActiveTool ? state.options.toolStallMs : state.options.stallMs;
}
```

Use `effectiveStallMs` inside `armStallWatch` / `handleStall` instead of bare `state.options.stallMs`.

When the last tool finishes (`finishToolHeartbeat`), if session still busy, **re-arm** stall watch so budget switches from `toolStallMs` back to `stallMs` without requiring a new message event.

---

## Test matrix (every row = named test)

### A. Config

| ID | Case | Expected |
|----|------|----------|
| A1 | omit `toolStallMs` | `toolStallMs === stallMs` (after resolve) |
| A2 | `stallMs: 60_000`, omit tool | both 60_000 |
| A3 | `toolStallMs: 500` | clamped to ≥ 1000 |
| A4 | `toolStallMs: 600_000`, `stallMs: 60_000` | tool 600k, stream 60k |
| A5 | invalid `childStallAction` | falls back to `report` |
| A6 | `childStallAction: "abort-resume-parent"` | preserved |

### B. Keepalive must not mask stalls (THE A1 BUG)

| ID | Case | Expected |
|----|------|----------|
| B1 | busy + `tool.execute.before` only; advance `stallMs` with keepalive firing | **stall** fires; abort if configured |
| B2 | same with `childStallAction: "report"` | stall heartbeat, **no** abort |
| B3 | keepalive still writes `tool.running` lines while tool active | ≥1 `tool.running` heartbeat before stall |
| B4 | `tool.execute.after` before deadline | **no** stall; clock resets |
| B5 | before → wait half toolStallMs → after → wait almost stallMs without tools | no stall until stream budget elapses after after |
| B6 | two tools same session overlapping; one after, one still running | still in tool budget until last after |
| B7 | tool on session A must not refresh progress on session B | B can stall independently |

### C. toolStallMs vs stallMs

| ID | Case | Expected |
|----|------|----------|
| C1 | `stallMs: 1000`, `toolStallMs: 3000`; busy+tool before; wait 1500ms | **no** stall yet |
| C2 | same; wait 3200ms | stall |
| C3 | no tools; busy; wait 1200ms | stall at stream budget (1000) |
| C4 | tool completes at 500ms; then silence; stall at stallMs from after (not toolStallMs) | stall ~1000ms after after |

### D. Recovery sequence (fake client, no module mocks)

| ID | Case | Expected |
|----|------|----------|
| D1 | abort-resume child | abort(child) then promptAsync(parent) with `task_id: child` |
| D2 | abort leaves child non-idle until abortWaitMs | still nudges parent after timeout |
| D3 | abort throws | recovery error heartbeat; no throw to hooks; inFlight cleared |
| D4 | promptAsync throws | error heartbeat; inFlight cleared |
| D5 | maxStallRecoveries exhausted | no further abort |
| D6 | concurrent double onStall | single recovery (inFlight guard) |
| D7 | parentID missing locally; session.get returns parent | abort+nudge works |
| D8 | parentID missing; get fails | no abort |
| D9 | primary (no parent) | no abort |
| D10 | action report | stall ok, no abort |

### E. Integration / real timers (A1 repro)

| ID | Case | Expected |
|----|------|----------|
| E1 | **A1 repro:** child busy → tool before `glob` → no after → wait toolStallMs+slack | stall + abort + parent nudge |
| E2 | A1 repro with progress message.part.updated every 400ms | no stall |
| E3 | sibling workers: A hung tool, B noisy parts | only A aborted |
| E4 | permission.ask waitingForUser during tool | no stall until waiting cleared |
| E5 | stallMs=1000 integration smoke still passes existing tests | no regression |

### F. Harness / worker-await simulation (integration, still no parallel-builds import)

| ID | Case | Expected |
|----|------|----------|
| F1 | Fake “worker runner” promises on `prompt` until `abort` | abort resolves/rejects waiter so caller can treat as failure and “retry” |
| F2 | After abort+nudge, parent call log has resume text | parent can re-dispatch (assert call shape only) |

Implement F1 by extending fake-client:

```ts
// prompt() returns a Promise that stays pending until abort(same id) or explicit completePrompt(id)
```

This models OpenCode unblocking `session.prompt` without mocking production modules.

### G. Docs / package config

| ID | Case | Expected |
|----|------|----------|
| G1 | README documents keepalive vs stall, toolStallMs, 60s abort-resume snippet | manual review |
| G2 | `opencode.json` example includes toolStallMs + abort-resume @ 60s | file content |

---

## Mocking policy (enforce in review)

| Allowed | Forbidden |
|---------|-----------|
| `createFakeClient` + failure flags | `vi.mock("../src/...")` |
| `runtimeOverrides` for write/now/timers | Mocking `recoverStalledChild` internals |
| `vi.useFakeTimers()` + harness clock | Hitting real network/OpenCode server |
| Real `setTimeout` in `stall-integration` | Snapshot LLM output |

Prefer adding `client.failAbort = true` over `client.session.abort = vi.fn()`.

---

### Task 1: Config — `toolStallMs`

**Files:**
- Modify: `src/types.ts`
- Modify: `src/config.ts`
- Test: `tests/config.test.ts`

**Step 1: Write failing tests**

```ts
it("defaults toolStallMs to stallMs", () => {
  const o = resolveOptions({ stallMs: 60_000 });
  expect(o.toolStallMs).toBe(60_000);
  expect(o.stallMs).toBe(60_000);
});

it("clamps toolStallMs to min 1000", () => {
  expect(resolveOptions({ toolStallMs: 50 }).toolStallMs).toBe(1000);
});

it("allows toolStallMs independent of stallMs", () => {
  const o = resolveOptions({ stallMs: 60_000, toolStallMs: 600_000 });
  expect(o.stallMs).toBe(60_000);
  expect(o.toolStallMs).toBe(600_000);
});
```

**Step 2: Run tests — expect FAIL** (property missing)

```bash
cd /Users/joey/Programming/node-playground/opencode-heartbeat && npm test -- tests/config.test.ts
```

**Step 3: Implement**

- Add `toolStallMs?: number` to `HeartbeatOptions` and `ResolvedOptions`
- In `resolveOptions`: `toolStallMs: normalizeMs(options?.toolStallMs, stallMs)`
- Add to `DEFAULT_OPTIONS` only if needed (resolved via stallMs is enough)

**Step 4: Run tests — expect PASS**

**Step 5: Commit**

```bash
git add src/types.ts src/config.ts tests/config.test.ts
git commit -m "feat(config): add toolStallMs defaulting to stallMs"
```

---

### Task 2: Harness clock + fake-client abort/prompt waiters

**Files:**
- Modify: `tests/helpers/plugin-harness.ts`
- Modify: `tests/helpers/fake-client.ts`
- Test: `tests/helpers/harness.smoke.test.ts` (extend)

**Step 1: Failing tests for harness features**

```ts
it("supports injected now + setTimeout for deterministic stalls", async () => {
  // create harness with controllable clock; busy child; advance exactly stallMs; expect stall
});

it("prompt waits until abort on same session id", async () => {
  const client = createFakeClient([{ id: "c", parentID: "p", status: "busy" }]);
  const p = client.session.prompt({ path: { id: "c" }, body: { parts: [] } });
  let done = false;
  p.then(() => { done = true; });
  await Promise.resolve();
  expect(done).toBe(false);
  await client.session.abort({ path: { id: "c" } });
  await p;
  expect(done).toBe(true);
});
```

**Step 2: Implement harness**

```ts
export function createPluginHarness(params: {
  options?: HeartbeatOptions;
  seedSessions?: SessionRecord[];
  useFakeTimers?: boolean; // document: caller must vi.useFakeTimers()
} = {}) {
  // options should force output that uses runtimeOverrides path:
  // pass runtimeOverrides always:
  // write → lines[], now → Date.now (or fake), timers → global
  // Prefer resolveOptions({ ...params.options, output: "none" }) so createRuntime is simple,
  // then override write to capture lines.
}
```

**Fake client extensions:**

```ts
const pendingPrompts = new Map<string, Array<() => void>>();
// prompt: push resolver; return new Promise
// abort: set idle; resolve all pending prompts for id (resolve with cancelled shape)
// failAbort?: throw on abort
// failPrompt?: throw on promptAsync
```

**Step 3: PASS + commit**

```bash
git commit -m "test: harness clock capture and fake-client prompt/abort coupling"
```

---

### Task 3: Keepalive must not call `noteProgress` (core fix)

**Files:**
- Modify: `src/heartbeat.ts` (`ensureKeepaliveTimer`)
- Test: `tests/tool-keepalive-stall.test.ts` **(create)**

**Step 1: Write failing integration-style test (real or fake timers)**

```ts
describe("tool keepalive vs stall", () => {
  it("B1: hung tool.execute.before without after eventually stalls despite keepalive", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,      // keepalive often
        stallMs: 500,
        toolStallMs: 500,
        childStallAction: "abort-resume-parent",
        abortWaitMs: 50,
      },
    });

    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child", parentID: "parent" } },
      },
    });
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child", status: { type: "busy" } },
      },
    });

    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "call-1" },
      {}
    );

    // Wait past toolStallMs; keepalive will have fired multiple times
    await wait(800);

    const parsed = parseLines();
    expect(parsed.some((p) => p.properties.trigger === "tool.running")).toBe(true);
    expect(parsed.some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(client.calls.some((c) => c.op === "promptAsync" && c.id === "parent")).toBe(true);
  }, 5000);
});
```

**Step 2: Run — expect FAIL** (no stall; current keepalive masks it)

```bash
npm test -- tests/tool-keepalive-stall.test.ts
```

**Step 3: Minimal fix in `ensureKeepaliveTimer`**

```ts
state.keepaliveTimer = state.runtime.setInterval(() => {
  if (!state.lastRunningSignal) return;
  // DO NOT noteProgress here — hung tools must be able to stall.
  requestHeartbeat(state, state.lastRunningSignal);
}, state.options.intervalMs);
```

**Step 4: PASS**

**Step 5: Commit**

```bash
git commit -m "fix(heartbeat): do not treat tool keepalive as stall progress"
```

---

### Task 4: Wire `effectiveStallMs` / `toolStallMs` into session stall arming

**Files:**
- Modify: `src/sessions.ts`
- Modify: `src/heartbeat.ts` (`finishToolHeartbeat` → re-arm stall)
- Possibly export `sessionHasActiveTools(state, sessionID)` from heartbeat or sessions
- Test: `tests/tool-keepalive-stall.test.ts` (C1–C4)

**Step 1: Failing tests C1–C4** (see matrix)

**Step 2: Implement**

- `armStallWatch` / `handleStall` use `effectiveStallMs(state, sessionID)`
- `effectiveStallMs` reads `state.activeTools` for that sessionID
- On `finishToolHeartbeat`, after updating activeTools, if session busy call `armStallWatch` **even if timer exists** — need to fix armStallWatch to **disarm + rearm** when budget or lastProgressAt changes:

```ts
function armStallWatch(state, sessionID) {
  const session = state.sessions.get(sessionID);
  if (!session || session.status !== "busy" || session.waitingForUser) return;
  disarmStallWatch(state, session); // always reschedule from lastProgressAt
  const budget = effectiveStallMs(state, sessionID);
  const remaining = budget - (state.runtime.now() - session.lastProgressAt);
  ...
}
```

**Note:** Changing armStallWatch to always reschedule is a behavior fix also for stream progress (correctness). Existing tests should still pass; run full suite.

**Step 3: Full suite green**

```bash
npm test
```

**Step 4: Commit**

```bash
git commit -m "feat(sessions): toolStallMs budget while tools in-flight; always reschedule stall watch"
```

---

### Task 5: Expand recovery edge cases (fake client flags)

**Files:**
- Modify: `tests/helpers/fake-client.ts`
- Modify: `tests/recover.test.ts`
- Avoid new `vi.fn` where flags suffice

**Step 1: Tests D3–D8**

```ts
it("D3: abort failure emits recovery error and clears inFlight", async () => {
  client.failAbort = true;
  await recoverStalledChild(state, "child");
  expect(state.recoveryInFlight.has("child")).toBe(false);
  // if recover requests heartbeat on error, assert via state write capture
});
```

**Step 2: Implement fake-client flags + any recover.ts hardening if tests expose gaps**

**Step 3: Commit**

```bash
git commit -m "test(recover): edge cases via fake-client flags"
```

---

### Task 6: A1 repro + sibling isolation in stall-integration (real timers)

**Files:**
- Modify: `tests/stall-integration.test.ts`

**Step 1: Add E1, E3, E4**

```ts
it("E1 A1-repro: stuck glob before without after aborts child and nudges parent", async () => {
  const h = createPluginHarness({
    options: {
      output: "none",
      stallMs: 1000,
      toolStallMs: 1000,
      intervalMs: 200,
      childStallAction: "abort-resume-parent",
      abortWaitMs: 20,
    },
  });
  // session.created child parentID
  // session.status busy
  // tool.execute.before glob
  // wait 1300ms
  // assert stall + abort + promptAsync parent with task_id
}, 10000);
```

**Step 2: Run — PASS with Task 3–4 fixes**

**Step 3: Commit**

```bash
git commit -m "test(stall): A1 hung-tool repro and sibling isolation"
```

---

### Task 7: Worker-await simulation (F1–F2)

**Files:**
- Modify: `tests/helpers/fake-client.ts`
- Create: `tests/worker-await-abort.test.ts`

**Step 1: Failing test**

```ts
it("F1: abort unblocks a pending session.prompt waiter (models worker.run)", async () => {
  const client = createFakeClient([
    { id: "worker", parentID: "orch", status: "busy" },
  ]);

  const workerRun = client.session.prompt({
    path: { id: "worker" },
    body: { parts: [{ type: "text", text: "implement" }] },
  });

  const h = createPluginHarness({
    options: { /* abort-resume, short stalls */ },
    // IMPORTANT: harness must use THIS client
  });
  // ... drive hung tool stall ...

  // Either:
  // - workerRun settles because harness client === same fake client and abort resolves prompt
  await expect(workerRun).resolves.toBeTruthy();
});
```

**Harness change:** allow `createPluginHarness({ client })` to inject pre-built fake client.

**Step 2: Implement prompt-pending-until-abort in fake-client + client injection**

**Step 3: Commit**

```bash
git commit -m "test: abort unblocks pending prompt waiter (worker.run model)"
```

---

### Task 8: Regression — existing suite + keepalive still emits

**Files:**
- Modify if needed: `tests/heartbeat.test.ts`

**Step 1: Assert B3 in unit or integration** — while tool active, `tool.running` heartbeats still appear at ~intervalMs

**Step 2: Run full suite**

```bash
npm test && npm run build
```

Expected: all green (119 + new tests).

**Step 3: Commit if any fixes**

---

### Task 9: README + example opencode.json

**Files:**
- Modify: `README.md`
- Modify: `opencode.json`

**Step 1: Document**

1. Stall = busy + no **real** progress for budget  
2. Real progress = status/messages/tool before/after — **not** keepalive  
3. Hung tools stall after `toolStallMs` (default = `stallMs`)  
4. Long installs: raise `toolStallMs`  
5. Abort-resume snippet:

```json
{
  "plugin": [
    ["file:///Users/joey/Programming/node-playground/opencode-heartbeat/", {
      "intervalMs": 10000,
      "stallMs": 60000,
      "toolStallMs": 60000,
      "childStallAction": "abort-resume-parent",
      "maxStallRecoveries": 3,
      "abortWaitMs": 15000
    }]
  ]
}
```

6. **Parallel builds interaction (docs only):**
   - Heartbeat abort may unblock SDK `session.prompt` → worker adapter returns failed → scheduler same-worktree retry (up to 3).
   - Parent nudge helps TUI `task`/`subagent` orchestration; `DagScheduler` does not consume the nudge.
   - Wall `OPB_WORKER_TIMEOUT_MS` remains a separate backstop.
   - Eval workspaces must **list** the heartbeat plugin (global-only may not load).

**Step 2: Commit**

```bash
git commit -m "docs: tool-hang stall behavior, toolStallMs, abort-resume at 60s"
```

---

### Task 10: Final verification checklist

**Step 1: Run**

```bash
cd /Users/joey/Programming/node-playground/opencode-heartbeat
npm test
npm run build
```

**Step 2: Manual sanity (optional, not automated)**

```bash
# With abort-resume config, run a child that sleeps in bash > stallMs
# Confirm server.log / logFile contains stall + stall.recovery JSON
# Confirm child aborted
```

**Step 3: Confirm test IDs A–G all present**

```bash
rg -n "B1:|E1 |toolStallMs|A1-repro|keepalive" tests/
```

---

## Pitfalls checklist (must be covered by tests or docs)

| Pitfall | Mitigation |
|---------|------------|
| Keepalive `noteProgress` masks hung tools | Task 3 B1 |
| Long `npm install` false stall at 60s | `toolStallMs` + README |
| armStallWatch early-return skips reschedule | Task 4 always disarm+rearm |
| report-only default thrash if we flip default to abort | **Do not** change default action; config opt-in |
| Primary session aborted | D9 |
| Recovery storm | D5 max recoveries, D6 inFlight |
| abort doesn't idle child | D2 still nudge after abortWaitMs |
| No parentID | D7 get / D8 no abort |
| Sibling cross-talk | B7 E3 |
| waitingForUser | E4 |
| Parallel scheduler ignores parent nudge | README only (F1 models SDK unblock) |
| Plugin not loaded in eval workspace | README + eval setup already lists plugin |
| `vi.mock` hides integration bugs | policy + code review |
| Fake timers + real timers mixed wrong | harness docs; integration uses real wait() |

---

## Out of scope (YAGNI)

- Changing `opencode-parallel-builds` worker timeout or listening to heartbeat NDJSON  
- Tool-name allowlists  
- Direct `prompt(child, "continue")`  
- Harbor wiring  
- Changing library default `childStallAction` to abort-resume  
- Changing library default `stallMs` to 60s (example config only)

---

## Execution order summary

1. Config `toolStallMs`  
2. Harness/fake-client capabilities  
3. **Keepalive fix** (unblocks A1)  
4. effectiveStallMs + rearm  
5. Recover edges  
6. Real-timer A1 repro  
7. Worker-await model  
8. Full regression  
9. Docs  
10. Final verify  

Each task: **failing test → implement → pass → commit**.
