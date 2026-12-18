import { loadImplementation } from "./compiler.ts";
import { checkExamples, runExamples } from "./examples.ts";
import {
  type Diagnostic,
  type Implementation,
  type Spec,
  VerificationError,
} from "./model.ts";
import { prove } from "./proof.ts";
import { parseSpec } from "./spec.ts";
import { collectSpecs, specSuffix } from "./workspace.ts";

export interface VerificationReport {
  schema_version: "verifiedmark-report/0.2";
  tool: { name: "portafilter"; version: string };
  passed: boolean;
  stage: Diagnostic["stage"] | "ok";
  summary: {
    specs_checked: number;
    proofs_proved: number;
    examples_checked: number;
  };
  diagnostics: Diagnostic[];
}

const version = "0.1.0";

function validateSignature(spec: Spec, implementation: Implementation): void {
  const expected = spec.signature;
  const actual = implementation.signature;
  if (
    expected.name !== actual.name || expected.parameter !== actual.parameter ||
    expected.returns !== actual.returns
  ) {
    throw new VerificationError(
      "check",
      "The spec signature must match the named export.",
    );
  }
}

function validatePermissions(spec: Spec, implementation: Implementation): void {
  if (
    spec.permission === "pure" &&
    [
      implementation.otherwise,
      ...implementation.cases.map(({ value }) => value),
    ]
      .some((value) => typeof value === "object")
  ) {
    throw new VerificationError(
      "capabilities",
      "Constructing a record requires the alloc capability.",
    );
  }
}

async function verifySpec(
  path: string,
  report: VerificationReport,
): Promise<void> {
  const implementationPath = path.slice(0, -".v.md".length);
  let temp: string | undefined;
  let target: string | undefined;
  try {
    const spec = parseSpec(await Deno.readTextFile(path));
    target = spec.signature.name;
    const source = await Deno.readTextFile(implementationPath);
    temp = await Deno.makeTempDir({ prefix: "portafilter-" });
    const snapshot = `${temp}/implementation.ts`;
    await Deno.writeTextFile(snapshot, source);

    const implementation = await loadImplementation(temp, snapshot);
    validateSignature(spec, implementation);
    validatePermissions(spec, implementation);
    const actual = await runExamples(temp, spec);
    const proof = await prove(spec, implementation);
    report.summary.proofs_proved += proof.proved;
    if (proof.failure) {
      report.diagnostics.push({ ...proof.failure, spec: path, target });
      return;
    }
    const examples = checkExamples(spec, actual);
    report.summary.examples_checked += examples.checked;
    if (examples.failure) {
      report.diagnostics.push({ ...examples.failure, spec: path, target });
    }
  } catch (error) {
    const diagnostic = toDiagnostic(error);
    const isImplementation = diagnostic.stage === "check" ||
      diagnostic.stage === "capabilities";
    report.diagnostics.push({
      ...diagnostic,
      message: temp
        ? diagnostic.message.replaceAll(temp, ".")
        : diagnostic.message,
      spec: path,
      file: isImplementation ? implementationPath : undefined,
      target,
    });
  } finally {
    if (temp) await Deno.remove(temp, { recursive: true });
  }
}

function toDiagnostic(error: unknown): Diagnostic {
  const issue = error instanceof VerificationError
    ? error
    : new VerificationError(
      "tool",
      error instanceof Error ? error.message : String(error),
    );
  return {
    stage: issue.stage,
    severity: "error",
    message: issue.message,
    line: issue.line,
    column: issue.column,
  };
}

/** Verify specs discovered under the provided files or directories. */
export async function verify(
  paths: readonly string[],
): Promise<VerificationReport> {
  const report: VerificationReport = {
    schema_version: "verifiedmark-report/0.2",
    tool: { name: "portafilter", version },
    passed: true,
    stage: "ok",
    summary: { specs_checked: 0, proofs_proved: 0, examples_checked: 0 },
    diagnostics: [],
  };
  const specs = new Set<string>();
  for (const path of paths) {
    try {
      for (const spec of await collectSpecs(path)) specs.add(spec);
    } catch (error) {
      report.diagnostics.push({ ...toDiagnostic(error), spec: path });
    }
  }
  if (specs.size === 0 && report.diagnostics.length === 0) {
    report.diagnostics.push({
      severity: "error",
      stage: "check",
      message: `No ${specSuffix} specifications found.`,
    });
  }
  for (const path of [...specs].sort()) {
    report.summary.specs_checked++;
    await verifySpec(path, report);
  }
  report.stage = report.diagnostics.at(0)?.stage ?? "ok";
  report.passed = report.diagnostics.length === 0;
  return report;
}
