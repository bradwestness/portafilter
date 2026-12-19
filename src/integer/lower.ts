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
  resolvePortableDocType,
} from "../jsdoc.ts";
import type { Binding, Signature } from "../model.ts";
import type {
  Expression,
  MutableRecordFields,
  RecordShapes,
} from "./expression.ts";

export const pluginName = "portafilter-integer";

type Location = { range: Deno.lint.Range };
type Function = StaticFunction;
const portableDocTypes = new Map([
  ["bigint", "i64"],
  ["boolean", "boolean"],
  ["Uint8Array", "bytes"],
  ["void", "void"],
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
  mutations?: Record<string, Expression>;
}

export interface IntegerModule {
  functions: IntegerFunction[];
  imports: Binding[];
  records: RecordShapes;
  mutableRecords?: MutableRecordFields;
}

function unsupported(node: Location, message: string): never {
  throw new Unsupported(node, message);
}

function optionTypeNode(
  node: Deno.lint.TypeNode,
  aliases: Set<string>,
): string | undefined {
  if (
    node.type !== "TSUnionType" || node.types.length !== 2 ||
    !node.types.some((item) => item.type === "TSNullKeyword")
  ) return;
  const present = node.types.find((item) => item.type !== "TSNullKeyword");
  if (
    present?.type === "TSTypeReference" &&
    present.typeName.type === "Identifier" &&
    !present.typeArguments && aliases.has(present.typeName.name)
  ) {
    return `Option<${present.typeName.name}>`;
  }
}

function arrayTypeNode(
  node: Deno.lint.TypeNode,
  aliases: Set<string>,
  location: Location,
): string | undefined {
  let elementNode: Deno.lint.TypeNode | undefined;
  if (
    node.type === "TSTypeOperator" && node.operator === "readonly" &&
    node.typeAnnotation?.type === "TSArrayType"
  ) {
    elementNode = node.typeAnnotation.elementType;
  } else if (
    node.type === "TSTypeReference" &&
    node.typeName.type === "Identifier" &&
    node.typeName.name === "ReadonlyArray" &&
    node.typeArguments?.params.length === 1
  ) {
    elementNode = node.typeArguments.params[0];
  }
  if (!elementNode) return;
  const elem = type(elementNode, aliases, location);
  if (elem === "i32" || elem === "i64") return `Array<${elem}>`;
}

function type(
  node: Deno.lint.TypeNode | undefined,
  aliases: Set<string>,
  location: Location,
): string {
  if (node) {
    const optional = optionTypeNode(node, aliases);
    if (optional) return optional;
    const arr = arrayTypeNode(node, aliases, location);
    if (arr) return arr;
    if (node.type === "TSBigIntKeyword") return "i64";
    if (node.type === "TSBooleanKeyword") return "boolean";
    if (node.type === "TSVoidKeyword") return "void";
    if (
      node.type === "TSTypeReference" && !node.typeArguments &&
      node.typeName.type === "Identifier"
    ) {
      if (node.typeName.name === "Uint8Array") return "bytes";
      if (aliases.has(node.typeName.name)) return node.typeName.name;
    }
  }
  return unsupported(
    location,
    "Use bigint, i32 or i64 aliases of bigint, boolean, Uint8Array, readonly arrays, or named records.",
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
  mutableRecords: ReadonlyMap<string, readonly string[]>,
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
      (raw) => resolvePortableDocType(raw, docTypes),
      (raw) => resolveOptionDocType(raw, docTypes, recordNames),
    )
    : tsSignature(name, fn, aliases);
  if (signature.parameters.some(({ type }) => type === "void")) {
    return unsupported(fn, "void is valid only as a return type.");
  }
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
  const mutableFields = new Set<string>();
  for (const param of signature.parameters) {
    for (const field of mutableRecords.get(param.type) ?? []) {
      mutableFields.add(`${param.name}.${field}`);
    }
  }
  const lowered = body(
    fn,
    new Set(signature.parameters.map(({ name }) => name)),
    mutableFields,
    signature.returns === "void",
  );
  return {
    signature,
    body: lowered.body,
    mutations: Object.keys(lowered.mutations).length
      ? lowered.mutations
      : undefined,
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
): [string, Record<string, string>, string[]] | undefined {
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
  const mutable: string[] = [];
  for (const field of statement.typeAnnotation.members) {
    if (
      field.type !== "TSPropertySignature" ||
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
    if (
      fieldType === "bytes" || fieldType === "void" ||
      fieldType.startsWith("Option<") || fieldType.startsWith("Array<")
    ) {
      return unsupported(
        field,
        "Record fields currently use boolean or integer scalars.",
      );
    }
    fields.set(field.key.name, fieldType);
    if (!field.readonly) mutable.push(field.key.name);
  }
  if (!fields.size) {
    return unsupported(
      statement,
      "A named record must declare at least one field.",
    );
  }
  return [name, Object.fromEntries(fields), mutable];
}

function jsTypes(program: Deno.lint.Program): {
  docTypes: Map<string, string>;
  records: Map<string, Record<string, string>>;
  mutableRecords: Map<string, string[]>;
} {
  const docTypes = new Map(portableDocTypes);
  const fieldPrimitives = new Map([["bigint", "i64"], ["boolean", "boolean"]]);
  const records = new Map<string, Record<string, string>>();
  const mutableRecords = new Map<string, string[]>();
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
    const parsed = recordTypedef(typedef, fieldPrimitives);
    if (!parsed) {
      unsupported(
        typedef.comment,
        "Integer sources support named function exports and portable bigint aliases.",
      );
    }
    records.set(typedef.name, parsed.fields);
    if (parsed.mutable.length) mutableRecords.set(typedef.name, parsed.mutable);
    docTypes.set(typedef.name, typedef.name);
  }
  return { docTypes, records, mutableRecords };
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
  const tsRecords = jsDeclared ? [] : program.body.flatMap((item) => {
    const record = namedRecord(item, aliases);
    return record ? [record] : [];
  });
  const records = jsDeclared
    ? jsDeclared.records
    : new Map(tsRecords.map(([name, fields]) => [name, fields]));
  const mutableRecords = jsDeclared ? jsDeclared.mutableRecords : new Map(
    tsRecords.filter(([, , mutable]) => mutable.length).map((
      [name, , mutable],
    ) => [name, mutable]),
  );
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
        mutableRecords,
      ),
    );
  }
  return {
    functions,
    imports,
    records: Object.fromEntries(records),
    mutableRecords: Object.fromEntries(mutableRecords),
  };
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
