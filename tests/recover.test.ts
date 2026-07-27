import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createState } from "../src/state.js";
import { resolveOptions } from "../src/config.js";
import { createFakeClient } from "./helpers/fake-client.js";
import { recoverStalledChild } from "../src/recover.js";
import { noteSessionInfo, noteStatus } from "../src/sessions.js";

describe("recover.ts", () => {
  let state: any;
  let client: any;

  beforeEach(() => {
    client = createFakeClient([
      { id: "parent", status: "idle" },
      { id: "child", parentID: "parent", status: "busy" }
    ]);
    state = createState(resolveOptions({ 
      childStallAction: "abort-resume-parent",
      stallMs: 1000,
      abortWaitMs: 10
    }));
    state.client = client;
    
    // Seed session tracker
    noteSessionInfo(state, { sessionID: "child", parentID: "parent" });
    noteStatus(state, { sessionID: "child", status: "busy" });
  });

  it("successfully aborts child and nudges parent", async () => {
    const recoveryPromise = recoverStalledChild(state, "child");
    
    expect(state.recoveryInFlight.has("child")).toBe(true);
    
    // Signal idle for child
    noteStatus(state, { sessionID: "child", status: "idle" });
    
    await recoveryPromise;
    
    expect(client.calls.some(c => c.op === "abort" && c.id === "child")).toBe(true);
    expect(client.calls.some(c => c.op === "promptAsync" && c.id === "parent")).toBe(true);
    expect(state.recoveryInFlight.has("child")).toBe(false);
    expect(state.sessions.get("child")?.recoveryCount).toBe(1);
    
    const nudge = client.calls.find(c => c.op === "promptAsync" && c.id === "parent");
    expect(nudge.body.parts[0].text).toContain("task_id: child");
  });

  it("times out waiting for idle but still nudges parent", async () => {
    state.options.abortWaitMs = 20;
    // Don't signal idle
    await recoverStalledChild(state, "child");
    
    expect(client.calls.some(c => c.op === "promptAsync" && c.id === "parent")).toBe(true);
  });

  it("skips recovery if session is primary", async () => {
    noteSessionInfo(state, { sessionID: "primary" });
    noteStatus(state, { sessionID: "primary", status: "busy" });
    
    await recoverStalledChild(state, "primary");
    expect(client.calls.some(c => c.op === "abort")).toBe(false);
  });

  it("skips recovery if action is report only", async () => {
    state.options.childStallAction = "report";
    await recoverStalledChild(state, "child");
    expect(client.calls.some(c => c.op === "abort")).toBe(false);
  });

  it("stops after max recoveries", async () => {
    const session = state.sessions.get("child");
    session.recoveryCount = 3; // max
    
    await recoverStalledChild(state, "child");
    expect(client.calls.some(c => c.op === "abort")).toBe(false);
  });

  it("handles abort error gracefully", async () => {
    client.session.abort = vi.fn().mockRejectedValue(new Error("Abort failed"));
    
    await recoverStalledChild(state, "child");
    
    expect(state.recoveryInFlight.has("child")).toBe(false);
    expect(client.calls.some(c => c.op === "promptAsync")).toBe(false);
  });

  it("attempts to fetch parentID if missing", async () => {
    client.sessions.set("child2", { id: "child2", parentID: "parent2", status: "busy" });
    noteSessionInfo(state, { sessionID: "child2" }); // no parentID yet
    noteStatus(state, { sessionID: "child2", status: "busy" });

    await recoverStalledChild(state, "child2");
    
    expect(client.calls.some(c => c.op === "get" && c.id === "child2")).toBe(true);
    expect(client.calls.some(c => c.op === "abort" && c.id === "child2")).toBe(true);
  });

  it("skips if session not tracked", async () => {
    await recoverStalledChild(state, "unknown");
    expect(client.calls.length).toBe(0);
  });

  it("skips if recovery already in flight", async () => {
    state.recoveryInFlight.add("child");
    await recoverStalledChild(state, "child");
    // Should NOT have incremented recoveryCount or called abort
    expect(state.sessions.get("child")?.recoveryCount).toBe(0);
  });

  it("skips if parentID still missing after fetch", async () => {
    client.sessions.set("orphan-real", { id: "orphan-real", status: "busy" }); 
    noteSessionInfo(state, { sessionID: "orphan-real" });
    noteStatus(state, { sessionID: "orphan-real", status: "busy" });

    await recoverStalledChild(state, "orphan-real");
    expect(client.calls.some(c => c.op === "abort")).toBe(false);
  });

  it("handles fetch error gracefully", async () => {
    client.session.get = vi.fn().mockRejectedValue(new Error("Get failed"));
    noteSessionInfo(state, { sessionID: "fail-fetch" });
    noteStatus(state, { sessionID: "fail-fetch", status: "busy" });

    await recoverStalledChild(state, "fail-fetch");
    expect(client.calls.some(c => c.op === "abort")).toBe(false);
  });

  it("handles prompt error gracefully with non-Error throw", async () => {
    client.session.promptAsync = vi.fn().mockImplementation(() => { throw "fail string"; });
    
    await recoverStalledChild(state, "child");
    
    expect(client.calls.some(c => c.op === "abort")).toBe(true);
    expect(state.recoveryInFlight.has("child")).toBe(false);
  });

  it("uses prompt if promptAsync is missing", async () => {
    client.session.promptAsync = undefined;
    client.session.prompt = vi.fn().mockResolvedValue({ data: {} });
    
    await recoverStalledChild(state, "child");
    expect(client.session.prompt).toHaveBeenCalled();
  });

  it("skips client calls if client is missing", async () => {
    state.client = undefined;
    await recoverStalledChild(state, "child");
    // Should skip client.session.abort etc
  });
});
