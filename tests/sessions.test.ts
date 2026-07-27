import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createState } from "../src/state.js";
import { DEFAULT_OPTIONS } from "../src/config.js";
import { 
  noteSessionInfo, 
  noteStatus, 
  noteProgress, 
  noteWaitingForUser,
  clearSession,
  getSession
} from "../src/sessions.js";

describe("sessions.ts", () => {
  let state: any;
  let stallCalls: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    state = createState(DEFAULT_OPTIONS);
    state.onStall = (id: string) => stallCalls.push(id);
    stallCalls = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("noteSessionInfo creates a new session track", () => {
    noteSessionInfo(state, { sessionID: "s1", parentID: "p1" });
    const s = getSession(state, "s1");
    expect(s).toBeDefined();
    expect(s?.sessionID).toBe("s1");
    expect(s?.parentID).toBe("p1");
  });

  it("noteStatus 'busy' arms stall timer", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    noteStatus(state, { sessionID: "s1", status: "busy" });
    
    const s = getSession(state, "s1");
    expect(s?.status).toBe("busy");
    expect(s?.stallTimer).not.toBeNull();
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs);
    expect(stallCalls).toContain("s1");
  });

  it("noteStatus 'idle' disarms stall timer", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    noteStatus(state, { sessionID: "s1", status: "busy" });
    noteStatus(state, { sessionID: "s1", status: "idle" });
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs);
    expect(stallCalls).not.toContain("s1");
  });

  it("noteProgress resets stall timer", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    noteStatus(state, { sessionID: "s1", status: "busy" });
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs / 2);
    noteProgress(state, { sessionID: "s1" });
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs / 2);
    expect(stallCalls).not.toContain("s1");
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs / 2);
    expect(stallCalls).toContain("s1");
  });

  it("noteWaitingForUser pauses stall detection", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    noteStatus(state, { sessionID: "s1", status: "busy" });
    noteWaitingForUser(state, "s1", true);
    
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs * 2);
    expect(stallCalls).not.toContain("s1");
    
    noteWaitingForUser(state, "s1", false);
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs);
    expect(stallCalls).toContain("s1");
  });

  it("clearSession cleans up", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    clearSession(state, "s1");
    expect(getSession(state, "s1")).toBeUndefined();
  });
});
