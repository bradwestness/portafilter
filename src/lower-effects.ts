import type { Capability, Signature } from "./model.ts";
import {
  localFunctionExports,
  namedFunction,
  type StaticFunction,
  Unsupported,
} from "./compiler-syntax.ts";
import { extractTypedefs } from "./jsdoc.ts";
import { effectSignature } from "./effect-signature.ts";
import { isModeledThrow } from "./effect-throw.ts";

type Expression = Deno.lint.Expression;
type Binding = "url" | "fetch" | "clock" | "response" | "scalar" | "host";

export interface EffectExport {
  signature: Signature;
  capabilities: Capability[];
}

export interface EffectImplementation {
  exports: EffectExport[];
  extraExports: string[];
}

class Scope extends Map<string, Binding> {
  readonly used = new Set<Capability>();
}

interface Method {
  capability: Capability;
  arguments: number;
  kind: "scalar" | "write" | "response";
}

const methods = new Map<string, Method>([
  ["dbGet", { capability: "db", arguments: 1, kind: "scalar" }],
  ["dbSet", { capability: "db", arguments: 2, kind: "write" }],
  ["dbDelete", { capability: "db", arguments: 1, kind: "write" }],
  ["fsRead", { capability: "fs", arguments: 1, kind: "scalar" }],
  ["fsWrite", { capability: "fs", arguments: 2, kind: "write" }],
  ["fsDelete", { capability: "fs", arguments: 1, kind: "write" }],
  ["write", { capability: "io", arguments: 1, kind: "write" }],
  ["random", { capability: "rng", arguments: 0, kind: "scalar" }],
  ["now", { capability: "clock", arguments: 0, kind: "scalar" }],
  ["fetch", { capability: "http", arguments: 1, kind: "response" }],
]);

function ref(
  node: Expression | undefined,
  values: Scope,
  kind: Binding,
): boolean {
  return node?.type === "Identifier" && values.get(node.name) === kind;
}

function property(
  node: Expression,
  values: Scope,
  name: string,
): boolean {
  return node.type === "MemberExpression" && !node.computed && !node.optional &&
    node.property.type === "Identifier" && node.property.name === name &&
    ref(node.object, values, "response");
}

function hostCall(
  node: Expression,
  values: Scope,
  kind: Method["kind"],
): boolean {
  if (node.type !== "CallExpression" || node.optional || node.typeArguments) {
    return false;
  }
  const callee = node.callee;
  if (
    callee.type !== "MemberExpression" || callee.computed || callee.optional ||
    callee.property.type !== "Identifier" || !ref(callee.object, values, "host")
  ) return false;
  const method = methods.get(callee.property.name);
  if (
    method?.kind !== kind ||
    !validMethodArguments(method, node.arguments, values)
  ) return false;
  values.used.add(method.capability);
  return true;
}

function validMethodArguments(
  method: Method,
  args: Deno.lint.CallExpression["arguments"],
  values: Scope,
): boolean {
  if (method.kind === "response" && args.length >= 1 && args.length <= 2) {
    const [url, init] = args;
    return !!url && url.type !== "SpreadElement" &&
      requestAddress(url, values) &&
      (args.length === 1 || requestInit(init, values));
  }
  return args.length === method.arguments &&
    args.every((argument) =>
      argument.type !== "SpreadElement" && scalar(argument, values)
    );
}

function scalar(node: Expression, values: Scope): boolean {
  if (node.type === "Literal") {
    return node.value === null || typeof node.value === "boolean" ||
      typeof node.value === "string" ||
      typeof node.value === "number" && Number.isFinite(node.value);
  }
  if (node.type === "Identifier") {
    return values.get(node.name) === "scalar" ||
      values.get(node.name) === "url";
  }
  if (
    node.type === "CallExpression" && !node.optional && !node.typeArguments &&
    !node.arguments.length && ref(node.callee, values, "clock")
  ) return true;
  if (scalarCondition(node, values)) return true;
  if (hostCall(node, values, "scalar")) return true;
  return property(node, values, "status");
}

function scalarCondition(node: Expression, values: Scope): boolean {
  if (
    node.type === "BinaryExpression" &&
    ["===", "!==", "<", "<=", ">", ">="].includes(node.operator) &&
    node.left.type !== "PrivateIdentifier"
  ) {
    return scalar(node.left, values) && scalar(node.right, values);
  }
  if (
    node.type === "LogicalExpression" && ["&&", "||"].includes(node.operator)
  ) {
    return scalar(node.left, values) && scalar(node.right, values);
  }
  return node.type === "UnaryExpression" && node.operator === "!" &&
    scalar(node.argument, values);
}

function requestInit(
  node: Deno.lint.CallExpression["arguments"][number] | undefined,
  values: Scope,
): boolean {
  if (node?.type !== "ObjectExpression") return false;
  const names = new Set<string>();
  for (const field of node.properties) {
    if (
      field.type !== "Property" || field.computed || field.kind !== "init" ||
      field.method || field.key.type !== "Identifier" ||
      !["method", "body"].includes(field.key.name) ||
      names.has(field.key.name) ||
      !scalar(field.value as Expression, values)
    ) return false;
    names.add(field.key.name);
  }
  values.used.add("alloc");
  return true;
}

function requestAddress(node: Expression, values: Scope): boolean {
  if (node.type !== "NewExpression") return scalar(node, values);
  if (
    node.callee.type !== "Identifier" || values.has(node.callee.name) ||
    node.typeArguments
  ) return false;
  const [address, init] = node.arguments;
  if (
    !address || address.type === "SpreadElement" || !scalar(address, values)
  ) return false;
  if (node.callee.name === "URL" && node.arguments.length === 1) {
    values.used.add("alloc");
    return true;
  }
  if (
    node.callee.name === "Request" && (node.arguments.length === 1 ||
      node.arguments.length === 2 && requestInit(init, values))
  ) {
    values.used.add("alloc");
    return true;
  }
  return false;
}

function awaited(
  node: Expression,
  values: Scope,
): Binding | undefined {
  if (
    node.type !== "AwaitExpression" || node.argument.type !== "CallExpression"
  ) return;
  const called = node.argument;
  if (called.optional || called.typeArguments) return;
  if (hostCall(called, values, "response")) return "response";
  const [input, init] = called.arguments;
  if (
    ref(called.callee, values, "fetch") &&
    (called.arguments.length === 1 ||
      called.arguments.length === 2 && requestInit(init, values)) &&
    !!input && input.type !== "SpreadElement" && requestAddress(input, values)
  ) return "response";
  if (!called.arguments.length && property(called.callee, values, "text")) {
    return "scalar";
  }
}

function declareLocal(
  node: Deno.lint.VariableDeclaration,
  values: Scope,
): void {
  const [declaration] = node.declarations;
  if (
    node.kind !== "const" || node.declarations.length !== 1 ||
    declaration?.id.type !== "Identifier" ||
    !declaration.init || values.has(declaration.id.name)
  ) throw new Unsupported(node, "Use single-assignment local variables.");
  const binding = awaited(declaration.init, values) ??
    (scalar(declaration.init, values) ? "scalar" : undefined);
  if (!binding) {
    throw new Unsupported(
      declaration,
      "Only injected HTTP and clock calls and response fields are supported.",
    );
  }
  values.set(declaration.id.name, binding);
}

function validateResult(
  node: Deno.lint.Statement,
  values: Scope,
): void {
  if (
    node.type === "ThrowStatement" && node.argument &&
    isModeledThrow(
      node.argument,
      (name) => values.has(name),
      (expr) => scalar(expr, values),
    )
  ) return;
  if (
    node.type === "ReturnStatement" && node.argument &&
    scalar(node.argument, values)
  ) return;
  if (
    node.type !== "ReturnStatement" ||
    node.argument?.type !== "ObjectExpression"
  ) {
    throw new Unsupported(
      node,
      "Expected a final return of a plain response record.",
    );
  }
  values.used.add("alloc");
  const names = new Set<string>();
  for (const field of node.argument.properties) {
    if (
      field.type !== "Property" || field.computed || field.method ||
      field.kind !== "init" ||
      field.key.type !== "Identifier" || field.key.name === "__proto__" ||
      names.has(field.key.name) ||
      !scalar(field.value as Expression, values)
    ) {
      throw new Unsupported(
        field,
        "Use unique plain fields with checked scalar values.",
      );
    }
    names.add(field.key.name);
  }
}

function lowerExport(
  node: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: StaticFunction,
  js: boolean,
  docTypes: ReadonlyMap<string, string>,
): EffectExport {
  const declared = effectSignature(node, statement, name, fn, js, docTypes);
  const host = declared.parameters.at(-1)?.type === "Host";
  const bindings: Binding[] = host
    ? [...declared.parameters.slice(0, -1).map(() => "scalar" as const), "host"]
    : ["url", "fetch", "clock"];
  const values = new Scope(
    declared.parameters.map(({ name }, i) => [name, bindings[i] ?? "scalar"]),
  );
  if (fn.async) values.used.add("async");
  if (!host) {
    values.used.add("http");
    values.used.add("clock");
    values.used.add("alloc");
  }
  validateStatements(fn, values);
  return { signature: declared, capabilities: [...values.used] };
}

function lower(node: Deno.lint.Program, js: boolean): EffectImplementation {
  if (
    node.comments.some((c) =>
      /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
        .test(c.value)
    )
  ) throw new Unsupported(node, "Compiler directives are unsupported.");
  const docTypes = new Map(
    ["string", "number", "boolean", "Fetch", "Clock", "Host"].map((t) => [
      t,
      t,
    ]),
  );
  if (js) {
    for (const td of extractTypedefs(node)) docTypes.set(td.name, td.name);
  }
  const localExports = localFunctionExports(node);
  const exports: EffectExport[] = [];
  const extraExports: string[] = [];
  let firstError: Unsupported | undefined;
  for (const statement of node.body) {
    const declared = statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
    if (!declared || declared.type === "TSTypeAliasDeclaration") continue;
    const candidate = namedFunction(declared);
    if (
      !candidate ||
      !(statement.type === "ExportNamedDeclaration" ||
        localExports.has(candidate.name))
    ) {
      throw new Unsupported(
        statement,
        "Scenario sources contain aliases and named exports.",
      );
    }
    try {
      exports.push(
        lowerExport(
          node,
          statement,
          candidate.name,
          candidate.fn,
          js,
          docTypes,
        ),
      );
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      firstError ??= error;
      extraExports.push(candidate.name);
    }
  }
  if (!exports.length && firstError) throw firstError;
  return { exports, extraExports };
}

function validateBlock(
  statements: readonly Deno.lint.Statement[],
  values: Scope,
  requireTail: boolean,
): void {
  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i]!;
    const isLast = i === statements.length - 1;
    if (stmt.type === "ReturnStatement" || stmt.type === "ThrowStatement") {
      if (!isLast) {
        throw new Unsupported(stmt, "Return or throw must end a block.");
      }
      validateResult(stmt, values);
      return;
    }
    if (isLast && requireTail) {
      validateResult(stmt, values);
      return;
    }
    if (stmt.type === "VariableDeclaration") {
      declareLocal(stmt, values);
    } else if (
      stmt.type === "ExpressionStatement" &&
      hostCall(stmt.expression, values, "write")
    ) {
      continue;
    } else if (
      stmt.type === "IfStatement" && !stmt.alternate &&
      scalar(stmt.test, values)
    ) {
      validateBranch(stmt, values);
    } else if (
      stmt.type === "TryStatement" && !stmt.finalizer &&
      stmt.handler && !stmt.handler.param
    ) {
      for (const body of [stmt.block.body, stmt.handler.body.body]) {
        const inner = new Scope(values);
        validateBlock(body, inner, false);
        for (const cap of inner.used) values.used.add(cap);
      }
    } else {
      throw new Unsupported(
        stmt,
        "Expected a checked local binding, virtual host write, or early return.",
      );
    }
  }
}

function validateBranch(
  statement: Deno.lint.IfStatement,
  values: Scope,
): void {
  const branch = statement.consequent;
  if (branch.type !== "BlockStatement") {
    validateResult(branch, values);
    return;
  }
  const tail = branch.body.at(-1);
  if (!tail) {
    throw new Unsupported(
      statement,
      "Expected a return or throw from the branch.",
    );
  }
  for (const stmt of branch.body.slice(0, -1)) {
    if (
      stmt.type !== "ExpressionStatement" ||
      !hostCall(stmt.expression, values, "write")
    ) {
      throw new Unsupported(
        stmt,
        "Only virtual host writes may precede a branch return or throw.",
      );
    }
  }
  validateResult(tail, values);
}

function validateStatements(fn: StaticFunction, values: Scope): void {
  const statements = fn.body?.type === "BlockStatement" ? fn.body.body : [];
  if (!statements.length) throw new Unsupported(fn, "Expected a final return.");
  validateBlock(statements, values, true);
}

export const pluginName = "portafilter-effects";

const plugin: Deno.lint.Plugin = {
  name: pluginName,
  rules: {
    lower: {
      create(context) {
        return {
          TSAnyKeyword(node) {
            context.report({
              node,
              message: JSON.stringify({
                unsupported:
                  "Explicit any is unsupported in virtual host implementations.",
              }),
            });
          },
          TSImportType(node) {
            context.report({
              node,
              message: JSON.stringify({
                unsupported: "Imports in scenario types are unsupported.",
              }),
            });
          },
          Program(node) {
            try {
              context.report({
                node,
                message: JSON.stringify({
                  effects: lower(node, context.filename.endsWith(".js")),
                }),
              });
            } catch (error) {
              if (!(error instanceof Unsupported)) throw error;
              context.report({
                range: error.node.range,
                message: JSON.stringify({ unsupported: error.message }),
              });
            }
          },
        };
      },
    },
  },
};

export default plugin;
