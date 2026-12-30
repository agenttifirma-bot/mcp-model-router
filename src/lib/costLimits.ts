import { DAILY_TOKEN_BUDGET, LimitExceededError, MAX_CALLS_PER_EVAL_RUN, MAX_TOKENS_PER_CALL } from "./limits.js";

/**
 * Tighten-only cost limits. The constants in limits.ts are absolute ceilings:
 * config.yaml (`limits`) and environment variables may lower a limit or keep it
 * as it is, never raise it. A value above the ceiling is an error, not a silent
 * reduction, so nobody runs with a limit other than the one they wrote.
 */
export interface CostLimits {
  maxTokensPerCall: number;
  maxCallsPerEvalRun: number;
  dailyTokenBudget: number;
}

export type CostLimitName = keyof CostLimits;

/** The code's ceilings, also the defaults when nothing is configured. */
export const COST_LIMIT_CEILINGS: Readonly<CostLimits> = Object.freeze({
  maxTokensPerCall: MAX_TOKENS_PER_CALL,
  maxCallsPerEvalRun: MAX_CALLS_PER_EVAL_RUN,
  dailyTokenBudget: DAILY_TOKEN_BUDGET,
});

export const COST_LIMIT_ENV: Readonly<Record<CostLimitName, string>> = Object.freeze({
  maxTokensPerCall: "ROUTER_MAX_TOKENS_PER_CALL",
  maxCallsPerEvalRun: "ROUTER_MAX_CALLS_PER_EVAL_RUN",
  dailyTokenBudget: "ROUTER_DAILY_TOKEN_BUDGET",
});

export const COST_LIMIT_NAMES = Object.keys(COST_LIMIT_CEILINGS) as CostLimitName[];

/**
 * Checks one configured value. Accepts a positive integer, or the same as plain
 * decimal digits (a `${VARIABLE}` reference in config.yaml always gives a string).
 * The error text never repeats the value.
 */
export function parseCostLimit(name: CostLimitName, raw: unknown): { value: number } | { error: string } {
  const value = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    return { error: "must be a positive integer" };
  }
  const ceiling = COST_LIMIT_CEILINGS[name];
  if (value > ceiling) {
    return { error: `must be at most ${ceiling}: configuration can only tighten this limit, not raise it` };
  }
  return { value };
}

/**
 * The limits in force. Second line of defence behind the startup check: it
 * covers configuration objects built in code, so no caller can get a limit above
 * the ceiling, or a NaN that would make every `>` comparison false.
 */
export function effectiveCostLimits(configured: Partial<CostLimits> = {}): CostLimits {
  const limits = { ...COST_LIMIT_CEILINGS };
  for (const name of COST_LIMIT_NAMES) {
    const raw = configured[name];
    if (raw === undefined) continue;
    const parsed = parseCostLimit(name, raw);
    if ("error" in parsed) throw new LimitExceededError(`limits.${name} ${parsed.error}; no call made`);
    limits[name] = parsed.value;
  }
  return limits;
}
