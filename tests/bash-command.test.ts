import { describe, it, expect } from "vitest";
import { classifyBashCommand, extractBashCommand } from "../src/bash-command.js";

describe("extractBashCommand", () => {
  it("reads command from args.command", () => {
    expect(extractBashCommand({ command: "cat /tmp/x" })).toBe("cat /tmp/x");
  });
  it("reads cmd alias", () => {
    expect(extractBashCommand({ cmd: "ls" })).toBe("ls");
  });
  it("returns empty for missing", () => {
    expect(extractBashCommand(undefined)).toBe("");
    expect(extractBashCommand({})).toBe("");
  });
});

describe("classifyBashCommand", () => {
  it("classifies short-read utilities as quick", () => {
    for (const c of [
      "cat /tmp/tsc-domain.out",
      "head -n 20 /tmp/x",
      "tail -f /tmp/x",
      "wc -l foo",
      "echo hi",
      "true",
      "false",
      "pwd",
      "which node",
      "type node",
      "basename /a/b",
      "dirname /a/b",
      "realpath .",
      "readlink -f x",
      "ls -la",
      "ls",
    ]) {
      expect(classifyBashCommand(c), c).toBe("quick");
    }
  });

  it("strips env assignments and sudo", () => {
    expect(classifyBashCommand("FOO=1 BAR=2 cat /tmp/x")).toBe("quick");
    expect(classifyBashCommand("sudo cat /tmp/x")).toBe("quick");
    expect(classifyBashCommand("command cat /tmp/x")).toBe("quick");
  });

  it("uses first pipeline/chain segment only", () => {
    expect(classifyBashCommand("cat /tmp/x | head")).toBe("quick");
    expect(classifyBashCommand("cat /tmp/x && echo ok")).toBe("quick");
    expect(classifyBashCommand("npm test && cat out")).toBe("long");
  });

  it("classifies package/build/test as long", () => {
    for (const c of [
      "npm install",
      "npm run typecheck",
      "npx vitest run",
      "npx tsc --noEmit",
      "pnpm test",
      "yarn build",
      "bun test",
      "go test ./...",
      "cargo test",
      "pytest",
      "make -j4",
      "docker build .",
      "sleep 120",
    ]) {
      expect(classifyBashCommand(c), c).toBe("long");
    }
  });

  it("unknown commands default to long (safe)", () => {
    expect(classifyBashCommand("my-custom-script.sh")).toBe("long");
    expect(classifyBashCommand("python train.py")).toBe("long");
  });

  it("empty command is unknown → long", () => {
    expect(classifyBashCommand("")).toBe("long");
    expect(classifyBashCommand("   ")).toBe("long");
  });
});
