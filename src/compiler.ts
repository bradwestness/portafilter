import {
  type IntegerModule,
  pluginName as integerPlugin,
} from "./integer/lower.ts";
import {
  type EffectImplementation,
  pluginName as effectPlugin,
} from "./lower-effects.ts";
import {
  pluginName as testsPlugin,
  type TestModuleInfo,
} from "./lower-tests.ts";
import { pluginName as purePlugin } from "./lower.ts";
import { type Module, VerificationError } from "./model.ts";
import { run } from "./process.ts";

interface LowerDiagnostic {
  code: string;
  message: string;
  range: { start: { line: number; col: number } };
}

interface LintOutput {
  diagnostics: LowerDiagnostic[];
  errors: { message: string }[];
}

function lintPayload(stdout: string): LintOutput {
  try {
    const result = JSON.parse(stdout) as LintOutput;
    if (Array.isArray(result.diagnostics) && Array.isArray(result.errors)) {
      return result;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) {
      throw error;
    }
  }
  throw new VerificationError(
    "tool",
    "Deno did not produce a compiler report.",
  );
}

interface Payload {
  module?: Module;
  effects?: EffectImplementation;
  integers?: IntegerModule;
  tests?: TestModuleInfo;
  unsupported?: string;
}

async function lower(
  temp: string,
  sourcePath: string,
  kind: "pure" | "effects" | "integer" | "tests",
): Promise<Payload> {
  const extension = import.meta.url.endsWith(".js") ? "js" : "ts";
  const filename = {
    pure: "lower",
    effects: "lower-effects",
    integer: "integer/lower",
    tests: "lower-tests",
  }[kind];
  const plugin = new URL(`./${filename}.${extension}`, import.meta.url).href;
  const config = `${temp}/lower.json`;
  await Deno.writeTextFile(
    config,
    JSON.stringify({
      lint: {
        rules: { tags: [], include: ["no-debugger"] },
        plugins: [plugin],
      },
    }),
  );
  const output = await run("deno", [
    "lint",
    "--config",
    config,
    "--json",
    sourcePath,
  ]);
  if (!output.stdout.trim()) {
    throw new VerificationError(
      "tool",
      output.stderr.trim() || "Deno could not run the compiler.",
    );
  }

  const result = lintPayload(output.stdout);
  const firstError = result.errors[0];
  if (firstError) {
    throw new VerificationError(
      "check",
      firstError.message.replaceAll(sourcePath, "implementation"),
    );
  }
  const code = `${
    {
      pure: purePlugin,
      effects: effectPlugin,
      integer: integerPlugin,
      tests: testsPlugin,
    }[kind]
  }/lower`;
  const reports = result.diagnostics.filter((diagnostic) =>
    diagnostic.code === code
  );
  const payloads = reports.map((diagnostic) => ({
    payload: JSON.parse(diagnostic.message) as Payload,
    start: diagnostic.range.start,
  }));
  const failure = payloads.find(({ payload }) => payload.unsupported);
  if (failure) {
    throw new VerificationError(
      "capabilities",
      failure.payload.unsupported ?? "Unsupported implementation.",
      failure.start.line,
      failure.start.col + 1,
    );
  }
  const lowered = payloads[0]?.payload;
  if (!lowered) {
    throw new VerificationError(
      "tool",
      output.stderr.trim() || "Deno did not lower the implementation.",
    );
  }
  return lowered;
}

export async function loadImplementation(
  temp: string,
  path: string,
): Promise<Module> {
  const result = await lower(temp, path, "pure");
  if (!result.module) {
    throw new VerificationError("tool", "Deno did not return a pure module.");
  }
  return result.module;
}

export async function loadScenarioImplementation(
  temp: string,
  path: string,
): Promise<EffectImplementation> {
  const result = await lower(temp, path, "effects");
  if (!result.effects) {
    throw new VerificationError(
      "tool",
      "Deno did not return a scenario signature.",
    );
  }
  return result.effects;
}

export async function loadIntegerImplementation(
  temp: string,
  path: string,
): Promise<IntegerModule> {
  const result = await lower(temp, path, "integer");
  if (!result.integers) {
    throw new VerificationError(
      "tool",
      "Deno did not return integer functions.",
    );
  }
  return result.integers;
}

export async function loadTestImplementation(
  temp: string,
  path: string,
): Promise<TestModuleInfo> {
  const result = await lower(temp, path, "tests");
  if (!result.tests) {
    throw new VerificationError("tool", "Deno did not return test functions.");
  }
  return result.tests;
}
