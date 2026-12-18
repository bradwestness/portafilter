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
  type IntegerValue,
  integerWidth,
  optionType,
} from "./expression.ts";

const tick = String.fromCharCode(96);
const literal = String
  .raw`-?(?:0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|\d+(?:_\d+)*)`;
const range = new RegExp(
  `^${tick}([A-Za-z_][\\w]*)${tick}: (int|i32|i64|bytes)\\((${literal})\\.\\.=(${literal})\\)$`,
);

function number(text: string): bigint {
  const value = text.replaceAll("_", "");
  return value.startsWith("-") ? -BigInt(value.slice(1)) : BigInt(value);
}

function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

function rangeEntry(
  entry: string,
  type: string,
  heading: SourceLine,
): IntegerFuzz["ranges"][number] {
  const [, variable, generator, start, end] = range.exec(entry) ?? [];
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
  const min = number(start);
  const max = number(end);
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

export function parseIntegerFuzz(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  parse: (text: string, line: number, names: ReadonlySet<string>) => Expression,
): IntegerFuzz {
  const [, count, generators] =
    /^#### Fuzz \((\d+) runs, (.+)\)$/.exec(heading.text) ?? [];
  const runs = Number(count);
  const entries = generators?.split(/,\s*/) ?? [];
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
    rangeEntry(entries[index] ?? "", type, heading)
  );
  const variables = ranges.map(({ variable }) => variable);
  if (
    new Set(variables).size !== ranges.length ||
    runs === 1 && ranges.some(({ min, max }) => min !== max)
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
      return {
        seed,
        block,
        args: block.ranges.map(({ kind, min, max }) => {
          state = BigInt.asUintN(
            64,
            state * 6364136223846793005n + 1442695040888963407n,
          );
          const integer = seed === 0
            ? min
            : seed === 1
            ? max
            : min + state % (max - min + 1n);
          if (kind === "int") return integer.toString();
          return {
            bytes: Array.from({ length: Number(integer) }, () => {
              state = BigInt.asUintN(
                64,
                state * 6364136223846793005n + 1442695040888963407n,
              );
              return Number(state >> 56n);
            }),
          };
        }),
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
  if (value === undefined || typeof value === "object" && !isBytes(value)) {
    throw new VerificationError(
      "scenario",
      "Expected a scalar or byte generator.",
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

function inputsFor(run: FuzzRun): Record<string, string | boolean> {
  return Object.fromEntries([...generated(run)].map(([name, value]) => [
    name,
    isBytes(value)
      ? byteWitness(value)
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
      actual: isBytes(actual) ? byteWitness(actual) : actual,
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
    if (value !== null && typeof value === "object" && !isBytes(value)) {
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
