import { decodeLiteral } from "./string-literal.ts";
import { not } from "./condition.ts";
import type { Comparison, Condition, StringTest } from "./model.ts";

type Expression = Deno.lint.Expression;

function test(name: string, predicate: StringTest): Condition {
  return {
    kind: "string",
    reference: { kind: "input", name },
    test: predicate,
  };
}

function parameter(
  node: Expression | Deno.lint.Super,
  names: Set<string>,
): string | undefined {
  return node.type === "Identifier" && names.has(node.name)
    ? node.name
    : undefined;
}

const comparisons = new Map<string, Comparison>([
  ["===", "eq"],
  ["!==", "ne"],
  ["<", "lt"],
  ["<=", "le"],
  [">", "gt"],
  [">=", "ge"],
]);

function lengthComparison(
  node: Deno.lint.BinaryExpression,
  names: Set<string>,
): Condition | undefined {
  const length = node.left;
  if (
    length.type !== "MemberExpression" || length.computed || length.optional ||
    length.property.type !== "Identifier" ||
    length.property.name !== "length" ||
    node.right.type !== "Literal" || typeof node.right.value !== "number" ||
    !Number.isSafeInteger(node.right.value) || node.right.value > 4096
  ) return;
  const name = parameter(length.object, names);
  const operator = comparisons.get(node.operator);
  if (name && operator) {
    return test(name, { kind: "length", operator, units: node.right.value });
  }
}

const methods = new Map<string, "starts" | "ends" | "contains">(
  [
    ["startsWith", "starts"],
    ["endsWith", "ends"],
    ["includes", "contains"],
  ] as const,
);

const complements = new Map(
  [
    [String.raw`[^\x00-\x7f]`, "ascii"],
    [String.raw`[^\x20-\x7e]`, "printable"],
    ["[^A-Za-z0-9]", "alphanumeric"],
  ] as const,
);

function regexTest(
  callee: Deno.lint.MemberExpression,
  argument: Deno.lint.CallExpression["arguments"][number] | undefined,
  names: Set<string>,
): Condition | undefined {
  const regex = callee.object.type === "Literal" && "regex" in callee.object
    ? callee.object.regex
    : undefined;
  if (!regex || regex.flags || !argument || argument.type === "SpreadElement") {
    return;
  }
  const name = parameter(argument, names);
  if (!name) return;
  if (regex.pattern === String.raw`[\x00-\x1f\x7f]`) {
    return test(name, { kind: "control" });
  }
  for (const [pattern, kind] of complements) {
    if (regex.pattern === pattern) return not(test(name, { kind }));
  }
}

function stringCall(
  node: Deno.lint.CallExpression,
  names: Set<string>,
): Condition | undefined {
  const callee = node.callee;
  if (
    node.optional || node.typeArguments || node.arguments.length !== 1 ||
    callee.type !== "MemberExpression" || callee.computed || callee.optional ||
    callee.property.type !== "Identifier"
  ) return;
  const argument = node.arguments[0];
  if (callee.property.name === "test") {
    return regexTest(callee, argument, names);
  }
  const kind = methods.get(callee.property.name);
  if (
    !kind || argument?.type !== "Literal" || typeof argument.value !== "string"
  ) return;
  const name = parameter(callee.object, names);
  if (name) {
    return test(name, { kind, text: decodeLiteral(argument.raw, true) });
  }
}

export function lowerStringCondition(
  node: Expression,
  names: Set<string>,
): Condition | undefined {
  if (node.type === "BinaryExpression") return lengthComparison(node, names);
  if (node.type === "CallExpression") return stringCall(node, names);
}
