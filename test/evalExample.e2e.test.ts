// End-to-end test for examples/eval-demo: run_eval over MCP stdio against a
// local fake provider. No network beyond 127.0.0.1 and no API key.
// Always runs the TypeScript source, so a stale dist/ cannot hide a change.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

describe("examples/eval-demo (e2e over MCP stdio)", () => {
  it("compares both models and finds the wrong answers of the small one", async () => {
    const { runEvalDemo } = await import("../examples/eval-demo/run.mjs");
    const { report, requests } = await runEvalDemo({ fromSource: true });

    expect([...requests].sort()).toEqual([...Array(4).fill("demo/large"), ...Array(4).fill("demo/small")]);
    const rows = report.perTaskType.map((t: Record<string, unknown>) => [t.model, t.taskType, t.passedCount, t.expectedCount, t.errorCount]);
    expect(rows).toEqual([
      ["demo/small", "facts", 2, 2, 0],
      ["demo/small", "reasoning", 0, 2, 0],
      ["demo/large", "facts", 2, 2, 0],
      ["demo/large", "reasoning", 2, 2, 0],
    ]);
    // 100 input and 50 output tokens per call at the prices in demo-config.yaml.
    const price = Object.fromEntries(report.perModel.map((m: { model: string; avgPriceUsd: number }) => [m.model, m.avgPriceUsd]));
    expect(price["demo/small"]).toBeCloseTo(0.00003, 10);
    expect(price["demo/large"]).toBeCloseTo(0.0006, 10);
  }, 30_000);

  it("prints exactly the output shown in the README", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["examples/eval-demo/run.mjs", "--from-source"], { timeout: 30_000 });
    expect(readFileSync("README.md", "utf8")).toContain("```\n" + stdout.trimEnd() + "\n```");
  }, 30_000);
});
