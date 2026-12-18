import type {
  Condition,
  Implementation,
  Scalar,
  Signature,
  Value,
} from "./model.ts";

class Unsupported extends Error {
  constructor(readonly node: { range: Deno.lint.Range }, message: string) {
    super(message);
  }
}

type Expression = Deno.lint.Expression;
type Statement = Deno.lint.Statement;

function numberLiteral(node: Expression): number {
  if (
    node.type === "Literal" && typeof node.value === "number" &&
    Number.isFinite(node.value)
  ) {
    return node.value;
  }
  if (
    node.type === "UnaryExpression" && node.operator === "-" &&
    node.argument.type === "Literal"
  ) {
    return -numberLiteral(node.argument);
  }
  throw new Unsupported(node, "Expected a finite number literal.");
}

function strictComparison(
  node: Deno.lint.BinaryExpression,
  parameter: string,
): Condition {
  if (node.operator !== "===" && node.operator !== "!==") {
    throw new Unsupported(
      node,
      "Proofs support strict equality and inequality against number literals.",
    );
  }
  if (node.left.type !== "Identifier" || node.left.name !== parameter) {
    throw new Unsupported(
      node,
      `Compare the parameter ${parameter} on the left.`,
    );
  }
  return {
    kind: "compare",
    reference: { kind: "input" },
    operator: node.operator === "===" ? "eq" : "ne",
    value: numberLiteral(node.right),
  };
}

function condition(node: Expression, parameter: string): Condition {
  if (node.type === "Literal" && typeof node.value === "boolean") {
    return { kind: "constant", value: node.value };
  }
  if (node.type === "UnaryExpression" && node.operator === "!") {
    return { kind: "not", operand: condition(node.argument, parameter) };
  }
  if (node.type === "BinaryExpression") {
    return strictComparison(node, parameter);
  }
  if (
    node.type === "LogicalExpression" &&
    (node.operator === "&&" || node.operator === "||")
  ) {
    const left = condition(node.left, parameter);
    const right = condition(node.right, parameter);
    return { kind: node.operator === "&&" ? "and" : "or", left, right };
  }
  throw new Unsupported(
    node,
    "Expected a boolean literal, a strict comparison, or a logical expression.",
  );
}

function scalar(node: { type: string; range: Deno.lint.Range }): Scalar {
  if (
    node.type === "Literal" && "value" in node &&
    (typeof node.value === "boolean" || typeof node.value === "string")
  ) {
    return node.value;
  }
  throw new Unsupported(node, "Expected a string or boolean literal.");
}

function recordFields(node: Deno.lint.ObjectExpression): Value {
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
  return Object.fromEntries(fields);
}

function returned(node: Statement): Value {
  if (
    node.type === "BlockStatement" && node.body.length === 1 && node.body[0]
  ) return returned(node.body[0]);
  if (node.type !== "ReturnStatement" || !node.argument) {
    throw new Unsupported(
      node,
      "Expected a return of a literal or a plain record.",
    );
  }
  return node.argument.type === "ObjectExpression"
    ? recordFields(node.argument)
    : scalar(node.argument);
}

function signature(fn: Deno.lint.FunctionDeclaration): Signature {
  const [parameter] = fn.params;
  if (
    !fn.id || !fn.body || fn.declare || fn.async || fn.generator ||
    fn.typeParameters
  ) {
    throw new Unsupported(
      fn,
      "Expected a named, synchronous exported function.",
    );
  }
  if (
    fn.params.length !== 1 || parameter?.type !== "Identifier" ||
    parameter.optional ||
    parameter.typeAnnotation?.typeAnnotation.type !== "TSNumberKeyword"
  ) {
    throw new Unsupported(fn, "Expected one required number parameter.");
  }
  const result = fn.returnType?.typeAnnotation;
  const returns = result?.type === "TSTypeReference" &&
      result.typeName.type === "Identifier" &&
      !result.typeArguments
    ? result.typeName.name
    : result?.type === "TSBooleanKeyword"
    ? "boolean"
    : result?.type === "TSStringKeyword"
    ? "string"
    : undefined;
  if (!returns) {
    throw new Unsupported(
      fn,
      "Expected an explicit boolean, string, or named return type.",
    );
  }
  return { name: fn.id.name, parameter: parameter.name, returns };
}

function validateRecordMember(
  member: Deno.lint.TSTypeLiteral["members"][number],
): void {
  if (
    member.type !== "TSPropertySignature" || member.computed ||
    member.key.type !== "Identifier" ||
    !member.typeAnnotation
  ) {
    throw new Unsupported(
      member,
      "Use named record properties with explicit types.",
    );
  }
  validateType(member.typeAnnotation.typeAnnotation);
}

function validateType(node: Deno.lint.TypeNode): void {
  switch (node.type) {
    case "TSBooleanKeyword":
    case "TSStringKeyword":
      return;
    case "TSLiteralType":
      scalar(node.literal);
      return;
    case "TSUnionType":
      node.types.forEach(validateType);
      return;
    case "TSTypeLiteral":
      node.members.forEach(validateRecordMember);
      return;
    case "TSTypeReference":
      if (node.typeName.type === "Identifier" && !node.typeArguments) return;
      break;
  }
  throw new Unsupported(
    node,
    "Use local aliases, string and boolean literals, unions, or plain record types.",
  );
}

function validateAlias(node: Deno.lint.TSTypeAliasDeclaration): void {
  if (node.declare || node.typeParameters) {
    throw new Unsupported(node, "Use a non-generic type alias.");
  }
  validateType(node.typeAnnotation);
}

function exportedFunction(
  program: Deno.lint.Program,
): Deno.lint.FunctionDeclaration {
  const directive = program.comments.find((comment) =>
    /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
      .test(
        comment.value,
      )
  );
  if (directive) {
    throw new Unsupported(directive, "Compiler directives are unsupported.");
  }
  let exported: Deno.lint.FunctionDeclaration | undefined;
  for (const statement of program.body) {
    if (statement.type === "TSTypeAliasDeclaration") {
      validateAlias(statement);
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.declaration?.type === "TSTypeAliasDeclaration") {
        validateAlias(statement.declaration);
        continue;
      }
      if (!exported && statement.declaration?.type === "FunctionDeclaration") {
        exported = statement.declaration;
        continue;
      }
    }
    throw new Unsupported(
      statement,
      "Only type aliases and one named function export are supported.",
    );
  }
  if (!exported) {
    throw new Unsupported(program, "Expected one named function export.");
  }
  return exported;
}

function lower(program: Deno.lint.Program): Implementation {
  const fn = exportedFunction(program);
  const declared = signature(fn);
  const statements = fn.body?.body ?? [];
  const tail = statements.at(-1);
  if (!tail) throw new Unsupported(fn, "Expected a final return.");
  const cases = statements.slice(0, -1).map((node) => {
    if (node.type !== "IfStatement" || node.alternate) {
      throw new Unsupported(
        node,
        "Use early if/return branches followed by a final return.",
      );
    }
    return {
      when: condition(node.test, declared.parameter),
      value: returned(node.consequent),
    };
  });
  return { signature: declared, cases, otherwise: returned(tail) };
}

const plugin: Deno.lint.Plugin = {
  name: "portafilter",
  rules: {
    lower: {
      create(context) {
        return {
          Program(node) {
            try {
              const implementation = lower(node);
              context.report({
                node,
                message: JSON.stringify({ implementation }),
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
