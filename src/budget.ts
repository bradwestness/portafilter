import type { FunctionNode, Unit } from "./graph.ts";
import { resolveCall } from "./graph.ts";
import type { Expression } from "./integer/expression.ts";
import { findCall, type IntegerUnit } from "./integer/graph.ts";
import type {
  BudgetLimit,
  Condition,
  Diagnostic,
  Implementation,
  Returned,
} from "./model.ts";

function integerExprCost(
  expression: Expression,
  unit: IntegerUnit,
  depth: number,
): number {
  if (depth > 64) return 1_000_000;
  switch (expression.kind) {
    case "integer":
    case "boolean":
    case "name":
    case "bytes":
    case "none":
    case "unit":
    case "unwrap":
    case "old":
      return 0;
    case "unary":
    case "length":
    case "wrap":
      return 1 + integerExprCost(expression.operand, unit, depth);
    case "binary":
      return 1 + integerExprCost(expression.left, unit, depth) +
        integerExprCost(expression.right, unit, depth);
    case "load":
      return 1 + integerExprCost(expression.operand, unit, depth) +
        integerExprCost(expression.index, unit, depth);
    case "if":
      return 1 + integerExprCost(expression.condition, unit, depth) +
        Math.max(
          integerExprCost(expression.yes, unit, depth),
          integerExprCost(expression.no, unit, depth),
        );
    case "record":
      return 1 + expression.fields.reduce(
        (sum, field) => sum + integerExprCost(field.value, unit, depth),
        0,
      );
    case "call": {
      const callee = findCall(unit, expression.name).unit;
      const argsCost = expression.args.reduce(
        (sum, arg) => sum + integerExprCost(arg, unit, depth),
        0,
      );
      const calleeCost = callee.attested
        ? 1
        : integerUnitCost(callee, depth + 1);
      return 1 + argsCost + calleeCost;
    }
    case "forall":
    case "exists":
    case "count":
      return 1 + integerExprCost(expression.low, unit, depth) +
        integerExprCost(expression.high, unit, depth) +
        integerExprCost(expression.body, unit, depth);
    case "permutation":
      return 1 + integerExprCost(expression.left, unit, depth) +
        integerExprCost(expression.right, unit, depth);
  }
}

export function integerUnitCost(unit: IntegerUnit, depth = 0): number {
  let total = 1 + integerExprCost(unit.fn.body, unit, depth);
  for (const mutation of Object.values(unit.fn.mutations ?? {})) {
    total += 1 + integerExprCost(mutation, unit, depth);
  }
  return total;
}

function conditionCost(condition: Condition): number {
  switch (condition.kind) {
    case "constant":
      return 0;
    case "compare":
    case "compareRef":
    case "string":
      return 1;
    case "not":
      return 1 + conditionCost(condition.operand);
    case "and":
    case "or":
      return 1 + conditionCost(condition.left) + conditionCost(condition.right);
  }
}

function returnedCost(
  value: Returned,
  node: FunctionNode,
  depth: number,
): number {
  if (depth > 64) return 1_000_000;
  if (value.kind === "record") return 1;
  if (value.kind !== "call") return 0;
  const callee = resolveCall(node, value.name);
  return 1 + scalarFnCost(callee, depth + 1);
}

function scalarFnCost(node: FunctionNode, depth = 0): number {
  const fn: Implementation = node.fn;
  let guardSum = 0;
  let maxBranch = returnedCost(fn.otherwise, node, depth);
  for (const branch of fn.cases) {
    guardSum += 1 + conditionCost(branch.when);
    const branchCost = returnedCost(branch.value, node, depth);
    if (branchCost > maxBranch) maxBranch = branchCost;
  }
  return 1 + guardSum + maxBranch;
}

function budgetDiagnostic(
  name: string,
  actual: number,
  budget: BudgetLimit,
): Diagnostic | undefined {
  if (actual <= budget.max) return undefined;
  return {
    stage: "budget",
    severity: "error",
    line: budget.line,
    target: name,
    message:
      `Function ${name} worst-case cost (${actual} ${budget.kind}) exceeds budget limit (<= ${budget.max}).`,
  };
}

export function checkIntegerBudget(unit: IntegerUnit): Diagnostic | undefined {
  const budget = unit.spec.budget;
  if (!budget) return undefined;
  return budgetDiagnostic(
    unit.fn.signature.name,
    integerUnitCost(unit),
    budget,
  );
}

export function checkScalarBudget(unit: Unit): Diagnostic | undefined {
  const budget = unit.spec.budget;
  if (!budget) return undefined;
  return budgetDiagnostic(
    unit.fn.signature.name,
    scalarFnCost({ unit, fn: unit.fn }),
    budget,
  );
}
