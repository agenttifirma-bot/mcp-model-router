import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher } from "undici";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runEval } from "../src/eval/runEval.js";
import { createServer } from "../src/server/createServer.js";
import { clearModelsCache } from "../src/models/availableModels.js";
import { AppConfigSchema, type AppConfig } from "../src/config/schema.js";

const BASE = "http://litellm.local:4000";
const SECRET_PROMPT = "INTERNAL-ROUTE-PROMPT do not leak this text";

function makeConfig(): AppConfig {
  return AppConfigSchema.parse({
    provider: { baseUrl: BASE, apiKey: "test-key-not-real", timeoutMs: 5000 },
    tasks: {
      general: { model: "model-a", fallbackModel: "model-b", systemPrompt: SECRET_PROMPT, timeoutMs: 1234 },
      code: { model: "model-b" },
    },
    usage: { baseUrl: BASE },
    eval: { allowedModels: ["model-a", "model-b"], concurrency: 1 },
    database: { path: ":memory:" },
  });
}

async function connect(config: AppConfig) {
  const server = createServer(config);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("run_eval per-model pass rate with failed calls", () => {
  let mockAgent: MockAgent;
  const originalDispatcher = getGlobalDispatcher();
  let evalDir: string;
  let counter = 0;
  const originalEvalDir = process.env.EVAL_DIR;

  beforeAll(() => {
    evalDir = mkdtempSync(join(tmpdir(), "mmr-eval-errors-"));
    process.env.EVAL_DIR = evalDir;
  });
  afterAll(() => {
    if (originalEvalDir === undefined) delete process.env.EVAL_DIR;
    else process.env.EVAL_DIR = originalEvalDir;
    rmSync(evalDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    mockAgent = new MockAgent();
    mockAgent.disableNetConnect();
    setGlobalDispatcher(mockAgent);
  });
  afterEach(async () => {
    setGlobalDispatcher(originalDispatcher);
    await mockAgent.close();
  });

  function writePromptSet(json: unknown): string {
    const path = join(evalDir, `prompts-${counter++}.json`);
    writeFileSync(path, JSON.stringify(json), "utf8");
    return path;
  }

  const ok = (text: string) => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });

  it("a model whose half of the calls fail does not show 100% over all attempts", async () => {
    const path = writePromptSet([
      { id: "p-01", prompt: "2+2?", expectedContains: "4" },
      { id: "p-02", prompt: "2+3?", expectedContains: "5" },
    ]);
    const pool = mockAgent.get(BASE);
    pool.intercept({ path: "/chat/completions", method: "POST" }).reply(200, ok("4"));
    pool.intercept({ path: "/chat/completions", method: "POST" }).reply(500, "upstream timeout");

    const report = await runEval(makeConfig(), { promptSetPath: path, models: ["model-a"] });
    const m = report.perModel[0];
    // Existing field keeps its meaning: errors are left out.
    expect(m.passRate).toBe(1);
    expect(m.errorCount).toBe(1);
    expect(m.passedCount).toBe(1);
    expect(m.expectedCount).toBe(2);
    expect(m.passRateIncludingErrors).toBe(0.5);
  });

  it("all calls failing gives 0 over all attempts instead of only null", async () => {
    const path = writePromptSet([
      { id: "p-01", prompt: "2+2?", expectedContains: "4" },
      { id: "p-02", prompt: "2+3?", expectedContains: "5" },
    ]);
    mockAgent.get(BASE).intercept({ path: "/chat/completions", method: "POST" }).reply(500, "x").times(2);

    const report = await runEval(makeConfig(), { promptSetPath: path, models: ["model-a"] });
    const m = report.perModel[0];
    expect(m.passRate).toBeNull();
    expect(m.passRateIncludingErrors).toBe(0);
    expect(m.expectedCount).toBe(2);
    expect(m.errorCount).toBe(2);
  });

  it("without expectedContains both pass rates stay null", async () => {
    const path = writePromptSet([{ id: "p-01", prompt: "hi" }]);
    mockAgent.get(BASE).intercept({ path: "/chat/completions", method: "POST" }).reply(500, "x");
    const report = await runEval(makeConfig(), { promptSetPath: path, models: ["model-a"] });
    expect(report.perModel[0].passRate).toBeNull();
    expect(report.perModel[0].passRateIncludingErrors).toBeNull();
    expect(report.perModel[0].expectedCount).toBe(0);
  });

  it("the run_eval text summary shows both pass rates and the error count", async () => {
    const path = writePromptSet([
      { id: "p-01", prompt: "2+2?", expectedContains: "4" },
      { id: "p-02", prompt: "2+3?", expectedContains: "5" },
    ]);
    const pool = mockAgent.get(BASE);
    pool.intercept({ path: "/chat/completions", method: "POST" }).reply(200, ok("4"));
    pool.intercept({ path: "/chat/completions", method: "POST" }).reply(500, "x");

    const client = await connect(makeConfig());
    const res = (await client.callTool({ name: "run_eval", arguments: { promptSetPath: path, models: ["model-a"] } })) as {
      content: Array<{ text: string }>;
    };
    await client.close();
    const modelLine = res.content[0].text.split("\n").find((l) => l.startsWith("- model-a:"))!;
    expect(modelLine).toContain("pass 100% of answered");
    expect(modelLine).toContain("pass 50% of all attempts (1/2)");
    expect(modelLine).toContain("errors 1/2");
  });
});

describe("list_models does not expose route system prompts", () => {
  let mockAgent: MockAgent;
  const originalDispatcher = getGlobalDispatcher();

  beforeEach(() => {
    clearModelsCache();
    mockAgent = new MockAgent();
    mockAgent.disableNetConnect();
    setGlobalDispatcher(mockAgent);
  });
  afterEach(async () => {
    setGlobalDispatcher(originalDispatcher);
    await mockAgent.close();
  });

  for (const fetchOk of [true, false]) {
    it(`returns only model and fallbackModel per task (models fetch ${fetchOk ? "ok" : "failed"})`, async () => {
      const pool = mockAgent.get(BASE).intercept({ path: "/models", method: "GET" });
      if (fetchOk) pool.reply(200, { data: [{ id: "model-a" }, { id: "model-b" }] });
      else pool.reply(500, "x");

      const client = await connect(makeConfig());
      const res = (await client.callTool({ name: "list_models", arguments: {} })) as {
        content: Array<{ text: string }>;
        structuredContent: Record<string, any>;
      };
      await client.close();

      expect(JSON.stringify(res)).not.toContain("INTERNAL-ROUTE-PROMPT");
      expect(res.structuredContent.tasks).toEqual({
        general: { model: "model-a", fallbackModel: "model-b" },
        code: { model: "model-b" },
      });
    });
  }
});
