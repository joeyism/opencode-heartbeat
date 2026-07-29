import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createState } from "../src/state.js";
import { resolveOptions } from "../src/config.js";
import { startToolHeartbeat } from "../src/heartbeat.js";
import { noteStatus, armStallWatch } from "../src/sessions.js";
import { effectiveStallBudget } from "../src/tools.js";
import type { HeartbeatState } from "../src/types.js";

describe("bash stall integration", () => {
  let state: HeartbeatState;
  let onStall: any;

  beforeEach(() => {
    vi.useFakeTimers();
    onStall = vi.fn();
    state = createState(
      resolveOptions({
        output: "none",
        bashQuickStallMs: 1500,
        stallMs: 5000,
      }),
      {
        now: () => Date.now(),
        write: () => true,
      }
    );
    state.onStall = onStall;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stalls on hung cat (quick command)", () => {
    const sessionID = "s1";
    noteStatus(state, { sessionID, status: "busy" });
    startToolHeartbeat(state, {
      tool: "bash",
      sessionID,
      callID: "c1",
      args: { command: "cat /tmp/out" },
    });
    armStallWatch(state, sessionID);

    vi.advanceTimersByTime(1000);
    expect(onStall).not.toHaveBeenCalled();

    vi.advanceTimersByTime(600); // Total 1600ms > 1500ms budget
    expect(onStall).toHaveBeenCalledWith(sessionID);
  });

  it("does NOT short-stall on hung npm install (long command)", () => {
    const sessionID = "s2";
    noteStatus(state, { sessionID, status: "busy" });
    startToolHeartbeat(state, {
      tool: "bash",
      sessionID,
      callID: "c1",
      args: { command: "npm install" },
    });
    armStallWatch(state, sessionID);

    vi.advanceTimersByTime(2000); // Past 1500ms quick budget
    expect(onStall).not.toHaveBeenCalled();

    vi.advanceTimersByTime(4000); // Total 6000ms > 5000ms default budget
    expect(onStall).not.toHaveBeenCalled();
  });
});
