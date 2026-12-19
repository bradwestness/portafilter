import { readFixtureBytes } from "../cases.ts";
import { executeRunner, prepareRunner } from "../examples.ts";
import { type Diagnostic, VerificationError } from "../model.ts";
import {
  collectModuleTitles,
  parseSequenceDiagram,
} from "../sequence-parse.ts";
import { parseError, type SourceLine } from "../spec-blocks.ts";
import { parseValue } from "../spec-syntax.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import { exampleScalar, recordValue } from "./examples.ts";
import type {
  Expression,
  IntegerCell,
  IntegerSequence,
  IntegerSequenceCall,
  IntegerValue,
} from "./expression.ts";
import type { IntegerUnit } from "./graph.ts";
import { integerConstants } from "./parse.ts";
import { widthOf } from "./proof.ts";
import { splitArgs } from "./simulate.ts";
import {
  exampleValue,
  flattened,
  generate,
  matchExample,
  satisfiesInvariant,
  valid,
  witnessInput,
} from "./verify.ts";

export function parseIntegerSequence(
  heading: SourceLine,
  lines: SourceLine[],
): IntegerSequence {
  const { seed, participants, calls: rawCalls } = parseSequenceDiagram(
    heading,
    lines,
  );
  const calls: IntegerSequenceCall[] = rawCalls.map((raw) => {
    let stdout: string | undefined;
    if (raw.rawStdout !== undefined) {
      const value = parseValue(raw.rawStdout, raw.stdoutLine ?? raw.line);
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
      rawArgs: raw.rawArgs,
      rawExpected: raw.rawExpected,
      stdout,
    };
  });
  return { calls, seed, participants };
}

interface ResolvedIntegerCall {
  line: number;
  name: string;
  seed: number;
  target: IntegerUnit;
  args: IntegerValue[];
  inputs: Record<string, IntegerValue>;
  expected?: IntegerValue;
  stdout?: string;
}

function fileCell(value: IntegerCell): value is { fixturePath: [string] } {
  return value !== null && typeof value === "object" &&
    "fixturePath" in value && Array.isArray(value.fixturePath);
}

async function resolveCall(
  root: IntegerUnit,
  modules: Map<string, IntegerUnit[]>,
  constants: ReadonlyMap<string, Expression>,
  participants: Map<string, string | undefined>,
  seed: number,
  call: IntegerSequenceCall,
): Promise<ResolvedIntegerCall> {
  const title = participants.get(call.receiver);
  const candidates = title === undefined ? [root] : modules.get(title) ?? [];
  const moduleRoot = candidates.length === 1 ? candidates[0] : undefined;
  if (!moduleRoot) {
    throw new VerificationError(
      "dependencies",
      `Sequence participant ${call.receiver} must name one verified module.`,
      call.line,
    );
  }
  const target = moduleRoot.locals.get(call.name);
  const rawParts = splitArgs(call.rawArgs);
  if (!target || target.spec.signature.parameters.length !== rawParts.length) {
    throw new VerificationError(
      "scenario",
      "Sequence must call a declared function with matching arity.",
      call.line,
    );
  }
  const scalar = (text: string) => exampleScalar(text, call.line, constants);
  const resolveCell = async (cell: IntegerCell): Promise<IntegerValue> =>
    fileCell(cell)
      ? {
        bytes: [
          ...await readFixtureBytes(root.path, cell.fixturePath[0], call.line),
        ],
      }
      : cell;
  const args = await Promise.all(
    target.spec.signature.parameters.map(({ type }, i) =>
      resolveCell(recordValue(rawParts[i] ?? "", call.line, type, scalar))
    ),
  );
  const entries = target.spec.signature.parameters.map(({ name, type }, i) => {
    const val = args[i];
    if (!valid(val, type, target.records) || val === undefined) {
      throw new VerificationError(
        "scenario",
        `Invalid portable sequence value for ${name}.`,
        call.line,
      );
    }
    return [name, val] as const;
  });
  let expected: IntegerValue | undefined;
  if (call.rawExpected !== undefined) {
    expected = await resolveCell(
      recordValue(
        call.rawExpected,
        call.line,
        target.spec.signature.returns,
        scalar,
      ),
    );
    if (!valid(expected, target.spec.signature.returns, target.records)) {
      throw new VerificationError(
        "scenario",
        "Invalid portable sequence return value.",
        call.line,
      );
    }
  }
  return {
    line: call.line,
    name: call.name,
    seed,
    target,
    args,
    inputs: Object.fromEntries(entries),
    expected,
    stdout: call.stdout,
  };
}

function sequenceFailure(
  call: ResolvedIntegerCall,
  message: string,
  actual?: IntegerValue,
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
      inputs: Object.fromEntries(
        flattened(call.inputs).map(([name, value]) => [
          name,
          witnessInput(value),
        ]),
      ),
      actual: exampleValue(actual),
      expected: exampleValue(expected),
    },
  };
}

function validateInput(call: ResolvedIntegerCall): Diagnostic | undefined {
  const { spec, records, constraints } = call.target;
  const width = widthOf(spec, records);
  if (!satisfiesInvariant(spec, width, constraints, call.inputs)) {
    return sequenceFailure(
      call,
      "Sequence input violates a record invariant.",
      undefined,
      undefined,
    );
  }
  const names = new Map(
    flattened(call.inputs).map(([name, value]) => [name, decodeValue(value)]),
  );
  if (
    spec.integers?.requires.some(({ condition }) =>
      evaluateInteger(condition, names, spec.overflow, width) !== true
    )
  ) {
    return sequenceFailure(
      call,
      "Sequence input violates a Given clause.",
      undefined,
      undefined,
    );
  }
}

export async function checkIntegerSequences(
  temp: string,
  index: number,
  root: IntegerUnit,
): Promise<{ checked: number; failure?: Diagnostic }> {
  const sequences = root.document.integerSequences ?? [];
  if (!sequences.length) return { checked: 0 };
  const modules = collectModuleTitles(root);
  const constants = integerConstants(root.document.integerConstants ?? []);
  const calls: ResolvedIntegerCall[] = [];
  for (const seq of sequences) {
    for (const call of seq.calls) {
      calls.push(
        await resolveCall(
          root,
          modules,
          constants,
          seq.participants,
          seq.seed,
          call,
        ),
      );
    }
  }
  for (const call of calls) {
    const bad = validateInput(call);
    if (bad) return { checked: 0, failure: bad };
  }
  const moduleNames = new Map(
    [...new Set(calls.map(({ target }) => target.runnerModule))]
      .map((file, i) => [file, `target${i}`]),
  );
  const code = [
    ...[...moduleNames].map(([file, name]) =>
      `import * as ${name} from ${JSON.stringify("./modules/" + file)};`
    ),
    `const outputs = [${
      calls.map(({ target, name, args }) =>
        `${moduleNames.get(target.runnerModule)}.${name}(${
          args.map(generate).join(", ")
        })`
      ).join(", ")
    }];`,
    'console.log(JSON.stringify(outputs, (_k, v: unknown) => typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? { bytes: [...v] } : v));',
  ].join("\n");
  const runner = await prepareRunner(temp, `integer-sequence-${index}`, code);
  const results = await executeRunner<IntegerValue[]>(temp, runner);
  for (const [i, call] of calls.entries()) {
    const actual = results[i];
    if (call.stdout !== undefined && call.stdout !== "") {
      return {
        checked: 0,
        failure: sequenceFailure(
          call,
          "Sequence stdout does not match.",
          "",
          call.stdout,
        ),
      };
    }
    if (
      actual === undefined ||
      call.expected !== undefined && !matchExample(actual, call.expected)
    ) {
      return {
        checked: 0,
        failure: sequenceFailure(
          call,
          "Sequence return value does not match.",
          actual,
        ),
      };
    }
  }
  return { checked: sequences.length };
}
