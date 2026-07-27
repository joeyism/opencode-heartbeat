import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHooks } from "../src/hooks.js";
import { createState } from "../src/state.js";
import { DEFAULT_OPTIONS } from "../src/config.js";
import * as recover from "../src/recover.js";

describe("hooks.ts coverage extensions", () => {
  let state: any;
  let hooks: any;

  beforeEach(() => {
    state = createState(DEFAULT_OPTIONS);
    hooks = createHooks({ client: {} } as any, state);
  });

  it("handles event without sessionID", async () => {
    await hooks.event({ event: { type: "test" } });
    expect(state.sessions.size).toBe(0);
  });

  it("handleSessionEvent with created event and sessionID but no info", async () => {
    await hooks.event({
      event: { type: "session.created", sessionID: "s1", properties: {} }
    });
    // ensureSessionKnown still tracks the session; parentID stays unknown without info/get
    expect(state.sessions.get("s1")).toBeDefined();
    expect(state.sessions.get("s1")?.parentID).toBeUndefined();
  });

  it("handles permission.ask hook", async () => {
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "s1" } } } });
    await hooks["permission.ask"]({ sessionID: "s1" });
    expect(state.sessions.get("s1")?.waitingForUser).toBe(true);
  });

  it("handles permission.asked event", async () => {
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "s1" } } } });
    await hooks.event({ event: { type: "permission.asked", sessionID: "s1" } });
    expect(state.sessions.get("s1")?.waitingForUser).toBe(true);
  });

  it("handles permission.replied event", async () => {
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "s1" } } } });
    await hooks.event({ event: { type: "permission.replied", sessionID: "s1" } });
    expect(state.sessions.get("s1")?.waitingForUser).toBe(false);
  });

  it("handles session.status with parentID", async () => {
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "c1", parentID: "p1", status: { type: "busy" } }
      }
    });
    expect(state.sessions.get("c1")?.parentID).toBe("p1");
  });

  it("handles session.idle with top-level sessionID", async () => {
    await hooks.event({
      event: {
        type: "session.idle",
        sessionID: "s1"
      }
    });
    expect(state.sessions.get("s1")?.status).toBe("idle");
  });

  it("extracts sessionID from part.sessionID", async () => {
    await hooks.event({
      event: { type: "session.status", part: { sessionID: "sid4" }, properties: { status: { type: "busy" } } }
    });
    expect(state.sessions.has("sid4")).toBe(true);
  });

  it("extracts sessionID from properties.part.sessionID", async () => {
    await hooks.event({
      event: { type: "session.status", properties: { part: { sessionID: "sid5" }, status: { type: "busy" } } }
    });
    expect(state.sessions.has("sid5")).toBe(true);
  });

  it("extracts sessionID from properties.sessionID", async () => {
    await hooks.event({
      event: { type: "session.status", properties: { sessionID: "sid8", status: { type: "busy" } } }
    });
    expect(state.sessions.has("sid8")).toBe(true);
  });

  it("handleSessionEvent ignores unknown status", async () => {
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "sid9" } } } });
    await hooks.event({
      event: { type: "session.status", properties: { sessionID: "sid9", status: { type: "unknown" } } }
    });
    expect(state.sessions.get("sid9")?.status).toBe("idle");
  });
  
  it("onStall catch branch", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(recover, "recoverStalledChild").mockRejectedValue(new Error("fail"));
    state.onStall("s1");
    await new Promise(r => process.nextTick(r));
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    vi.useRealTimers();
  });
});
