import { evaluate } from "./condition.ts";
import {
  type Diagnostic,
  type Spec,
  type Value,
  VerificationError,
} from "./model.ts";
import { run } from "./process.ts";

function equals(actual: Value, expected: Value): boolean {
  if (typeof actual !== "object" || typeof expected !== "object") {
    return actual === expected;
  }
  const entries = Object.entries(expected);
  return Object.keys(actual).length === entries.length &&
    entries.every(([key, value]) =>
      Object.hasOwn(actual, key) && actual[key] === value
    );
}

/** Type-check and run the implementation snapshot in a fresh Deno process with no host grants. */
export async function runExamples(temp: string, spec: Spec): Promise<Value[]> {
  const runner = `${temp}/examples.ts`;
  const inputs = spec.examples.map(({ input }) => input);
  await Deno.writeTextFile(
    runner,
    [
      `import { ${spec.signature.name} as runCase } from "./implementation.ts";`,
      `console.log(JSON.stringify(${
        JSON.stringify(inputs)
      }.map((value: number) => runCase(value))));`,
    ].join("\n"),
  );
  const output = await run("deno", [
    "run",
    "--check",
    "--no-config",
    "--no-npm",
    "--no-remote",
    "--no-prompt",
    runner,
  ]);
  if (!output.success) {
    const error = output.stderr.replaceAll(temp, ".").trim();
    throw new VerificationError(
      "check",
      error || "Deno could not check the implementation.",
    );
  }
  return JSON.parse(output.stdout) as Value[];
}

export function checkExamples(
  spec: Spec,
  results: Value[],
): { checked: number; failure?: Diagnostic } {
  for (const [index, example] of spec.examples.entries()) {
    const actual = results[index];
    if (!spec.given.every((condition) => evaluate(condition, example.input))) {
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
    if (actual === undefined || !equals(actual, example.expected)) {
      return {
        checked: index,
        failure: {
          stage: "scenario",
          severity: "error",
          line: example.line,
          message: "Example return value does not match.",
          witness: actual === undefined ? undefined : {
            kind: "example",
            inputs: { [spec.signature.parameter]: example.input },
            actual,
            expected: example.expected,
          },
        },
      };
    }
  }
  return { checked: spec.examples.length };
}
