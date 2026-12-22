import { VerificationError } from "../model.ts";
import {
  type SimulateCheckState,
  validateCaseBullet,
  validateFuzzOneRun,
  validateScenarioThen,
  validateSequenceParticipants,
  validateSimulateBullet,
} from "./v03-checks.ts";
import {
  type BehaviorFunctionObligations,
  parseUncheckedBullet,
  recordBoolOutcome,
  splitTableCells,
  validateBehaviorObligations,
} from "./v05-checks.ts";
import {
  bad,
  binding,
  constant,
  contract,
  expectedFailure,
  files,
  implementsRule,
  importRule,
  inline,
  invariant,
  limits,
  type Line,
  permissions,
  signature,
  unique,
} from "./syntax.ts";

const sections = new Set([
  "Permissions",
  "Constants",
  "Invariants",
  "Limits",
  "Behavior",
  "Interface",
  "Tests",
  "Scenario",
  "Implements",
  "Imports",
  "Bindings",
  "Expect Failure",
  "State Machine",
  "Topology",
  "Sequence",
]);
const bodies = new Set(["Behavior", "Interface", "Tests"]);

export interface CoreFunction {
  name: string;
  parameters: string[];
  parameterTypes: string[];
  returns: string;
  line: number;
  unchecked_reason: string | null;
}

export interface CoreDocument {
  schema_version: "verifiedmark-ast/0.5";
  title: string;
  sections: string[];
  functions: CoreFunction[];
  blocks: Block[];
}

export interface Block {
  kind: string;
  heading: Line;
  content: Line[];
}

interface TableState {
  returnsCol: number;
  expectingSep: boolean;
}

function lines(markdown: string): Line[] {
  return markdown.replace(/^\uFEFF/, "").split(/\r?\n/).map((line, index) => ({
    text: line.trim(),
    line: index + 1,
  })).filter(({ text }) => text.length > 0);
}

function blocks(content: Line[], strict = true): Block[] {
  const blocks: Block[] = [];
  let active: Block | undefined;
  let fence: { text: string; line: Line } | undefined;
  for (const line of content) {
    const marks = /^(`{3,}|~{3,})(.*)$/.exec(line.text)?.[1];
    if (fence) {
      if (
        marks?.[0] === fence.text[0] && marks &&
        marks.length >= fence.text.length && line.text === marks
      ) fence = undefined;
    } else if (marks) {
      fence = { text: marks, line };
    } else if (line.text.startsWith("# ")) {
      if (strict) bad(line, "Expected a single module title.");
    } else if (line.text.startsWith("## ")) {
      const label = line.text.slice(3);
      const kind = label.startsWith("Sequence: ") ? "Sequence" : label;
      if (strict && (!sections.has(kind) || kind === "Scenario")) {
        bad(line, "Unknown Core section.");
      }
      active = { kind, heading: line, content: [] };
      blocks.push(active);
      continue;
    }
    active?.content.push(line);
  }
  if (fence && strict) bad(fence.line, "Unclosed fenced code block.");
  return blocks;
}

function scenarioHeader(line: Line): void {
  if (line.text.startsWith("#### Simulate")) {
    const match = /^#### Simulate \((\d+) seeds?(?:, seed_start: (\d+))?\)$/
      .exec(line.text);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 10_000) {
      bad(line, "Invalid simulation bounds.");
    }
    const last = BigInt(match[2] ?? 0) + BigInt(match[1] ?? 0) - 1n;
    if (last > 9223372036854775807n) bad(line, "Simulation seeds overflow.");
  } else if (line.text.startsWith("#### Fuzz")) {
    const match = /^#### Fuzz \((\d+) runs(?:, .+)?\)$/.exec(line.text);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 10_000) {
      bad(line, "Invalid fuzz bounds.");
    }
  } else if (
    !(["#### Case: ", "#### Scenario: ", "#### Sequence: "].some((prefix) =>
      line.text.startsWith(prefix) &&
      line.text.length > prefix.length
    ) || line.text === "#### State Machine" || line.text === "#### Sequence")
  ) {
    bad(line, "Unknown executable subsection.");
  }
}

function recordSubsectionKind(
  line: Line,
  obligation: BehaviorFunctionObligations | undefined,
): void {
  if (!obligation) return;
  if (line.text.startsWith("#### Case: ")) obligation.hasCase = true;
  else if (line.text.startsWith("#### Scenario: ")) {
    obligation.hasScenario = true;
  } else if (line.text.startsWith("#### Fuzz")) obligation.hasFuzz = true;
  else if (line.text.startsWith("#### Simulate")) obligation.hasSimulate = true;
  else if (
    line.text === "#### State Machine" ||
    /^#### Sequence(?:: .+)?$/.test(line.text)
  ) {
    obligation.hasFnDiagram = true;
  }
}

function recordCaseReturns(
  line: Line,
  obligation: BehaviorFunctionObligations | undefined,
): void {
  if (!obligation || !line.text.startsWith("- ")) return;
  const [prefix, key, rest, val] = inline(line);
  if (prefix === "- " && key?.trim() === "returns" && rest?.startsWith(":")) {
    const raw = val !== undefined ? val : rest.slice(1);
    recordBoolOutcome(raw, obligation.exampleOutcomes);
  }
}

function handleTableLine(
  line: Line,
  obligation: BehaviorFunctionObligations | undefined,
  table: TableState | undefined,
): TableState | undefined {
  if (!obligation) return undefined;
  const cells = splitTableCells(line.text);
  if (!table) {
    const returnsCol = cells.findIndex((c) =>
      c.replace(/^`(.*)`$/, "$1").trim().toLowerCase() === "returns"
    );
    return { returnsCol, expectingSep: true };
  }
  if (table.expectingSep) {
    return { returnsCol: table.returnsCol, expectingSep: false };
  }
  obligation.hasTableRow = true;
  if (table.returnsCol >= 0) {
    recordBoolOutcome(
      cells[table.returnsCol] ?? "",
      obligation.exampleOutcomes,
    );
  }
  return table;
}

function handleUnchecked(
  line: Line,
  blockKind: string,
  currentFn: CoreFunction | undefined,
  obligation: BehaviorFunctionObligations | undefined,
): boolean {
  const reason = parseUncheckedBullet(line);
  if (reason === undefined) return false;
  if (blockKind !== "Behavior") {
    bad(line, "'- Unchecked:' is only valid on '## Behavior' exports.");
  }
  if (!currentFn || !obligation) {
    bad(line, "Expected a function before '- Unchecked:'.");
  }
  if (currentFn.unchecked_reason !== null) {
    bad(line, `Duplicate '- Unchecked:' directive on '${currentFn.name}'.`);
  }
  currentFn.unchecked_reason = reason;
  obligation.unchecked_reason = reason;
  return true;
}

function checkBehaviorBodyLine(
  line: Line,
  blockKind: string,
  sub: Line | undefined,
  currentFn: CoreFunction | undefined,
  obligation: BehaviorFunctionObligations | undefined,
  sim: SimulateCheckState,
  caseKeys: Set<string>,
): void {
  if (!sub && handleUnchecked(line, blockKind, currentFn, obligation)) return;
  if (/^- (Given|When|Returns|Then)\b/.test(line.text) && !sub) {
    if (!currentFn) bad(line, "Expected a function before its contract.");
    const kind = contract(line);
    if (obligation && (kind === "Returns" || kind === "When")) {
      obligation.hasPostcondition = true;
    }
  } else if (
    !sub && line.text.startsWith("- ") &&
    !/^- Param `[A-Za-z_][\w]*`: .+$/.test(line.text)
  ) {
    bad(line, "Unknown function directive.");
  } else if (sub?.text.startsWith("#### Case: ")) {
    validateCaseBullet(line, currentFn?.parameters ?? [], caseKeys);
    recordCaseReturns(line, obligation);
  } else if (sub?.text.startsWith("#### Simulate")) {
    validateSimulateBullet(line, sim);
  } else if (
    sub?.text.startsWith("#### Scenario: ") && line.text.startsWith("- Then ")
  ) {
    validateScenarioThen(line);
  }
}

function newObligation(fn: CoreFunction): BehaviorFunctionObligations {
  return {
    name: fn.name,
    returns: fn.returns,
    line: fn.line,
    unchecked_reason: null,
    hasPostcondition: false,
    hasTableRow: false,
    hasCase: false,
    hasScenario: false,
    hasFuzz: false,
    hasSimulate: false,
    hasFnDiagram: false,
    exampleOutcomes: new Set(),
  };
}

function behavior(
  block: Block,
  fuzzHeaders: Line[],
): {
  functions: CoreFunction[];
  obligations: BehaviorFunctionObligations[];
} {
  const signatures: CoreFunction[] = [];
  const obligations: BehaviorFunctionObligations[] = [];
  const names = new Set<string>();
  let sub: Line | undefined;
  let sim: SimulateCheckState = {
    bindings: new Set(),
    seenBody: false,
    properties: 0,
  };
  let caseKeys = new Set<string>();
  let seqLines: Line[] = [];
  let table: TableState | undefined;
  let fence: string | undefined;

  function finish(): void {
    if (sub?.text.startsWith("#### Simulate") && sim.properties === 0) {
      bad(sub, "Simulation requires a property.");
    }
    if (sub && /^#### Sequence(?:: .+)?$/.test(sub.text) && seqLines.length) {
      validateSequenceParticipants(seqLines);
    }
    seqLines = [];
  }

  for (const line of block.content) {
    const mark = /^(`{3,}|~{3,})/.exec(line.text)?.[1];
    if (sub && /^#### Sequence(?:: .+)?$/.test(sub.text)) seqLines.push(line);
    if (fence) {
      if (mark?.startsWith(fence) && line.text === mark) fence = undefined;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    files(line);
    if (line.text.startsWith("### ")) {
      finish();
      sub = undefined;
      table = undefined;
      const parsed = signature(line, block.kind === "Tests");
      unique(names, parsed.name, line);
      const fn: CoreFunction = {
        ...parsed,
        line: line.line,
        unchecked_reason: null,
      };
      signatures.push(fn);
      obligations.push(newObligation(fn));
    } else if (line.text.startsWith("#### ")) {
      finish();
      table = undefined;
      if (!signatures.length || block.kind === "Interface") {
        bad(line, "Expected an executable function.");
      }
      scenarioHeader(line);
      if (line.text.startsWith("#### Fuzz")) fuzzHeaders.push(line);
      recordSubsectionKind(line, obligations.at(-1));
      sub = line;
      sim = { bindings: new Set(), seenBody: false, properties: 0 };
      caseKeys = new Set();
    } else if (!sub && line.text.startsWith("|")) {
      table = handleTableLine(line, obligations.at(-1), table);
    } else {
      table = undefined;
      checkBehaviorBodyLine(
        line,
        block.kind,
        sub,
        signatures.at(-1),
        obligations.at(-1),
        sim,
        caseKeys,
      );
    }
  }
  finish();
  return { functions: signatures, obligations };
}

function validateSection(block: Block): void {
  const used = new Set<string>();
  for (const line of block.content) {
    switch (block.kind) {
      case "Permissions":
        permissions(line, used);
        break;
      case "Constants":
        constant(line, used);
        break;
      case "Invariants":
        invariant(line);
        break;
      case "Limits":
        limits(line, used);
        break;
      case "Bindings":
        binding(line, used);
        break;
      case "Imports":
        importRule(line);
        break;
      case "Implements":
        implementsRule(line);
        break;
      case "Expect Failure":
        expectedFailure(line, used);
        break;
    }
  }
  if (block.kind === "Sequence") {
    validateSequenceParticipants(block.content);
  }
  if (block.kind === "Expect Failure" && !used.has("- Stage: ")) {
    bad(block.heading, "Expected a failing stage.");
  }
}

/** Locate an expectation even when another section intentionally fails parsing. */
export function failureSection(markdown: string): Block | undefined {
  const expectations = blocks(lines(markdown), false).filter(({ kind }) =>
    kind === "Expect Failure"
  );
  const block = expectations[0];
  if (expectations.length === 1 && block) {
    validateSection(block);
    return block;
  }
}

/** Parse portable Core document structure without selecting a host implementation. */
export function parseCore(markdown: string): CoreDocument {
  const [title, ...content] = lines(markdown);
  if (
    !title ||
    !/^# [A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?: v\d+(?:\.\d+){1,2})?$/.test(
      title.text,
    )
  ) {
    throw new VerificationError(
      "parse",
      "Expected a module title.",
      title?.line ?? 1,
    );
  }
  const parsed = blocks(content);
  const names = new Set<string>();
  const functions: CoreFunction[] = [];
  const obligations: BehaviorFunctionObligations[] = [];
  const fuzzHeaders: Line[] = [];
  for (const block of parsed) {
    if (block.kind !== "Sequence" && block.kind !== "State Machine") {
      unique(names, block.kind, block.heading);
    }
    if (bodies.has(block.kind)) {
      if (
        functions.length ||
        [...names].filter((kind) => bodies.has(kind)).length !== 1
      ) {
        bad(
          block.heading,
          "A document can declare one of Behavior, Interface, or Tests.",
        );
      }
      const result = behavior(block, fuzzHeaders);
      functions.push(...result.functions);
      if (block.kind === "Behavior") obligations.push(...result.obligations);
    } else validateSection(block);
  }
  const constantLines =
    parsed.find(({ kind }) => kind === "Constants")?.content ?? [];
  validateFuzzOneRun(fuzzHeaders, constantLines);
  const implementation = parsed.find(({ kind }) => kind === "Implements");
  if (implementation && !names.has("Behavior")) {
    bad(implementation.heading, "Implements requires a Behavior section.");
  }
  if (names.has("Behavior")) {
    const hasDiagram = parsed.some(({ kind }) =>
      kind === "State Machine" || kind === "Sequence"
    ) || obligations.some((item) =>
      item.hasFnDiagram
    );
    validateBehaviorObligations(obligations, hasDiagram);
  }
  return {
    schema_version: "verifiedmark-ast/0.5",
    title: title.text.slice(2),
    sections: parsed.map(({ kind }) => kind),
    functions,
    blocks: parsed,
  };
}
