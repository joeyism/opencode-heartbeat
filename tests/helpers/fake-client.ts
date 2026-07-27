export type SessionRecord = {
  id: string;
  parentID?: string;
  status: "idle" | "busy" | "retry";
};

export function createFakeClient(seed: SessionRecord[] = []) {
  const sessions = new Map<string, SessionRecord>(seed.map((s) => [s.id, { ...s }]));
  const calls: Array<{ op: string; id: string; body?: any }> = [];

  return {
    calls,
    sessions,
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
        const s = sessions.get(path.id);
        if (s) s.status = "idle";
        return { data: true };
      },
      prompt: async ({ path, body }: { path: { id: string }; body?: any }) => {
        calls.push({ op: "prompt", id: path.id, body });
        return { data: { info: {}, parts: [] } };
      },
      promptAsync: async ({ path, body }: { path: { id: string }; body?: any }) => {
        calls.push({ op: "promptAsync", id: path.id, body });
        return { data: { info: {}, parts: [] } };
      },
    },
  };
}

export type FakeClient = ReturnType<typeof createFakeClient>;
