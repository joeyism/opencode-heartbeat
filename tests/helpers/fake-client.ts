export type SessionRecord = {
  id: string;
  parentID?: string;
  status: "idle" | "busy" | "retry";
};

export function createFakeClient(
  seed: SessionRecord[] = [],
  options: { failAbort?: boolean; failPrompt?: boolean } = {}
) {
  const sessions = new Map<string, SessionRecord>(seed.map((s) => [s.id, { ...s }]));
  const calls: Array<{ op: string; id: string; body?: any }> = [];
  const pendingPromptResolvers = new Map<string, Array<(v: any) => void>>();

  const completePrompt = (id: string, data: any = { data: { info: {}, parts: [] } }) => {
    const resolvers = pendingPromptResolvers.get(id);
    if (resolvers) {
      resolvers.forEach((resolve) => resolve(data));
      pendingPromptResolvers.delete(id);
    }
  };

  return {
    calls,
    sessions,
    pendingPromptResolvers,
    completePrompt,
    setStatus(id: string, status: SessionRecord["status"]) {
      const s = sessions.get(id);
      if (s) s.status = status;
    },
    session: {
      get: async ({ path }: { path: { id: string } }) => {
        calls.push({ op: "get", id: path.id });
        const s = sessions.get(path.id);
        if (!s) return { data: undefined, error: { message: "Not found", status: 404 } };
        // SDK shape matches Session type
        return { 
          data: { 
            id: s.id, 
            parentID: s.parentID,
            title: "Session " + s.id,
            projectID: "p1",
            directory: ".",
            version: "0.1.0",
            time: { created: Date.now(), updated: Date.now() }
          }, 
          error: undefined 
        };
      },
      abort: async ({ path }: { path: { id: string } }) => {
        calls.push({ op: "abort", id: path.id });
        if (options.failAbort) {
          return { error: { message: "Abort failed", status: 500 } };
        }
        const s = sessions.get(path.id);
        if (s) s.status = "idle";

        // Resolve pending prompts on abort
        completePrompt(path.id);

        return { data: true };
      },
      prompt: async ({ path, body }: { path: { id: string }; body?: any }) => {
        calls.push({ op: "prompt", id: path.id, body });
        if (options.failPrompt) {
          return { error: { message: "Prompt failed", status: 500 } };
        }
        const s = sessions.get(path.id);
        if (!s || s.status !== "busy") {
          return { data: { info: {}, parts: [] } };
        }
        return new Promise((resolve) => {
          const resolvers = pendingPromptResolvers.get(path.id) ?? [];
          resolvers.push(resolve);
          pendingPromptResolvers.set(path.id, resolvers);
        });
      },
      promptAsync: async ({ path, body }: { path: { id: string }; body?: any }) => {
        calls.push({ op: "promptAsync", id: path.id, body });
        if (options.failPrompt) {
          return { error: { message: "Prompt failed", status: 500 } };
        }
        const s = sessions.get(path.id);
        if (!s || s.status !== "busy") {
          return { data: { info: {}, parts: [] } };
        }
        return new Promise((resolve) => {
          const resolvers = pendingPromptResolvers.get(path.id) ?? [];
          resolvers.push(resolve);
          pendingPromptResolvers.set(path.id, resolvers);
        });
      },
    },
  };
}

export type FakeClient = ReturnType<typeof createFakeClient>;
