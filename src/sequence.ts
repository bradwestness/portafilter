import type { Unit } from "./graph.ts";
import { evaluate } from "./condition.ts";
import { bind } from "./domain.ts";
import { equals, executeRunner, prepareRunner } from "./examples.ts";
import {
  type Diagnostic,
  type Inputs,
  type Sequence,
  type SequenceCall,
  type Value,
  VerificationError,
} from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";
import { type Constants, parseArguments, parseValue } from "./spec-syntax.ts";

const fence = String.fromCharCode(96).repeat(3);
const call = /^(\w+)\s*->>\s*(\w+):\s*(\w+)\((.*)\)$/;
const reply = /^(\w+)\s*-->>\s*(\w+):\s*(.+)$/;

function sequenceBody(
  heading: SourceLine,
  lines: SourceLine[],
): { seed: number; body: SourceLine[] } {
  const rawSeed = /^- Seed: (\d+)$/.exec(lines[0]?.text ?? "")?.[1];
  const seed = Number(rawSeed ?? 0);
  if (rawSeed !== undefined) {
    if (!Number.isSafeInteger(seed)) {
      parseError(heading, "Sequence seed exceeds the safe integer range.");
    }
    lines = lines.slice(1);
  }
  const [open, kind, ...body] = lines;
  if (
    open?.text !== fence + "mermaid" || kind?.text !== "sequenceDiagram" ||
    body.pop()?.text !== fence
  ) return parseError(heading, "Expected a fenced Mermaid sequenceDiagram.");
  return { seed, body };
}

export function parseSequence(
  heading: SourceLine,
  lines: SourceLine[],
  constants: Constants,
): Sequence {
  const calls: SequenceCall[] = [];
  const participants = new Map<string, string | undefined>();
  let pending: { from: string; to: string; step: SequenceCall } | undefined;
  const { body, seed } = sequenceBody(heading, lines);
  for (const line of body) {
    if (pending) {
      const [, sender, receiver, value] = reply.exec(line.text) ?? [];
      if (sender !== pending.to || receiver !== pending.from || !value) {
        parseError(line, "Expected a matching sequence return.");
      }
      if (value !== "_" && value !== "any") {
        pending.step.expected = parseValue(value, line.line, constants);
      }
      calls.push(pending.step);
      pending = undefined;
      continue;
    }
    const match = call.exec(line.text);
    if (match) {
      const [, from = "", to = "", name = "", args = ""] = match;
      pending = {
        from,
        to,
        step: {
          name,
          receiver: to,
          line: line.line,
          args: parseArguments(args, line.line, constants),
        },
      };
    } else if (!declareParticipant(line, participants)) {
      parseStdout(line, calls.at(-1), constants);
    }
  }
  if (pending || !calls.length) {
    parseError(heading, "A sequence needs at least one call and its return.");
  }
  const receivers = new Set(calls.map(({ receiver }) => receiver));
  if (
    receivers.size > 1 && [...receivers].some((name) => !participants.get(name))
  ) {
    return parseError(
      heading,
      "Bind every receiver when a sequence targets multiple modules.",
    );
  }
  return { calls, seed, participants };
}

function declareParticipant(
  line: SourceLine,
  participants: Map<string, string | undefined>,
): boolean {
  const [, name, title] =
    /^participant (\w+)(?: as ([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*))?$/.exec(
      line.text,
    ) ?? [];
  if (!name) return false;
  if (participants.has(name)) {
    parseError(line, "A sequence participant can be declared only once.");
  }
  participants.set(name, title);
  return true;
}

function parseStdout(
  line: SourceLine,
  call: SequenceCall | undefined,
  constants: Constants,
): void {
  const [, receiver, text] =
    /^Note (?:left of|right of|over) (\w+): stdout (.+)$/.exec(line.text) ?? [];
  if (
    !text || !call || receiver !== call.receiver || call.stdout !== undefined
  ) {
    return parseError(
      line,
      "Expected a supported sequence call, participant, or stdout check.",
    );
  }
  const value = parseValue(text, line.line, constants);
  if (typeof value !== "string") parseError(line, "Expected text for stdout.");
  call.stdout = value;
}

interface ResolvedCall extends SequenceCall {
  seed: number;
  inputs: Inputs;
  target: Unit;
  validInput: boolean;
}

function graphModules(root: Unit): Map<string, Unit[]> {
  const loaded = new Set<string>();
  const modules = new Map<string, Unit[]>();
  function visit(unit: Unit): void {
    if (loaded.has(unit.path)) return;
    loaded.add(unit.path);
    const title = unit.document.title;
    modules.set(title, [...(modules.get(title) ?? []), unit]);
    for (const { unit: child } of unit.dependencies.values()) visit(child);
  }
  visit(root);
  return modules;
}

function resolveCalls(root: Unit): ResolvedCall[] {
  const modules = graphModules(root);
  return root.document.sequences.flatMap(({ calls, seed, participants }) =>
    calls.map((call) => {
      const title = participants.get(call.receiver);
      const candidates = title === undefined
        ? [root]
        : modules.get(title) ?? [];
      const target = candidates.length === 1 ? candidates[0] : undefined;
      if (!target) {
        throw new VerificationError(
          "dependencies",
          `Sequence participant ${call.receiver} must name one verified module.`,
          call.line,
        );
      }
      const fn = target.document.functions.find(({ signature }) =>
        signature.name === call.name
      );
      if (!fn || fn.signature.parameters.length !== call.args.length) {
        throw new VerificationError(
          "scenario",
          "Sequence must call a declared function with matching arity.",
          call.line,
        );
      }
      const inputs = bind(fn.signature, call.args);
      return {
        ...call,
        seed,
        inputs,
        target,
        validInput: fn.given.every((condition) => evaluate(condition, inputs)),
      };
    })
  );
}

function sequenceCode(calls: ResolvedCall[]): string {
  const modules = new Map(
    [...new Set(calls.map(({ target }) => target.runnerModule))]
      .map((file, index) => [file, `target${index}`]),
  );
  return [
    ...[...modules].map(([file, name]) =>
      `import * as ${name} from ${JSON.stringify("./modules/" + file)};`
    ),
    `console.log(JSON.stringify([${
      calls.map(({ target, name, args }) =>
        `${modules.get(target.runnerModule)}.${name}(${
          args.map((value) => JSON.stringify(value)).join(", ")
        })`
      ).join(", ")
    }]));`,
  ].join("\n");
}

function failure(
  call: ResolvedCall,
  message: string,
  actual?: Value,
  expected = call.expected,
): Diagnostic {
  return {
    severity: "error",
    stage: "scenario",
    line: call.line,
    target: call.name,
    message,
    witness: {
      kind: "scenario",
      seed: call.seed,
      inputs: call.inputs,
      actual,
      expected,
    },
  };
}

export async function checkSequences(
  temp: string,
  index: number,
  root: Unit,
): Promise<{ checked: number; failure?: Diagnostic }> {
  const calls = resolveCalls(root);
  if (!calls.length) return { checked: 0 };
  const invalid = calls.find(({ validInput }) => !validInput);
  if (invalid) {
    return {
      checked: 0,
      failure: failure(invalid, "Sequence input violates a Given clause."),
    };
  }
  const runner = await prepareRunner(
    temp,
    `sequence-${index}`,
    sequenceCode(calls),
  );
  const results = await executeRunner<Value[]>(temp, runner);
  for (const [index, call] of calls.entries()) {
    const actual = results[index];
    if (call.stdout !== undefined && call.stdout !== "") {
      return {
        checked: 0,
        failure: failure(
          call,
          "Sequence stdout does not match.",
          "",
          call.stdout,
        ),
      };
    }
    if (
      actual === undefined ||
      call.expected !== undefined && !equals(actual, call.expected)
    ) {
      return {
        checked: 0,
        failure: failure(call, "Sequence return value does not match.", actual),
      };
    }
  }
  return { checked: root.document.sequences.length };
}
