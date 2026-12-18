import { parseFuzz } from "./fuzz.ts";
import { effectivePermissions } from "./permissions.ts";
import { parseTopology } from "./topology.ts";
import { parseCase } from "./cases.ts";
import type {
  Capability,
  Contract,
  Example,
  Parameter,
  Signature,
  Spec,
} from "./model.ts";
import {
  parseMachine,
  parseScenario,
  parseSimulation,
  type SourceLine,
} from "./spec-blocks.ts";
import { VerificationError } from "./model.ts";
import { parseCore } from "./core/document.ts";
import {
  type Constants,
  parseCondition,
  parseInput,
  parseValue,
} from "./spec-syntax.ts";

const TICK = String.fromCharCode(96);
const NAME = /^[A-Za-z_$][\w$]*$/;
const SIGNATURE =
  /^([A-Za-z_$][\w$]*)\((.*)\) -> ([A-Za-z_$][\w$]*(?:<[A-Za-z_$][\w$]*>)?)$/;
const HEADING = /^# [A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

function error(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

function parseSignature(line: SourceLine): Signature {
  const [prefix, signature, suffix, ...extra] = line.text.split(TICK);
  const matched = SIGNATURE.exec(signature ?? "");
  if (prefix !== "### " || suffix !== "" || extra.length || !matched) {
    return error(
      line,
      "Expected a function signature with an explicit return type.",
    );
  }
  const [, name = "", raw = "", returns = ""] = matched;
  const parameters = raw.trim()
    ? raw.split(",").map((part) => {
      const [name, type, ...extra] = part.split(":").map((value) =>
        value.trim()
      );
      if (
        !name || !type || extra.length || !NAME.test(name) ||
        !NAME.test(type) ||
        ["result", "true", "false", "not", "and", "or"].includes(name)
      ) {
        return error(line, "Expected a named, explicitly typed parameter.");
      }
      return { name, type };
    })
    : [];
  if (
    parameters.length > 6 ||
    new Set(parameters.map((parameter) => parameter.name)).size !==
      parameters.length
  ) {
    return error(line, "Expected at most six uniquely named parameters.");
  }
  return { name, parameters, returns };
}

function tableCells(line: SourceLine): string[] {
  if (!line.text.startsWith("|") || !line.text.endsWith("|")) {
    return error(line, "Expected a pipe table row.");
  }
  return line.text.slice(1, -1).split(/(?<!\\)\|/).map((cell) =>
    cell.replaceAll("\\|", "|").trim()
  );
}

function parseExamples(
  lines: SourceLine[],
  parameters: readonly Parameter[],
  constants: Constants,
): Example[] {
  const [header, separator, ...rows] = lines;
  if (!header || !separator || rows.length === 0) {
    throw new VerificationError(
      "parse",
      "Expected an example table with a header and at least one row.",
      header?.line,
    );
  }
  const columns = [...parameters.map(({ name }) => name), "returns"];
  const cells = tableCells(header);
  if (
    cells.length !== columns.length ||
    columns.some((name, index) => cells[index] !== name)
  ) {
    error(header, `Expected example columns ${columns.join(", ")}.`);
  }
  const dividers = tableCells(separator);
  if (
    dividers.length !== columns.length ||
    dividers.some((cell) => !/^:?-{3,}:?$/.test(cell))
  ) {
    error(separator, "Expected a Markdown table separator.");
  }
  return rows.map((row) => {
    const values = tableCells(row);
    const expected = values.pop();
    if (
      values.length !== parameters.length || !expected ||
      values.some((value) => !value)
    ) {
      error(row, "Expected one cell per parameter and one return value.");
    }
    return {
      line: row.line,
      args: values.map((value) => parseInput(value, row.line, constants)),
      expected: parseValue(expected, row.line, constants),
    };
  });
}

function parseClauses(
  lines: SourceLine[],
  parameters: readonly Parameter[],
  constants: Constants,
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
      given.push(
        parseCondition(first, parameters, false, line.line, constants),
      );
    } else if (
      directive === "- Returns " && separator === "" && second === undefined
    ) {
      contracts.push({
        line: line.line,
        ensures: parseCondition(first, parameters, true, line.line, constants),
      });
    } else if (
      directive === "- When " && separator === ", returns " && second &&
      suffix === ""
    ) {
      contracts.push({
        line: line.line,
        when: parseCondition(first, parameters, false, line.line, constants),
        ensures: parseCondition(second, parameters, true, line.line, constants),
      });
    } else {
      error(line, "Expected Given, When, or Returns.");
    }
  }
  return { given, contracts };
}

/** Parse the experimental single-export Portafilter subset of VerifiedMark Markdown. */
export function parseSpec(
  markdown: string,
  ceiling?: readonly Capability[],
): Spec {
  parseCore(markdown);
  const source = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  const lines = source.map((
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
  const sections = firstSection < 0 ? [] : lines.slice(firstSection);
  const permissions = sections[0]?.text === "## Permissions";
  const end = permissions
    ? sections.findIndex(({ text }, index) =>
      index > 0 && text.startsWith("## ")
    )
    : 0;
  const permissionLines = permissions
    ? sections.slice(1, end < 0 ? sections.length : end)
    : [];
  const rest = sections.slice(end < 0 ? sections.length : end);
  if (permissions && !permissionLines.length) {
    error(
      sections[0] ?? { text: "", line: 1 },
      "Expected at least one permission directive.",
    );
  }
  const { constants, remaining } = extractConstants(rest);
  const behaviorIndex = remaining.findIndex(({ text }) =>
    text === "## Behavior"
  );
  const gates = specGates(
    remaining.slice(0, behaviorIndex < 0 ? remaining.length : behaviorIndex),
  );
  const [behavior, heading, ...body] = behaviorIndex < 0
    ? []
    : remaining.slice(behaviorIndex);
  if (behavior?.text !== "## Behavior" || !heading) {
    throw new VerificationError(
      "parse",
      "Expected a supported Behavior section.",
      behavior?.line,
    );
  }
  const capabilities = effectivePermissions(permissionLines, ceiling);
  const signature = parseSignature(heading);
  return {
    signature,
    permissions: capabilities,
    ...gates,
    ...parseBody(body, signature, constants, source),
  };
}

function specGates(
  lines: SourceLine[],
): Pick<Spec, "topology" | "expectFailure"> {
  const result: Pick<Spec, "topology" | "expectFailure"> = {};
  while (lines.length) {
    const [heading] = lines;
    if (!heading) break;
    const end = lines.findIndex(({ text }, index) =>
      index > 0 && text.startsWith("## ")
    );
    const used = end < 0 ? lines.length : end;
    const body = lines.slice(1, used);
    if (heading.text === "## Topology") {
      result.topology = parseTopology(body, heading);
    } else if (heading.text === "## Expect Failure") {
      result.expectFailure = parseFailureExpectation(body, heading);
    } else error(heading, "Unsupported profile section.");
    lines = lines.slice(used);
  }
  return result;
}

export function parseFailureExpectation(
  lines: SourceLine[],
  heading: SourceLine,
): NonNullable<Spec["expectFailure"]> {
  const stage = lines.find(({ text }) => text.startsWith("- Stage: "))?.text
    .split(TICK)[1];
  const contains = lines.find(({ text }) => text.startsWith("- Contains: "))
    ?.text.split(TICK)[1];
  if (
    stage !== "dependencies" && stage !== "check" && stage !== "capabilities" &&
    stage !== "proof" && stage !== "scenario" && stage !== "simulate"
  ) {
    return error(
      heading,
      "Expected a supported verification failure stage after parsing.",
    );
  }
  return { stage, contains };
}

function extractConstants(
  lines: SourceLine[],
): { constants: Constants; remaining: SourceLine[] } {
  const constants = new Map<string, import("./model.ts").Scalar>();
  if (lines[0]?.text !== "## Constants") return { constants, remaining: lines };
  const end = lines.findIndex(({ text }, index) =>
    index > 0 && text.startsWith("## ")
  );
  for (const line of lines.slice(1, end < 0 ? lines.length : end)) {
    const [, expression] = line.text.split(TICK);
    const [, name, value] =
      /^([A-Za-z_][\w]*)\s*=\s*(.+)$/.exec(expression ?? "") ?? [];
    if (!name || value === undefined) {
      error(line, "Expected a scalar constant.");
    }
    constants.set(name, parseInput(value, line.line));
  }
  return { constants, remaining: end < 0 ? [] : lines.slice(end) };
}

function parseBody(
  body: SourceLine[],
  signature: Signature,
  constants: Constants,
  source: readonly string[],
): Omit<Spec, "signature" | "permissions"> {
  const first = body.findIndex(({ text }) => /^(?:[-|#]|\x60{3})/.test(text));
  const content = first < 0 ? [] : body.slice(first);
  const block = content.findIndex(({ text }) => text.startsWith("#### "));
  const regular = block < 0 ? content : content.slice(0, block);
  const table = regular.findIndex(({ text }) => text.startsWith("|"));
  const clauses = table < 0 ? regular : regular.slice(0, table);
  const visible = new Map(constants);
  for (const { name } of signature.parameters) visible.delete(name);
  const result: Omit<Spec, "signature" | "permissions"> = {
    ...parseClauses(clauses, signature.parameters, visible),
    examples: table < 0
      ? []
      : parseExamples(regular.slice(table), signature.parameters, constants),
    scenarios: [],
    simulations: [],
    fuzz: [],
    cases: [],
  };
  if (block >= 0) {
    parseBlocks(content.slice(block), signature, result, constants, source);
  }
  if (
    result.contracts.length + result.scenarios.length +
          result.simulations.length + result.fuzz.length ===
      0 && !result.machine
  ) {
    throw new VerificationError(
      "parse",
      "Expected a contract, scenario, or state machine.",
    );
  }
  return result;
}

function parseBlocks(
  lines: SourceLine[],
  signature: Signature,
  spec: Omit<Spec, "signature" | "permissions">,
  constants: Constants,
  source: readonly string[],
): void {
  const blocks: SourceLine[][] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const delimiter = new RegExp("^(" + TICK + "{3,}|~{3,})").exec(line.text)
      ?.[0];
    if (!fence && line.text.startsWith("#### ")) blocks.push([]);
    blocks.at(-1)?.push(line);
    if (
      fence && delimiter && delimiter[0] === fence[0] &&
      delimiter.length >= fence.length && line.text === delimiter
    ) {
      fence = undefined;
    } else if (!fence && delimiter) fence = delimiter;
  }
  for (const [heading, ...body] of blocks) {
    if (!heading) continue;
    if (heading.text === "#### State Machine" && !spec.machine) {
      spec.machine = parseMachine(body, heading);
    } else if (heading.text.startsWith("#### Fuzz ")) {
      spec.fuzz.push(parseFuzz(heading, body, signature, constants));
    } else if (heading.text.startsWith("#### Case: ")) {
      spec.cases.push(parseCase(body, heading, signature, constants, source));
    } else if (heading.text.startsWith("#### Simulate ")) {
      spec.simulations.push(parseSimulation(body, heading, signature));
    } else if (heading.text.startsWith("#### Scenario: ")) {
      spec.scenarios.push(parseScenario(body, heading, signature));
    } else error(heading, "Unsupported or duplicate executable section.");
  }
}
