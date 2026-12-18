import type { Signature } from "./model.ts";

type Expression = Deno.lint.Expression;
type Node = { range: Deno.lint.Range };
type Binding = "url" | "fetch" | "clock" | "response" | "scalar";

class Unsupported extends Error {
  constructor(readonly node: Node, message: string) {
    super(message);
  }
}

function ref(
  node: Expression | undefined,
  values: Map<string, Binding>,
  kind: Binding,
): boolean {
  return node?.type === "Identifier" && values.get(node.name) === kind;
}

function property(
  node: Expression,
  values: Map<string, Binding>,
  name: string,
): boolean {
  return node.type === "MemberExpression" && !node.computed && !node.optional &&
    node.property.type === "Identifier" && node.property.name === name &&
    ref(node.object, values, "response");
}

function scalar(node: Expression, values: Map<string, Binding>): boolean {
  if (node.type === "Literal") {
    return ["boolean", "number", "string"].includes(typeof node.value);
  }
  if (node.type === "Identifier") {
    return values.get(node.name) === "scalar" ||
      values.get(node.name) === "url";
  }
  if (
    node.type === "CallExpression" && !node.optional && !node.typeArguments &&
    !node.arguments.length && ref(node.callee, values, "clock")
  ) return true;
  return property(node, values, "status");
}

function awaited(
  node: Expression,
  values: Map<string, Binding>,
): Binding | undefined {
  if (
    node.type !== "AwaitExpression" || node.argument.type !== "CallExpression"
  ) return;
  const called = node.argument;
  if (called.optional || called.typeArguments) return;
  const [input] = called.arguments;
  if (
    called.arguments.length === 1 && ref(called.callee, values, "fetch") &&
    input?.type === "Identifier" && ref(input, values, "url")
  ) return "response";
  if (!called.arguments.length && property(called.callee, values, "text")) {
    return "scalar";
  }
}

function declareLocal(
  node: Deno.lint.VariableDeclaration,
  values: Map<string, Binding>,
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
      "Only injected GET and clock calls and response fields are supported.",
    );
  }
  values.set(declaration.id.name, binding);
}

function validateResult(
  node: Deno.lint.Statement,
  values: Map<string, Binding>,
): void {
  if (
    node.type !== "ReturnStatement" ||
    node.argument?.type !== "ObjectExpression"
  ) {
    throw new Unsupported(
      node,
      "Expected a final return of a plain response record.",
    );
  }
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
  if (
    node?.type === "TSTypeReference" && node.typeName.type === "Identifier" &&
    !node.typeArguments
  ) {
    return node.typeName.name;
  }
}

function signature(fn: Deno.lint.FunctionDeclaration): Signature {
  if (
    !fn.async || fn.generator || fn.declare || fn.typeParameters || !fn.id ||
    !fn.body || fn.params.length !== 3
  ) {
    throw new Unsupported(
      fn,
      "Expected one async export with URL, Fetch, and Clock parameters.",
    );
  }
  const parameters = fn.params.map((param, index) => {
    const type = ["string", "Fetch", "Clock"][index];
    if (
      !type || param.type !== "Identifier" || param.optional ||
      typename(param.typeAnnotation?.typeAnnotation) !== type
    ) {
      throw new Unsupported(
        param,
        "Expected URL: string, request: Fetch, and now: Clock.",
      );
    }
    return { name: param.name, type };
  });
  const result = fn.returnType?.typeAnnotation;
  const types = result?.type === "TSTypeReference" &&
      result.typeName.type === "Identifier" &&
      result.typeName.name === "Promise"
    ? result.typeArguments?.params
    : undefined;
  const type = types?.length === 1 ? typename(types[0]) : undefined;
  if (!type) {
    throw new Unsupported(fn, "Expected Promise with one named result type.");
  }
  return { name: fn.id.name, parameters, returns: `Promise<${type}>` };
}

function lower(node: Deno.lint.Program): Signature {
  if (
    node.comments.some((comment) =>
      /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
        .test(comment.value)
    )
  ) throw new Unsupported(node, "Compiler directives are unsupported.");
  let exported: Deno.lint.FunctionDeclaration | undefined;
  for (const statement of node.body) {
    const declared = statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
    if (declared?.type === "TSTypeAliasDeclaration") continue;
    if (
      statement.type === "ExportNamedDeclaration" &&
      declared?.type === "FunctionDeclaration" && !exported
    ) {
      exported = declared;
      continue;
    }
    throw new Unsupported(
      statement,
      "Scenario sources contain aliases and one named async export.",
    );
  }
  if (!exported) throw new Unsupported(node, "Expected an async export.");
  const declared = signature(exported);
  const bindings: Binding[] = ["url", "fetch", "clock"];
  const values = new Map<string, Binding>(
    declared.parameters.map((
      { name },
      index,
    ) => [name, bindings[index] ?? "scalar"]),
  );
  const statements = exported.body?.body ?? [];
  const tail = statements.at(-1);
  if (!tail) {
    throw new Unsupported(exported, "Expected a final response record.");
  }
  for (const statement of statements.slice(0, -1)) {
    if (statement.type !== "VariableDeclaration") {
      throw new Unsupported(
        statement,
        "Expected a checked local response binding.",
      );
    }
    declareLocal(statement, values);
  }
  validateResult(tail, values);
  return declared;
}

const plugin: Deno.lint.Plugin = {
  name: "portafilter-effects",
  rules: {
    lower: {
      create(context) {
        return {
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
                message: JSON.stringify({ signature: lower(node) }),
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
