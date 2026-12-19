import {
  type StaticFunction as Function,
  Unsupported,
} from "../compiler-syntax.ts";
import { binary, type Expression, type Operator } from "./expression.ts";

type Expr = Deno.lint.Expression;
type Location = { range: Deno.lint.Range };
type Env = ReadonlyMap<string, Expression>;

export interface LoweredBody {
  body: Expression;
  mutations: Record<string, Expression>;
}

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

function indexValue(
  node: Expr,
  names: Set<string>,
  env: Env,
): Expression {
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
      return expression(value, names, env);
    }
  }
  return unsupported(
    node,
    "Expected a safe literal index or an explicit Number conversion.",
  );
}

function byteInteger(
  node: Deno.lint.CallExpression,
  names: Set<string>,
  env: Env,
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
      "Expected BigInt of a collection length or an indexed element.",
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
    return {
      kind: "load",
      operand,
      index: indexValue(value.property, names, env),
    };
  }
  return unsupported(value, "Expected a collection length or index.");
}

function wrap(
  node: Deno.lint.CallExpression,
  names: Set<string>,
  env: Env,
): Expression {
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
    operand: expression(value, names, env),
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
  env: Env,
): Expression {
  const operator = node.operator === "!" ? "not" : node.operator;
  if (operator !== "not" && operator !== "-" && operator !== "~") {
    return unsupported(
      node,
      "Unsupported unary operator in integer implementation.",
    );
  }
  const operand = expression(node.argument, names, env);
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
  env: Env,
): Expression {
  if (
    node.optional || node.object.type !== "Identifier" ||
    !names.has(node.object.name)
  ) {
    return unsupported(node, "Use a direct named field or index of an input.");
  }
  if (node.computed && node.property.type !== "PrivateIdentifier") {
    return {
      kind: "load",
      operand: { kind: "name", name: node.object.name },
      index: indexValue(node.property, names, env),
    };
  }
  if (node.computed || node.property.type !== "Identifier") {
    return unsupported(node, "Use a direct named field of an input record.");
  }
  const key = node.object.name + "." + node.property.name;
  return env.get(key) ?? { kind: "name", name: key };
}

function record(
  node: Deno.lint.ObjectExpression,
  names: Set<string>,
  env: Env,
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
        value: expression(field.value as Expr, names, env),
      };
    }),
  };
}

function expression(node: Expr, names: Set<string>, env: Env): Expression {
  switch (node.type) {
    case "TSNonNullExpression":
      return expression(node.expression, names, env);
    case "Literal":
      return literal(node);
    case "MemberExpression":
      return property(node, names, env);
    case "ObjectExpression":
      return record(node, names, env);
    case "Identifier":
      if (names.has(node.name)) return { kind: "name", name: node.name };
      break;
    case "ConditionalExpression":
      return {
        kind: "if",
        condition: expression(node.test, names, env),
        yes: expression(node.consequent, names, env),
        no: expression(node.alternate, names, env),
      };
    case "UnaryExpression":
      return unary(node, names, env);
    case "BinaryExpression":
    case "LogicalExpression": {
      const operator = operations.get(node.operator);
      if (operator && node.left.type !== "PrivateIdentifier") {
        return binary(
          operator,
          expression(node.left, names, env),
          expression(node.right, names, env),
        );
      }
      break;
    }
    case "CallExpression":
      return loweredCall(node, names, env);
  }
  return unsupported(node, "Unsupported expression in integer implementation.");
}

function loweredCall(
  node: Deno.lint.CallExpression,
  names: Set<string>,
  env: Env,
): Expression {
  const callee = node.callee;
  if (callee.type !== "Identifier") return wrap(node, names, env);
  if (callee.name === "BigInt") return byteInteger(node, names, env);
  if (node.optional || node.typeArguments || names.has(callee.name)) {
    return unsupported(node, "Use a direct named portable call.");
  }
  return {
    kind: "call",
    name: callee.name,
    args: node.arguments.map((argument) =>
      argument.type === "SpreadElement"
        ? unsupported(argument, "Spread arguments are unsupported.")
        : expression(argument, names, env)
    ),
  };
}

function applyAssignment(
  statement: Deno.lint.ExpressionStatement,
  names: Set<string>,
  env: Map<string, Expression>,
  mutableFields: ReadonlySet<string>,
): void {
  const assign = statement.expression;
  if (
    assign.type !== "AssignmentExpression" ||
    !["=", "+=", "-="].includes(assign.operator) ||
    assign.left.type !== "MemberExpression" || assign.left.computed ||
    assign.left.optional || assign.left.object.type !== "Identifier" ||
    assign.left.property.type !== "Identifier"
  ) {
    unsupported(
      statement,
      "Only direct field assignments on mutable record parameters are supported.",
    );
  }
  const key = `${assign.left.object.name}.${assign.left.property.name}`;
  if (!mutableFields.has(key)) {
    unsupported(
      statement,
      `Field ${key} is not a mutable field of a mut record parameter.`,
    );
  }
  const value = expression(assign.right, names, env);
  const current = env.get(key) ?? { kind: "name", name: key };
  const next = assign.operator === "="
    ? value
    : binary(assign.operator === "+=" ? "+" : "-", current, value);
  env.set(key, next);
}

function mergeEnv(
  condition: Expression,
  yes: Map<string, Expression>,
  no: Map<string, Expression>,
): Map<string, Expression> {
  const keys = new Set([...yes.keys(), ...no.keys()]);
  const merged = new Map<string, Expression>();
  for (const key of keys) {
    const left = yes.get(key) ?? { kind: "name", name: key };
    const right = no.get(key) ?? { kind: "name", name: key };
    merged.set(key, { kind: "if", condition, yes: left, no: right });
  }
  return merged;
}

function statementsOf(node: Deno.lint.Statement): Deno.lint.Statement[] {
  return node.type === "BlockStatement" ? [...node.body] : [node];
}

interface SequenceOutcome {
  returned?: Expression;
  env: Map<string, Expression>;
}

function lowerSequence(
  statements: Deno.lint.Statement[],
  names: Set<string>,
  initialEnv: Map<string, Expression>,
  mutableFields: ReadonlySet<string>,
  isVoid: boolean,
): SequenceOutcome {
  const env = new Map(initialEnv);
  for (let index = 0; index < statements.length; index++) {
    const statement = statements[index];
    if (!statement) continue;
    if (statement.type === "ExpressionStatement") {
      applyAssignment(statement, names, env, mutableFields);
      continue;
    }
    if (statement.type === "ReturnStatement") {
      if (index !== statements.length - 1) {
        unsupported(statement, "Unreachable statements after return.");
      }
      if (!statement.argument) {
        if (!isVoid) unsupported(statement, "Expected a return value.");
        return { returned: { kind: "unit" }, env };
      }
      if (isVoid) {
        unsupported(statement, "Void function cannot return a value.");
      }
      return { returned: expression(statement.argument, names, env), env };
    }
    if (statement.type === "IfStatement") {
      return lowerIf(
        statement,
        statements.slice(index + 1),
        names,
        env,
        mutableFields,
        isVoid,
      );
    }
    unsupported(
      statement,
      "Use field assignments, if branches, and return statements.",
    );
  }
  return { env };
}

function lowerIf(
  statement: Deno.lint.IfStatement,
  rest: Deno.lint.Statement[],
  names: Set<string>,
  env: Map<string, Expression>,
  mutableFields: ReadonlySet<string>,
  isVoid: boolean,
): SequenceOutcome {
  const condition = expression(statement.test, names, env);
  const thenBranch = lowerSequence(
    statementsOf(statement.consequent),
    names,
    env,
    mutableFields,
    isVoid,
  );
  const elseStatements = statement.alternate
    ? statementsOf(statement.alternate)
    : [];
  const elseBranch = lowerSequence(
    elseStatements,
    names,
    env,
    mutableFields,
    isVoid,
  );
  if (!thenBranch.returned && !elseBranch.returned) {
    return lowerSequence(
      rest,
      names,
      mergeEnv(condition, thenBranch.env, elseBranch.env),
      mutableFields,
      isVoid,
    );
  }
  const yes = thenBranch.returned
    ? thenBranch
    : lowerSequence(rest, names, thenBranch.env, mutableFields, isVoid);
  const no = elseBranch.returned
    ? elseBranch
    : lowerSequence(rest, names, elseBranch.env, mutableFields, isVoid);
  if (thenBranch.returned && elseBranch.returned && rest.length) {
    unsupported(rest[0]!, "Unreachable statements after returning branches.");
  }
  const merged = mergeEnv(condition, yes.env, no.env);
  if (!yes.returned && !no.returned) return { env: merged };
  if (!yes.returned || !no.returned) {
    if (!isVoid) unsupported(statement, "All branches must return a value.");
    return { returned: { kind: "unit" }, env: merged };
  }
  const returned: Expression = isVoid
    ? { kind: "unit" }
    : { kind: "if", condition, yes: yes.returned, no: no.returned };
  return { returned, env: merged };
}

export function body(
  fn: Function,
  names: Set<string>,
  mutableFields: ReadonlySet<string> = new Set(),
  isVoid = false,
): LoweredBody {
  if (fn.body?.type !== "BlockStatement" && fn.body) {
    if (isVoid) unsupported(fn, "Use a block body for a void function.");
    return { body: expression(fn.body, names, new Map()), mutations: {} };
  }
  const outcome = lowerSequence(
    [...(fn.body?.body ?? [])],
    names,
    new Map(),
    mutableFields,
    isVoid,
  );
  if (!outcome.returned) {
    if (!isVoid) unsupported(fn, "Expected a final return.");
    return {
      body: { kind: "unit" },
      mutations: Object.fromEntries(outcome.env),
    };
  }
  return {
    body: outcome.returned,
    mutations: Object.fromEntries(outcome.env),
  };
}
