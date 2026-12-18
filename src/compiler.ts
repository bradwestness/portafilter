import { type Implementation, VerificationError } from "./model.ts";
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

export async function loadImplementation(
  temp: string,
  sourcePath: string,
): Promise<Implementation> {
  const plugin = new URL("./lower.ts", import.meta.url).href;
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
  const lowering = result.diagnostics.find(({ code }) =>
    code === "portafilter/lower"
  );
  if (!lowering) {
    throw new VerificationError(
      "tool",
      output.stderr.trim() || "Deno did not lower the implementation.",
    );
  }
  const payload = JSON.parse(lowering.message) as {
    implementation?: Implementation;
    unsupported?: string;
  };
  if (!payload.implementation) {
    const { line, col } = lowering.range.start;
    throw new VerificationError(
      "capabilities",
      payload.unsupported ?? "Unsupported implementation.",
      line,
      col + 1,
    );
  }
  return payload.implementation;
}
