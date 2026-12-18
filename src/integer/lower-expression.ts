import {
  type StaticFunction as Function,
  Unsupported,
} from "../compiler-syntax.ts";
import { binary, type Expression, type Operator } from "./expression.ts";

type Expr = Deno.lint.Expression;
type Location = { range: Deno.lint.Range };

function unsupported(node: Location, message: string): never {
  throw new Unsupported(node, message);
}

const operations = new Map<string, Operator>([
  ["+", "+"],
  ["-", "-"],
  ["*", "*"],
  ["/", "/"],
  ["%", "%"],
  ["&", "&"],
  ["|", "|"],
  ["^", "^"],
  ["<<", "<<"],
  [">>", ">>"],
  ["<", "<"],
  [">", ">"],
  ["<=", "<="],
  [">=", ">="],
  ["===", "=="],
  ["!==", "!="],
  ["&&", "and"],
  ["||", "or"],
]);

function indexValue(node: Expr, names: Set<string>): Expression {
  if (
    node.type === "Literal" && typeof node.value === "number" &&
    Number.isSafeInteger(node.value)
  ) {
    return { kind: "integer", value: String(node.value) };
  }
  if (
    node.type === "CallExpression" && !node.optional && !node.typeArguments &&
    node.callee.type === "Identifier" && node.callee.name === "Number" &&
    node.arguments.length === 1
  ) {
    const value = node.arguments[0];
    if (value && value.type !== "SpreadElement") {
      return expression(value, names);
    }
  }
  return unsupported(
    node,
    "Expected a safe literal byte index or an explicit Number conversion.",
  );
}

function byteInteger(
  node: Deno.lint.CallExpression,
  names: Set<string>,
): Expression {
  const value = node.arguments[0];
  if (
    node.optional || node.typeArguments || node.arguments.length !== 1 ||
    value?.type !== "MemberExpression" ||
    value.optional || value.object.type !== "Identifier" ||
    !names.has(value.object.name)
  ) {
    return unsupported(
      node,
      "Expected BigInt of a byte length or an indexed byte.",
    );
  }
  const operand: Expression = { kind: "name", name: value.object.name };
  if (
    !value.computed && value.property.type === "Identifier" &&
    value.property.name === "length"
  ) {
    return { kind: "length", operand };
  }
  if (value.computed && value.property.type !== "PrivateIdentifier") {
    return { kind: "load", operand, index: indexValue(value.property, names) };
  }
  return unsupported(value, "Expected a byte sequence length or index.");
}

function wrap(node: Deno.lint.CallExpression, names: Set<string>): Expression {
  const member = node.callee;
  const [width, value] = node.arguments;
  if (
    node.optional || node.typeArguments || node.arguments.length !== 2 ||
    member.type !== "MemberExpression" || member.computed || member.optional ||
    member.object.type !== "Identifier" || member.object.name !== "BigInt" ||
    member.property.type !== "Identifier" ||
    member.property.name !== "asIntN" ||
    width?.type !== "Literal" || (width.value !== 32 && width.value !== 64) ||
    !value || value.type === "SpreadElement"
  ) {
    return unsupported(
      node,
      "Integer verification supports BigInt.asIntN with a literal width.",
    );
  }
  return {
    kind: "wrap",
    width: width.value,
    operand: expression(value, names),
  };
}

function literal(node: Deno.lint.Literal): Expression {
  if (node.value === null) return { kind: "none" };
  if (typeof node.value === "bigint") {
    return { kind: "integer", value: node.value.toString() };
  }
  if (typeof node.value === "boolean") {
    return { kind: "boolean", value: node.value };
  }
  return unsupported(
    node,
    "Use bigint or boolean literals in integer implementations.",
  );
}

function unary(
  node: Deno.lint.UnaryExpression,
  names: Set<string>,
): Expression {
  const operator = node.operator === "!" ? "not" : node.operator;
  if (operator !== "not" && operator !== "-" && operator !== "~") {
    return unsupported(
      node,
      "Unsupported unary operator in integer implementation.",
    );
  }
  const operand = expression(node.argument, names);
  if (
    operator === "-" && node.argument.type === "Literal" &&
    operand.kind === "integer"
  ) {
    return { kind: "integer", value: (-BigInt(operand.value)).toString() };
  }
  return { kind: "unary", operator, operand };
}

function property(
  node: Deno.lint.MemberExpression,
  names: Set<string>,
): Expression {
  if (
    node.computed || node.optional || node.object.type !== "Identifier" ||
    !names.has(node.object.name) || node.property.type !== "Identifier"
  ) {
    return unsupported(node, "Use a direct named field of an input record.");
  }
  return { kind: "name", name: node.object.name + "." + node.property.name };
}

function record(
  node: Deno.lint.ObjectExpression,
  names: Set<string>,
): Expression {
  const fields = new Set<string>();
  return {
    kind: "record",
    fields: node.properties.map((field) => {
      if (
        field.type !== "Property" || field.computed || field.method ||
        field.kind !== "init" ||
        field.key.type !== "Identifier" || field.key.name === "__proto__" ||
        fields.has(field.key.name)
      ) {
        return unsupported(field, "Use unique plain record fields.");
      }
      fields.add(field.key.name);
      return {
        name: field.key.name,
        value: expression(field.value as Expr, names),
      };
    }),
  };
}

function expression(node: Expr, names: Set<string>): Expression {
  switch (node.type) {
    case "Literal":
      return literal(node);
    case "MemberExpression":
      return property(node, names);
    case "ObjectExpression":
      return record(node, names);
    case "Identifier":
      if (names.has(node.name)) return { kind: "name", name: node.name };
      break;
    case "ConditionalExpression":
      return {
        kind: "if",
        condition: expression(node.test, names),
        yes: expression(node.consequent, names),
        no: expression(node.alternate, names),
      };
    case "UnaryExpression":
      return unary(node, names);
    case "BinaryExpression":
    case "LogicalExpression": {
      const operator = operations.get(node.operator);
      if (operator && node.left.type !== "PrivateIdentifier") {
        return binary(
          operator,
          expression(node.left, names),
          expression(node.right, names),
        );
      }
      break;
    }
    case "CallExpression":
      return loweredCall(node, names);
  }
  return unsupported(node, "Unsupported expression in integer implementation.");
}

function loweredCall(
  node: Deno.lint.CallExpression,
  names: Set<string>,
): Expression {
  const callee = node.callee;
  if (callee.type !== "Identifier") return wrap(node, names);
  if (callee.name === "BigInt") return byteInteger(node, names);
  if (node.optional || node.typeArguments || names.has(callee.name)) {
    return unsupported(node, "Use a direct named portable call.");
  }
  return {
    kind: "call",
    name: callee.name,
    args: node.arguments.map((argument) =>
      argument.type === "SpreadElement"
        ? unsupported(argument, "Spread arguments are unsupported.")
        : expression(argument, names)
    ),
  };
}

function returnExpression(
  node: Deno.lint.Statement,
  names: Set<string>,
): Expression {
  if (
    node.type === "BlockStatement" && node.body.length === 1 && node.body[0]
  ) {
    return returnExpression(node.body[0], names);
  }
  if (node.type !== "ReturnStatement" || !node.argument) {
    return unsupported(
      node,
      "Expected a return with an integer or boolean expression.",
    );
  }
  return expression(node.argument, names);
}

export function body(fn: Function, names: Set<string>): Expression {
  if (fn.body?.type !== "BlockStatement" && fn.body) {
    return expression(fn.body, names);
  }
  const statements = [...(fn.body?.body ?? [])];
  const tail = statements.pop();
  if (!tail) return unsupported(fn, "Expected a final return.");
  let result = returnExpression(tail, names);
  for (const branch of statements.reverse()) {
    if (branch.type !== "IfStatement" || branch.alternate) {
      return unsupported(
        branch,
        "Use early if/return branches followed by a final return.",
      );
    }
    result = {
      kind: "if",
      condition: expression(branch.test, names),
      yes: returnExpression(branch.consequent, names),
      no: result,
    };
  }
  return result;
}
