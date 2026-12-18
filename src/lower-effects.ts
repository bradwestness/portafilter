import type { Capability, Signature } from "./model.ts";
import {
  localFunctionExports,
  namedFunction,
  type StaticFunction,
  Unsupported,
} from "./compiler-syntax.ts";

type Expression = Deno.lint.Expression;
type Binding = "url" | "fetch" | "clock" | "response" | "scalar" | "host";

export interface EffectImplementation {
  signature: Signature;
  capabilities: Capability[];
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

function typename(node: Deno.lint.TypeNode | undefined): string | undefined {
  if (node?.type === "TSStringKeyword") return "string";
  if (node?.type === "TSNumberKeyword") return "number";
  if (node?.type === "TSBooleanKeyword") return "boolean";
  if (
    node?.type === "TSTypeReference" && node.typeName.type === "Identifier" &&
    !node.typeArguments
  ) {
    return node.typeName.name;
  }
}

function signature(name: string, fn: StaticFunction): Signature {
  if (
    fn.type !== "ArrowFunctionExpression" && fn.generator ||
    fn.type === "FunctionDeclaration" && fn.declare || fn.typeParameters ||
    ["URL", "Request"].includes(name) || fn.body?.type !== "BlockStatement" ||
    fn.params.length > 7
  ) {
    throw new Unsupported(
      fn,
      "Expected an export with explicit virtual host parameters.",
    );
  }
  const parameters = fn.params.map((param) => {
    const type = param.type === "Identifier" && !param.optional
      ? typename(param.typeAnnotation?.typeAnnotation)
      : undefined;
    if (!type || param.type !== "Identifier") {
      throw new Unsupported(
        param,
        "Expected required typed virtual host parameters.",
      );
    }
    return { name: param.name, type };
  });
  const host = parameters.at(-1)?.type === "Host";
  if (
    host
      ? parameters.slice(0, -1).some(({ type }) =>
        !["string", "number", "boolean"].includes(type)
      )
      : !fn.async ||
        parameters.map(({ type }) => type).join(",") !== "string,Fetch,Clock"
  ) {
    throw new Unsupported(
      fn,
      "Expected scalar inputs followed by Host, or URL, Fetch, and Clock.",
    );
  }
  const result = fn.returnType?.typeAnnotation;
  if (!fn.async) {
    const returns = typename(result);
    if (!returns) {
      throw new Unsupported(fn, "Expected a named virtual host return type.");
    }
    return { name, parameters, returns };
  }
  const types = result?.type === "TSTypeReference" &&
      result.typeName.type === "Identifier" &&
      result.typeName.name === "Promise"
    ? result.typeArguments?.params
    : undefined;
  const type = types?.length === 1 ? typename(types[0]) : undefined;
  if (!type) {
    throw new Unsupported(fn, "Expected Promise with one named result type.");
  }
  return { name, parameters, returns: `Promise<${type}>` };
}

function lower(node: Deno.lint.Program): EffectImplementation {
  if (
    node.comments.some((comment) =>
      /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
        .test(comment.value)
    )
  ) throw new Unsupported(node, "Compiler directives are unsupported.");
  const localExports = localFunctionExports(node);
  let exported: ReturnType<typeof namedFunction>;
  for (const statement of node.body) {
    const declared = statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
    if (!declared || declared.type === "TSTypeAliasDeclaration") continue;
    const candidate = namedFunction(declared);
    if (
      candidate && !exported && (statement.type === "ExportNamedDeclaration" ||
        localExports.has(candidate.name))
    ) {
      exported = candidate;
      continue;
    }
    throw new Unsupported(
      statement,
      "Scenario sources contain aliases and one named async export.",
    );
  }
  if (!exported) throw new Unsupported(node, "Expected an async export.");
  const { name, fn } = exported;
  const declared = signature(name, fn);
  const host = declared.parameters.at(-1)?.type === "Host";
  const bindings: Binding[] = host
    ? [...declared.parameters.slice(0, -1).map(() => "scalar" as const), "host"]
    : ["url", "fetch", "clock"];
  const values = new Scope(
    declared.parameters.map((
      { name },
      index,
    ) => [name, bindings[index] ?? "scalar"]),
  );
  if (fn.async) values.used.add("async");
  if (!host) {
    for (const capability of ["http", "clock", "alloc"] as const) {
      values.used.add(capability);
    }
  }
  validateStatements(fn, values);
  return { signature: declared, capabilities: [...values.used] };
}

function validateStatements(
  fn: StaticFunction,
  values: Scope,
): void {
  const statements = fn.body?.type === "BlockStatement" ? fn.body.body : [];
  const tail = statements.at(-1);
  if (!tail) throw new Unsupported(fn, "Expected a final return.");
  for (const statement of statements.slice(0, -1)) {
    if (statement.type === "VariableDeclaration") {
      declareLocal(statement, values);
      continue;
    }
    if (
      statement.type === "ExpressionStatement" &&
      hostCall(statement.expression, values, "write")
    ) continue;
    if (
      statement.type === "IfStatement" && !statement.alternate &&
      scalar(statement.test, values)
    ) {
      const branch = statement.consequent;
      const result =
        branch.type === "BlockStatement" && branch.body.length === 1
          ? branch.body[0]
          : branch;
      if (!result) {
        throw new Unsupported(statement, "Expected a return from the branch.");
      }
      validateResult(result, values);
      continue;
    }
    throw new Unsupported(
      statement,
      "Expected a checked local binding, virtual host write, or early return.",
    );
  }
  validateResult(tail, values);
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
                message: JSON.stringify({ effects: lower(node) }),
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
