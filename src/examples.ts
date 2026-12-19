import { evaluate } from "./condition.ts";
import { bind } from "./domain.ts";
import {
  type Diagnostic,
  type Example,
  type Spec,
  type Value,
  VerificationError,
} from "./model.ts";
import { run } from "./process.ts";

export function equals(actual: Value, expected: Value): boolean {
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return Array.isArray(actual) && Array.isArray(expected) &&
      actual.length === expected.length &&
      actual.every((item, index) => item === expected[index]);
  }
  if (
    actual === null || expected === null || typeof actual !== "object" ||
    typeof expected !== "object"
  ) {
    return actual === expected;
  }
  const entries = Object.entries(expected);
  return Object.keys(actual).length === entries.length &&
    entries.every(([key, value]) =>
      Object.hasOwn(actual, key) &&
      (actual as Readonly<Record<string, unknown>>)[key] === value
    );
}

const ansiColor = new RegExp(
  String.fromCharCode(27) + String.raw`\[[0-9;]*m`,
  "g",
);

const flags = ["--no-config", "--no-npm", "--no-remote"];

export async function checkSnapshot(temp: string, path: string): Promise<void> {
  const config = `${temp}/snapshot-check.json`;
  await Deno.writeTextFile(config, '{"compilerOptions":{"checkJs":true}}');
  const checked = await run("deno", [
    "check",
    "--config",
    config,
    "--no-npm",
    "--no-remote",
    path,
  ]);
  if (!checked.success) {
    throw new VerificationError(
      "check",
      checked.stderr.replace(ansiColor, "").replaceAll(temp, ".").trim() ||
        "Deno could not type-check the snapshot.",
    );
  }
}

export async function prepareRunner(
  temp: string,
  name: string,
  source: string,
): Promise<string> {
  const runner = `${temp}/${name}.ts`;
  await Deno.writeTextFile(runner, source);
  await checkSnapshot(temp, runner);
  return runner;
}

export async function executeRunner<T>(
  temp: string,
  runner: string,
): Promise<T> {
  const output = await run("deno", ["run", ...flags, "--no-prompt", runner]);
  if (!output.success) {
    throw new VerificationError(
      "scenario",
      output.stderr.replaceAll(temp, ".").trim() ||
        "Deno could not run the snapshot.",
    );
  }
  try {
    return JSON.parse(output.stdout) as T;
  } catch {
    throw new VerificationError(
      "scenario",
      "The snapshot did not return a JSON result.",
    );
  }
}

export function exampleRunner(
  name: string,
  module: string,
  examples: Pick<Example, "args">[],
): string {
  const cases = examples.map(({ args }) =>
    `runCase(${args.map((value) => JSON.stringify(value)).join(", ")})`
  );
  return [
    `import { ${name} as runCase } from ${
      JSON.stringify(`./modules/${module}`)
    };`,
    `console.log(JSON.stringify([${cases.join(", ")}]));`,
  ].join("\n");
}

export function checkExamples(
  spec: Spec,
  examples: Example[],
  results: Value[],
  kind: "example" | "fsm",
  matches = equals,
): { checked: number; failure?: Diagnostic } {
  for (const [index, example] of examples.entries()) {
    const actual = results[index];
    const inputs = bind(spec.signature, example.args);
    if (!spec.given.every((condition) => evaluate(condition, inputs))) {
      return {
        checked: index,
        failure: {
          stage: "scenario",
          severity: "error",
          line: example.line,
          message: "Example input violates a Given clause.",
        },
      };
    }
    if (actual === undefined || !matches(actual, example.expected)) {
      return {
        checked: index,
        failure: {
          stage: "scenario",
          severity: "error",
          line: example.line,
          message: kind === "fsm"
            ? "State machine transition does not match."
            : "Example return value does not match.",
          witness: {
            kind,
            seed: example.seed,
            inputs,
            actual,
            expected: example.expected,
          },
        },
      };
    }
  }
  return { checked: examples.length };
}
