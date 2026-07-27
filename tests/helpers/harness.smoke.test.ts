import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPluginHarness } from "./plugin-harness.js";

describe("plugin-harness smoke test", () => {
  it("initializes with client and captures writes", async () => {
    const { hooks, client, lines } = createPluginHarness({
      options: { intervalMs: 1000 }
    });

    expect(client).toBeDefined();
    expect(hooks).toBeDefined();
    
    // Trigger an event
    await hooks.event({ event: { type: "test", sessionID: "s1" } });
    
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed.properties.sessionID).toBe("s1");
  });
});
