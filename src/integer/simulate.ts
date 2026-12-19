import { readFixtureBytes } from "../cases.ts";
import { executeRunner, prepareRunner } from "../examples.ts";
import {
  type Diagnostic,
  type Fixture,
  type RawReplaySeed,
  type Signature,
  type Spec,
  VerificationError,
} from "../model.ts";
import {
  addFixture,
  clock,
  parseError,
  simulationBounds,
  type SourceLine,
} from "../spec-blocks.ts";
import { byteWitness, isBytes } from "./bytes.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import { exampleScalar, recordValue } from "./examples.ts";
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
} from "./verify.ts";

const tick = String.fromCharCode(96);
const json = JSON as JSON & { rawJSON(text: string): RawReplaySeed };

function replaySeed(seed: bigint): number | RawReplaySeed {
  return seed > BigInt(Number.MAX_SAFE_INTEGER)
    ? json.rawJSON(String(seed))
    : Number(seed);
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function matchCloseParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "{") depth++;
    else if (ch === ")" || ch === "}") {
      depth--;
      if (depth === 0) return ch === ")" ? index : -1;
    }
  }
  return -1;
}

export function splitArgs(text: string): string[] {
  if (!text.trim()) return [];
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "{") depth++;
    else if (ch === ")" || ch === "}") depth--;
    else if (depth === 0 && ch === ",") {
      args.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

function extractCalls(
  body: string,
  name: string,
  line: SourceLine,
): { rawArgs: string; rewritten: string } {
  const matches: { start: number; end: number; rawArgs: string }[] = [];
  let quote: string | undefined;
  for (let index = 0; index < body.length; index++) {
    const ch = body[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      body.startsWith(name, index) &&
      !isWordChar(body[index - 1]) &&
      !isWordChar(body[index + name.length])
    ) {
      let open = index + name.length;
      while (body[open] === " " || body[open] === "\t") open++;
      if (body[open] !== "(") continue;
      const close = matchCloseParen(body, open);
      if (close < 0) parseError(line, "Unclosed call in simulation property.");
      matches.push({
        start: index,
        end: close + 1,
        rawArgs: body.slice(open + 1, close),
      });
      index = close;
    }
  }
  const first = matches[0];
  if (!first) {
    parseError(
      line,
      "Expected a simulation property calling the exported function.",
    );
  }
  if (matches.some((item) => item.rawArgs.trim() !== first.rawArgs.trim())) {
    parseError(
      line,
      "Expected one concrete invocation per simulation property.",
    );
  }
  let rewritten = body;
  for (let index = matches.length - 1; index >= 0; index--) {
    const item = matches[index];
    if (!item) continue;
    rewritten = rewritten.slice(0, item.start) + "result" +
      rewritten.slice(item.end);
  }
  return { rawArgs: first.rawArgs, rewritten };
}

export function parseIntegerSimulation(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
  parse: (text: string, line: number, scope: ReadonlySet<string>) => Expression,
): IntegerSimulation {
  const { seeds, start } = simulationBounds(heading);
  const fixtures: Fixture[] = [];
  const properties: IntegerSimulation["properties"] = [];
  let timestamp: number | undefined;
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(tick);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted simulation clause.");
    }
    if (directive === "- Given " && !properties.length) {
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else addFixture(fixtures, body, line);
    } else if (directive === "- ") {
      const { rawArgs, rewritten } = extractCalls(body, signature.name, line);
      const parts = splitArgs(rawArgs);
      if (parts.length !== signature.parameters.length) {
        parseError(
          line,
          "Expected concrete arguments matching the function signature.",
        );
      }
      const scalar = (text: string) =>
        exampleScalar(text, line.line, constants);
      const args = signature.parameters.map(({ type }, index) =>
        recordValue(parts[index] ?? "", line.line, type, scalar)
      );
      properties.push({
        line: line.line,
        args,
        condition: parse(rewritten, line.line, new Set(["result"])),
      });
    } else {
      parseError(line, "Expected simulation setup followed by properties.");
    }
  }
  if (!properties.length) {
    parseError(heading, "Simulation needs a property.");
  }
  return {
    line: heading.line,
    seeds,
    start,
    clock: timestamp ?? 0,
    fixtures,
    properties,
  };
}

interface ResolvedProperty {
  line: number;
  args: IntegerValue[];
  inputs: Record<string, IntegerValue>;
  condition: Expression;
}

interface ResolvedBlock {
  simulation: IntegerSimulation;
  properties: ResolvedProperty[];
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

async function resolveBlock(
  path: string,
  spec: Spec,
  records: RecordShapes,
  simulation: IntegerSimulation,
): Promise<ResolvedBlock> {
  const resolveCell = async (
    value: IntegerCell,
    line: number,
  ): Promise<IntegerValue> =>
    fileCell(value)
      ? { bytes: [...await readFixtureBytes(path, value.fixturePath[0], line)] }
      : value;
  const properties: ResolvedProperty[] = [];
  for (const property of simulation.properties) {
    const args = await Promise.all(
      property.args.map((cell) => resolveCell(cell, property.line)),
    );
    const entries = spec.signature.parameters.map(({ name, type }, index) => {
      const value = args[index];
      if (!valid(value, type, records) || value === undefined) {
        throw new VerificationError(
          "simulate",
          `Invalid portable simulation value for ${name}.`,
          property.line,
        );
      }
      return [name, value] as const;
    });
    properties.push({
      line: property.line,
      args,
      inputs: Object.fromEntries(entries),
      condition: property.condition,
    });
  }
  return { simulation, properties };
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
        flattened(inputs).map(([name, value]) => [
          name,
          isBytes(value) ? byteWitness(value) : value,
        ]),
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
  for (const property of block.properties) {
    if (!satisfiesInvariant(spec, width, constraints, property.inputs)) {
      return simFailure(
        block.simulation.start,
        property.line,
        "Simulation input violates a record invariant.",
        property.inputs,
      );
    }
    const names = new Map(
      flattened(property.inputs).map((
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
        property.line,
        "Simulation input violates a Given clause.",
        property.inputs,
      );
    }
  }
}

function runnerCode(
  spec: Spec,
  runnerModule: string,
  blocks: ResolvedBlock[],
): string {
  const specs = blocks.map((block) =>
    `{ seeds: ${block.simulation.seeds}, calls: [${
      block.properties.map((p) =>
        `() => invoke(${p.args.map(generate).join(", ")})`
      ).join(", ")
    }] }`
  );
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

function checkValues(
  spec: Spec,
  width: number,
  seed: bigint,
  properties: ResolvedProperty[],
  values: IntegerValue[],
): Diagnostic | undefined {
  const optional = optionType(spec.signature.returns);
  for (const [index, property] of properties.entries()) {
    const value = values[index];
    if (value === undefined) {
      return simFailure(
        seed,
        property.line,
        "Integer simulation call had no result.",
        property.inputs,
      );
    }
    const names = new Map<string, ReturnType<typeof decodeValue>>();
    if (optional) names.set("result#present", value !== null);
    const prefix = optional ? "result#payload." : "result.";
    if (value !== null && typeof value === "object" && !isBytes(value)) {
      for (const [field, item] of Object.entries(value)) {
        names.set(prefix + field, decodeValue(item));
      }
    } else if (value !== null) names.set("result", decodeValue(value));
    try {
      if (
        evaluateInteger(property.condition, names, spec.overflow, width) !==
          true
      ) {
        return simFailure(
          seed,
          property.line,
          "Integer simulation property failed.",
          property.inputs,
          value,
        );
      }
    } catch (error) {
      return simFailure(
        seed,
        property.line,
        error instanceof Error ? error.message : String(error),
        property.inputs,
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
      block.properties,
      output.first,
    );
    if (firstFail) return { simulations: checked, failure: firstFail };
    if (output.divergent) {
      const seed = block.simulation.start + BigInt(output.divergent.seedIndex);
      const nextFail = checkValues(
        spec,
        width,
        seed,
        block.properties,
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
