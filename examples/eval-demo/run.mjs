#!/usr/bin/env node
// Eval demo: runs mcp-model-router as a real MCP server (stdio) and calls its
// run_eval tool to compare two models on the same prompts. The models are fake
// (see fake-provider.mjs), the server and the evaluation are real.
//
//   npm run build && npm run example:eval
//
// Option: --from-source runs src/index.ts through tsx instead of dist/index.js
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFakeProvider } from "./fake-provider.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const MODELS = ["demo/small", "demo/large"];

/** Runs the eval and returns { report, requests }. Cleans up after itself. */
export async function runEvalDemo({ fromSource = false } = {}) {
  const entry = join(repoRoot, "dist", "index.js");
  if (!fromSource && !existsSync(entry)) {
    throw new Error("dist/index.js not found: run `npm run build` first (or use --from-source)");
  }
  const provider = await startFakeProvider();
  const workDir = mkdtempSync(join(tmpdir(), "mcp-router-eval-demo-"));
  const client = new Client({ name: "eval-demo", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: fromSource ? ["--import", "tsx", join(repoRoot, "src", "index.ts")] : [entry],
        cwd: repoRoot,
        // Only the variables the server needs: no LLM_API_KEY is passed on.
        env: {
          PATH: process.env.PATH ?? "",
          CONFIG_PATH: join(here, "demo-config.yaml"),
          LLM_BASE_URL: provider.baseUrl,
          DB_PATH: join(workDir, "demo.sqlite"),
          EVAL_DIR: here,
          MCP_TRANSPORT: "stdio",
        },
        stderr: "pipe",
      }),
    );
    const result = await client.callTool({
      name: "run_eval",
      arguments: { promptSetPath: "prompts.json", models: MODELS },
    });
    if (result.isError) throw new Error(result.content[0].text);
    return { report: result.structuredContent, requests: provider.requests };
  } finally {
    await client.close().catch(() => {});
    await provider.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

function printReport({ report }) {
  const row = (...cols) => console.log(`  ${cols[0].padEnd(12)}${cols[1].padEnd(12)}${cols[2].padEnd(8)}${cols[3]}`);
  const promptCount = report.cases.length / MODELS.length;
  console.log(`run_eval: ${MODELS.length} models x ${promptCount} prompts (examples/eval-demo/prompts.json)\n`);
  row("model", "task type", "passed", "avg price/call");
  for (const t of report.perTaskType) {
    row(t.model, t.taskType, `${t.passedCount}/${t.expectedCount}`, t.avgPriceUsd === null ? "n/a" : `${t.avgPriceUsd.toFixed(6)} USD`);
  }
  console.log("\nFailed checks:\n");
  for (const c of report.cases.filter((c) => c.passed !== true)) {
    console.log(`  ${c.model}  ${c.promptId}  ${c.error ?? `answered: ${c.response}`}`);
  }
  console.log("\nThe models, answers and prices are fake: no API key, no cost. The server and the checks are real.");
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runEvalDemo({ fromSource: process.argv.includes("--from-source") })
    .then((summary) => {
      printReport(summary);
      if (summary.report.cases.some((c) => c.error !== null)) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(`eval demo failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
