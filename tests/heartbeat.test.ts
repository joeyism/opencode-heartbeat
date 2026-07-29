import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createHeartbeat,
  requestHeartbeat,
  startToolHeartbeat,
  finishToolHeartbeat,
  writeHeartbeat,
  flushPendingHeartbeat,
  startIdleHeartbeat,
  stopIdleHeartbeat,
} from "../src/heartbeat.js";
import { createState } from "../src/state.js";
import { DEFAULT_OPTIONS } from "../src/config.js";
import type { HeartbeatState } from "../src/types.js";

describe("heartbeat.ts", () => {
  let state: HeartbeatState;
  let mockWrite: any;
  let mockOnceDrain: any;
  
  beforeEach(() => {
    vi.useFakeTimers();
    mockWrite = vi.fn().mockReturnValue(true);
    mockOnceDrain = vi.fn();

    state = createState(
      { ...DEFAULT_OPTIONS, intervalMs: 10000 },
      {
        now: () => Date.now(),
        write: mockWrite,
        onceDrain: mockOnceDrain,
      }
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("createHeartbeat", () => {
    it("builds correct envelope shape with all fields", () => {
      const hb = createHeartbeat(
        { trigger: "event", eventType: "message", tool: "bash", sessionID: "s1" },
        state
      );
      expect(hb.type).toBe("heartbeat");
      expect(hb.properties.source).toBe("opencode-keepalive");
      expect(hb.properties.trigger).toBe("event");
      expect(hb.properties.eventType).toBe("message");
      expect(hb.properties.tool).toBe("bash");
      expect(hb.properties.sessionID).toBe("s1");
      expect(typeof hb.properties.unixMs).toBe("number");
      expect(typeof hb.properties.timestamp).toBe("string");
    });

    it("omits eventType/tool when includeDetails: false", () => {
      state.options.includeDetails = false;
      const hb = createHeartbeat(
        { trigger: "event", eventType: "message", tool: "bash", sessionID: "s1" },
        state
      );
      expect(hb.properties.eventType).toBeUndefined();
      expect(hb.properties.tool).toBeUndefined();
      expect(hb.properties.sessionID).toBe("s1");
    });

    it("omits sessionID when includeSessionID: false", () => {
      state.options.includeSessionID = false;
      const hb = createHeartbeat(
        { trigger: "event", eventType: "message", tool: "bash", sessionID: "s1" },
        state
      );
      expect(hb.properties.sessionID).toBeUndefined();
      expect(hb.properties.eventType).toBe("message");
    });
  });

  describe("requestHeartbeat", () => {
    it("writes immediately on first call (lastHeartbeatAt === 0)", () => {
      requestHeartbeat(state, { trigger: "event" });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(state.lastHeartbeatAt).toBe(Date.now());
    });

    it("throttles — second call within interval does NOT write immediately", () => {
      requestHeartbeat(state, { trigger: "event" });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      
      vi.advanceTimersByTime(5000);
      requestHeartbeat(state, { trigger: "event" });
      expect(mockWrite).toHaveBeenCalledTimes(1); // Still 1
      expect(state.pendingHeartbeat).not.toBeNull();
      expect(state.flushTimer).not.toBeNull();
    });

    it("trailing flush: after fake timer advances past interval, pending heartbeat writes", () => {
      requestHeartbeat(state, { trigger: "event" });
      vi.advanceTimersByTime(5000);
      requestHeartbeat(state, { trigger: "event" });
      
      vi.advanceTimersByTime(6000);
      expect(mockWrite).toHaveBeenCalledTimes(2);
      expect(state.pendingHeartbeat).toBeNull();
      expect(state.flushTimer).toBeNull();
    });

    it("multiple rapid signals: only latest pending is flushed", () => {
      requestHeartbeat(state, { trigger: "event" });
      
      vi.advanceTimersByTime(1000);
      requestHeartbeat(state, { trigger: "event", sessionID: "s1" });
      
      // Hit scheduleFlush early return:
      requestHeartbeat(state, { trigger: "event", sessionID: "s1_duplicate" });

      vi.advanceTimersByTime(1000);
      requestHeartbeat(state, { trigger: "event", sessionID: "s2" });
      
      vi.advanceTimersByTime(8000);
      expect(mockWrite).toHaveBeenCalledTimes(2);
      
      const lastCall = mockWrite.mock.calls[1][0];
      const parsed = JSON.parse(lastCall);
      expect(parsed.properties.sessionID).toBe("s2");
    });

    it("clearFlushTimer clears active flushTimer when called", () => {
      requestHeartbeat(state, { trigger: "event" });
      requestHeartbeat(state, { trigger: "event" }); // sets flushTimer
      expect(state.flushTimer).not.toBeNull();
      // force lastHeartbeatAt to 0 so clearFlushTimer is called
      state.lastHeartbeatAt = 0;
      requestHeartbeat(state, { trigger: "event" });
      expect(state.flushTimer).toBeNull();
    });
  });

  describe("keepalive", () => {
    it("startToolHeartbeat emits boundary heartbeat, adds to activeTools, starts keepalive", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.trigger).toBe("tool.execute.before");
      
      expect(state.activeTools.size).toBe(1);
      expect(state.keepaliveTimer).not.toBeNull();
      expect(state.lastRunningSignal?.tool).toBe("bash");
    });

    it("keepalive fires periodic heartbeats at intervalMs", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed2 = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed2.properties.trigger).toBe("tool.running");

      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(3);
    });

    it("finishToolHeartbeat emits boundary heartbeat, removes from activeTools, stops keepalive", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      
      vi.advanceTimersByTime(5000);
      finishToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      
      // wait, the finishToolHeartbeat will request heartbeat.
      // Since 5000ms < 10000ms, it will be scheduled to flush
      vi.advanceTimersByTime(5000);
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("tool.execute.after");

      expect(state.activeTools.size).toBe(0);
      expect(state.keepaliveTimer).toBeNull();
      
      vi.advanceTimersByTime(20000);
      expect(mockWrite).toHaveBeenCalledTimes(4); // tool.execute.before, tool.execute.after, and 2 idle heartbeats
    });

    it("Concurrent tools: start 2, finish 1 -> keepalive continues; finish 2nd -> keepalive stops", () => {
      startToolHeartbeat(state, { tool: "t1", callID: "c1" });
      startToolHeartbeat(state, { tool: "t2", callID: "c2" });
      
      expect(state.activeTools.size).toBe(2);
      expect(state.keepaliveTimer).not.toBeNull();
      
      finishToolHeartbeat(state, { tool: "t1", callID: "c1" });
      expect(state.activeTools.size).toBe(1);
      expect(state.keepaliveTimer).not.toBeNull();
      expect(state.lastRunningSignal?.tool).toBe("t2");
      
      finishToolHeartbeat(state, { tool: "t2", callID: "c2" });
      expect(state.activeTools.size).toBe(0);
      expect(state.keepaliveTimer).toBeNull();
    });

    it("getCallKey fallback to tool:sessionID", () => {
      startToolHeartbeat(state, { tool: "t1", sessionID: "s1" });
      startToolHeartbeat(state, { tool: "t2" }); // no sessionID, will use "unknown"
      expect(state.activeTools.get("t1:s1")).toBeDefined();
      expect(state.activeTools.get("t2:unknown")).toBeDefined();
    });
    it("keepalive defensive check with no lastRunningSignal", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      state.lastRunningSignal = null;
      vi.advanceTimersByTime(10000); // Should not throw and not write
    });

    it("finishToolHeartbeat does not throw if keepaliveTimer is already null", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      state.keepaliveTimer = null;
      finishToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
    });

    it("ensureKeepaliveTimer does not create new timer if already exists", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1" });
      const t = state.keepaliveTimer;
      startToolHeartbeat(state, { tool: "bash", sessionID: "s2" }); // should hit early return in ensureKeepaliveTimer
      expect(state.keepaliveTimer).toBe(t);
    });
  });

  describe("writeHeartbeat and backpressure", () => {
    it("backpressure: write() returns false -> sets awaitingDrain -> drain callback flushes pending", () => {
      mockWrite.mockReturnValueOnce(false).mockReturnValue(true);
      
      const hb = createHeartbeat({ trigger: "event" }, state);
      const success = writeHeartbeat(state, hb);
      
      expect(success).toBe(true); // write() was called, but backpressure applied internally
      expect(state.awaitingDrain).toBe(true);
      expect(mockOnceDrain).toHaveBeenCalledTimes(1);
      
      // If we try to write again while awaiting drain, it returns false
      const hb2 = createHeartbeat({ trigger: "event" }, state);
      const success2 = writeHeartbeat(state, hb2);
      expect(success2).toBe(false);
      expect(state.pendingHeartbeat).toBe(hb2);
      
      // Call drain callback
      const drainCb = mockOnceDrain.mock.calls[0][0];
      drainCb();
      
      expect(state.awaitingDrain).toBe(false);
      expect(state.pendingHeartbeat).toBeNull();
      expect(mockWrite).toHaveBeenCalledTimes(2);
    });

    it("exception: write() throws -> returns false, no exception escapes", () => {
      mockWrite.mockImplementationOnce(() => { throw new Error("EPIPE"); });
      
      const hb = createHeartbeat({ trigger: "event" }, state);
      const success = writeHeartbeat(state, hb);
      
      expect(success).toBe(false);
      expect(state.awaitingDrain).toBe(false);
    });

    it("flushPendingHeartbeat does nothing when awaitingDrain is true", () => {
      state.awaitingDrain = true;
      const hb = createHeartbeat({ trigger: "event" }, state);
      state.pendingHeartbeat = hb;
      
      flushPendingHeartbeat(state);
      expect(state.pendingHeartbeat).toBe(hb); // still pending
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it("flushPendingHeartbeat does nothing when no pending heartbeat", () => {
      flushPendingHeartbeat(state);
      expect(mockWrite).not.toHaveBeenCalled();
    });
  });

  describe("idle keepalive", () => {
    it("emits idle heartbeat after intervalMs with no activity", () => {
      startIdleHeartbeat(state);
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.trigger).toBe("idle");
      expect(parsed.properties.eventType).toBeUndefined();
      expect(parsed.properties.tool).toBeUndefined();
    });

    it("regular heartbeat resets idle deadline", () => {
      startIdleHeartbeat(state);
      vi.advanceTimersByTime(5000);
      requestHeartbeat(state, { trigger: "event" }); // writes immediately
      
      vi.advanceTimersByTime(5000); 
      // Total 10s elapsed since start, but only 5s since last write
      // Should not be an idle heartbeat yet
      expect(mockWrite).toHaveBeenCalledTimes(1); 
      const parsed1 = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed1.properties.trigger).toBe("event");

      vi.advanceTimersByTime(5000);
      // Now 10s since last write
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed2 = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed2.properties.trigger).toBe("idle");
    });

    it("idle heartbeat repeats every intervalMs during prolonged silence", () => {
      startIdleHeartbeat(state);
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(1);
      
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(2);
      
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(3);
    });

    it("no idle heartbeat while tool is active", () => {
      startIdleHeartbeat(state);
      startToolHeartbeat(state, { tool: "bash" }); // fires execute.before
      
      vi.advanceTimersByTime(10000);
      // Should be tool.running, not idle
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("tool.running");
    });

    it("idle does not replace pending event heartbeat", () => {
      startIdleHeartbeat(state);
      requestHeartbeat(state, { trigger: "event", sessionID: "first" }); // writes immediately, resets idle

      vi.advanceTimersByTime(5000);
      requestHeartbeat(state, { trigger: "event", sessionID: "pending" }); // becomes pending

      vi.advanceTimersByTime(5000); // idle fires here, but pending exists
      
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("event");
      expect(parsed.properties.sessionID).toBe("pending");
    });

    it("idle does not clobber pending heartbeat during backpressure", () => {
      startIdleHeartbeat(state);
      
      // Simulate backpressure
      mockWrite.mockReturnValueOnce(false).mockReturnValue(true);
      
      const hb = createHeartbeat({ trigger: "event" }, state);
      writeHeartbeat(state, hb);
      expect(state.awaitingDrain).toBe(true);

      // Now enqueue a real pending heartbeat
      const hbPending = createHeartbeat({ trigger: "event" }, state);
      writeHeartbeat(state, hbPending);
      expect(state.pendingHeartbeat).toBe(hbPending);

      vi.advanceTimersByTime(10000); // idle fires, sees backpressure, skips
      expect(state.pendingHeartbeat).toBe(hbPending); // unchanged

      // Drain
      const drainCb = mockOnceDrain.mock.calls[0][0];
      drainCb();
      
      expect(mockWrite).toHaveBeenCalledTimes(2); // The initial failed attempt, plus the drain flush
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("event");
    });

    it("idle scheduling continues after write throws", () => {
      startIdleHeartbeat(state);
      mockWrite.mockImplementationOnce(() => { throw new Error("EPIPE"); });
      
      vi.advanceTimersByTime(10000); // idle fires, throws
      
      mockWrite.mockReturnValue(true); // restore
      
      vi.advanceTimersByTime(10000); // idle should fire again
      expect(mockWrite).toHaveBeenCalledTimes(2); // One throw, one success
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("idle");
    });

    it("idle resumes after tool finishes", () => {
      startIdleHeartbeat(state);
      startToolHeartbeat(state, { tool: "bash" });
      
      vi.advanceTimersByTime(5000);
      finishToolHeartbeat(state, { tool: "bash" }); // requests tool.execute.after, becomes pending
      
      vi.advanceTimersByTime(5000); // flush timer fires
      expect(mockWrite).toHaveBeenCalledTimes(2); // execute.before, execute.after
      
      vi.advanceTimersByTime(10000); // 10s of silence
      expect(mockWrite).toHaveBeenCalledTimes(3);
      const parsed = JSON.parse(mockWrite.mock.calls[2][0]);
      expect(parsed.properties.trigger).toBe("idle");
    });

    it("stopIdleHeartbeat cancels pending idle timer", () => {
      startIdleHeartbeat(state);
      stopIdleHeartbeat(state);
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(0);
    });
  });

  describe("stall heartbeats", () => {
    it("emits stall heartbeat immediately, bypassing throttle", () => {
      requestHeartbeat(state, { trigger: "event" });
      expect(mockWrite).toHaveBeenCalledTimes(1);

      // Call stall 1ms later - should write immediately
      vi.advanceTimersByTime(1);
      requestHeartbeat(state, { 
        trigger: "stall", 
        sessionID: "s1", 
        parentID: "p1", 
        stalledForMs: 120000 
      });
      
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("stall");
      expect(parsed.properties.sessionID).toBe("s1");
      expect(parsed.properties.parentID).toBe("p1");
      expect(parsed.properties.stalledForMs).toBe(120000);
    });

    it("emits stall.recovery heartbeat immediately, bypassing throttle", () => {
      requestHeartbeat(state, { trigger: "event" });
      expect(mockWrite).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      requestHeartbeat(state, { 
        trigger: "stall.recovery", 
        sessionID: "s1", 
        recoveryAction: "abort-resume-parent",
        recoveryAttempt: 1
      });
      
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("stall.recovery");
      expect(parsed.properties.recoveryAction).toBe("abort-resume-parent");
      expect(parsed.properties.recoveryAttempt).toBe(1);
    });

    it("still respects backpressure for stall heartbeats", () => {
      mockWrite.mockReturnValueOnce(true).mockReturnValueOnce(false);
      
      requestHeartbeat(state, { trigger: "event" });
      requestHeartbeat(state, { trigger: "stall", sessionID: "s1" });
      
      expect(state.awaitingDrain).toBe(true);
      expect(state.pendingHeartbeat?.properties.trigger).toBe("stall");
    });
  });

  describe("tool tracking with args", () => {
    it("startToolHeartbeat retains args in state.activeTools", () => {
      const args = { command: "cat /tmp/out" };
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1", callID: "c1", args });
      
      const active = state.activeTools.get("c1");
      expect(active).toBeDefined();
      expect(active?.args).toEqual(args);
    });

    it("finishToolHeartbeat cleans up tool with args", () => {
      startToolHeartbeat(state, { tool: "bash", sessionID: "s1", callID: "c1", args: { cmd: "ls" } });
      expect(state.activeTools.size).toBe(1);
      
      finishToolHeartbeat(state, { tool: "bash", sessionID: "s1", callID: "c1" });
      expect(state.activeTools.size).toBe(0);
    });
  });
});
