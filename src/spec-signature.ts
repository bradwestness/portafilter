import { type Parameter, type Signature, VerificationError } from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";

const TICK = String.fromCharCode(96);
const NAME = /^[A-Za-z_$][\w$]*$/;
const TYPE_ATOM = "[A-Za-z_$][\\w$]*(?:<[A-Za-z_$][\\w$]*>)?";
const SIGNATURE = new RegExp(
  `^([A-Za-z_$][\\w$]*)\\((.*)\\) -> (${TYPE_ATOM})$`,
);
const RESERVED_PARAM = new Set([
  "result",
  "true",
  "false",
  "not",
  "and",
  "or",
]);

function fail(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

export function hostType(type: string): string {
  if (type === "int") return "i64";
  if (type === "bool") return "boolean";
  if (type === "unit") return "void";
  if (type === "f64") return "number";
  const generic = /^(Array|List)<([A-Za-z_$][\w$]*)>$/.exec(type);
  if (generic?.[2]) {
    const inner = hostType(generic[2]);
    if (inner === "i32" || inner === "i64") return `Array<${inner}>`;
  }
  return type;
}

function parseParameterType(
  raw: string,
  line: SourceLine,
): { type: string; mutable?: boolean } {
  const mut = /^mut\s+([A-Za-z_$][\w$]*)$/.exec(raw);
  if (mut?.[1]) {
    return { type: hostType(mut[1]), mutable: true };
  }
  if (!new RegExp(`^${TYPE_ATOM}$`).test(raw)) {
    fail(line, "Expected a named, explicitly typed parameter.");
  }
  return { type: hostType(raw) };
}

export function parseSignature(line: SourceLine): Signature {
  const [prefix, signature, suffix, ...extra] = line.text.split(TICK);
  const matched = SIGNATURE.exec(signature ?? "");
  if (prefix !== "### " || suffix !== "" || extra.length || !matched) {
    return fail(
      line,
      "Expected a function signature with an explicit return type.",
    );
  }
  const [, name = "", raw = "", returns = ""] = matched;
  const parameters: Parameter[] = raw.trim()
    ? raw.split(",").map((part) => {
      const [paramName, paramType, ...extraParts] = part.split(":").map(
        (value) => value.trim(),
      );
      if (
        !paramName || !paramType || extraParts.length ||
        !NAME.test(paramName) || RESERVED_PARAM.has(paramName)
      ) {
        return fail(line, "Expected a named, explicitly typed parameter.");
      }
      const parsed = parseParameterType(paramType, line);
      return parsed.mutable
        ? { name: paramName, type: parsed.type, mutable: true }
        : { name: paramName, type: parsed.type };
    })
    : [];
  if (
    parameters.length > 6 ||
    new Set(parameters.map((parameter) => parameter.name)).size !==
      parameters.length
  ) {
    return fail(line, "Expected at most six uniquely named parameters.");
  }
  return { name, parameters, returns: hostType(returns) };
}
