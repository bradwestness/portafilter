import type {
  Atom,
  Binding,
  Comparison,
  Condition,
  Implementation,
  Module,
  Parameter,
  Returned,
  Scalar,
  Signature,
} from "./model.ts";

class Unsupported extends Error {
  constructor(readonly node: { range: Deno.lint.Range }, message: string) {
    super(message);
  }
}

type Expression = Deno.lint.Expression;
type Statement = Deno.lint.Statement;
type Fn = Deno.lint.FunctionDeclaration;
type Alias = Deno.lint.TSTypeAliasDeclaration;

function scalar(node: { type: string; range: Deno.lint.Range }): Scalar {
  if (node.type === "Literal" && "value" in node) {
    if (typeof node.value === "string" || typeof node.value === "boolean") {
      return node.value;
    }
    if (typeof node.value === "number" && Number.isFinite(node.value)) {
      return node.value;
    }
  }
  throw new Unsupported(
    node,
    "Expected a finite number, string, or boolean literal.",
  );
}

function literal(node: Expression): Scalar {
  if (
    node.type === "UnaryExpression" && node.operator === "-" &&
    node.argument.type === "Literal"
  ) {
    const value = scalar(node.argument);
    if (typeof value === "number") return -value;
  }
  return scalar(node);
}

function strictComparison(
  node: Deno.lint.BinaryExpression,
  names: Set<string>,
): Condition {
  const operators = new Map<string, Comparison>([
    ["===", "eq"],
    ["!==", "ne"],
    ["<", "lt"],
    ["<=", "le"],
    [">", "gt"],
    [">=", "ge"],
  ]);
  const operator = operators.get(node.operator);
  if (!operator) {
    throw new Unsupported(
      node,
      "Proofs support strict equality and numeric ordering against literals.",
    );
  }
  if (node.left.type !== "Identifier" || !names.has(node.left.name)) {
    throw new Unsupported(node, "Compare a parameter on the left.");
  }
  return {
    kind: "compare",
    reference: { kind: "input", name: node.left.name },
    operator,
    value: literal(node.right),
  };
}

function condition(node: Expression, names: Set<string>): Condition {
  if (node.type === "Literal" && typeof node.value === "boolean") {
    return { kind: "constant", value: node.value };
  }
  if (node.type === "UnaryExpression" && node.operator === "!") {
    return { kind: "not", operand: condition(node.argument, names) };
  }
  if (node.type === "BinaryExpression") return strictComparison(node, names);
  if (
    node.type === "LogicalExpression" &&
    (node.operator === "&&" || node.operator === "||")
  ) {
    return {
      kind: node.operator === "&&" ? "and" : "or",
      left: condition(node.left, names),
      right: condition(node.right, names),
    };
  }
  throw new Unsupported(
    node,
    "Expected a boolean literal, strict comparison, or logical expression.",
  );
}

function record(node: Deno.lint.ObjectExpression): Returned {
  const fields = new Map<string, Scalar>();
  for (const property of node.properties) {
    if (
      property.type !== "Property" || property.kind !== "init" ||
      property.method ||
      property.computed || property.shorthand ||
      property.key.type !== "Identifier"
    ) {
      throw new Unsupported(
        property,
        "Use plain, named record fields with literal values.",
      );
    }
    const key = property.key.name;
    if (key === "__proto__" || fields.has(key)) {
      throw new Unsupported(
        property,
        "Record fields must be unique and cannot set the prototype.",
      );
    }
    fields.set(key, scalar(property.value));
  }
  return { kind: "record", value: Object.fromEntries(fields) };
}

function atom(node: Expression, names: Set<string>): Atom {
  if (node.type === "Identifier" && names.has(node.name)) {
    return { kind: "input", name: node.name };
  }
  return { kind: "literal", value: literal(node) };
}

function call(node: Deno.lint.CallExpression, names: Set<string>): Returned {
  if (
    node.callee.type !== "Identifier" || node.optional || node.typeArguments ||
    names.has(node.callee.name)
  ) {
    throw new Unsupported(
      node,
      "Use a direct call to a named helper or sibling export.",
    );
  }
  const args = node.arguments.map((arg) => {
    if (arg.type === "SpreadElement") {
      throw new Unsupported(arg, "Spread arguments are unsupported.");
    }
    return atom(arg, names);
  });
  return { kind: "call", name: node.callee.name, args };
}

function returned(node: Statement, names: Set<string>): Returned {
  if (
    node.type === "BlockStatement" && node.body.length === 1 && node.body[0]
  ) {
    return returned(node.body[0], names);
  }
  if (node.type !== "ReturnStatement") {
    throw new Unsupported(
      node,
      "Expected a return of a literal, argument, record, or direct call.",
    );
  }
  if (!node.argument) return { kind: "unit" };
  if (node.argument.type === "ObjectExpression") return record(node.argument);
  if (node.argument.type === "CallExpression") {
    return call(node.argument, names);
  }
  return atom(node.argument, names);
}

function typeName(node: Deno.lint.TypeNode | undefined): string | undefined {
  switch (node?.type) {
    case "TSVoidKeyword":
      return "void";
    case "TSNumberKeyword":
      return "number";
    case "TSBooleanKeyword":
      return "boolean";
    case "TSStringKeyword":
      return "string";
    case "TSTypeReference":
      if (node.typeName.type === "Identifier" && !node.typeArguments) {
        return node.typeName.name;
      }
  }
}

const primitive = /^(?:string|number|boolean)$/;
const docParam = /@param\s+\{(string|number|boolean)\}\s+([A-Za-z_$][\w$]*)/g;

function jsSignature(
  program: Deno.lint.Program,
  statement: Statement,
  fn: Fn,
): Signature {
  const comment = program.comments.filter((item) =>
    item.range[1] <= statement.range[0]
  ).at(-1);
  const previous = program.body.filter((item) =>
    item.range[1] <= statement.range[0]
  ).at(-1);
  const docs = comment?.type === "Block" &&
      comment.range[0] >= (previous?.range[1] ?? 0) &&
      comment.value.startsWith("*")
    ? comment.value
    : "";
  const parameters = [...docs.matchAll(docParam)].map((
    [, type = "", name = ""],
  ) => ({ type, name }));
  const returns = /@returns?\s+\{([^}]+)\}/.exec(docs)?.[1];
  if (
    !returns || !primitive.test(returns) ||
    parameters.length !== fn.params.length ||
    fn.params.some((parameter, index) =>
      parameter.type !== "Identifier" ||
      parameter.name !== parameters[index]?.name
    )
  ) {
    throw new Unsupported(
      fn,
      "Checked JavaScript needs ordered primitive @param tags and a primitive @returns tag.",
    );
  }
  return { name: fn.id?.name ?? "", parameters, returns };
}

function tsParameter(node: Fn["params"][number]): Parameter {
  if (node.type !== "Identifier" || node.optional) {
    throw new Unsupported(node, "Expected a required identifier parameter.");
  }
  const type = typeName(node.typeAnnotation?.typeAnnotation);
  if (!type) {
    throw new Unsupported(
      node,
      "Expected a primitive or local alias parameter type.",
    );
  }
  return { name: node.name, type };
}

function signature(
  program: Deno.lint.Program,
  statement: Statement,
  fn: Fn,
  js: boolean,
): Signature {
  if (
    !fn.id || !fn.body || fn.declare || fn.async || fn.generator ||
    fn.typeParameters || fn.params.length > 6
  ) {
    throw new Unsupported(
      fn,
      "Expected a named synchronous function with up to six parameters.",
    );
  }
  if (js) return jsSignature(program, statement, fn);
  const returns = typeName(fn.returnType?.typeAnnotation);
  if (!returns) {
    throw new Unsupported(
      fn,
      "Expected an explicit primitive or named return type.",
    );
  }
  return { name: fn.id.name, parameters: fn.params.map(tsParameter), returns };
}

function validateRecordMember(
  member: Deno.lint.TSTypeLiteral["members"][number],
): void {
  if (
    member.type !== "TSPropertySignature" || member.computed ||
    member.key.type !== "Identifier" || !member.typeAnnotation
  ) {
    throw new Unsupported(
      member,
      "Use named record properties with explicit types.",
    );
  }
  validateType(member.typeAnnotation.typeAnnotation);
}

function validateType(node: Deno.lint.TypeNode): void {
  if (typeName(node)) return;
  switch (node.type) {
    case "TSLiteralType":
      scalar(node.literal);
      return;
    case "TSUnionType":
      node.types.forEach(validateType);
      return;
    case "TSTypeLiteral":
      node.members.forEach(validateRecordMember);
      return;
  }
  throw new Unsupported(
    node,
    "Use local aliases, literals, unions, or plain record types.",
  );
}

function alias(node: Alias): string[] | undefined {
  if (node.declare || node.typeParameters) {
    throw new Unsupported(node, "Use a non-generic type alias.");
  }
  validateType(node.typeAnnotation);
  const types = node.typeAnnotation.type === "TSUnionType"
    ? node.typeAnnotation.types
    : [node.typeAnnotation];
  const values = types.map((type) =>
    type.type === "TSLiteralType" ? scalar(type.literal) : undefined
  );
  return values.every((value) => typeof value === "string")
    ? [...new Set(values)]
    : undefined;
}

function importBindings(node: Deno.lint.ImportDeclaration): Binding[] {
  if (
    node.importKind === "type" || node.attributes.length ||
    !node.specifiers.length ||
    !/^\.\/[A-Za-z0-9_-]+\.(?:ts|js)$/.test(node.source.value)
  ) {
    throw new Unsupported(
      node,
      "Use named imports from paired sibling modules.",
    );
  }
  return node.specifiers.map((item) => {
    if (
      item.type !== "ImportSpecifier" || item.importKind === "type" ||
      item.imported.type !== "Identifier"
    ) {
      throw new Unsupported(item, "Use named value imports.");
    }
    return {
      local: item.local.name,
      imported: item.imported.name,
      source: node.source.value,
    };
  });
}

function lowerFunction(
  program: Deno.lint.Program,
  statement: Statement,
  fn: Fn,
  js: boolean,
): Implementation {
  const declared = signature(program, statement, fn, js);
  const names = new Set(declared.parameters.map(({ name }) => name));
  const statements = fn.body?.body ?? [];
  const tail = statements.at(-1);
  if (!tail && declared.returns === "void") {
    return { signature: declared, cases: [], otherwise: { kind: "unit" } };
  }
  if (!tail) throw new Unsupported(fn, "Expected a final return.");
  const cases = statements.slice(0, -1).map((node) => {
    if (node.type !== "IfStatement" || node.alternate) {
      throw new Unsupported(
        node,
        "Use early if/return branches followed by a final return.",
      );
    }
    return {
      when: condition(node.test, names),
      value: returned(node.consequent, names),
    };
  });
  return { signature: declared, cases, otherwise: returned(tail, names) };
}

function lower(program: Deno.lint.Program, js: boolean): Module {
  const directive = program.comments.find((comment) =>
    /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
      .test(comment.value)
  );
  if (directive) {
    throw new Unsupported(directive, "Compiler directives are unsupported.");
  }
  return declarations(program, js);
}

function declarations(program: Deno.lint.Program, js: boolean): Module {
  let exported: Implementation | undefined;
  const helpers: Implementation[] = [];
  const imports: Binding[] = [];
  const aliases = new Map<string, string[]>();
  for (const statement of program.body) {
    const node = statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
    if (node?.type === "TSTypeAliasDeclaration") {
      const values = alias(node);
      if (values) aliases.set(node.id.name, values);
    } else if (node?.type === "ImportDeclaration") {
      imports.push(...importBindings(node));
    } else if (node?.type === "FunctionDeclaration") {
      const fn = lowerFunction(program, statement, node, js);
      if (statement.type === "ExportNamedDeclaration") {
        if (exported) {
          throw new Unsupported(
            statement,
            "Expected one named function export.",
          );
        }
        exported = fn;
      } else helpers.push(fn);
    } else {
      throw new Unsupported(
        statement,
        "Expected a type alias, function, or named sibling import.",
      );
    }
  }
  if (!exported) {
    throw new Unsupported(program, "Expected one named function export.");
  }
  return { exported, helpers, aliases: Object.fromEntries(aliases), imports };
}

const plugin: Deno.lint.Plugin = {
  name: "portafilter",
  rules: {
    lower: {
      create(context) {
        return {
          Program(node) {
            try {
              context.report({
                node,
                message: JSON.stringify({
                  module: lower(node, context.filename.endsWith(".js")),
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
