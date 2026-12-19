import { arrayElement, arrayWitness, isArray } from "./arrays.ts";
import { byteWitness, isBytes } from "./bytes.ts";
import {
  type Diagnostic,
  type Signature,
  type Spec,
  VerificationError,
} from "../model.ts";
import type { SourceLine } from "../spec-blocks.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import {
  type Expression,
  type IntegerFuzz,
  type IntegerFuzzRange,
  type IntegerValue,
  integerWidth,
  optionType,
} from "./expression.ts";

const tick = String.fromCharCode(96);
const literal = String
  .raw`-?(?:0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|\d+(?:_\d+)*)`;
const bound = String.raw`(?:${literal}|[A-Za-z_][\w]*)`;
const scalarRange = new RegExp(
  `^${tick}([A-Za-z_][\\w]*)${tick}: (int|i32|i64|bytes)\\((${bound})\\.\\.=(${bound})\\)$`,
);
const bufRange = new RegExp(
  `^${tick}([A-Za-z_][\\w]*)${tick}: buf\\((${bound})\\.\\.=(${bound}),\\s*(${bound})\\.\\.=(${bound})\\)$`,
);
const exactLit = new RegExp(`^${literal}$`);

function boundNumber(
  text: string,
  constants: ReadonlyMap<string, Expression>,
  heading: SourceLine,
): bigint {
  const constant = constants.get(text);
  if (constant) {
    if (constant.kind !== "integer") {
      parseError(heading, `Fuzz bound constant ${text} must be an integer.`);
    }
    return BigInt(constant.value);
  }
  if (!exactLit.test(text)) {
    parseError(heading, `Unknown fuzz bound ${text}.`);
  }
  const value = text.replaceAll("_", "");
  return value.startsWith("-") ? -BigInt(value.slice(1)) : BigInt(value);
}

function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

function splitGenerators(text: string): string[] {
  const entries: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      entries.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) entries.push(tail);
  return entries;
}

function parseBufEntry(
  entry: string,
  type: string,
  heading: SourceLine,
  constants: ReadonlyMap<string, Expression>,
): IntegerFuzzRange | undefined {
  const match = bufRange.exec(entry);
  if (!match) return undefined;
  const [, variable, lenLo, lenHi, valLo, valHi] = match;
  const elem = arrayElement(type);
  const element = type === "bytes" ? "u8" : elem;
  if (
    !variable || !element || variable === "result" || lenLo === undefined ||
    lenHi === undefined || valLo === undefined || valHi === undefined
  ) {
    return parseError(
      heading,
      "buf(...) requires an Array<i32>, Array<i64>, or bytes parameter.",
    );
  }
  const lenMin = boundNumber(lenLo, constants, heading);
  const lenMax = boundNumber(lenHi, constants, heading);
  const valMin = boundNumber(valLo, constants, heading);
  const valMax = boundNumber(valHi, constants, heading);
  const elemWidth = element === "i32" ? 32 : element === "i64" ? 64 : undefined;
  const valFits = elemWidth
    ? BigInt.asIntN(elemWidth, valMin) === valMin &&
      BigInt.asIntN(elemWidth, valMax) === valMax
    : valMin >= 0n && valMax <= 255n;
  if (
    lenMin < 0n || lenMin > lenMax || lenMax > 4096n || valMin > valMax ||
    !valFits
  ) {
    return parseError(
      heading,
      "buf(...) bounds must fit length 0..=4096 and element width.",
    );
  }
  return { variable, kind: "buf", lenMin, lenMax, valMin, valMax, element };
}

function rangeEntry(
  entry: string,
  type: string,
  heading: SourceLine,
  constants: ReadonlyMap<string, Expression>,
): IntegerFuzzRange {
  const buf = parseBufEntry(entry, type, heading, constants);
  if (buf) return buf;
  const [, variable, generator, start, end] = scalarRange.exec(entry) ?? [];
  const width = integerWidth(type);
  const bytes = generator === "bytes";
  if (
    !variable || start === undefined || end === undefined ||
    (bytes ? type !== "bytes" : !width) || variable === "result"
  ) {
    return parseError(
      heading,
      "Expected a generator matching each portable parameter.",
    );
  }
  const min = boundNumber(start, constants, heading);
  const max = boundNumber(end, constants, heading);
  const fits = bytes
    ? min >= 0n && max <= 4096n
    : !!width && BigInt.asIntN(width, min) === min &&
      BigInt.asIntN(width, max) === max;
  if (min > max || !fits) {
    return parseError(
      heading,
      "Fuzz range must fit its signed width or the byte length bound.",
    );
  }
  return { variable, kind: bytes ? "bytes" : "int", min, max };
}

function hasMultipleEndpoints(range: IntegerFuzzRange): boolean {
  return range.kind === "buf"
    ? range.lenMin !== range.lenMax || range.valMin !== range.valMax
    : range.min !== range.max;
}

export function parseIntegerFuzz(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  parse: (text: string, line: number, names: ReadonlySet<string>) => Expression,
  constants: ReadonlyMap<string, Expression> = new Map(),
): IntegerFuzz {
  const [, count, generators] =
    /^#### Fuzz \((\d+) runs, (.+)\)$/.exec(heading.text) ?? [];
  const runs = Number(count);
  const entries = generators ? splitGenerators(generators) : [];
  if (
    !Number.isInteger(runs) || runs < 1 || runs > 10_000 || !lines.length ||
    entries.length !== signature.parameters.length
  ) {
    return parseError(
      heading,
      "Expected fuzz runs, one generator per parameter, and at least one property.",
    );
  }
  const ranges = signature.parameters.map(({ type }, index) =>
    rangeEntry(entries[index] ?? "", type, heading, constants)
  );
  const variables = ranges.map(({ variable }) => variable);
  if (
    new Set(variables).size !== ranges.length ||
    runs === 1 && ranges.some(hasMultipleEndpoints)
  ) {
    return parseError(
      heading,
      "Expected unique generator names and enough runs to cover range endpoints.",
    );
  }
  const call = new RegExp(
    `\\b${signature.name}\\s*\\(\\s*${variables.join("\\s*,\\s*")}\\s*\\)`,
    "g",
  );
  const names = new Set([...variables, "result"]);
  const properties = lines.map((line) => {
    const [prefix, expression, suffix, ...rest] = line.text.split(tick);
    if (prefix !== "- " || !expression || suffix !== "" || rest.length) {
      return parseError(line, "Expected a quoted integer fuzz property.");
    }
    return {
      line: line.line,
      condition: parse(expression.replaceAll(call, "result"), line.line, names),
    };
  });
  return { runs, line: heading.line, ranges, properties };
}

interface FuzzRun {
  seed: number;
  args: IntegerValue[];
  block: IntegerFuzz;
}

function stepLcg(state: bigint): bigint {
  return BigInt.asUintN(
    64,
    state * 6364136223846793005n + 1442695040888963407n,
  );
}

function generateRangeValue(
  range: IntegerFuzzRange,
  seed: number,
  nextState: () => bigint,
): IntegerValue {
  if (range.kind === "buf") {
    const lenState = nextState();
    const len = seed === 0
      ? range.lenMin
      : seed === 1
      ? range.lenMax
      : range.lenMin + lenState % (range.lenMax - range.lenMin + 1n);
    const span = range.valMax - range.valMin + 1n;
    const values = Array.from({ length: Number(len) }, () => {
      const valState = nextState();
      return seed === 0
        ? range.valMin
        : seed === 1
        ? range.valMax
        : range.valMin + valState % span;
    });
    return range.element === "u8"
      ? { bytes: values.map(Number) }
      : { array: values.map((v) => v.toString()) };
  }
  const s = nextState();
  const integer = seed === 0
    ? range.min
    : seed === 1
    ? range.max
    : range.min + s % (range.max - range.min + 1n);
  if (range.kind === "int") return integer.toString();
  return {
    bytes: Array.from(
      { length: Number(integer) },
      () => Number(nextState() >> 56n),
    ),
  };
}

export function fuzzRuns(blocks: IntegerFuzz[]): FuzzRun[] {
  if (blocks.reduce((total, { runs }) => total + runs, 0) > 10_000) {
    throw new VerificationError(
      "scenario",
      "An integer function may execute at most 10000 fuzz runs.",
    );
  }
  return blocks.flatMap((block) =>
    Array.from({ length: block.runs }, (_, seed) => {
      let state = BigInt(seed);
      const next = () => {
        state = stepLcg(state);
        return state;
      };
      return {
        seed,
        block,
        args: block.ranges.map((range) =>
          generateRangeValue(range, seed, next)
        ),
      };
    })
  );
}

export function checkFuzzInputs(
  spec: Spec,
  width: number,
  runs: FuzzRun[],
): Diagnostic | undefined {
  for (const run of runs) {
    const argumentsByName = new Map(
      spec.signature.parameters.map(({ name }, index) => [
        name,
        fuzzValue(run.args[index]),
      ]),
    );
    if (
      spec.integers?.requires.some(({ condition }) =>
        evaluateInteger(condition, argumentsByName, spec.overflow, width) !==
          true
      )
    ) {
      return failure(
        run,
        run.block.line,
        "Generated fuzz input violates a Given clause.",
      );
    }
  }
}

function fuzzValue(value: IntegerValue | undefined) {
  if (
    value === undefined ||
    (typeof value === "object" && !isBytes(value) && !isArray(value))
  ) {
    throw new VerificationError(
      "scenario",
      "Expected a scalar, byte, or buffer generator.",
    );
  }
  return decodeValue(value);
}

function generated(run: FuzzRun): Map<string, ReturnType<typeof fuzzValue>> {
  return new Map(
    run.block.ranges.map((
      { variable },
      index,
    ) => [variable, fuzzValue(run.args[index])]),
  );
}

function inputsFor(
  run: FuzzRun,
): Record<string, string | boolean | readonly string[]> {
  return Object.fromEntries([...generated(run)].map(([name, value]) => [
    name,
    isBytes(value)
      ? byteWitness(value)
      : isArray(value)
      ? arrayWitness(value)
      : typeof value === "bigint"
      ? String(value)
      : value,
  ]));
}

function failure(
  run: FuzzRun,
  line: number,
  message: string,
  actual?: IntegerValue,
): Diagnostic {
  return {
    stage: "scenario",
    severity: "error",
    line,
    message,
    witness: {
      kind: "fuzz",
      seed: run.seed,
      inputs: inputsFor(run),
      actual: isBytes(actual)
        ? byteWitness(actual)
        : isArray(actual)
        ? arrayWitness(actual)
        : actual,
    },
  };
}

export function checkIntegerFuzz(
  spec: Spec,
  width: number,
  runs: FuzzRun[],
  actual: IntegerValue[],
): { fuzz: number; failure?: Diagnostic } {
  for (const [index, run] of runs.entries()) {
    const value = actual[index];
    if (value === undefined) {
      return {
        fuzz: index,
        failure: failure(
          run,
          run.block.line,
          "Integer fuzz call had no result.",
        ),
      };
    }
    const names = generated(run);
    const optional = optionType(spec.signature.returns);
    if (optional) names.set("result#present", value !== null);
    const prefix = optional ? "result#payload." : "result.";
    if (
      value !== null && typeof value === "object" && !isBytes(value) &&
      !isArray(value)
    ) {
      for (const [field, item] of Object.entries(value)) {
        names.set(prefix + field, decodeValue(item));
      }
    } else if (value !== null) names.set("result", decodeValue(value));
    for (const property of run.block.properties) {
      try {
        if (
          evaluateInteger(property.condition, names, spec.overflow, width) ===
            true
        ) continue;
        return {
          fuzz: index,
          failure: failure(
            run,
            property.line,
            "Integer fuzz property failed.",
            value,
          ),
        };
      } catch (error) {
        return {
          fuzz: index,
          failure: failure(run, property.line, String(error), value),
        };
      }
    }
  }
  return { fuzz: runs.length };
}
