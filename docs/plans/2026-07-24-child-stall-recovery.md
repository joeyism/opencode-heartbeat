# Child Stall Detection + Soft Parent Resume — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Detect when a session (especially a child/subagent) is busy but makes no progress for `stallMs`, emit a `stall` heartbeat, abort the stalled **child**, and soft-nudge the **parent** to re-invoke `task` with `task_id=<child>` (continue comes from that new task — not a direct child prompt on the happy path).

**Architecture:** Extend the existing plugin with per-session progress tracking driven by OpenCode `event` + tool hooks. Stall timers use the injectable `HeartbeatRuntime` (same pattern as idle/keepalive). Recovery uses `PluginInput.client.session.abort` + `client.session.prompt`/`promptAsync` on the **parent** only. Primary sessions report stalls but do not auto-recover. Prefer real timers + a real in-memory fake OpenCode client (records calls, resolves promises) over mocking module internals.

**Tech Stack:** TypeScript, Vitest (fake timers for unit precision; real timers for integration), existing `createState` / runtime injection, `@opencode-ai/plugin` types.

**Design lock-ins (from brainstorming):**

| Decision | Choice |
|----------|--------|
| Stall definition | `status === busy` (or equivalent “in turn”) AND no progress for `stallMs` |
| Progress signals | Per-`sessionID`: message parts, tools before/after, non-ignored events; **not** our own heartbeats |
| Child identity | `parentID != null` (from `session.created` / `session.updated` / `session.get`) |
| Primary auto-recovery | **No** — report-only |
| Child recovery | `abort(child)` → wait idle → **soft nudge parent** with explicit `task_id` resume instructions |
| Direct `prompt(child, "continue")` | **Not** happy path (avoids double-continue); optional later fallback only if explicitly scoped |
| Continue text source | Parent’s new `task(task_id=A, prompt=…)` after nudge |
| Harbor | Not coupled; stdout NDJSON only + optional client actions |
| Defaults | `stallMs` user-tunable; child recovery **opt-in** (`childStallAction: "report" \| "abort-resume-parent"`) so mis-tuned thresholds don’t thrash |

---

## File layout (target)

| File | Role |
|------|------|
| `src/types.ts` | Options, stall triggers, session tracker types, client port |
| `src/config.ts` | Defaults + normalize `stallMs`, action enum |
| `src/sessions.ts` | **New.** Per-session registry: parentID, status, lastProgressAt, stall timer, recovery guards |
| `src/recover.ts` | **New.** Abort child + parent nudge + wait-for-idle; pure orchestration over injected client |
| `src/heartbeat.ts` | Envelope fields for stall; optional bypass throttle for stall/recovery signals |
| `src/hooks.ts` | Wire events → session tracker → stall/recover; pass `ctx.client` |
| `src/index.ts` | Pass options + client into state/hooks |
| `src/state.ts` | Hold session map + client ref + recovery counters |
| `tests/helpers/fake-client.ts` | **New.** In-memory OpenCode client stand-in (no vitest mock of network) |
| `tests/helpers/plugin-harness.ts` | **New.** Build plugin state+hooks with captured stdout + fake client + controllable clock |
| `tests/config.test.ts` | Extend options |
| `tests/sessions.test.ts` | **New.** Tracker unit tests (fake timers) |
| `tests/recover.test.ts` | **New.** Recovery sequence (fake client, fake or real timers) |
| `tests/stall-integration.test.ts` | **New.** End-to-end hook→stall→recover with **real timers** |
| `tests/hooks.test.ts` | Event wiring for session.parentID / progress |
| `README.md` | Document options + recovery behavior |

**Mocking policy:**

| Allowed | Forbidden (unless impossible) |
|---------|-------------------------------|
| Capture stdout via `runtime.write` injection (existing) | `vi.mock` of `src/*` modules |
| Fake client object implementing only methods we call | Mocking `abort`/`prompt` implementation details inside recover with spies that replace internals |
| `vi.useFakeTimers()` for stall deadline math | Mocking OpenCode server |
| Real `setTimeout` in integration tests | Snapshot-testing LLM behavior |

The fake client is a **test double**, not a mock of production code paths — production calls `client.session.abort` for real.

---

## Public options (implement exactly)

```ts
export interface HeartbeatOptions {
  intervalMs?: number;
  includeDetails?: boolean;
  includeSessionID?: boolean;
  /** No-progress duration while busy before stall. Default 120_000. Min 1_000. */
  stallMs?: number;
  /**
   * Child (parentID set) stall behavior.
   * - "report": heartbeat only (default)
   * - "abort-resume-parent": abort child, soft-nudge parent to task(task_id=child)
   */
  childStallAction?: "report" | "abort-resume-parent";
  /** Max automatic recoveries per child session. Default 3. */
  maxStallRecoveries?: number;
  /** How long to wait for child idle after abort before nudging parent. Default min(stallMs, 30_000). */
  abortWaitMs?: number;
  /** Parent nudge body; must include `{{sessionID}}` and `{{parentID}}` placeholders or append ids. */
  resumeMessageTemplate?: string;
}

export type HeartbeatTrigger =
  | "event"
  | "idle"
  | "tool.execute.before"
  | "tool.execute.after"
  | "tool.running"
  | "stall"
  | "stall.recovery";
```

Default resume message (fixed string in `config.ts`) must instruct:

- subagent stalled and was aborted  
- resume with **task** tool  
- **exact** `task_id: <child>`  
- do not create a new session  
- short continue prompt for the task’s `prompt` field  

Stall heartbeat properties (when `includeDetails`):

```ts
{
  trigger: "stall" | "stall.recovery",
  sessionID: string,
  parentID?: string,
  stalledForMs?: number,
  recoveryAction?: "report" | "abort-resume-parent",
  recoveryAttempt?: number,
}
```

---

## Test matrix (every case must have a named test)

### A. Config

1. Defaults: `stallMs=120000`, `childStallAction="report"`, `maxStallRecoveries=3`
2. `stallMs` clamped to ≥ 1000; non-finite → default
3. Invalid `childStallAction` → default `"report"`
4. `maxStallRecoveries` clamped to ≥ 0 (0 = never recover, report only)
5. `abortWaitMs` default and clamp

### B. Session registry / progress (no client)

6. Unknown session + progress event creates tracker entry
7. `session.created` with `parentID` marks child
8. `session.updated` can set/clear parentID
9. `session.get` fallback when parentID unknown and recovery needs it (async path)
10. `session.status` busy starts/resets stall arming
11. `session.status` idle / `session.idle` disarms stall timer and clears busy
12. `session.status` retry does **not** count as hang (disarm or long-circuit — pick: **disarm stall while retry**)
13. Progress on session A does **not** reset session B’s clock
14. Tool before/after on session A counts as progress for A
15. `message.part.updated` with part.sessionID counts as progress
16. Events with type `heartbeat` ignored (existing + no progress)
17. Permission / question wait: `permission.updated` / `permission.replied` — treat as **not stallable busy** or pause stall (test: busy + only permission events → no stall). Implementation: mark `waitingForUser=true` on permission.ask-like events; clear on replied; stall check skips when waitingForUser
18. Stall timer fires only after `stallMs` of no progress while busy
19. Progress before deadline cancels stall emission
20. After stall report, repeated stall while still stuck respects recovery/report cadence (no tight loop — at most one stall emission per arming; re-arm only after progress or recovery attempt completes)

### C. Stall vs idle coexistence

21. Busy + no progress → `stall`, not `idle` for that period
22. Truly idle session (not busy) → existing `idle` heartbeats still work
23. Active tools keepalive still works; tool activity is progress (no false stall mid-tool if tools emit before/after — if tool runs long with only `tool.running` keepalive, **tool.running / activeTools for that session counts as progress** OR session stays busy with tool heartbeat — define: `activeTools` entries for sessionID refresh `lastProgressAt` on keepalive tick)

### D. Child vs primary recovery policy

24. Primary (`!parentID`) stall + `abort-resume-parent` → **report only**, no abort, no parent prompt
25. Child stall + `childStallAction: "report"` → stall heartbeat only, no client calls
26. Child stall + `abort-resume-parent` → abort(child) then prompt(parent) with task_id instructions
27. Child without known parentID → try `session.get`; if still no parent, report-only + stall heartbeat noting missing parent
28. Parallel children A,B,C: only A stalls → only A aborted; B,C untouched; parent nudge mentions A only

### E. Recovery sequence & pitfalls

29. Order: abort called before parent prompt
30. After abort, wait until child `session.status` idle (or `abortWaitMs` timeout) before parent prompt
31. If child becomes idle naturally before stall fires → no recovery
32. If abort throws → emit stall.recovery failure heartbeat (or stall with error detail), do not prompt parent
33. If parent prompt throws after successful abort → error surfaced in heartbeat; no throw out of hook
34. `recoveryInFlight` prevents concurrent double abort/prompt on same child
35. `maxStallRecoveries` exhausted → further stalls report-only
36. Successful progress after recovery resets recovery usefulness (counter may stay for safety per session lifetime — document: counter is per session lifetime until session.idle quiet period OR never resets except session delete; **choose: counter persists for session lifetime**)
37. Cooldown: immediately after recovery, stall does not re-fire until `stallMs` of no progress again (lastProgressAt bumped at recovery start/end)
38. **No direct child continue** on happy path: fake client must show `prompt` paths only on parent id, never child id
39. Resume message contains exact child session id and tells model to use task tool with task_id
40. Nudge uses `promptAsync` if available else `prompt` (fake client implements both; production prefers async to avoid blocking hooks)

### F. Soft resume contract (documentation-as-test)

41. Helper `buildResumeMessage(childId, parentId, template)` unit test for placeholders
42. Message must include substring `task_id` and the raw child id (regression guard)

### G. Heartbeat envelope / throttling

43. Stall signals should not be lost to throttle forever — either bypass interval for `stall` / `stall.recovery` **or** force-flush; test that a stall occurring 1ms after another heartbeat still emits stall line
44. Stall envelope includes `parentID` when known and `includeDetails`
45. `includeSessionID: false` still allows recovery internally but may omit ids from stdout (document); test stdout omits sessionID when false

### H. Integration (real timers, fake client)

46. Full path: createHooks → child busy → silence for stallMs(real 150ms) → abort + parent prompt recorded
47. Full path with progress every stallMs/3 → never recovers
48. Sibling isolation real-timer: A silent, B noisy → only A recovered
49. Plugin entry `heartbeat(ctx, options)` wires client from `ctx`

### I. Regression / existing behavior

50. All existing idle, tool, throttle, drain tests still pass
51. Coverage thresholds remain 100% on included src files (update vitest include if new files)

---

## Fake client shape

```ts
// tests/helpers/fake-client.ts
export type SessionRecord = {
  id: string;
  parentID?: string;
  status: "idle" | "busy" | "retry";
};

export function createFakeClient(seed: SessionRecord[] = []) {
  const sessions = new Map(seed.map((s) => [s.id, { ...s }]));
  const calls: Array<{ op: string; id: string; body?: unknown }> = [];

  return {
    calls,
    sessions,
    setStatus(id: string, status: SessionRecord["status"]) {
      const s = sessions.get(id);
      if (s) s.status = status;
    },
    session: {
      get: async ({ path }: { path: { id: string } }) => {
        calls.push({ op: "get", id: path.id });
        const s = sessions.get(path.id);
        if (!s) return { data: undefined, error: true };
        return { data: { id: s.id, parentID: s.parentID }, error: undefined };
      },
      abort: async ({ path }: { path: { id: string } }) => {
        calls.push({ op: "abort", id: path.id });
        const s = sessions.get(path.id);
        if (s) s.status = "idle";
        return { data: true };
      },
      prompt: async ({ path, body }: { path: { id: string }; body?: unknown }) => {
        calls.push({ op: "prompt", id: path.id, body });
        return { data: {} };
      },
      promptAsync: async ({ path, body }: { path: { id: string }; body?: unknown }) => {
        calls.push({ op: "promptAsync", id: path.id, body });
        return { data: {} };
      },
    },
  };
}
```

Match whatever call shape `recover.ts` uses (align with `@opencode-ai/sdk` client: often `client.session.abort({ path: { id } })`). Adjust fake to the **actual** client method signatures discovered at implement time by reading `PluginInput["client"]` typings — one spike step in Task 1.

---

## Implementation tasks (TDD)

### Task 0: Spike client call shape (read-only, 5 min)

**Files:** read `node_modules/@opencode-ai/plugin/dist/index.d.ts`, sdk session methods

**Step 1:** Note exact `abort` / `prompt` / `promptAsync` / `get` argument shapes used in this peer dependency version.

**Step 2:** Encode those shapes into `tests/helpers/fake-client.ts` in Task 2.

No production code yet.

---

### Task 1: Types + config (TDD)

**Files:**
- Modify: `src/types.ts`, `src/config.ts`
- Test: `tests/config.test.ts`

**Step 1: Write failing tests** for defaults/clamps/invalid action (matrix A1–A5).

**Step 2: Run**

```bash
npm test -- tests/config.test.ts
```

Expected: FAIL (unknown options).

**Step 3: Implement** `resolveOptions` extensions + types for new triggers/options.

**Step 4: Run tests — PASS.**

**Step 5: Commit**

```bash
git add src/types.ts src/config.ts tests/config.test.ts
git commit -m "feat: add stall recovery options and trigger types"
```

---

### Task 2: Test helpers (fake client + harness)

**Files:**
- Create: `tests/helpers/fake-client.ts`
- Create: `tests/helpers/plugin-harness.ts`

**Harness responsibilities:**

```ts
export function createPluginHarness(options?: HeartbeatOptions & { fakeTimers?: boolean }) {
  const client = createFakeClient([...]);
  const lines: string[] = [];
  const state = createState(resolveOptions(options), {
    write: (line) => { lines.push(line); return true; },
    onceDrain: () => {},
    // now/timers: real or vi fake depending on flag
  });
  // attach client on state
  const hooks = createHooks({ client } as PluginInput, state);
  return { client, state, hooks, lines, parseLines: () => lines.map(l => JSON.parse(l)) };
}
```

**Step 1: Write a tiny smoke test** that harness constructs (can live in `tests/helpers/harness.smoke.test.ts` or first sessions test).

**Step 2: Commit helpers.**

---

### Task 3: Session tracker — progress + stall arming (TDD)

**Files:**
- Create: `src/sessions.ts`
- Modify: `src/state.ts`, `src/types.ts`
- Test: `tests/sessions.test.ts`

**API sketch:**

```ts
export function noteSessionInfo(state, { sessionID, parentID?: string }): void
export function noteStatus(state, { sessionID, status }): void
export function noteProgress(state, { sessionID }): void
export function noteWaitingForUser(state, sessionID, waiting: boolean): void
export function armStallWatch(state, sessionID): void  // internal
export function clearSession(state, sessionID): void
export function getSession(state, sessionID): SessionTrack | undefined
```

On stall deadline: call injected `onStall(sessionID)` callback registered by hooks/recover.

**Step 1: Failing tests** B6–B20, C21–C23 (as pure unit tests driving `note*` + fake timers).

**Step 2: Implement minimal tracker.**

**Step 3: PASS + commit**

```bash
git commit -m "feat: per-session progress tracking and stall timers"
```

---

### Task 4: Stall heartbeat envelope + throttle bypass (TDD)

**Files:**
- Modify: `src/heartbeat.ts`, `src/types.ts`
- Test: `tests/heartbeat.test.ts`

**Step 1: Tests** G43–G45, stall envelope fields.

**Step 2: Implement** `requestHeartbeat` path for `stall` / `stall.recovery` that **always writes immediately** (bypass pending throttle), still respecting `awaitingDrain` (queue as pending if drained — existing behavior).

**Step 3: PASS + commit**

```bash
git commit -m "feat: emit stall heartbeats with details and no throttle loss"
```

---

### Task 5: Recovery orchestrator (TDD)

**Files:**
- Create: `src/recover.ts`
- Test: `tests/recover.test.ts`

**API sketch:**

```ts
export async function recoverStalledChild(
  state: HeartbeatState,
  sessionID: string,
): Promise<void>
```

Logic:

1. If recoveryInFlight → return  
2. If !child (no parentID) → try client.session.get; if still none → report-only stall already emitted; return  
3. If primary → return  
4. If action !== abort-resume-parent → return  
5. If recoveries >= max → return  
6. Mark in flight; bump lastProgressAt; emit stall.recovery start (optional)  
7. `await client.session.abort({ path: { id: sessionID } })`  
8. Wait for idle via status notes **or** timeout `abortWaitMs` (poll using runtime timers + status callbacks — in unit tests, test drives `noteStatus(idle)` or advances timers)  
9. `await client.session.promptAsync({ path: { id: parentID }, body: { parts: [{ type: "text", text: message }] } })`  
10. Increment recovery count; clear in flight  

**Waiting for idle without mocks:**  
`recover.ts` registers a one-shot waiter on the session tracker (`waitForIdle(sessionID, timeoutMs)` using real/fake timers + `noteStatus`). Hooks call `noteStatus` when events arrive. In unit tests, call `noteStatus(idle)` after abort, or let fake client abort set idle and have recover poll `client` status if we add `session.status` API — **prefer event-driven waiter** updated by hooks; unit tests invoke waiter completion via `noteStatus`.

**Step 1: Tests** E29–E40, D24–D28 (recover called directly with pre-seeded state).

**Step 2: Implement.**

**Step 3: PASS + commit**

```bash
git commit -m "feat: abort stalled child and soft-nudge parent to resume task"
```

---

### Task 6: Wire hooks + index (TDD)

**Files:**
- Modify: `src/hooks.ts`, `src/index.ts`, `src/state.ts`
- Test: `tests/hooks.test.ts`, extend as needed

**Event handling additions:**

| Event | Action |
|-------|--------|
| `session.created` / `session.updated` | `noteSessionInfo` from `properties.info` |
| `session.status` | map status; `noteStatus`; busy → ensure stall armed |
| `session.idle` | note idle |
| `message.part.updated` / `message.updated` | progress for extracted sessionID |
| `permission.updated` | waitingForUser true (if outstanding) |
| `permission.replied` | waitingForUser false + progress |
| tool before/after | existing + `noteProgress(sessionID)` |
| onStall callback | `requestHeartbeat(stall)` + `recoverStalledChild` |

**Step 1: Failing hook tests** for parentID extraction from session.created payload shapes (use realistic SDK-shaped objects).

**Step 2: Implement wiring; pass `ctx` client into state.**

**Step 3: PASS + commit**

```bash
git commit -m "feat: wire session events to stall detection and recovery"
```

---

### Task 7: Integration tests (real timers) (TDD)

**Files:**
- Create: `tests/stall-integration.test.ts`

**Pattern:** Follow `tests/integration.test.ts` — real timers, short `stallMs` (e.g. 150–200), fake client, capture lines.

**Step 1: Write tests** H46–H49, D28 sibling isolation, C21 stall vs idle.

Example skeleton:

```ts
it("aborts stalled child and nudges parent after stallMs on real clock", async () => {
  const { hooks, client, lines } = createPluginHarness({
    stallMs: 150,
    intervalMs: 10_000,
    childStallAction: "abort-resume-parent",
    // seed parent P + child A busy
  });

  await hooks.event({
    event: {
      type: "session.created",
      properties: { info: { id: "A", parentID: "P" } },
    },
  });
  await hooks.event({
    event: {
      type: "session.status",
      properties: { sessionID: "A", status: { type: "busy" } },
    },
  });

  await wait(220);

  expect(client.calls.some((c) => c.op === "abort" && c.id === "A")).toBe(true);
  expect(client.calls.some((c) => c.op === "promptAsync" && c.id === "P")).toBe(true);
  expect(client.calls.some((c) => c.id === "A" && c.op.startsWith("prompt"))).toBe(false);

  const stall = lines.map(JSON.parse).find((x) => x.properties.trigger === "stall");
  expect(stall.properties.sessionID).toBe("A");
  expect(stall.properties.parentID).toBe("P");
}, 3000);
```

**Step 2: Fix races until stable on CI (allow modest slack in wait times).**

**Step 3: PASS + commit**

```bash
git commit -m "test: integration coverage for child stall recovery"
```

---

### Task 8: README + export polish

**Files:**
- Modify: `README.md`
- Verify: `npm test` && `npm run test:cov`

Document:

- What stall means  
- Options table  
- Soft resume behavior (parent re-tasks with task_id; no hard inject)  
- Primary vs child  
- That Harbor is optional consumer only  

**Step 1: Update README.**  
**Step 2: Full test + coverage 100%.**  
**Step 3: Commit**

```bash
git commit -m "docs: document stall detection and soft parent resume"
```

---

## Pitfalls checklist (must stay green)

| Pitfall | Test guard |
|---------|------------|
| Double-continue on child | E38 — no prompt to child id |
| Abort without parent nudge when action enabled | E29–E30 |
| Parent nudged before abort | E29 order assertion on `calls` array |
| Concurrent recoveries | E34 |
| Recovery storm | E35, E37, B20 |
| Sibling blast radius | D28, H48 |
| Primary auto-abort | D24 |
| False stall while user permission | B17 |
| False stall during provider retry | B12 |
| Stall lost to heartbeat throttle | G43 |
| Progress on wrong session | B13 |
| Hook throws take down OpenCode | E32–E33 try/catch in recover/hooks |
| Idle heartbeats broken | I50 + C22 |
| `session.status` without parentID on event | B7–B9 track from created/get |
| Cooperative abort leaves child busy until timeout | E30 timeout path still nudges parent after `abortWaitMs` |
| Missing client on ctx | Recovery no-ops gracefully; still report stall |

---

## Out of scope (explicit YAGNI)

- Hard tool injection / forging parent `task` tool call  
- Direct child `prompt("continue")` fallback (add only if product later demands)  
- Force-kill beyond `session.abort`  
- Harbor-specific adapters  
- Changing OpenCode core  

---

## Execution order summary

```
Task 0 spike client shapes
Task 1 types/config TDD
Task 2 test helpers
Task 3 sessions tracker TDD
Task 4 stall heartbeat TDD
Task 5 recover TDD
Task 6 hooks wire TDD
Task 7 real-timer integration TDD
Task 8 README + coverage gate
```

Each task: **failing test → implement → pass → commit**.

---

## Verification commands

```bash
npm test
npm run test:cov
npm run build
```

All must pass; coverage thresholds 100% on `src/**` per `vitest.config.ts` (update `exclude` only if a file is types-only).

---

## Open risk (documented, tested as timeout path)

OpenCode `session.abort` is cooperative. If child stays `busy` after abort, recover waits `abortWaitMs` then still soft-nudges parent (test E30 timeout branch). We do not claim hard kill.
