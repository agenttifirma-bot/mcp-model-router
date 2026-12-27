// Starts the real CLI (src/index.ts via tsx) and checks how MCP_TRANSPORT is interpreted:
// case-insensitive, and an unknown value fails with exit code 1 before anything listens.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const workDir = mkdtempSync(join(tmpdir(), "mcp-router-transport-"));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

interface Run {
  code: number | null;
  stderr: string;
  listened: boolean;
}

function runCli(transport: string): Promise<Run> {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    CONFIG_PATH: join("examples", "routing-demo", "demo-config.yaml"),
    DB_PATH: join(workDir, `db-${Math.random().toString(36).slice(2)}.sqlite`),
    MCP_TRANSPORT: transport,
    MCP_HTTP_HOST: "127.0.0.1",
    MCP_HTTP_PORT: "0",
    MCP_AUTH_TOKEN: "s".repeat(40),
  };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", join("src", "index.ts")], { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let listened = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (!listened && stderr.includes("listening on")) {
        listened = true;
        child.kill("SIGTERM");
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr, listened });
    });
  });
}

describe("MCP_TRANSPORT selection", () => {
  it("is case-insensitive: HTTP starts the HTTP transport", async () => {
    const run = await runCli("HTTP");
    expect(run.listened).toBe(true);
  }, 30_000);

  it("an unknown value exits 1 without listening and names the lowercased value", async () => {
    const run = await runCli("GRPC");
    expect(run.listened).toBe(false);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("mcp-model-router failed to start:");
    expect(run.stderr).toContain("Unknown MCP_TRANSPORT value 'grpc'. Use 'stdio' or 'http'.");
  }, 30_000);

  it("an empty value is not treated as stdio and is rejected", async () => {
    const run = await runCli("");
    expect(run.listened).toBe(false);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("Unknown MCP_TRANSPORT value ''.");
  }, 30_000);
});
