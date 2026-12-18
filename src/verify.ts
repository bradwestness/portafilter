import { checkFuzz, fuzzInputs } from "./fuzz.ts";
import { nativeSuite, validateNativeSuite } from "./native-tests.ts";
import { parseCore } from "./core/document.ts";
import { resolveCases } from "./cases.ts";
import {
  checkExamples,
  exampleRunner,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import { loadGraph, type Unit } from "./graph.ts";
import { machineExamples } from "./machine.ts";
import {
  type Diagnostic,
  type Spec,
  type Value,
  VerificationError,
} from "./model.ts";
import { prove } from "./proof.ts";
import { runEffects } from "./scenarios.ts";
import { readSpec } from "./workspace-spec.ts";
import { collectSpecs, modulePaths } from "./workspace.ts";

export interface VerificationReport {
  schema_version: "verifiedmark-report/0.2";
  profile: "verifiedmark-ts/0.1";
  tool: { name: "portafilter"; version: string };
  passed: boolean;
  stage: Diagnostic["stage"] | "ok";
  summary: {
    specs_checked: number;
    proofs_proved: number;
    examples_checked: number;
    state_machines_verified?: number;
    fuzz_runs?: number;
    simulations_run?: number;
  };
  diagnostics: Diagnostic[];
  extensions: {
    core_baseline: "verifiedmark-core/0.2";
    core_conformance: "partial";
    scenarios_checked?: number;
    expected_failures?: number;
    native_tests_checked?: number;
  };
}

const version = "0.1.0";

async function verifyUnit(
  temp: string,
  unit: Unit,
  index: number,
  report: VerificationReport,
  native = false,
): Promise<Diagnostic | undefined> {
  const scenarios = machineExamples(unit);
  const fuzz = fuzzInputs(unit.spec.fuzz);
  const examples = [
    ...unit.spec.examples,
    ...await resolveCases(unit.path, unit.spec.cases),
  ];
  const contents = exampleRunner(unit.spec.signature.name, unit.basename, [
    ...examples,
    ...scenarios,
    ...fuzz,
  ]);
  const runner = await prepareRunner(temp, `checks-${index}`, contents);

  const proof = await prove(unit);
  report.summary.proofs_proved += proof.proved;
  if (proof.failure) return proof.failure;
  const actual = await executeRunner<Value[]>(temp, runner);
  const examplesResult = checkExamples(
    unit.spec,
    examples,
    actual.slice(0, examples.length),
    "example",
  );
  if (native) {
    report.extensions.native_tests_checked =
      (report.extensions.native_tests_checked ?? 0) + examplesResult.checked;
  } else report.summary.examples_checked += examplesResult.checked;
  if (examplesResult.failure) return examplesResult.failure;
  if (scenarios.length) {
    const machine = checkExamples(
      unit.spec,
      scenarios,
      actual.slice(examples.length, examples.length + scenarios.length),
      "fsm",
    );
    if (machine.failure) return machine.failure;
    report.summary.state_machines_verified =
      (report.summary.state_machines_verified ?? 0) + 1;
  }
  if (fuzz.length) {
    const result = checkFuzz(
      unit.spec.signature,
      unit.spec.given,
      fuzz,
      actual.slice(examples.length + scenarios.length),
    );
    report.summary.fuzz_runs = (report.summary.fuzz_runs ?? 0) + result.checked;
    return result.failure;
  }
}

async function verifySpec(
  path: string,
  report: VerificationReport,
  checked: Set<string>,
): Promise<void> {
  if (checked.has(path)) return;
  let temp: string | undefined;
  let active = path;
  let target: string | undefined;
  let expected: Spec["expectFailure"];
  const start = report.diagnostics.length;
  try {
    const markdown = await Deno.readTextFile(path);
    const core = parseCore(markdown);
    const suite = core.sections.includes("Tests")
      ? await nativeSuite(path, markdown, core)
      : undefined;
    const spec = suite?.spec ?? await readSpec(path);
    expected = spec.expectFailure;
    target = spec.signature.name;
    temp = await Deno.makeTempDir({ prefix: "portafilter-" });
    if (spec.scenarios.length || spec.simulations.length) {
      await verifyEffects(temp, path, spec, report);
      checked.add(path);
      return;
    }
    const units = await loadGraph(path, temp, spec, suite?.source);
    for (const [index, unit] of units.entries()) {
      if (checked.has(unit.path)) continue;
      active = unit.path;
      target = unit.spec.signature.name;
      report.summary.specs_checked++;
      const native = !!suite && unit.path === path;
      if (native && suite) validateNativeSuite(unit, suite);
      const failure = await verifyUnit(temp, unit, index, report, native);
      if (failure) {
        report.diagnostics.push({ ...failure, spec: active, target });
        return;
      }
      checked.add(unit.path);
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
      spec: active,
      file: isImplementation ? modulePaths(active).artifact : undefined,
      target,
    });
  } finally {
    if (expected) matchExpected(report, start, expected, path);
    if (temp) await Deno.remove(temp, { recursive: true });
  }
}

async function verifyEffects(
  temp: string,
  path: string,
  spec: Spec,
  report: VerificationReport,
): Promise<void> {
  report.summary.specs_checked++;
  const result = await runEffects(temp, path, spec);
  if (spec.scenarios.length) {
    report.extensions.scenarios_checked =
      (report.extensions.scenarios_checked ?? 0) + result.scenarios;
  }
  if (spec.simulations.length) {
    report.summary.simulations_run = (report.summary.simulations_run ?? 0) +
      result.simulations;
  }
  if (result.failure) {
    report.diagnostics.push({
      ...result.failure,
      spec: path,
      target: spec.signature.name,
    });
  }
}

function matchExpected(
  report: VerificationReport,
  start: number,
  expected: NonNullable<Spec["expectFailure"]>,
  spec: string,
): void {
  const failure = report.diagnostics[start];
  if (
    failure?.spec === spec && failure.stage === expected.stage &&
    failure.message.includes(expected.contains ?? "")
  ) {
    report.diagnostics.splice(start, 1);
    report.extensions.expected_failures =
      (report.extensions.expected_failures ?? 0) + 1;
  } else {
    report.diagnostics.push({
      severity: "error",
      stage: "check",
      spec,
      message: `Expected a ${expected.stage} failure${
        expected.contains ? ` containing ${expected.contains}` : ""
      }.`,
    });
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
    profile: "verifiedmark-ts/0.1",
    tool: { name: "portafilter", version },
    passed: true,
    stage: "ok",
    summary: { specs_checked: 0, proofs_proved: 0, examples_checked: 0 },
    diagnostics: [],
    extensions: {
      core_baseline: "verifiedmark-core/0.2",
      core_conformance: "partial",
    },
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
      message: "No .ts.v.md or .js.v.md specifications found.",
    });
  }
  const checked = new Set<string>();
  for (const path of [...specs].sort()) await verifySpec(path, report, checked);
  report.stage = report.diagnostics.at(0)?.stage ?? "ok";
  report.passed = report.diagnostics.length === 0;
  return report;
}
