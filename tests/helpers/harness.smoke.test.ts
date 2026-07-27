import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPluginHarness } from "./plugin-harness.js";
import { createFakeClient } from "./fake-client.js";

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

  it("prompt waits until abort", async () => {
    const { client } = createPluginHarness({
      seedSessions: [{ id: "s1", status: "busy" }]
    });
    
    let resolved = false;
    const p = client.session.prompt({ path: { id: "s1" } }).then(() => {
      resolved = true;
    });
    
    // Should still be pending
    await new Promise(r => setTimeout(r, 10));
    expect(resolved).toBe(false);
    
    // Abort should resolve it
    await client.session.abort({ path: { id: "s1" } });
    await p;
    expect(resolved).toBe(true);
  });

  it("injects custom client", async () => {
    const client = createFakeClient([{ id: "s1", status: "busy" }]);
    const { client: injected } = createPluginHarness({ client });
    expect(injected).toBe(client);
    expect(client.sessions.has("s1")).toBe(true);
  });
});
