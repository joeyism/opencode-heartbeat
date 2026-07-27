import { describe, it, expect } from "vitest";
import { createPluginHarness } from "./helpers/plugin-harness.js";

describe("tool stall integration", () => {
  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function seedBusyChild(hooks: any, id = "child", parent = "parent") {
    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id, parentID: parent } },
      },
    });
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: id, status: { type: "busy" } },
      },
    });
  }

  it("D1 (A1 Repro): hung glob stalls and triggers abort-resume", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      seedSessions: [{ id: "child", parentID: "parent", status: "busy" }],
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 5000,
        toolStallMsByTool: { glob: 1000 },
        childStallAction: "abort-resume-parent",
        abortWaitMs: 50,
      },
    });

    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child", status: { type: "busy" } },
      },
    });
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "1" },
      {}
    );

    await wait(2500);

    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(client.calls.some((c) => c.op === "promptAsync" && c.id === "parent")).toBe(true);
  }, 5000);


  it("A1-gap: hung glob stalls WITHOUT session.status busy", async () => {
    // Production hang: child got tools but never session.status busy.
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 10_000, // stream budget high — only tool path should fire
        toolStallMsByTool: { glob: 1000, grep: 1000, read: 1000 },
        childStallAction: "abort-resume-parent",
        abortWaitMs: 50,
      },
    });

    // session.created with parentID only — NO session.status
    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child", parentID: "parent" } },
      },
    });

    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "call-glob" },
      {}
    );

    // keepalive-style silence (no after); wait past glob budget
    await wait(1500);

    const lines = parseLines();
    expect(lines.some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(client.calls.some((c) => c.op === "promptAsync" && c.id === "parent")).toBe(true);
  }, 5000);

  it("A1-gap: bash-only without busy does NOT short-stall", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 400,
        childStallAction: "abort-resume-parent",
        abortWaitMs: 50,
      },
    });

    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child", parentID: "parent" } },
      },
    });
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );

    await wait(1000);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(false);
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);
  }, 5000);

  it("D2 (Dual Tools): glob + grep both hung -> stalls at min budget", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 5000,
        toolStallMsByTool: { glob: 2000, grep: 1000 },
        childStallAction: "abort-resume-parent",
      },
    });

    await seedBusyChild(hooks);
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "1" },
      {}
    );
    await hooks["tool.execute.before"](
      { tool: "grep", sessionID: "child", callID: "2" },
      {}
    );

    await wait(1200);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
  }, 5000);

  it("D4: read hung -> stalls at map[read]", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 5000,
        toolStallMsByTool: { read: 1000 },
        childStallAction: "abort-resume-parent",
      },
    });

    await seedBusyChild(hooks);
    await hooks["tool.execute.before"](
      { tool: "read", sessionID: "child", callID: "1" },
      {}
    );

    await wait(1200);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
  }, 5000);

  it("D6 (Siblings): A glob hung, B message noise -> ONLY A aborted", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 5000,
        toolStallMsByTool: { glob: 1000 },
        childStallAction: "abort-resume-parent",
      },
    });

    // Seed two children
    await seedBusyChild(hooks, "childA", "parent");
    await seedBusyChild(hooks, "childB", "parent");

    // A starts glob
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "childA", callID: "1" },
      {}
    );

    // B has noise (progress)
    await wait(500);
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "childB", status: { type: "busy" } },
      },
    });

    await wait(700);

    // A should stall, B should not
    const stalls = parseLines().filter((p) => p.properties.trigger === "stall");
    expect(stalls.some((s) => s.properties.sessionID === "childA")).toBe(true);
    expect(stalls.some((s) => s.properties.sessionID === "childB")).toBe(false);

    expect(client.calls.some((c) => c.op === "abort" && c.id === "childA")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort" && c.id === "childB")).toBe(false);
  }, 5000);

  it("D8 (Report-only): action='report' -> stall heartbeat emitted, NO abort called", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 5000,
        toolStallMsByTool: { glob: 1000 },
        childStallAction: "report",
      },
    });

    await seedBusyChild(hooks);
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "1" },
      {}
    );

    await wait(1200);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);
  }, 5000);

  it("C5/D3: hung bash (unmapped) does NOT stall on tool silence", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 400,
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
    await seedBusyChild(hooks);

    // 2. Start an unmapped tool (bash)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );

    // 3. Wait longer than stallMs
    await wait(1000);

    // 4. Verify no stall triggered
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(false);
  }, 5000);

  it("G2: finishing a tool rearms stall watch with the stream budget (stallMs)", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
    await seedBusyChild(hooks);

    // 2. Start and finish an unmapped tool (bash)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );
    await wait(200);
    await hooks["tool.execute.after"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );

    // 3. Wait for stallMs (from the finish time)
    await wait(800);
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);

    await wait(500);
    // 4. Verify stall triggered after stallMs
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
  }, 5000);

  it("D10 (Mixed): glob (mapped) + bash (unmapped) -> glob budget still triggers stall", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 3000,
        toolStallMsByTool: { glob: 1000 },
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
    await seedBusyChild(hooks);

    // 2. Start bash (unmapped) then glob (mapped)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );
    await wait(100);
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "2" },
      {}
    );

    // 3. Wait for glob budget (1000ms)
    await wait(1200);

    // 4. Verify stall triggered
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
  }, 5000);
});
