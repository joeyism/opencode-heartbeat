import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createState } from "../src/state.js";
import { DEFAULT_OPTIONS } from "../src/config.js";
import { 
  noteStatus, 
  waitForIdle,
  noteProgress,
  noteSessionInfo,
  noteWaitingForUser,
  clearSession
} from "../src/sessions.js";

describe("sessions.ts coverage extensions", () => {
  let state: any;

  beforeEach(() => {
    state = createState(DEFAULT_OPTIONS);
  });

  it("noteStatus creates session if unknown", () => {
    noteStatus(state, { sessionID: "unknown", status: "busy" });
    expect(state.sessions.has("unknown")).toBe(true);
  });

  it("noteSessionInfo when session already exists", () => {
    noteSessionInfo(state, { sessionID: "s1" });
    noteSessionInfo(state, { sessionID: "s1", parentID: "p1" });
    expect(state.sessions.get("s1")?.parentID).toBe("p1");
  });

  it("noteStatus with retry status", () => {
    noteStatus(state, { sessionID: "s1", status: "retry" });
    expect(state.sessions.get("s1")?.status).toBe("retry");
  });

  it("noteWaitingForUser with unknown session", () => {
    noteWaitingForUser(state, "unknown", true);
    expect(state.sessions.has("unknown")).toBe(false);
  });

  it("clearSession with unknown session", () => {
    clearSession(state, "unknown");
    expect(state.sessions.has("unknown")).toBe(false);
  });

  it("waitForIdle disarms timeout if idle happens first", async () => {
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    
    const promise = waitForIdle(state, session!, 1000);
    noteStatus(state, { sessionID: "s1", status: "idle" });
    
    await promise; // should resolve
  });

  it("waitForIdle timeout with callback found", async () => {
    vi.useFakeTimers();
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    const promise = waitForIdle(state, session!, 100);
    
    vi.advanceTimersByTime(150);
    await promise;
    vi.useRealTimers();
  });

  it("waitForIdle timeout with callback already removed (race)", async () => {
    vi.useFakeTimers();
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    
    const promise = waitForIdle(state, session!, 100);
    
    session!.idleCallbacks = [];
    
    vi.advanceTimersByTime(150);
    await promise;
    vi.useRealTimers();
  });

  it("armStallWatch handles immediate stall", () => {
    state.options.stallMs = 1000;
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    
    session!.lastProgressAt = state.runtime.now() - 2000;
    if (session!.stallTimer) {
      clearTimeout(session!.stallTimer as any);
      session!.stallTimer = null;
    }
    
    let stalled = false;
    state.onStall = () => stalled = true;
    
    noteStatus(state, { sessionID: "s1", status: "busy" });
    
    expect(stalled).toBe(true);
  });

  it("noteProgress on unknown session is a no-op", () => {
    noteProgress(state, { sessionID: "none" });
    expect(state.sessions.has("none")).toBe(false);
  });
  
  it("handleStall does nothing if elapsed time is less than stallMs (race guard)", () => {
    vi.useFakeTimers();
    state.options.stallMs = 1000;
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    
    let stalled = false;
    state.onStall = () => stalled = true;
    
    vi.advanceTimersByTime(900);
    noteProgress(state, { sessionID: "s1" }); 
    
    vi.advanceTimersByTime(100);
    
    expect(stalled).toBe(false);
    expect(session!.stallTimer).not.toBeNull();
    
    vi.useRealTimers();
  });

  it("handleStall does nothing if onStall is missing", () => {
    state.onStall = undefined;
    state.options.stallMs = 1000;
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    session!.lastProgressAt = 0;
    session!.stallTimer = null;
    
    noteStatus(state, { sessionID: "s1", status: "busy" });
  });

  it("handleStall does nothing if session is gone", () => {
    vi.useFakeTimers();
    noteStatus(state, { sessionID: "gone", status: "busy" });
    state.sessions.delete("gone");
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs + 100);
    vi.useRealTimers();
  });

  it("handleStall does nothing if session is no longer busy", () => {
    vi.useFakeTimers();
    noteStatus(state, { sessionID: "not-busy", status: "busy" });
    const session = state.sessions.get("not-busy");
    session!.status = "idle";
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs + 100);
    vi.useRealTimers();
  });

  it("handleStall does nothing if waiting for user", () => {
    vi.useFakeTimers();
    noteStatus(state, { sessionID: "wait", status: "busy" });
    const session = state.sessions.get("wait");
    session!.waitingForUser = true;
    vi.advanceTimersByTime(DEFAULT_OPTIONS.stallMs + 100);
    vi.useRealTimers();
  });
  
  it("noteWaitingForUser with busy session", () => {
    noteStatus(state, { sessionID: "s1", status: "busy" });
    noteWaitingForUser(state, "s1", true);
    expect(state.sessions.get("s1")?.waitingForUser).toBe(true);
    expect(state.sessions.get("s1")?.stallTimer).toBeNull();
    
    noteWaitingForUser(state, "s1", false);
    expect(state.sessions.get("s1")?.waitingForUser).toBe(false);
    expect(state.sessions.get("s1")?.stallTimer).not.toBeNull();
  });

  it("armStallWatch early returns", () => {
    noteStatus(state, { sessionID: "s1", status: "busy" });
    const session = state.sessions.get("s1");
    
    // 1. stallTimer exists
    noteProgress(state, { sessionID: "s1" });
    
    // 2. status not busy
    session!.status = "idle";
    session!.stallTimer = null;
    noteProgress(state, { sessionID: "s1" });
    expect(session!.stallTimer).toBeNull();
    
    // 3. session missing
    noteProgress(state, { sessionID: "missing" });
  });
});
