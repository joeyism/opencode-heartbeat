import { describe, it, expect } from "vitest";
import { createPluginHarness } from "./helpers/plugin-harness.js";

describe("stall integration: end-to-end recovery with real timers", () => {
  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  it("detects stall and triggers recovery on a child session", async () => {
    const { hooks, client, lines } = createPluginHarness({
      options: {
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
        abortWaitMs: 10,
        intervalMs: 10000,
      }
    });

    // 1. Create a child session
    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child-1", parentID: "parent-1" } },
      }
    });

    // 2. Set it to busy
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child-1", status: { type: "busy" } },
      }
    });

    // 3. Wait for stallMs to elapse
    await wait(1200);
    // Give recovery some time to finish (abort + waitForIdle + promptAsync)
    // abortWaitMs is clamped to 1000ms, so we need > 1000ms
    await wait(1200);

    // 4. Verify heartbeats and client calls
    const parsed = lines.map(l => JSON.parse(l));
    
    const stallHeartbeat = parsed.find(p => p.properties.trigger === "stall");
    expect(stallHeartbeat).toBeDefined();
    expect(stallHeartbeat.properties.sessionID).toBe("child-1");
    expect(stallHeartbeat.properties.parentID).toBe("parent-1");

    const recoveryHeartbeat = parsed.find(p => p.properties.trigger === "stall.recovery");
    expect(recoveryHeartbeat).toBeDefined();
    expect(recoveryHeartbeat.properties.recoveryAttempt).toBe(1);

    expect(client.calls.some(c => c.op === "abort" && c.id === "child-1")).toBe(true);
    expect(client.calls.some(c => c.op === "promptAsync" && c.id === "parent-1")).toBe(true);
    
    const nudge = client.calls.find(c => c.op === "promptAsync" && c.id === "parent-1");
    expect(nudge.body.parts[0].text).toContain("task_id: child-1");
  }, 5000);

  it("does not trigger recovery if progress is made", async () => {
    const { hooks, client, lines } = createPluginHarness({
      options: {
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
      }
    });

    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child-2", parentID: "parent-1" } },
      }
    });

    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child-2", status: { type: "busy" } },
      }
    });

    // Make progress at 600ms
    await wait(600);
    await hooks.event({
      event: {
        type: "message.part.updated",
        properties: { part: { sessionID: "child-2" } },
      }
    });

    // Wait another 700ms (total 1300ms, but only 700ms since progress)
    await wait(700);

    expect(client.calls.some(c => c.op === "abort")).toBe(false);
    expect(lines.map(JSON.parse).some(p => p.properties.trigger === "stall")).toBe(false);

    // Wait another 500ms (total 1200ms since progress)
    await wait(500);
    expect(client.calls.some(c => c.op === "abort")).toBe(true);
  }, 10000);

  it("isolates stalls between sibling sessions", async () => {
    const { hooks, client } = createPluginHarness({
      options: {
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
      }
    });

    // A and B both busy
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "A", parentID: "P" } } } });
    await hooks.event({ event: { type: "session.created", properties: { info: { id: "B", parentID: "P" } } } });
    await hooks.event({ event: { type: "session.status", properties: { sessionID: "A", status: { type: "busy" } } } });
    await hooks.event({ event: { type: "session.status", properties: { sessionID: "B", status: { type: "busy" } } } });

    // B is noisy
    const noisyInterval = setInterval(() => {
      hooks.event({ event: { type: "message.part.updated", properties: { part: { sessionID: "B" } } } });
    }, 300);

    // Wait for A to stall (1200ms > 1000ms)
    await wait(1500);
    clearInterval(noisyInterval);

    expect(client.calls.some(c => c.op === "abort" && c.id === "A")).toBe(true);
    expect(client.calls.some(c => c.op === "abort" && c.id === "B")).toBe(false);
  }, 10000);

  it("keepalive-not-progress: tool.running heartbeat does NOT reset stall timer", async () => {
    const { hooks, client } = createPluginHarness({
      options: {
        stallMs: 1000,
        intervalMs: 400, // Keepalive every 400ms
        childStallAction: "abort-resume-parent",
        toolStallMsByTool: { glob: 1000 }
      }
    });

    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child-3", parentID: "parent-1" } },
      }
    });

    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child-3", status: { type: "busy" } },
      }
    });

    // Start a tool to trigger keepalive
    await hooks["tool.execute.before"]({ tool: "glob", sessionID: "child-3", callID: "c1" }, {});

    // Wait for 1200ms. 
    // At 400ms and 800ms, keepalive heartbeats will be emitted.
    // If they reset the stall timer, we won't stall at 1000ms.
    await wait(1500);

    expect(client.calls.some(c => c.op === "abort" && c.id === "child-3")).toBe(true);
  }, 5000);

  it("incoming tool.running event does NOT reset stall timer", async () => {
    const { hooks, client } = createPluginHarness({
      options: {
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
        toolStallMsByTool: { glob: 1000 }
      }
    });

    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child-4", parentID: "parent-1" } },
      }
    });

    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child-4", status: { type: "busy" } },
      }
    });

    await hooks["tool.execute.before"]({ tool: "glob", sessionID: "child-4", callID: "c1" }, {});

    await wait(600);
    // Simulate incoming tool.running event from host
    await hooks.event({
      event: {
        type: "tool.running",
        properties: { sessionID: "child-4" }
      }
    });

    await wait(600);
    // Total 1200ms. If tool.running reset the timer, it would only be 600ms since last progress.
    expect(client.calls.some(c => c.op === "abort" && c.id === "child-4")).toBe(true);
  }, 5000);
});
