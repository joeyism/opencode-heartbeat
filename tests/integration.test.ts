import { describe, it, expect, afterEach } from "vitest";
import { createHooks } from "../src/hooks.js";
import { createState } from "../src/state.js";
import { stopIdleHeartbeat } from "../src/heartbeat.js";
import type { HeartbeatState } from "../src/types.js";

/**
 * Integration tests using REAL timers and the actual plugin wiring.
 * Only mocks `write` (to capture output) and `onceDrain` (to avoid touching real stdout).
 * Everything else — setTimeout, clearTimeout, Date.now — is the real runtime.
 */
describe("integration: idle keepalive with real timers", () => {
  let state: HeartbeatState;
  const captured: string[] = [];

  afterEach(() => {
    stopIdleHeartbeat(state);
    captured.length = 0;
  });

  function setup(intervalMs: number) {
    state = createState(
      { intervalMs, includeDetails: true, includeSessionID: true },
      {
        write: (line: string) => {
          captured.push(line);
          return true;
        },
        onceDrain: () => {},
      }
    );
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  it("emits idle heartbeat on real clock after silence", async () => {
    setup(200); // 200ms interval for fast test
    createHooks({} as any, state);

    // Wait long enough for at least one idle heartbeat
    await wait(350);

    expect(captured.length).toBeGreaterThanOrEqual(1);
    const parsed = JSON.parse(captured[0]);
    expect(parsed.type).toBe("heartbeat");
    expect(parsed.properties.trigger).toBe("idle");
    expect(parsed.properties.source).toBe("opencode-heartbeat");
    expect(typeof parsed.properties.unixMs).toBe("number");
    expect(typeof parsed.properties.timestamp).toBe("string");
  }, 2000);

  it("idle heartbeat repeats on real clock", async () => {
    setup(150);
    createHooks({} as any, state);

    await wait(500);

    expect(captured.length).toBeGreaterThanOrEqual(2);
    for (const line of captured) {
      const parsed = JSON.parse(line);
      expect(parsed.properties.trigger).toBe("idle");
    }
  }, 2000);

  it("event activity resets idle deadline on real clock", async () => {
    setup(200);
    const hooks = createHooks({} as any, state);

    // Keep sending events every 100ms — idle should never fire
    const interval = setInterval(async () => {
      await hooks.event({ event: { type: "session.status", sessionID: "s1" } });
    }, 100);

    await wait(500);
    clearInterval(interval);

    // All captured heartbeats should be "event", not "idle"
    for (const line of captured) {
      const parsed = JSON.parse(line);
      expect(parsed.properties.trigger).toBe("event");
    }
  }, 2000);

  it("idle resumes after event activity stops on real clock", async () => {
    setup(200);
    const hooks = createHooks({} as any, state);

    // Send one event
    await hooks.event({ event: { type: "session.status", sessionID: "s1" } });
    expect(captured.length).toBe(1);
    expect(JSON.parse(captured[0]).properties.trigger).toBe("event");

    // Wait for idle to kick in
    await wait(350);

    const idleHeartbeats = captured.filter((line) => {
      return JSON.parse(line).properties.trigger === "idle";
    });
    expect(idleHeartbeats.length).toBeGreaterThanOrEqual(1);
  }, 2000);
});
