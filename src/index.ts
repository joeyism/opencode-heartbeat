import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { resolveOptions } from "./config.js";
import { createHooks } from "./hooks.js";
import { createState } from "./state.js";
import type { HeartbeatOptions } from "./types.js";

const heartbeat = async (
  ctx: PluginInput,
  options?: HeartbeatOptions
): Promise<Hooks> => {
  const resolved = resolveOptions(options);
  const state = createState(resolved);
  return createHooks(ctx, state);
};

export { heartbeat };
export default heartbeat;
