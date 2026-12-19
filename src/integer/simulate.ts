import { readFixtureBytes } from "../cases.ts";
import { executeRunner, prepareRunner } from "../examples.ts";
import {
  type Diagnostic,
  type RawReplaySeed,
  type Spec,
  VerificationError,
} from "../model.ts";
import { isArray } from "./arrays.ts";
import { isBytes } from "./bytes.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import {
  type Expression,
  type IntegerCell,
  type IntegerSimulation,
  type IntegerValue,
  optionType,
  type RecordShapes,
} from "./expression.ts";
import type { IntegerUnit } from "./graph.ts";
import { widthOf } from "./proof.ts";
import type { Invariants } from "./records.ts";
import {
  exampleValue,
  flattened,
  generate,
  satisfiesInvariant,
  valid,
  witnessInput,
} from "./verify.ts";
export { parseIntegerSimulation, splitArgs } from "./simulate-parse.ts";

const json = JSON as JSON & { rawJSON(text: string): RawReplaySeed };

function replaySeed(seed: bigint): number | RawReplaySeed {
  return seed > BigInt(Number.MAX_SAFE_INTEGER)
    ? json.rawJSON(String(seed))
    : Number(seed);
}

type ResolvedItem =
  | {
    kind: "let";
    line: number;
    name: string;
    args?: IntegerValue[];
    inputs: Record<string, IntegerValue>;
    expression: Expression;
  }
  | {
    kind: "property";
    line: number;
    args?: IntegerValue[];
    inputs: Record<string, IntegerValue>;
    condition: Expression;
  };

interface ResolvedBlock {
  simulation: IntegerSimulation;
  items: ResolvedItem[];
}

interface BlockOutput {
  first: IntegerValue[];
  divergent?: { seedIndex: number; values: IntegerValue[] };
  replayMismatch: boolean;
}

function fileCell(value: IntegerCell): value is { fixturePath: [string] } {
  return value !== null && typeof value === "object" &&
    "fixturePath" in value && Array.isArray(value.fixturePath);
}

async function resolveArgs(
  path: string,
  spec: Spec,
  records: RecordShapes,
  cells: IntegerCell[],
  line: number,
): Promise<{ args: IntegerValue[]; inputs: Record<string, IntegerValue> }> {
  const args = await Promise.all(
    cells.map(async (value): Promise<IntegerValue> =>
      fileCell(value)
        ? {
          bytes: [...await readFixtureBytes(path, value.fixturePath[0], line)],
        }
        : value
    ),
  );
  const entries = spec.signature.parameters.map(({ name, type }, index) => {
    const value = args[index];
    if (!valid(value, type, records) || value === undefined) {
      throw new VerificationError(
        "simulate",
        `Invalid portable simulation value for ${name}.`,
        line,
      );
    }
    return [name, value] as const;
  });
  return { args, inputs: Object.fromEntries(entries) };
}

async function resolveBlock(
  path: string,
  spec: Spec,
  records: RecordShapes,
  simulation: IntegerSimulation,
): Promise<ResolvedBlock> {
  const items: ResolvedItem[] = [];
  for (const item of simulation.items) {
    const resolved = item.args
      ? await resolveArgs(path, spec, records, item.args, item.line)
      : { args: undefined, inputs: {} };
    if (item.kind === "let") {
      items.push({
        kind: "let",
        line: item.line,
        name: item.name,
        args: resolved.args,
        inputs: resolved.inputs,
        expression: item.expression,
      });
    } else {
      items.push({
        kind: "property",
        line: item.line,
        args: resolved.args,
        inputs: resolved.inputs,
        condition: item.condition,
      });
    }
  }
  return { simulation, items };
}

function simFailure(
  seed: bigint,
  line: number,
  message: string,
  inputs: Record<string, IntegerValue> = {},
  actual?: IntegerValue,
): Diagnostic {
  return {
    stage: "simulate",
    severity: "error",
    line,
    message,
    witness: {
      kind: "simulate",
      seed: replaySeed(seed),
      inputs: Object.fromEntries(
        flattened(inputs).map(([name, value]) => [name, witnessInput(value)]),
      ),
      actual: exampleValue(actual),
    },
  };
}

function validateBlockInputs(
  spec: Spec,
  width: number,
  constraints: Invariants,
  block: ResolvedBlock,
): Diagnostic | undefined {
  for (const item of block.items) {
    if (!item.args) continue;
    if (!satisfiesInvariant(spec, width, constraints, item.inputs)) {
      return simFailure(
        block.simulation.start,
        item.line,
        "Simulation input violates a record invariant.",
        item.inputs,
      );
    }
    const names = new Map(
      flattened(item.inputs).map((
        [name, value],
      ) => [name, decodeValue(value)]),
    );
    if (
      spec.integers?.requires.some(({ condition }) =>
        evaluateInteger(condition, names, spec.overflow, width) !== true
      )
    ) {
      return simFailure(
        block.simulation.start,
        item.line,
        "Simulation input violates a Given clause.",
        item.inputs,
      );
    }
  }
}

function runnerCode(
  spec: Spec,
  runnerModule: string,
  blocks: ResolvedBlock[],
): string {
  const specs = blocks.map((block) => {
    const calls = block.items
      .filter((item): item is ResolvedItem & { args: IntegerValue[] } =>
        item.args !== undefined
      )
      .map((item) => `() => invoke(${item.args.map(generate).join(", ")})`);
    return `{ seeds: ${block.simulation.seeds}, calls: [${calls.join(", ")}] }`;
  });
  return [
    `import { ${spec.signature.name} as invoke } from ${
      JSON.stringify("./modules/" + runnerModule)
    };`,
    'const encode = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => typeof x === "bigint" ? String(x) : x instanceof Uint8Array ? { bytes: [...x] } : x);',
    `const blocks = [${specs.join(", ")}];`,
    "const out = blocks.map(({ seeds, calls }) => {",
    "  const first = calls.map((fn) => fn());",
    "  const expected = encode(first);",
    "  let divergent: { seedIndex: number; values: unknown[] } | undefined;",
    "  for (let i = 1; i < seeds; i++) {",
    "    const values = calls.map((fn) => fn());",
    "    if (!divergent && encode(values) !== expected) divergent = { seedIndex: i, values };",
    "  }",
    "  const replay = calls.map((fn) => fn());",
    "  return { first, divergent, replayMismatch: encode(replay) !== expected };",
    "});",
    "console.log(encode(out));",
  ].join("\n");
}

function bindDecoded(
  names: Map<string, ReturnType<typeof decodeValue>>,
  target: string,
  value: IntegerValue,
  optional: boolean,
): void {
  if (optional) names.set(`${target}#present`, value !== null);
  const prefix = optional ? `${target}#payload.` : `${target}.`;
  if (
    value !== null && typeof value === "object" && !isBytes(value) &&
    !isArray(value)
  ) {
    for (const [field, item] of Object.entries(value)) {
      names.set(prefix + field, decodeValue(item));
    }
  } else if (value !== null) names.set(target, decodeValue(value));
}

function checkValues(
  spec: Spec,
  width: number,
  seed: bigint,
  items: ResolvedItem[],
  values: IntegerValue[],
): Diagnostic | undefined {
  const optional = !!optionType(spec.signature.returns);
  const env = new Map<string, ReturnType<typeof decodeValue>>();
  let cursor = 0;
  for (const item of items) {
    const value = item.args ? values[cursor++] : undefined;
    if (item.args && value === undefined) {
      return simFailure(
        seed,
        item.line,
        "Integer simulation call had no result.",
        item.inputs,
      );
    }
    const scope = new Map(env);
    if (value !== undefined) bindDecoded(scope, "result", value, optional);
    try {
      if (item.kind === "let") {
        if (
          value !== undefined && item.expression.kind === "name" &&
          item.expression.name === "result"
        ) {
          bindDecoded(env, item.name, value, optional);
        } else {
          env.set(
            item.name,
            evaluateInteger(item.expression, scope, spec.overflow, width),
          );
        }
        continue;
      }
      if (
        evaluateInteger(item.condition, scope, spec.overflow, width) !== true
      ) {
        return simFailure(
          seed,
          item.line,
          "Integer simulation property failed.",
          item.inputs,
          value,
        );
      }
    } catch (error) {
      return simFailure(
        seed,
        item.line,
        error instanceof Error ? error.message : String(error),
        item.inputs,
        value,
      );
    }
  }
}

export async function checkIntegerSimulations(
  temp: string,
  index: number,
  unit: IntegerUnit,
): Promise<{ simulations: number; failure?: Diagnostic }> {
  const simulations = unit.spec.integers?.simulations ?? [];
  if (!simulations.length) return { simulations: 0 };
  if (simulations.reduce((total, item) => total + item.seeds, 0) > 10_000) {
    throw new VerificationError(
      "simulate",
      "A module may execute at most 10000 simulation seeds.",
    );
  }
  const { spec, path, records, constraints, runnerModule } = unit;
  const width = widthOf(spec, records);
  const resolved: ResolvedBlock[] = [];
  for (const sim of simulations) {
    const block = await resolveBlock(path, spec, records, sim);
    const bad = validateBlockInputs(spec, width, constraints, block);
    if (bad) return { simulations: 0, failure: bad };
    resolved.push(block);
  }
  const runner = await prepareRunner(
    temp,
    `integer-simulate-${index}`,
    runnerCode(spec, runnerModule, resolved),
  );
  const outputs = await executeRunner<BlockOutput[]>(temp, runner);
  let checked = 0;
  for (const [blockIndex, block] of resolved.entries()) {
    const output = outputs[blockIndex];
    if (!output) {
      return {
        simulations: checked,
        failure: simFailure(
          block.simulation.start,
          block.simulation.line,
          "Integer simulation produced no output.",
        ),
      };
    }
    const firstFail = checkValues(
      spec,
      width,
      block.simulation.start,
      block.items,
      output.first,
    );
    if (firstFail) return { simulations: checked, failure: firstFail };
    if (output.divergent) {
      const seed = block.simulation.start + BigInt(output.divergent.seedIndex);
      const nextFail = checkValues(
        spec,
        width,
        seed,
        block.items,
        output.divergent.values,
      );
      if (nextFail) {
        return {
          simulations: checked + output.divergent.seedIndex,
          failure: nextFail,
        };
      }
    }
    if (output.replayMismatch) {
      return {
        simulations: checked,
        failure: simFailure(
          block.simulation.start,
          block.simulation.line,
          "Simulation replay was not deterministic.",
        ),
      };
    }
    checked += block.simulation.seeds;
  }
  return { simulations: checked };
}
