import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHooks } from "../src/hooks.js";
import { createState } from "../src/state.js";
import { DEFAULT_OPTIONS } from "../src/config.js";
import type { HeartbeatState } from "../src/types.js";
import { stopIdleHeartbeat } from "../src/heartbeat.js";

describe("hooks.ts", () => {
  let state: HeartbeatState;
  let hooks: any;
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
    hooks = createHooks({} as any, state);
    stopIdleHeartbeat(state); // Prevent idle timer from interfering with write counts in most tests
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("event hook", () => {
    it("emits for message.part.updated", async () => {
      await hooks.event({ event: { type: "message.part.updated", sessionID: "s1" } });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.trigger).toBe("event");
      expect(parsed.properties.eventType).toBe("message.part.updated");
      expect(parsed.properties.sessionID).toBe("s1");
    });

    it("emits for session.status", async () => {
      await hooks.event({ event: { type: "session.status", sessionID: "s2" } });
      expect(mockWrite).toHaveBeenCalledTimes(1);
    });

    it("ignores events with no type", async () => {
      await hooks.event({ event: { sessionID: "s1" } });
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it("ignores events with no event object", async () => {
      await hooks.event({});
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it("ignores type: 'heartbeat' to protect against recursion", async () => {
      await hooks.event({ event: { type: "heartbeat", sessionID: "s1" } });
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it("extracts sessionID from event.sessionID", async () => {
      await hooks.event({ event: { type: "test", sessionID: "sid1" } });
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.sessionID).toBe("sid1");
    });

    it("extracts sessionID from event.properties.sessionID", async () => {
      await hooks.event({ event: { type: "test", properties: { sessionID: "sid2" } } });
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.sessionID).toBe("sid2");
    });

    it("extracts sessionID from event.properties.part.sessionID", async () => {
      await hooks.event({ event: { type: "test", properties: { part: { sessionID: "sid3" } } } });
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.sessionID).toBe("sid3");
    });
    
    it("extracts sessionID from event.part.sessionID", async () => {
      await hooks.event({ event: { type: "test", part: { sessionID: "sid4" } } });
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.sessionID).toBe("sid4");
    });
  });

  describe("tool.execute.before and after", () => {
    it("tool.execute.before calls startToolHeartbeat with correct args", async () => {
      await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s1", callID: "c1" }, {});
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.trigger).toBe("tool.execute.before");
      expect(state.activeTools.size).toBe(1);
    });

    it("tool.execute.after calls finishToolHeartbeat with correct args", async () => {
      await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s1", callID: "c1" }, {});
      vi.advanceTimersByTime(5000); // within 10s interval
      await hooks["tool.execute.after"]({ tool: "bash", sessionID: "s1", callID: "c1", args: {} }, {});
      
      // The after heartbeat will be requested and scheduled to flush
      vi.advanceTimersByTime(5000); 
      expect(mockWrite).toHaveBeenCalledTimes(2);
      const parsed = JSON.parse(mockWrite.mock.calls[1][0]);
      expect(parsed.properties.trigger).toBe("tool.execute.after");
      expect(state.activeTools.size).toBe(0);
    });
  });

  describe("idle keepalive integration", () => {
    it("createHooks starts idle keepalive automatically", async () => {
      // Re-create to test the start behavior
      const testState = createState(
        { ...DEFAULT_OPTIONS, intervalMs: 10000 },
        {
          now: () => Date.now(),
          write: mockWrite,
          onceDrain: mockOnceDrain,
        }
      );
      createHooks({} as any, testState);
      
      vi.advanceTimersByTime(10000);
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(mockWrite.mock.calls[0][0]);
      expect(parsed.properties.trigger).toBe("idle");
    });
  });
});
