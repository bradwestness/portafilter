import { type StaticFunction, Unsupported } from "./compiler-syntax.ts";
import { resolveJsSignature, resolvePromiseDocType } from "./jsdoc.ts";
import type { Signature } from "./model.ts";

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

function tsEffectSignature(name: string, fn: StaticFunction): Signature {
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

export function effectSignature(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: StaticFunction,
  js: boolean,
  docTypes: ReadonlyMap<string, string>,
): Signature {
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
  const declared = js
    ? resolveJsSignature(
      program,
      statement,
      name,
      fn,
      (raw) => docTypes.get(raw),
      (raw) =>
        fn.async ? resolvePromiseDocType(raw, docTypes) : docTypes.get(raw),
    )
    : tsEffectSignature(name, fn);
  const host = declared.parameters.at(-1)?.type === "Host";
  const valid = host
    ? declared.parameters.slice(0, -1).every(({ type }) =>
      ["string", "number", "boolean"].includes(type)
    )
    : fn.async &&
      declared.parameters.map(({ type }) => type).join(",") ===
        "string,Fetch,Clock";
  if (!valid) {
    throw new Unsupported(
      fn,
      "Expected scalar inputs followed by Host, or URL, Fetch, and Clock.",
    );
  }
  return declared;
}
