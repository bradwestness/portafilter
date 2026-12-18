import type { Binding, Signature } from "./model.ts";

export class Unsupported extends Error {
  constructor(readonly node: { range: Deno.lint.Range }, message: string) {
    super(message);
  }
}

export type StaticFunction =
  | Deno.lint.FunctionDeclaration
  | Deno.lint.ArrowFunctionExpression
  | Deno.lint.FunctionExpression;

const docParam =
  /@param\s+(?:\{([^{}]+)\}\s+([A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)\s+\{([^{}]+)\})(?=\s|$)/g;
const docReturn = /@returns?\s+\{([^{}]+)\}/g;

export function jsSignature(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: StaticFunction,
  types: ReadonlyMap<string, string>,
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
    [, precedingType, followingName, precedingName, followingType],
  ) => ({
    type: types.get((precedingType ?? followingType ?? "").trim()) ?? "",
    name: followingName ?? precedingName ?? "",
  }));
  const returnTags = [...docs.matchAll(docReturn)];
  const returns = types.get(returnTags[0]?.[1]?.trim() ?? "");
  if (
    returnTags.length !== 1 || !returns ||
    parameters.length !== fn.params.length ||
    fn.params.some((parameter, index) =>
      parameter.type !== "Identifier" ||
      parameter.name !== parameters[index]?.name || !parameters[index]?.type
    )
  ) {
    throw new Unsupported(
      fn,
      "Checked JavaScript needs ordered @param tags and one @returns tag with supported types.",
    );
  }
  return { name, parameters, returns };
}

export function namedFunction(
  node: Deno.lint.Statement | undefined | null,
): { name: string; fn: StaticFunction } | undefined {
  if (node?.type === "FunctionDeclaration" && node.id) {
    return { name: node.id.name, fn: node };
  }
  if (
    node?.type !== "VariableDeclaration" || node.kind !== "const" ||
    node.declarations.length !== 1
  ) return;
  const [declaration] = node.declarations;
  if (declaration?.id.type !== "Identifier") return;
  const fn = declaration.init;
  if (
    fn?.type === "ArrowFunctionExpression" ||
    fn?.type === "FunctionExpression" && !fn.id
  ) {
    return { name: declaration.id.name, fn };
  }
}

export function localFunctionExports(program: Deno.lint.Program): Set<string> {
  const bindings = new Set(
    program.body.flatMap((statement) => namedFunction(statement)?.name ?? []),
  );
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ExportNamedDeclaration" || statement.declaration) {
      continue;
    }
    if (statement.source || statement.exportKind === "type") {
      throw new Unsupported(
        statement,
        "Expected a list of local function exports.",
      );
    }
    for (const { local, exported, exportKind } of statement.specifiers) {
      if (
        local.type !== "Identifier" || exported.type !== "Identifier" ||
        local.name !== exported.name || exportKind === "type" ||
        !bindings.has(local.name)
      ) {
        throw new Unsupported(
          statement,
          "Only local functions may appear in an export list under their own names.",
        );
      }
      names.add(local.name);
    }
  }
  return names;
}

export function importBindings(node: Deno.lint.ImportDeclaration): Binding[] {
  if (
    node.importKind === "type" || node.attributes.length ||
    !node.specifiers.length ||
    !/^\.{1,2}\/(?:[A-Za-z0-9_-]+\/|\.\.\/)*[A-Za-z0-9_-]+\.(?:ts|js|wasm)$/
      .test(
        node.source.value,
      )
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
      start: node.source.range[0],
      end: node.source.range[1],
    };
  });
}
