import { body } from "./lower-expression.ts";
import {
  importBindings,
  localFunctionExports,
  namedFunction,
  type StaticFunction,
  Unsupported,
} from "../compiler-syntax.ts";
import {
  extractTypedefs,
  recordTypedef,
  resolveJsSignature,
  resolveOptionDocType,
} from "../jsdoc.ts";
import type { Binding, Signature } from "../model.ts";
import type { Expression, RecordShapes } from "./expression.ts";

export const pluginName = "portafilter-integer";

type Location = { range: Deno.lint.Range };
type Function = StaticFunction;
const portableDocTypes = new Map([
  ["bigint", "i64"],
  ["boolean", "boolean"],
  ["Uint8Array", "bytes"],
]);
const reservedRecordNames = new Set([
  "i32",
  "i64",
  "BigInt",
  "Number",
  "Uint8Array",
  "boolean",
  "bytes",
  "result",
]);

export interface IntegerFunction {
  signature: Signature;
  body: Expression;
}

export interface IntegerModule {
  functions: IntegerFunction[];
  imports: Binding[];
  records: RecordShapes;
}

function unsupported(node: Location, message: string): never {
  throw new Unsupported(node, message);
}

function type(
  node: Deno.lint.TypeNode | undefined,
  aliases: Set<string>,
  location: Location,
): string {
  if (
    node?.type === "TSUnionType" && node.types.length === 2 &&
    node.types.some((type) => type.type === "TSNullKeyword")
  ) {
    const present = node.types.find((type) => type.type !== "TSNullKeyword");
    if (
      present?.type === "TSTypeReference" &&
      present.typeName.type === "Identifier" &&
      !present.typeArguments && aliases.has(present.typeName.name)
    ) {
      return `Option<${present.typeName.name}>`;
    }
  }
  if (node?.type === "TSBigIntKeyword") return "i64";
  if (node?.type === "TSBooleanKeyword") return "boolean";
  if (
    node?.type === "TSTypeReference" && !node.typeArguments &&
    node.typeName.type === "Identifier" && node.typeName.name === "Uint8Array"
  ) return "bytes";
  if (
    node?.type === "TSTypeReference" && !node.typeArguments &&
    node.typeName.type === "Identifier" && aliases.has(node.typeName.name)
  ) {
    return node.typeName.name;
  }
  return unsupported(
    location,
    "Use bigint, i32 or i64 aliases of bigint, boolean, or Uint8Array.",
  );
}

function tsSignature(
  name: string,
  fn: Function,
  aliases: Set<string>,
): Signature {
  return {
    name,
    parameters: fn.params.map((parameter) => {
      if (parameter.type !== "Identifier" || parameter.optional) {
        return unsupported(
          parameter,
          "Expected a required named integer parameter.",
        );
      }
      return {
        name: parameter.name,
        type: type(
          parameter.typeAnnotation?.typeAnnotation,
          aliases,
          parameter,
        ),
      };
    }),
    returns: type(fn.returnType?.typeAnnotation, aliases, fn),
  };
}

function declaration(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: Function,
  aliases: Set<string>,
  js: boolean,
  docTypes: ReadonlyMap<string, string>,
  recordNames: ReadonlySet<string>,
): IntegerFunction {
  if (
    ["BigInt", "Number", "Uint8Array"].includes(name) ||
    !fn.body || fn.async || fn.type === "FunctionDeclaration" && fn.declare ||
    fn.type !== "ArrowFunctionExpression" && fn.generator || fn.typeParameters
  ) {
    return unsupported(fn, "Expected a named synchronous integer function.");
  }
  const signature = js
    ? resolveJsSignature(
      program,
      statement,
      name,
      fn,
      (raw) => docTypes.get(raw),
      (raw) => resolveOptionDocType(raw, docTypes, recordNames),
    )
    : tsSignature(name, fn, aliases);
  if (
    signature.parameters.some(({ name }) =>
      ["BigInt", "Number", "Uint8Array"].includes(name)
    )
  ) {
    return unsupported(
      fn,
      "Parameters cannot shadow portable runtime intrinsics.",
    );
  }
  return {
    signature,
    body: body(fn, new Set(signature.parameters.map(({ name }) => name))),
  };
}

function integerAlias(statement: Deno.lint.Statement): string | undefined {
  if (
    statement.type === "TSTypeAliasDeclaration" && !statement.declare &&
    !statement.typeParameters &&
    ["i32", "i64"].includes(statement.id.name) &&
    statement.typeAnnotation.type === "TSBigIntKeyword"
  ) {
    return statement.id.name;
  }
}

function namedRecord(
  statement: Deno.lint.Statement,
  primitives: Set<string>,
): [string, Record<string, string>] | undefined {
  if (
    statement.type !== "TSTypeAliasDeclaration" || statement.declare ||
    statement.typeParameters ||
    statement.typeAnnotation.type !== "TSTypeLiteral"
  ) return;
  const name = statement.id.name;
  if (reservedRecordNames.has(name)) {
    return unsupported(statement, "Record uses a reserved portable type name.");
  }
  const fields = new Map<string, string>();
  for (const field of statement.typeAnnotation.members) {
    if (
      field.type !== "TSPropertySignature" || !field.readonly ||
      field.optional ||
      field.computed ||
      field.key.type !== "Identifier" || !field.typeAnnotation ||
      fields.has(field.key.name)
    ) {
      return unsupported(
        field,
        "Record types require unique named scalar fields.",
      );
    }
    const fieldType = type(
      field.typeAnnotation.typeAnnotation,
      primitives,
      field,
    );
    if (fieldType === "bytes" || fieldType.startsWith("Option<")) {
      return unsupported(
        field,
        "Record fields currently use boolean or integer scalars.",
      );
    }
    fields.set(field.key.name, fieldType);
  }
  if (!fields.size) {
    return unsupported(
      statement,
      "A named record must declare at least one field.",
    );
  }
  return [name, Object.fromEntries(fields)];
}

function jsTypes(program: Deno.lint.Program): {
  docTypes: Map<string, string>;
  records: Map<string, Record<string, string>>;
} {
  const docTypes = new Map(portableDocTypes);
  const fieldPrimitives = new Map([["bigint", "i64"], ["boolean", "boolean"]]);
  const records = new Map<string, Record<string, string>>();
  const typedefs = extractTypedefs(program);
  for (const typedef of typedefs) {
    if (typedef.name === "i32" || typedef.name === "i64") {
      if (typedef.body !== "bigint") {
        unsupported(
          typedef.comment,
          "Integer sources support named function exports and portable bigint aliases.",
        );
      }
      docTypes.set(typedef.name, typedef.name);
      fieldPrimitives.set(typedef.name, typedef.name);
    }
  }
  for (const typedef of typedefs) {
    if (typedef.name === "i32" || typedef.name === "i64") continue;
    if (reservedRecordNames.has(typedef.name)) {
      unsupported(
        typedef.comment,
        "Record uses a reserved portable type name.",
      );
    }
    const fields = recordTypedef(typedef, fieldPrimitives);
    if (!fields) {
      unsupported(
        typedef.comment,
        "Integer sources support named function exports and portable bigint aliases.",
      );
    }
    records.set(typedef.name, fields);
    docTypes.set(typedef.name, typedef.name);
  }
  return { docTypes, records };
}

function lower(program: Deno.lint.Program, js: boolean): IntegerModule {
  const directive = program.comments.find((comment) =>
    /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
      .test(comment.value)
  );
  if (directive) {
    return unsupported(directive, "Compiler directives are unsupported.");
  }
  const aliases = new Set(
    program.body.flatMap((item) => integerAlias(item) ?? []),
  );
  const jsDeclared = js ? jsTypes(program) : undefined;
  const records = jsDeclared
    ? jsDeclared.records
    : new Map(program.body.flatMap((item) => {
      const record = namedRecord(item, aliases);
      return record ? [record] : [];
    }));
  const docTypes = jsDeclared?.docTypes ?? portableDocTypes;
  const recordNames = new Set(records.keys());
  const types = new Set([...aliases, ...recordNames]);
  const functions: IntegerFunction[] = [];
  const imports: Binding[] = [];
  const localExports = localFunctionExports(program);
  for (const statement of program.body) {
    if (integerAlias(statement) || namedRecord(statement, aliases)) continue;
    if (statement.type === "ImportDeclaration") {
      for (const binding of importBindings(statement)) {
        if (["BigInt", "Number", "Uint8Array"].includes(binding.local)) {
          return unsupported(
            statement,
            "Imports cannot shadow a portable runtime intrinsic.",
          );
        }
        imports.push(binding);
      }
      continue;
    }
    const direct = statement.type === "ExportNamedDeclaration";
    if (direct && !statement.declaration) continue;
    const item = namedFunction(direct ? statement.declaration : statement);
    if (!item || !direct && !localExports.has(item.name)) {
      return unsupported(
        statement,
        "Integer sources support named function exports and portable bigint aliases.",
      );
    }
    functions.push(
      declaration(
        program,
        statement,
        item.name,
        item.fn,
        types,
        js,
        docTypes,
        recordNames,
      ),
    );
  }
  return { functions, imports, records: Object.fromEntries(records) };
}

const plugin: Deno.lint.Plugin = {
  name: pluginName,
  rules: {
    lower: {
      create(context) {
        return {
          Program(node) {
            try {
              context.report({
                node,
                message: JSON.stringify({
                  integers: lower(node, context.filename.endsWith(".js")),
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
