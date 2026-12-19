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
import { collectModuleTitles, parseSequenceDiagram } from "./sequence-parse.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";
import { type Constants, parseArguments, parseValue } from "./spec-syntax.ts";

export function parseSequence(
  heading: SourceLine,
  lines: SourceLine[],
  constants: Constants,
): Sequence {
  const { seed, participants, calls: rawCalls } = parseSequenceDiagram(
    heading,
    lines,
  );
  const calls: SequenceCall[] = rawCalls.map((raw) => {
    let stdout: string | undefined;
    if (raw.rawStdout !== undefined) {
      const value = parseValue(
        raw.rawStdout,
        raw.stdoutLine ?? raw.line,
        constants,
      );
      if (typeof value !== "string") {
        parseError(
          { text: raw.rawStdout, line: raw.stdoutLine ?? raw.line },
          "Expected text for stdout.",
        );
      }
      stdout = value;
    }
    return {
      line: raw.line,
      receiver: raw.receiver,
      name: raw.name,
      args: parseArguments(raw.rawArgs, raw.line, constants),
      expected: raw.rawExpected === undefined
        ? undefined
        : parseValue(raw.rawExpected, raw.line, constants),
      stdout,
    };
  });
  return { calls, seed, participants };
}

interface ResolvedCall extends SequenceCall {
  seed: number;
  inputs: Inputs;
  target: Unit;
  validInput: boolean;
}

function resolveCalls(root: Unit): ResolvedCall[] {
  const modules = collectModuleTitles(root);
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
