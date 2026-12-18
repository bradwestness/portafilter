import type { Contract, Example, Signature, Spec } from "./model.ts";
import { VerificationError } from "./model.ts";
import { parseCondition, parseInput, parseValue } from "./spec-syntax.ts";

const TICK = String.fromCharCode(96);
const SIGNATURE =
  /^([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*): number\) -> ([A-Za-z_$][\w$]*)$/;
const HEADING = /^# [A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

interface SourceLine {
  text: string;
  line: number;
}

function error(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

function parseSignature(line: SourceLine): Signature {
  const [prefix, signature, suffix, ...extra] = line.text.split(TICK);
  const matched = SIGNATURE.exec(signature ?? "");
  if (prefix !== "### " || suffix !== "" || extra.length || !matched) {
    return error(
      line,
      "Expected a function signature with one number parameter and an explicit return type.",
    );
  }
  const [, name = "", parameter = "", returns = ""] = matched;
  if (["result", "true", "false", "not", "and", "or"].includes(parameter)) {
    return error(line, `Parameter name ${parameter} is reserved in contracts.`);
  }
  return { name, parameter, returns };
}

function tableCells(line: SourceLine): string[] {
  if (!line.text.startsWith("|") || !line.text.endsWith("|")) {
    return error(line, "Expected a pipe table row.");
  }
  return line.text.slice(1, -1).split(/(?<!\\)\|/).map((cell) =>
    cell.replaceAll("\\|", "|").trim()
  );
}

function parseExamples(lines: SourceLine[], parameter: string): Example[] {
  const [header, separator, ...rows] = lines;
  if (!header || !separator || rows.length === 0) {
    throw new VerificationError(
      "parse",
      "Expected an example table with a header and at least one row.",
      header?.line,
    );
  }
  const cells = tableCells(header);
  if (cells.length !== 2 || cells[0] !== parameter || cells[1] !== "returns") {
    error(header, `Expected example columns ${parameter} and returns.`);
  }
  const dividers = tableCells(separator);
  if (
    dividers.length !== 2 || dividers.some((cell) => !/^:?-{3,}:?$/.test(cell))
  ) {
    error(separator, "Expected a Markdown table separator.");
  }
  return rows.map((row) => {
    const values = tableCells(row);
    const [input, expected] = values;
    if (values.length !== 2 || !input || !expected) {
      error(row, "Expected an input and a return value.");
    }
    return {
      line: row.line,
      input: parseInput(input, row.line),
      expected: parseValue(expected, row.line),
    };
  });
}

function parseClauses(
  lines: SourceLine[],
  parameter: string,
): Pick<Spec, "given" | "contracts"> {
  const given: Spec["given"] = [];
  const contracts: Contract[] = [];
  for (const line of lines) {
    const [directive, first, separator, second, suffix, ...extra] = line.text
      .split(TICK);
    if (!first || suffix || extra.length) {
      error(line, "Expected a backtick-delimited contract clause.");
    }
    if (directive === "- Given " && separator === "" && second === undefined) {
      given.push(parseCondition(first, parameter, false, line.line));
    } else if (
      directive === "- Returns " && separator === "" && second === undefined
    ) {
      contracts.push({
        line: line.line,
        ensures: parseCondition(first, parameter, true, line.line),
      });
    } else if (
      directive === "- When " && separator === ", returns " && second &&
      suffix === ""
    ) {
      contracts.push({
        line: line.line,
        when: parseCondition(first, parameter, false, line.line),
        ensures: parseCondition(second, parameter, true, line.line),
      });
    } else {
      error(line, "Expected Given, When, or Returns.");
    }
  }
  if (contracts.length === 0) {
    throw new VerificationError(
      "parse",
      "Expected at least one Returns or When clause.",
    );
  }
  return { given, contracts };
}

/** Parse the experimental single-export Portafilter subset of VerifiedMark Markdown. */
export function parseSpec(markdown: string): Spec {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/).map((
    text,
    index,
  ) => ({
    text: text.trim(),
    line: index + 1,
  })).filter(({ text }) => text.length > 0);
  const [title] = lines;
  if (!title || !HEADING.test(title.text)) {
    throw new VerificationError(
      "parse",
      "Expected one module title.",
      title?.line ?? 1,
    );
  }

  const firstSection = lines.findIndex((item, index) =>
    index > 0 && item.text.startsWith("#")
  );
  const [permissions, permission, behavior, heading, ...body] = firstSection < 0
    ? []
    : lines.slice(firstSection);
  if (
    permissions?.text !== "## Permissions" ||
    behavior?.text !== "## Behavior" || !heading || !permission
  ) {
    throw new VerificationError(
      "parse",
      "Expected Permissions followed by Behavior.",
      permissions?.line,
    );
  }
  const allowed = permission.text.split(TICK);
  const capability = allowed[1];
  if (
    allowed.length !== 3 || allowed[0] !== "- Only: " || allowed[2] !== "" ||
    (capability !== "alloc" && capability !== "pure")
  ) {
    error(permission, "Expected Only: pure or Only: alloc.");
  }

  const signature = parseSignature(heading);
  const firstDirective = body.findIndex(({ text }) =>
    /^(?:[-|#]|\x60{3})/.test(text)
  );
  const clausesAndExamples = firstDirective < 0
    ? []
    : body.slice(firstDirective);
  const table = clausesAndExamples.findIndex(({ text }) =>
    text.startsWith("|")
  );
  const clauses = table < 0
    ? clausesAndExamples
    : clausesAndExamples.slice(0, table);
  return {
    signature,
    permission: capability,
    ...parseClauses(clauses, signature.parameter),
    examples: table < 0
      ? []
      : parseExamples(clausesAndExamples.slice(table), signature.parameter),
  };
}
