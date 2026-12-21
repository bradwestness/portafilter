import { namedCase, parseCaseCell } from "../cases.ts";
import { type Signature, VerificationError } from "../model.ts";
import type { SourceLine } from "../spec-blocks.ts";
import { tableCells } from "../table.ts";
import { arrayElement, parseArrayLiteral } from "./arrays.ts";
import { parseBytes } from "./bytes.ts";
import {
  type Expression,
  type IntegerCell,
  type IntegerScalar,
  type IntegerSpec,
  optionType,
} from "./expression.ts";

function fail(line: number, message: string): never {
  throw new VerificationError("parse", message, line);
}

export function parseByteValue(text: string, line: number) {
  if (!/^b(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/.test(text)) {
    return fail(line, "Expected a byte literal.");
  }
  try {
    return parseBytes(text);
  } catch (error) {
    return fail(line, error instanceof Error ? error.message : String(error));
  }
}

export function exactLiteral(text: string, line: number): IntegerScalar {
  if (text === "true" || text === "false") return text === "true";
  if (!/^-?(?:0x[\da-f]+(?:_[\da-f]+)*|\d+(?:_\d+|,\d{3})*)$/i.test(text)) {
    return fail(line, "Expected an exact integer or boolean literal.");
  }
  const digits = text.replaceAll(/[_,]/g, "");
  return (digits.startsWith("-") ? -BigInt(digits.slice(1)) : BigInt(digits))
    .toString();
}

export function integerExamples(
  lines: SourceLine[],
  signature: Signature,
  constants: Map<string, Expression>,
): IntegerSpec["examples"] {
  const [header, separator, ...rows] = lines;
  if (!header) return [];
  const columns = tableCells(header);
  const parameters = signature.parameters.map(({ name }) => name);
  const required = signature.returns === "void"
    ? parameters
    : [...parameters, "returns"];
  const allowed = new Set([
    ...parameters,
    "returns",
    "seed",
    "stdin",
    "stdout",
    "stderr",
  ]);
  if (
    !separator || !rows.length || new Set(columns).size !== columns.length ||
    required.some((name) => !columns.includes(name)) ||
    columns.some((name) => !allowed.has(name))
  ) {
    fail(
      header.line,
      "Expected a table with every parameter and a returns column.",
    );
  }
  if (
    tableCells(separator).length !== columns.length ||
    tableCells(separator).some((cell) => !/^:?-{3,}:?$/.test(cell))
  ) {
    fail(separator.line, "Expected a Markdown table separator.");
  }
  const argumentsByName = new Map(
    signature.parameters.map(({ name, type }) => [name, type]),
  );
  const types = new Map([...argumentsByName, ["returns", signature.returns]]);
  return rows.map((row) => example(row, columns, parameters, constants, types));
}

function parseRecordLiteral(
  name: string | undefined,
  body: string | undefined,
  line: number,
  type: string,
  scalar: (text: string) => IntegerScalar,
): Record<string, IntegerScalar> {
  if (name && name !== type) fail(line, `Expected an example of ${type}.`);
  const fields = new Map<string, IntegerScalar>();
  const pairs = body?.trim() ? body.split(/,\s*(?=[A-Za-z_][\w]*\s*:)/) : [];
  for (const pair of pairs) {
    const [, field, value] =
      /^\s*([A-Za-z_][\w]*)\s*:\s*(.+?)\s*$/.exec(pair) ?? [];
    if (!field || !value || field === "__proto__" || fields.has(field)) {
      fail(line, "Expected unique named record example fields.");
    }
    fields.set(field, scalar(value));
  }
  return Object.fromEntries(fields);
}

export function recordValue(
  text: string,
  line: number,
  type: string,
  scalar: (text: string) => IntegerScalar,
): IntegerCell {
  if (type === "void") {
    if (text === "unit" || text === "undefined" || text === "") return null;
    return fail(line, "Expected unit for a void return.");
  }
  const optional = optionType(type);
  if (optional) {
    if (text === "None" || text === "null") return null;
    const payload = /^Some\((.+)\)$/.exec(text)?.[1];
    if (!payload) return fail(line, "Expected Some(record) or None.");
    return recordValue(payload, line, optional, scalar);
  }
  if (arrayElement(type)) {
    return parseArrayLiteral(text, line, scalar);
  }
  if (type === "bytes") {
    if (/^`?@file\(/.test(text)) {
      const cell = parseCaseCell(text, { text, line }, new Map());
      if (cell.kind === "file") return { fixturePath: [cell.path] };
    }
    return parseByteValue(text, line);
  }
  const match = /^(?:([A-Za-z_][\w]*)\s*)?\{(.*)\}$/.exec(text);
  return match
    ? parseRecordLiteral(match[1], match[2], line, type, scalar)
    : scalar(text);
}

function example(
  row: SourceLine,
  columns: string[],
  parameters: string[],
  constants: Map<string, Expression>,
  types: ReadonlyMap<string, string>,
): IntegerSpec["examples"][number] {
  const cells = tableCells(row);
  if (cells.length !== columns.length) {
    fail(row.line, "Expected one value per example column.");
  }
  const at = (name: string) => cells[columns.indexOf(name)] ?? "";
  const scalar = (text: string) => exampleScalar(text, row.line, constants);
  const value = (name: string) =>
    recordValue(at(name), row.line, types.get(name) ?? "", scalar);
  const seed = columns.includes("seed")
    ? Number(scalar(at("seed")))
    : undefined;
  if (
    seed !== undefined &&
    (!/^\d+$/.test(at("seed")) || !Number.isSafeInteger(seed))
  ) {
    fail(row.line, "Expected a non-negative safe integer example seed.");
  }
  if (columns.includes("stdout") && !['""', "''"].includes(at("stdout"))) {
    fail(row.line, "Pure integer examples support empty stdout.");
  }
  if (columns.includes("stderr") && !['""', "''"].includes(at("stderr"))) {
    fail(row.line, "Pure integer examples support empty stderr.");
  }
  return {
    line: row.line,
    args: parameters.map(value),
    expected: columns.includes("returns") ? value("returns") : null,
    seed,
  };
}

export function exampleScalar(
  text: string,
  line: number,
  constants: ReadonlyMap<string, Expression>,
): IntegerScalar {
  const constant = constants.get(text);
  return constant?.kind === "boolean" || constant?.kind === "integer"
    ? constant.value
    : exactLiteral(text, line);
}

export function integerCase(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
  source: readonly string[],
): IntegerSpec["examples"][number] {
  const types = new Map(
    signature.parameters.map(({ name, type }) => [name, type]),
  );
  types.set("returns", signature.returns);
  return namedCase<IntegerCell>(
    lines,
    heading,
    signature,
    source,
    (name, value, line) =>
      recordValue(
        value.startsWith("`") && value.endsWith("`")
          ? value.slice(1, -1)
          : value,
        line.line,
        types.get(name) ?? "",
        (text) => exampleScalar(text, line.line, constants),
      ),
    (name, value, line) => {
      if (types.get(name) !== "bytes") {
        return fail(line.line, "Fenced portable case values require bytes.");
      }
      return { bytes: [...new TextEncoder().encode(value)] };
    },
  );
}
