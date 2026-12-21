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
  bad,
  binding,
  constant,
  contract,
  expectedFailure,
  files,
  implementsRule,
  importRule,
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

export interface CoreDocument {
  title: string;
  sections: string[];
  functions: ReturnType<typeof signature>[];
  blocks: Block[];
}

export interface Block {
  kind: string;
  heading: Line;
  content: Line[];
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

function checkBehaviorBodyLine(
  line: Line,
  sub: Line | undefined,
  currentFn: CoreDocument["functions"][number] | undefined,
  sim: SimulateCheckState,
  caseKeys: Set<string>,
): void {
  if (/^- (Given|When|Returns|Then)\b/.test(line.text) && !sub) {
    if (!currentFn) bad(line, "Expected a function before its contract.");
    contract(line);
  } else if (
    !sub && line.text.startsWith("- ") &&
    !/^- Param `[A-Za-z_][\w]*`: .+$/.test(line.text)
  ) {
    bad(line, "Unknown function directive.");
  } else if (sub?.text.startsWith("#### Case: ")) {
    validateCaseBullet(line, currentFn?.parameters ?? [], caseKeys);
  } else if (sub?.text.startsWith("#### Simulate")) {
    validateSimulateBullet(line, sim);
  } else if (
    sub?.text.startsWith("#### Scenario: ") && line.text.startsWith("- Then ")
  ) {
    validateScenarioThen(line);
  }
}

function behavior(
  block: Block,
  fuzzHeaders: Line[],
): CoreDocument["functions"] {
  const signatures: CoreDocument["functions"] = [];
  const names = new Set<string>();
  let sub: Line | undefined;
  let sim: SimulateCheckState = {
    bindings: new Set(),
    seenBody: false,
    properties: 0,
  };
  let caseKeys = new Set<string>();
  let seqLines: Line[] = [];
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
      const fn = signature(line, block.kind === "Tests");
      unique(names, fn.name, line);
      signatures.push(fn);
    } else if (line.text.startsWith("#### ")) {
      finish();
      if (!signatures.length || block.kind === "Interface") {
        bad(line, "Expected an executable function.");
      }
      scenarioHeader(line);
      if (line.text.startsWith("#### Fuzz")) fuzzHeaders.push(line);
      sub = line;
      sim = { bindings: new Set(), seenBody: false, properties: 0 };
      caseKeys = new Set();
    } else {
      checkBehaviorBodyLine(line, sub, signatures.at(-1), sim, caseKeys);
    }
  }
  finish();
  return signatures;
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
  const functions: CoreDocument["functions"] = [];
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
      functions.push(...behavior(block, fuzzHeaders));
    } else validateSection(block);
  }
  const constantLines =
    parsed.find(({ kind }) => kind === "Constants")?.content ?? [];
  validateFuzzOneRun(fuzzHeaders, constantLines);
  const implementation = parsed.find(({ kind }) => kind === "Implements");
  if (implementation && !names.has("Behavior")) {
    bad(implementation.heading, "Implements requires a Behavior section.");
  }
  return {
    title: title.text.slice(2),
    sections: parsed.map(({ kind }) => kind),
    functions,
    blocks: parsed,
  };
}
