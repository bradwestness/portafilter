import {
  localFunctionExports,
  namedFunction,
  type StaticFunction,
  Unsupported,
} from "./compiler-syntax.ts";
import { resolveJsSignature } from "./jsdoc.ts";

export const pluginName = "portafilter-tests";

export interface TestFunctionInfo {
  name: string;
  async: boolean;
  params: number;
  returns?: string;
}

export interface TestModuleInfo {
  helpers: TestFunctionInfo[];
  exports: string[];
  imports: string[];
}

function tsReturnType(
  node: Deno.lint.TypeNode | undefined,
): string | undefined {
  if (node?.type === "TSBooleanKeyword") return "boolean";
  if (node?.type === "TSVoidKeyword") return "void";
  if (
    node?.type === "TSTypeReference" && node.typeName.type === "Identifier" &&
    node.typeName.name === "Promise" && node.typeArguments?.params.length === 1
  ) {
    const inner = tsReturnType(node.typeArguments.params[0]);
    if (inner === "boolean" || inner === "void") return `Promise<${inner}>`;
  }
}

const docReturnTypes = new Map([
  ["boolean", "boolean"],
  ["void", "void"],
  ["Promise<boolean>", "Promise<boolean>"],
  ["Promise<void>", "Promise<void>"],
]);

function functionReturn(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: StaticFunction,
  js: boolean,
): string | undefined {
  if (!js) return tsReturnType(fn.returnType?.typeAnnotation);
  try {
    return resolveJsSignature(
      program,
      statement,
      name,
      fn,
      () => undefined,
      (raw) => docReturnTypes.get(raw),
    ).returns;
  } catch (error) {
    if (error instanceof Unsupported) return undefined;
    throw error;
  }
}

function relativeImport(node: Deno.lint.ImportDeclaration): string {
  const source = node.source.value;
  if (
    !/^\.{1,2}\/(?:[A-Za-z0-9_-]+\/|\.\.\/)*[A-Za-z0-9_-]+\.(?:ts|js)$/.test(
      source,
    )
  ) {
    throw new Unsupported(
      node,
      "Native tests may only import relative workspace .ts or .js modules.",
    );
  }
  return source;
}

function inspect(program: Deno.lint.Program, js: boolean): TestModuleInfo {
  const directive = program.comments.find((comment) =>
    /^\s*\/\s*<(?:reference|amd-)|@(?:ts-(?:nocheck|ignore|expect-error|types|self-types)|deno-types)\b/i
      .test(comment.value)
  );
  if (directive) {
    throw new Unsupported(directive, "Compiler directives are unsupported.");
  }
  const localExports = localFunctionExports(program);
  const helpers: TestFunctionInfo[] = [];
  const exports: string[] = [];
  const imports: string[] = [];
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      imports.push(relativeImport(statement));
      continue;
    }
    const isDirectExport = statement.type === "ExportNamedDeclaration";
    const node = isDirectExport ? statement.declaration : statement;
    if (!node) continue;
    const item = namedFunction(node);
    if (!item) continue;
    if (isDirectExport || localExports.has(item.name)) {
      exports.push(item.name);
      continue;
    }
    helpers.push({
      name: item.name,
      async: item.fn.async,
      params: item.fn.params.length,
      returns: functionReturn(program, statement, item.name, item.fn, js),
    });
  }
  return { helpers, exports, imports };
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
                  tests: inspect(node, context.filename.endsWith(".js")),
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
