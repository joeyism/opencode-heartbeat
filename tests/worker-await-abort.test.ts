import { describe, it, expect } from "vitest";
import { createPluginHarness } from "./helpers/plugin-harness.js";

describe("worker-await-abort", () => {
  it("F1/F2: abort unblocks a pending prompt promise (modeling hung worker)", async () => {
    const { client, state, hooks } = createPluginHarness({
      seedSessions: [
        { id: "parent", status: "idle" },
        { id: "child", parentID: "parent", status: "busy" }
      ],
      options: {
        childStallAction: "abort-resume-parent",
        stallMs: 1000,
        abortWaitMs: 1000
      }
    });

    // Make the session known to the state via hooks
    await hooks.event({ 
      event: { 
        type: "session.created", 
        properties: { info: { id: "child", parentID: "parent" } } 
      } 
    });
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child", status: { type: "busy" } }
      }
    });

    // Simulate a worker calling prompt on the child session.
    // In our fake client, prompt() on a busy session returns a promise that 
    // only resolves when abort() or completePrompt() is called.
    const promptPromise = client.session.prompt({ 
      path: { id: "child" }, 
      body: { parts: [{ text: "hello" }] } 
    });

    let resolved = false;
    promptPromise.then(() => { resolved = true; });

    // Wait a bit to ensure it's still pending
    await new Promise(r => setTimeout(r, 50));
    expect(resolved).toBe(false);

    // Trigger stall recovery manually (simulating what the heartbeat loop does)
    state.onStall!("child");

    // The recovery logic (recoverStalledChild) will call client.session.abort("child").
    // Our fake client's abort() implementation calls completePrompt(id), 
    // which resolves the pending prompt promise.
    await promptPromise;
    expect(resolved).toBe(true);
    
    // Wait for the rest of recovery to complete (waitForIdle + promptAsync)
    await new Promise(r => setTimeout(r, 1200));

    // Verify abort was called on the child
    expect(client.calls.some(c => c.op === "abort" && c.id === "child")).toBe(true);
    
    // Verify parent was nudged with the task_id
    const nudge = client.calls.find(c => c.op === "promptAsync" && c.id === "parent");
    expect(nudge).toBeDefined();
    expect(nudge?.body?.parts?.[0]?.text).toContain("task_id: child");
  });
});
