import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createState } from "../src/state.js";
import { resolveOptions } from "../src/config.js";
import { requestHeartbeat, stopIdleHeartbeat } from "../src/heartbeat.js";

describe("file output", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  it("appends NDJSON heartbeats to logFile without using stdout", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-hb-"));
    tmpDirs.push(dir);
    const logFile = path.join(dir, "heartbeat.ndjson");

    const state = createState(
      resolveOptions({
        output: "file",
        logFile,
        intervalMs: 1000,
      })
    );
    stopIdleHeartbeat(state);

    requestHeartbeat(state, { trigger: "idle" });
    requestHeartbeat(state, { trigger: "event", eventType: "session.status", sessionID: "s1" });

    const content = fs.readFileSync(logFile, "utf8").trim().split("\n");
    expect(content.length).toBeGreaterThanOrEqual(1);
    const first = JSON.parse(content[0]);
    expect(first.type).toBe("heartbeat");
    expect(first.properties.source).toBe("opencode-heartbeat");
  });

  it("output none writes nothing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-hb-"));
    tmpDirs.push(dir);
    const logFile = path.join(dir, "should-not-exist.ndjson");

    const state = createState(
      resolveOptions({
        output: "none",
        logFile,
        intervalMs: 1000,
      })
    );
    stopIdleHeartbeat(state);
    requestHeartbeat(state, { trigger: "idle" });

    expect(fs.existsSync(logFile)).toBe(false);
  });
});
