import type { PluginInput } from "@opencode-ai/plugin";
import {
  finishToolHeartbeat,
  requestHeartbeat,
  startToolHeartbeat,
  startIdleHeartbeat,
} from "./heartbeat.js";
import type { HeartbeatState } from "./types.js";

export function createHooks(_ctx: PluginInput, state: HeartbeatState) {
  startIdleHeartbeat(state);
  
  return {
    event: async (input: { event?: Record<string, any> }) => {
      const event = input?.event;
      if (!event?.type) {
        return;
      }

      if (event.type === "heartbeat") {
        return;
      }

      requestHeartbeat(state, {
        trigger: "event",
        eventType: event.type,
        sessionID: extractSessionID(event),
      });
    },

    "tool.execute.before": async (
      input: { tool: string; sessionID?: string; callID?: string },
      _output: { args?: unknown }
    ) => {
      startToolHeartbeat(state, input);
    },

    "tool.execute.after": async (
      input: { tool: string; sessionID?: string; callID?: string; args?: unknown },
      _output: { title?: string; output?: string; metadata?: unknown }
    ) => {
      finishToolHeartbeat(state, input);
    },
  };
}

function extractSessionID(event: Record<string, any>): string | undefined {
  return (
    event.sessionID ??
    event.properties?.sessionID ??
    event.part?.sessionID ??
    event.properties?.part?.sessionID
  );
}
