import {
  type BudgetLimit,
  type OverflowMode,
  VerificationError,
} from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";

export interface LimitCeilings {
  overflow?: OverflowMode;
  budget?: BudgetLimit;
}

export interface EffectiveLimits {
  overflow: OverflowMode;
  budget?: BudgetLimit;
}

export function overflowMode(
  directive: string | undefined,
  ceiling?: OverflowMode,
): OverflowMode {
  const explicit = directive?.slice("- Overflow: ".length) as
    | OverflowMode
    | undefined;
  const mode = explicit ?? ceiling ?? "unbounded";
  if (ceiling) enforceOverflowCeiling(mode, ceiling, "parse");
  return mode;
}

export function parseLimits(
  lines: readonly SourceLine[],
  ceiling?: LimitCeilings,
): EffectiveLimits {
  let explicitOverflow: OverflowMode | undefined;
  let explicitBudget: BudgetLimit | undefined;
  for (const { text, line } of lines) {
    const [, mode] = /^- Overflow: (checked|unbounded|bv)$/.exec(text) ?? [];
    if (mode) {
      explicitOverflow = mode as OverflowMode;
      continue;
    }
    const [, kind, raw] =
      /^- (Steps|Operations):\s*<=\s*([1-9]\d*(?:_\d+)*)$/.exec(text) ?? [];
    if (kind && raw) {
      const max = Number(raw.replaceAll("_", ""));
      if (!Number.isSafeInteger(max) || max < 1) {
        throw new VerificationError(
          "parse",
          "Budget limit must be a positive safe integer.",
          line,
        );
      }
      explicitBudget = {
        kind: kind as BudgetLimit["kind"],
        max,
        line,
      };
      continue;
    }
    throw new VerificationError(
      "parse",
      "Unknown Core limit or overflow mode.",
      line,
    );
  }
  const overflow = explicitOverflow ?? ceiling?.overflow ?? "unbounded";
  if (ceiling?.overflow) {
    enforceOverflowCeiling(overflow, ceiling.overflow, "parse");
  }
  const budget = explicitBudget ?? ceiling?.budget;
  if (ceiling?.budget) {
    enforceBudgetCeiling(budget, ceiling.budget, "parse");
  }
  return { overflow, budget };
}

/** Checked arithmetic strengthens unbounded reasoning with range obligations.
 * Wrapping changes the arithmetic model and is only compatible with itself.
 */
export function enforceOverflowCeiling(
  mode: OverflowMode,
  ceiling: OverflowMode,
  stage: "parse" | "dependencies",
): void {
  if (mode === ceiling || mode === "checked" && ceiling === "unbounded") return;
  throw new VerificationError(
    stage,
    `Overflow mode ${mode} is incompatible with the ${ceiling} ceiling.`,
  );
}

/** A descendant or implementing specification may tighten a resource budget
 * ceiling, never widen or drop it.
 */
export function enforceBudgetCeiling(
  budget: BudgetLimit | undefined,
  ceiling: BudgetLimit | undefined,
  stage: "parse" | "dependencies",
): void {
  if (!ceiling) return;
  if (!budget) {
    throw new VerificationError(
      stage,
      `Missing ${ceiling.kind} budget ceiling (<= ${ceiling.max}).`,
    );
  }
  if (budget.max > ceiling.max) {
    throw new VerificationError(
      stage,
      `Budget limit ${budget.kind} <= ${budget.max} exceeds ceiling <= ${ceiling.max}.`,
      budget.line,
    );
  }
}
