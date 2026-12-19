import { decodeLiteral } from "./string-literal.ts";
import { type StaticFunction, Unsupported } from "./compiler-syntax.ts";
import type { Signature } from "./model.ts";

type Comment = Deno.lint.Program["comments"][number];

export interface Typedef {
  name: string;
  body: string;
  comment: Comment;
}

const forbiddenType = /\bany\b|\bimport\s*\(/;
const ident = /^[A-Za-z_$][\w$]*$/;

function readBraced(text: string, start: number): [string, number] | undefined {
  if (text[start] !== "{") return;
  let depth = 0;
  let quote: string | undefined;
  for (let index = start; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return [text.slice(start + 1, index), index + 1];
    }
  }
}

function cleanBody(raw: string): string {
  return raw.replace(/^\s*\*\s?/gm, " ").replace(/\s+/g, " ").trim();
}

function checkAllowedType(
  body: string,
  node: { range: Deno.lint.Range },
): void {
  if (forbiddenType.test(body)) {
    throw new Unsupported(
      node,
      "Explicit any and import types are unsupported in JSDoc annotations.",
    );
  }
}

export function extractTypedefs(program: Deno.lint.Program): Typedef[] {
  const results: Typedef[] = [];
  for (const comment of program.comments) {
    if (comment.type !== "Block" || !comment.value.startsWith("*")) continue;
    const text = comment.value;
    let offset = 0;
    while (true) {
      const match = text.indexOf("@typedef", offset);
      if (match < 0) break;
      const brace = text.indexOf("{", match + 8);
      const between = brace < 0 ? "" : text.slice(match + 8, brace);
      const braced = brace >= 0 && /^\s*$/.test(between)
        ? readBraced(text, brace)
        : undefined;
      if (!braced) {
        throw new Unsupported(
          comment,
          "Expected a braced @typedef {type} Name annotation.",
        );
      }
      const [rawBody, after] = braced;
      const nameMatch = /^\s*([A-Za-z_$][\w$]*)/.exec(text.slice(after));
      if (!nameMatch?.[1]) {
        throw new Unsupported(comment, "Expected a @typedef name.");
      }
      const body = cleanBody(rawBody);
      checkAllowedType(body, comment);
      results.push({ name: nameMatch[1], body, comment });
      offset = after + nameMatch[0].length;
    }
  }
  return results;
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "(" || ch === "<") depth++;
    else if (ch === "}" || ch === ")" || ch === ">") depth--;
    else if (depth === 0 && delimiter.includes(ch)) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

export function stringUnionTypedef(body: string): string[] | undefined {
  const parts = splitTopLevel(body, "|");
  if (!parts.length) return;
  const values: string[] = [];
  for (const part of parts) {
    if (!/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/.test(part)) return;
    values.push(decodeLiteral(part, true));
  }
  return [...new Set(values)];
}

export function recordTypedef(
  typedef: Typedef,
  primitives: ReadonlyMap<string, string>,
): { fields: Record<string, string>; mutable: string[] } | undefined {
  const { body, comment } = typedef;
  if (!body.startsWith("{") || !body.endsWith("}")) return;
  const inner = body.slice(1, -1).trim();
  const entries = splitTopLevel(inner, ",;").filter(Boolean);
  const fields = new Map<string, string>();
  const mutable: string[] = [];
  for (const entry of entries) {
    const match = /^(readonly\s+)?([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/
      .exec(entry);
    const readonlyFlag = match?.[1];
    const fieldName = match?.[2];
    const fieldRaw = match?.[3];
    const fieldType = fieldRaw ? primitives.get(fieldRaw) : undefined;
    if (
      !fieldName || !fieldType || fieldName === "__proto__" ||
      fields.has(fieldName)
    ) {
      throw new Unsupported(
        comment,
        "Record types require unique named scalar fields.",
      );
    }
    fields.set(fieldName, fieldType);
    if (!readonlyFlag) mutable.push(fieldName);
  }
  if (!fields.size) {
    throw new Unsupported(
      comment,
      "A named record must declare at least one field.",
    );
  }
  return { fields: Object.fromEntries(fields), mutable };
}

function attachedDoc(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
): { text: string; node: { range: Deno.lint.Range } } | undefined {
  const comment = program.comments.filter((item) =>
    item.range[1] <= statement.range[0]
  ).at(-1);
  const previous = program.body.filter((item) =>
    item.range[1] <= statement.range[0]
  ).at(-1);
  if (
    comment?.type === "Block" &&
    comment.range[0] >= (previous?.range[1] ?? 0) &&
    comment.value.startsWith("*")
  ) return { text: comment.value, node: comment };
}

function parseDocTags(
  text: string,
  node: { range: Deno.lint.Range },
): { params: { name: string; rawType: string }[]; returns: string[] } {
  const params: { name: string; rawType: string }[] = [];
  const returns: string[] = [];
  const tag = /@(param|returns?)\b/g;
  for (const match of text.matchAll(tag)) {
    const kind = match[1];
    const rest = text.slice((match.index ?? 0) + match[0].length);
    if (kind === "param") {
      const parsed = parseParamTag(rest, node);
      if (parsed) params.push(parsed);
    } else {
      const ws = /^\s*/.exec(rest)?.[0].length ?? 0;
      const braced = readBraced(rest, ws);
      if (braced) {
        const body = cleanBody(braced[0]);
        checkAllowedType(body, node);
        returns.push(body);
      }
    }
  }
  return { params, returns };
}

function parseParamTag(
  rest: string,
  node: { range: Deno.lint.Range },
): { name: string; rawType: string } | undefined {
  const ws = /^\s*/.exec(rest)?.[0].length ?? 0;
  if (rest[ws] === "{") {
    const braced = readBraced(rest, ws);
    if (!braced) return;
    const nameMatch = /^\s*([A-Za-z_$][\w$]*)(?=\s|$|\*)/.exec(
      rest.slice(braced[1]),
    );
    if (!nameMatch?.[1]) return;
    const rawType = cleanBody(braced[0]);
    checkAllowedType(rawType, node);
    return { name: nameMatch[1], rawType };
  }
  const nameMatch = /^([A-Za-z_$][\w$]*)\s*/.exec(rest.slice(ws));
  if (!nameMatch?.[1]) return;
  const braced = readBraced(rest, ws + nameMatch[0].length);
  if (!braced) return;
  const rawType = cleanBody(braced[0]);
  checkAllowedType(rawType, node);
  return { name: nameMatch[1], rawType };
}

export function resolveJsSignature(
  program: Deno.lint.Program,
  statement: Deno.lint.Statement,
  name: string,
  fn: StaticFunction,
  resolveParam: (rawType: string) => string | undefined,
  resolveReturn: (rawType: string) => string | undefined,
): Signature {
  const doc = attachedDoc(program, statement);
  const tags = doc
    ? parseDocTags(doc.text, doc.node)
    : { params: [], returns: [] };
  const parameters = tags.params.map((item) => ({
    name: item.name,
    type: resolveParam(item.rawType) ?? "",
  }));
  const returns = tags.returns.length === 1 && tags.returns[0] !== undefined
    ? resolveReturn(tags.returns[0])
    : undefined;
  if (
    !returns ||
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

export function resolvePortableDocType(
  rawType: string,
  types: ReadonlyMap<string, string>,
): string | undefined {
  const direct = types.get(rawType);
  if (direct) return direct;
  const arrayMatch =
    /^(?:readonly\s+([A-Za-z_$][\w$]*)\s*\[\]|ReadonlyArray<\s*([A-Za-z_$][\w$]*)\s*>)$/
      .exec(rawType);
  const elemRaw = arrayMatch?.[1] ?? arrayMatch?.[2];
  if (elemRaw) {
    const elem = types.get(elemRaw);
    if (elem === "i32" || elem === "i64") return `Array<${elem}>`;
  }
}

export function resolveOptionDocType(
  rawType: string,
  types: ReadonlyMap<string, string>,
  records: ReadonlySet<string>,
): string | undefined {
  const direct = resolvePortableDocType(rawType, types);
  if (direct) return direct;
  const parts = splitTopLevel(rawType, "|");
  if (parts.length !== 2) return;
  const [first, second] = parts;
  if (first === "null" && second && records.has(second)) {
    return `Option<${second}>`;
  }
  if (second === "null" && first && records.has(first)) {
    return `Option<${first}>`;
  }
}

export function resolvePromiseDocType(
  rawType: string,
  types: ReadonlyMap<string, string>,
): string | undefined {
  const match = /^Promise<\s*([A-Za-z_$][\w$]*)\s*>$/.exec(rawType);
  const inner = match?.[1];
  if (!inner || !ident.test(inner)) return;
  const resolved = types.get(inner);
  return resolved ? `Promise<${resolved}>` : undefined;
}
