import { vi } from "vitest";
import { createHooks } from "../../src/hooks.js";
import { createState } from "../../src/state.js";
import { resolveOptions } from "../../src/config.js";
import type { HeartbeatOptions } from "../../src/types.js";
import { createFakeClient, SessionRecord } from "./fake-client.js";

export function createPluginHarness(params: {
  options?: HeartbeatOptions;
  seedSessions?: SessionRecord[];
  client?: FakeClient;
} = {}) {
  const client = params.client ?? createFakeClient(params.seedSessions ?? []);
  const lines: string[] = [];
  
  const options = { ...params.options, output: "none" as const };
  const state = createState(resolveOptions(options), {
    write: (line: string) => {
      lines.push(line);
      return true;
    },
    onceDrain: (_cb: () => void) => {},
    now: () => Date.now(),
  });

  const hooks = createHooks({ client } as any, state);

  return {
    client,
    state,
    hooks,
    lines,
    parseLines: () => lines.map((l) => JSON.parse(l)),
  };
}
