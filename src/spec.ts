import { tableCells } from "./table.ts";
import { integerBody, invariantDeclarations } from "./integer/parse.ts";
import { parseIntegerSequence } from "./integer/sequence.ts";
import { integerWidth, optionType } from "./integer/expression.ts";
import { overflowMode } from "./limits.ts";
import { parseFuzz } from "./fuzz.ts";
import { effectivePermissions } from "./permissions.ts";
import { parseTopology } from "./topology.ts";
import { parseCase, parseCaseCell } from "./cases.ts";
import type {
  Capability,
  ConcreteCase,
  Contract,
  OverflowMode,
  Parameter,
  Signature,
  Spec,
  SpecDocument,
} from "./model.ts";
import {
  fencedSections,
  parseMachine,
  parseScenario,
  parseSimulation,
  type SourceLine,
} from "./spec-blocks.ts";
import { canonicalStages, VerificationError } from "./model.ts";
import { binding, importRule } from "./core/syntax.ts";
import { type Block, parseCore } from "./core/document.ts";
import { parseSequence } from "./sequence.ts";
import { type Constants, parseCondition, parseInput } from "./spec-syntax.ts";

const TICK = String.fromCharCode(96);
const NAME = /^[A-Za-z_$][\w$]*$/;
const SIGNATURE =
  /^([A-Za-z_$][\w$]*)\((.*)\) -> ([A-Za-z_$][\w$]*(?:<[A-Za-z_$][\w$]*>)?)$/;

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
      return { name, type: hostType(type) };
    })
    : [];
  if (
    parameters.length > 6 ||
    new Set(parameters.map((parameter) => parameter.name)).size !==
      parameters.length
  ) {
    return error(line, "Expected at most six uniquely named parameters.");
  }
  return { name, parameters, returns: hostType(returns) };
}

function parseExamples(
  lines: SourceLine[],
  signature: Signature,
  constants: Constants,
): ConcreteCase[] {
  const [header, separator, ...rows] = lines;
  if (!header || !separator || rows.length === 0) {
    throw new VerificationError(
      "parse",
      "Expected an example table with a header and at least one row.",
      header?.line,
    );
  }
  const parameters = signature.parameters.map(({ name }) => name);
  const required = signature.returns === "void"
    ? parameters
    : [...parameters, "returns"];
  const cells = tableCells(header);
  const allowed = new Set([...parameters, "returns", "stdout", "seed"]);
  if (
    new Set(cells).size !== cells.length ||
    required.some((name) => !cells.includes(name)) ||
    cells.some((name) => !allowed.has(name))
  ) {
    error(header, `Expected example columns ${required.join(", ")}.`);
  }
  const dividers = tableCells(separator);
  if (
    dividers.length !== cells.length ||
    dividers.some((cell) => !/^:?-{3,}:?$/.test(cell))
  ) {
    error(separator, "Expected a Markdown table separator.");
  }
  return rows.map((row) => parseExampleRow(row, cells, parameters, constants));
}

function parseExampleRow(
  row: SourceLine,
  columns: string[],
  parameters: string[],
  constants: Constants,
): ConcreteCase {
  const values = tableCells(row);
  if (values.length !== columns.length || values.some((value) => !value)) {
    error(row, "Expected one value per example column.");
  }
  const cells = new Map(
    columns.map((name, index) => [name, values[index] ?? ""]),
  );
  const stdout = cells.get("stdout");
  if (stdout !== undefined && parseInput(stdout, row.line, constants) !== "") {
    error(row, "Pure examples support only empty stdout.");
  }
  const rawSeed = cells.get("seed");
  const seed = rawSeed === undefined
    ? undefined
    : parseInput(rawSeed, row.line, constants);
  if (
    seed !== undefined &&
    (typeof seed !== "number" || !Number.isSafeInteger(seed) || seed < 0)
  ) {
    error(row, "Expected a non-negative safe integer example seed.");
  }
  return {
    line: row.line,
    args: parameters.map((name) =>
      parseCaseCell(cells.get(name) ?? "", row, constants)
    ),
    expected: parseCaseCell(cells.get("returns") ?? "unit", row, constants),
    seed,
  };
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

function hostType(type: string): string {
  if (type === "int") return "i64";
  if (type === "bool") return "boolean";
  if (type === "unit") return "void";
  if (type === "f64") return "number";
  return type;
}

function functionBodies(lines: SourceLine[]): SourceLine[][] {
  const first = lines[0];
  if (first && !first.text.startsWith("### ")) {
    error(first, "Expected a function signature.");
  }
  return fencedSections(lines, "###");
}

function metadata(blocks: Block[]): void {
  const supported = new Set([
    "Permissions",
    "Constants",
    "Topology",
    "Expect Failure",
    "Interface",
    "Behavior",
    "Implements",
    "Imports",
    "Bindings",
    "Limits",
    "Invariants",
    "State Machine",
    "Sequence",
  ]);
  for (const { kind, heading, content } of blocks) {
    if (!supported.has(kind)) error(heading, "Unsupported profile section.");
    if (
      ["Permissions", "Implements", "Imports", "Bindings"].includes(kind) &&
      !content.length
    ) {
      error(heading, `Expected at least one ${kind} directive.`);
    }
  }
}

function implementedInterfaces(block?: Block): string[] {
  if (!block) return [];
  return block.content.map((line) => {
    const [, name, suffix] = line.text.split(TICK);
    if (!name || suffix !== "") {
      error(
        line,
        "The TypeScript profile implements interfaces at module scope.",
      );
    }
    return name;
  });
}

export function parseSpec(
  markdown: string,
  ceiling?: readonly Capability[],
  overflowCeiling?: OverflowMode,
  forcePortable = false,
): SpecDocument {
  const core = parseCore(markdown);
  const { blocks } = core;
  metadata(blocks);
  const part = (kind: string) => blocks.find((block) => block.kind === kind);
  const body = part("Behavior") ?? part("Interface");
  if (!body?.content.length) {
    throw new VerificationError(
      "parse",
      "Expected a Behavior or Interface section.",
      body?.heading.line ?? 1,
    );
  }
  const kind = body.kind === "Interface" ? "Interface" : "Behavior";
  if (kind === "Interface") {
    const extra = blocks.find(({ kind }) =>
      !["Interface", "Permissions", "Constants", "Limits"].includes(kind)
    );
    if (extra) error(extra.heading, "Unsupported interface section.");
  }

  const permissions = effectivePermissions(
    part("Permissions")?.content ?? [],
    ceiling,
  );
  const overflow = overflowMode(
    part("Limits")?.content[0]?.text,
    overflowCeiling,
  );
  const declarations = functionBodies(body.content).map(
    ([header, ...lines]) => {
      if (!header) throw new Error("Missing function heading.");
      const signature = parseSignature(header);
      if (
        signature.parameters.some(({ type }) => optionType(type)) ||
        kind === "Interface" && optionType(signature.returns)
      ) {
        error(
          header,
          "Option is supported only as an implementation return type.",
        );
      }
      return { signature, lines };
    },
  );
  const numeric = forcePortable || !!part("Invariants") ||
    declarations.some(({ signature }) =>
      [signature.returns, ...signature.parameters.map(({ type }) => type)].some(
        (type) => type === "bytes" || integerWidth(type) || optionType(type),
      )
    );
  const constantLines = part("Constants")?.content ?? [];
  const constants = numeric ? new Map() : extractConstants(constantLines);
  const source = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  const topology = part("Topology");
  const expected = part("Expect Failure");
  const functions = declarations.map(({ signature, lines }) => {
    return {
      signature,
      permissions,
      overflow,
      topology: topology && parseTopology(topology.content, topology.heading),
      expectFailure: expected &&
        parseFailureExpectation(expected.content, expected.heading),
      ...(numeric
        ? {
          integers: integerBody(lines, signature, constantLines, source),
          given: [],
          contracts: [],
          examples: [],
          cases: [],
          scenarios: [],
          simulations: [],
          fuzz: [],
        }
        : parseBody(lines, signature, constants, source, kind === "Interface")),
    } satisfies Spec;
  });
  const { sequences, integerSequences } = parseSpecSequences(
    blocks,
    functions,
    constants,
    numeric,
  );
  for (const block of blocks.filter(({ kind }) => kind === "State Machine")) {
    attachMachine(functions, block);
  }
  return {
    title: core.title.split(" ")[0] ?? core.title,
    kind,
    functions,
    sequences,
    integerSequences,
    implements: implementedInterfaces(part("Implements")),
    imports: (part("Imports")?.content ?? []).map(importRule),
    bindings: parseBindings(part("Bindings")?.content ?? []),
    invariants: numeric
      ? invariantDeclarations(part("Invariants")?.content ?? [])
      : undefined,
    integerConstants: numeric ? constantLines : undefined,
  };
}

function parseSpecSequences(
  blocks: readonly Block[],
  functions: readonly Spec[],
  constants: Constants,
  numeric: boolean,
) {
  const top = blocks.filter(({ kind }) => kind === "Sequence");
  if (numeric) {
    return {
      sequences: [],
      integerSequences: [
        ...top.map(({ heading, content }) =>
          parseIntegerSequence(heading, content)
        ),
        ...functions.flatMap((fn) => fn.integers?.sequences ?? []),
      ],
    };
  }
  return {
    sequences: [
      ...top.map(({ heading, content }) =>
        parseSequence(heading, content, constants)
      ),
      ...functions.flatMap((fn) => fn.sequences ?? []),
    ],
    integerSequences: undefined,
  };
}

export function parseBindings(lines: SourceLine[]): Map<string, string> {
  const names = new Set<string>();
  return new Map(lines.map((line) => binding(line, names)));
}

function attachMachine(functions: Spec[], { heading, content }: Block): void {
  const [directive, ...body] = content;
  const match = /^- Verify: `([A-Za-z_][\w]*)`$/.exec(directive?.text ?? "");
  const target = match
    ? functions.find(({ signature }) => signature.name === match[1])
    : functions.length === 1
    ? functions[0]
    : undefined;
  if (!target || target.machine) {
    error(
      heading,
      "State Machine must identify one function without another machine.",
    );
  }
  target.machine = parseMachine(match ? body : content, heading);
}

export function parseFailureExpectation(
  lines: SourceLine[],
  heading: SourceLine,
): NonNullable<Spec["expectFailure"]> {
  const stage = lines.find(({ text }) => text.startsWith("- Stage: "))?.text
    .split(TICK)[1];
  const contains = lines.find(({ text }) => text.startsWith("- Contains: "))
    ?.text.split(TICK)[1];
  const known = canonicalStages.find((candidate) => candidate === stage);
  if (!known) {
    return error(heading, "Expected a canonical verification failure stage.");
  }
  return { stage: known, contains };
}

function extractConstants(lines: SourceLine[]): Constants {
  const constants = new Map<string, import("./model.ts").Scalar>();
  for (const line of lines) {
    const [, expression] = line.text.split(TICK);
    const [, name, value] =
      /^([A-Za-z_][\w]*)\s*=\s*(.+)$/.exec(expression ?? "") ?? [];
    if (!name || value === undefined) {
      error(line, "Expected a scalar constant.");
    }
    constants.set(name, parseInput(value, line.line));
  }
  return constants;
}

function parseBody(
  body: SourceLine[],
  signature: Signature,
  constants: Constants,
  source: readonly string[],
  abstract: boolean,
): Omit<Spec, "signature" | "permissions" | "overflow"> {
  const first = body.findIndex(({ text }) => /^(?:[-|#]|\x60{3})/.test(text));
  const content = first < 0 ? [] : body.slice(first);
  const block = content.findIndex(({ text }) => text.startsWith("#### "));
  const regular = block < 0 ? content : content.slice(0, block);
  const table = regular.findIndex(({ text }) => text.startsWith("|"));
  const concrete = regular[table] ?? content[block];
  if (abstract && concrete) {
    error(concrete, "Interfaces contain contracts and prose.");
  }

  const clauses = (table < 0 ? regular : regular.slice(0, table)).filter(
    ({ text }) => !/^- Param `[A-Za-z_][\w]*`: .+$/.test(text),
  );
  const visible = new Map(constants);
  for (const { name } of signature.parameters) visible.delete(name);
  const result: Omit<Spec, "signature" | "permissions" | "overflow"> = {
    ...parseClauses(clauses, signature.parameters, visible),
    examples: [],
    scenarios: [],
    simulations: [],
    fuzz: [],
    cases: table < 0
      ? []
      : parseExamples(regular.slice(table), signature, constants),
  };
  if (block >= 0) {
    parseBlocks(content.slice(block), signature, result, constants, source);
  }
  return result;
}

function parseBlocks(
  lines: SourceLine[],
  signature: Signature,
  spec: Omit<Spec, "signature" | "permissions" | "overflow">,
  constants: Constants,
  source: readonly string[],
): void {
  for (const [heading, ...body] of fencedSections(lines, "####")) {
    if (!heading) continue;
    if (heading.text === "#### State Machine" && !spec.machine) {
      spec.machine = parseMachine(body, heading);
    } else if (/^#### Sequence(?:: .+)?$/.test(heading.text)) {
      (spec.sequences ??= []).push(parseSequence(heading, body, constants));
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
