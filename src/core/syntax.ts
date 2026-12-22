import {
  canonicalStages,
  type Capability,
  type SpecImport,
  VerificationError,
} from "../model.ts";
import { validateContractPrimitives } from "./v05-checks.ts";

const tick = String.fromCharCode(96);
const name = /^[A-Za-z_][\w]*$/;
const path = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const kinds = new Set<string>([
  "pure",
  "alloc",
  "io",
  "clock",
  "rng",
  "async",
  "fs",
  "http",
  "db",
  "net",
  "proc",
]);
const stages = new Set<string>(canonicalStages);

export interface Line {
  text: string;
  line: number;
}

export function bad(line: Line, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

export function inline(line: Line): string[] {
  return line.text.split(tick);
}

function balancedParts(content: string, line: Line): string[] {
  const open = new Map([["<", ">"], ["(", ")"], ["[", "]"], ["{", "}"]]);
  const closing = new Set(open.values());
  const stack: string[] = [];
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < content.length; index++) {
    const char = content.charAt(index);
    const closes = open.get(char);
    if (closes) stack.push(closes);
    else if (closing.has(char) && stack.pop() !== char) {
      bad(line, "Unbalanced signature type.");
    } else if (char === "," && !stack.length) {
      parts.push(content.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (stack.length) bad(line, "Unbalanced signature type.");
  if (content.trim()) parts.push(content.slice(start).trim());
  return parts;
}

export function signature(
  line: Line,
  test: boolean,
): {
  name: string;
  parameters: string[];
  parameterTypes: string[];
  returns: string;
} {
  const [before, code, after, ...rest] = inline(line);
  const [, method, parameters, returns] =
    /^([A-Za-z_][\w]*)\((.*)\)\s*->\s*(.+)$/.exec(code ?? "") ?? [];
  if (
    !method || parameters === undefined || !returns || before !== "### " ||
    after !== "" || rest.length
  ) {
    return bad(line, "Malformed function signature.");
  }
  balancedParts(returns, line);
  const entries = balancedParts(parameters, line).map((parameter) => {
    const [, id, type] = /^([A-Za-z_][\w]*)\s*:\s*(.+)$/.exec(parameter) ?? [];
    if (!id || !type || id === "result") {
      return bad(line, "Invalid or reserved parameter name.");
    }
    return { id, type };
  });
  const params = entries.map(({ id }) => id);
  if (new Set(params).size !== params.length) {
    return bad(line, "Duplicate parameter name.");
  }
  if (test && (params.length || (returns !== "bool" && returns !== "unit"))) {
    return bad(line, "Tests need a zero-argument bool or unit signature.");
  }
  return {
    name: method,
    parameters: params,
    parameterTypes: entries.map(({ type }) => type),
    returns,
  };
}

function resultIn(expression: string): boolean {
  const unquoted = expression.replace(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,
    '""',
  );
  return /(?:^|[^.\w])result\b/.test(unquoted);
}

export function contract(line: Line): string {
  const [prefix, first, middle, second, end, ...extra] = inline(line);
  if (!first || extra.length) return bad(line, "Malformed contract.");
  if (prefix === "- Returns " && middle === "" && second === undefined) {
    validateContractPrimitives(first, line);
    return "Returns";
  }
  if (
    prefix === "- Given " && middle === "" && second === undefined &&
    !resultIn(first)
  ) {
    validateContractPrimitives(first, line);
    return "Given";
  }
  if (
    prefix === "- When " && middle === ", returns " && second && end === "" &&
    !resultIn(first)
  ) {
    validateContractPrimitives(first, line);
    validateContractPrimitives(second, line);
    return "When";
  }
  return bad(
    line,
    "Unsupported contract clause or result reference in a precondition.",
  );
}

export function unique(values: Set<string>, key: string, line: Line): void {
  if (values.has(key)) bad(line, `Duplicate ${key}.`);
  values.add(key);
}

export function permissions(line: Line, used: Set<string>): void {
  const [, directive, list] = /^- (Only|Allow|Deny):\s*(.+)$/.exec(line.text) ??
    [];
  if (!directive || !list) return bad(line, "Unknown permissions directive.");
  if (
    (directive === "Only" && (used.has("Only") || used.has("Allow"))) ||
    (directive === "Allow" && used.has("Only"))
  ) return bad(line, "Conflicting permissions directives.");
  used.add(directive);
  capabilities(list, line);
}

export function capabilities(list: string, line: Line): Capability[] {
  const capabilities = list.replaceAll(tick, "").split(",").map((part) =>
    part.trim()
  );
  if (capabilities.some((capability) => !kinds.has(capability))) {
    bad(line, "Unknown or empty capability.");
  }
  if (capabilities.length === 1 && capabilities[0] === "pure") return [];
  if (capabilities.includes("pure")) {
    bad(line, "Pure represents an empty capability set.");
  }
  return capabilities as Capability[];
}

export function constant(line: Line, constants: Set<string>): void {
  const [prefix, expr, suffix] = inline(line);
  const [, id] = /^([A-Za-z_][\w]*)\s*=\s*.+$/.exec(expr ?? "") ?? [];
  if (!id || id === "result" || prefix !== "- " || suffix !== "") {
    return bad(line, "Invalid constant declaration.");
  }
  unique(constants, id, line);
}

export function limits(line: Line, used: Set<string>): void {
  const [, mode] = /^- Overflow: (checked|unbounded|bv)$/.exec(line.text) ?? [];
  if (mode) {
    unique(used, "Overflow", line);
    return;
  }
  const [, kind, raw] =
    /^- (Steps|Operations):\s*<=\s*([1-9]\d*(?:_\d+)*)$/.exec(line.text) ?? [];
  if (kind && raw) {
    const value = Number(raw.replaceAll("_", ""));
    if (!Number.isSafeInteger(value) || value < 1) {
      return bad(line, "Budget limit must be a positive safe integer.");
    }
    unique(used, "Budget", line);
    return;
  }
  return bad(line, "Unknown Core limit or overflow mode.");
}

export function invariant(line: Line): void {
  const [, type, separator, expr, suffix] = inline(line);
  if (
    !type || !name.test(type) || separator !== ": " || !expr || suffix !== ""
  ) {
    bad(line, "Malformed invariant declaration.");
  }
}

export function binding(line: Line, bound: Set<string>): [string, string] {
  const [prefix, target, separator, source, suffix] = inline(line);
  if (
    prefix !== "- " || !target || !source || !path.test(target) ||
    !path.test(source) || separator !== " = " || suffix !== ""
  ) {
    return bad(line, "Malformed binding.");
  }
  unique(bound, target, line);
  return [target, source];
}

export function implementsRule(line: Line): void {
  const [prefix, impl, separator, target, suffix] = inline(line);
  if (prefix === "- " && impl && path.test(impl) && separator === "") return;
  if (
    prefix !== "- " || !impl || !target || !name.test(impl) ||
    !path.test(target) ||
    separator?.trim() !== ":" || suffix !== ""
  ) bad(line, "Malformed implementation declaration.");
}

function safePath(value: string, parent: boolean): boolean {
  return !!value && value === value.trim() && !value.startsWith("/") &&
    !value.startsWith("\\") &&
    !value.includes(":") &&
    ![...value].some((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    ) &&
    (parent || !value.split(/[\\/]/).includes(".."));
}

export function importRule(line: Line): SpecImport {
  const [prefix, first, separator, second, ...tail] = inline(line);
  const named = separator === " from ";
  const alias = named ? first : undefined;
  const source = named ? second : first;
  const [suffix, allowed, close, ...extra] = named
    ? tail
    : [separator, second, ...tail];
  if (
    prefix !== "- " || alias !== undefined && !name.test(alias) ||
    !source || !safePath(source, true) ||
    !(suffix === "" && allowed === undefined ||
      suffix === " (allow: " && allowed && close === ")" && extra.length === 0)
  ) {
    return bad(line, "Unsafe or malformed import path or attenuation.");
  }
  return {
    path: source,
    alias,
    allow: allowed ? capabilities(allowed, line) : undefined,
    line: line.line,
  };
}

export function files(line: Line): void {
  for (const match of line.text.matchAll(/@file\(\s*"([^"]*)"\s*\)/g)) {
    if (!safePath(match[1] ?? "", false)) bad(line, "Unsafe fixture path.");
  }
}

export function expectedFailure(line: Line, used: Set<string>): void {
  const [prefix, value, suffix] = inline(line);
  if (
    !value || suffix !== "" ||
    (prefix !== "- Stage: " && prefix !== "- Contains: ")
  ) {
    return bad(line, "Invalid expected failure directive.");
  }
  if (prefix === "- Stage: " && !stages.has(value)) {
    return bad(line, "Unknown expected failure stage.");
  }
  unique(used, prefix, line);
}
