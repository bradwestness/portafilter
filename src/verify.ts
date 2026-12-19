import { checkScalarBudget } from "./budget.ts";
import { type ForeignAttestation, indexAttestations } from "./attestations.ts";
import { sha256Digest } from "./blake3.ts";
import { isEffectDocument } from "./effect-sequence.ts";
import { verifyIntegers } from "./integer/verify.ts";
import { checkFuzz, fuzzInputs } from "./fuzz.ts";
import { runNativeSuite } from "./native-tests.ts";
import { failureSection, parseCore } from "./core/document.ts";
import { resolveCases } from "./cases.ts";
import {
  checkExamples,
  exampleRunner,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import { loadGraph, type Unit } from "./graph.ts";
import {
  checkMachineTerminal,
  machineExamples,
  machineMatches,
} from "./machine.ts";
import {
  type Diagnostic,
  type Spec,
  type SpecDocument,
  type Value,
  VerificationError,
} from "./model.ts";
import { prove } from "./proof.ts";
import { runEffects } from "./scenarios.ts";
import { readMarkdown } from "./read-spec.ts";
import { readSpec } from "./workspace-spec.ts";
import { parseFailureExpectation } from "./spec.ts";
import { assertInterface } from "./interfaces.ts";
import { checkSequences } from "./sequence.ts";
import { collectSpecs, modulePaths, workspaceRoot } from "./workspace.ts";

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
  digests?: Record<string, string>;
  extensions: {
    core_baseline: "verifiedmark-core/0.2";
    core_conformance: "partial";
    scenarios_checked?: number;
    sequences_checked?: number;
    expected_failures?: number;
    native_tests_checked?: number;
  };
}

const version = "0.2.0";

async function verifyUnit(
  temp: string,
  unit: Unit,
  index: number,
  report: VerificationReport,
): Promise<Diagnostic | undefined> {
  const scenarios = machineExamples(unit);
  const fuzz = fuzzInputs(unit.spec.fuzz);
  const examples = [
    ...unit.spec.examples,
    ...await resolveCases(unit.path, unit.spec.cases),
  ];
  const contents = exampleRunner(unit.spec.signature.name, unit.runnerModule, [
    ...examples,
    ...scenarios,
    ...fuzz,
  ]);
  const runner = await prepareRunner(temp, `checks-${index}`, contents);

  const actual = await executeRunner<Value[]>(temp, runner);
  const examplesResult = checkExamples(
    unit.spec,
    examples,
    actual.slice(0, examples.length),
    "example",
  );
  report.summary.examples_checked += examplesResult.checked;
  if (examplesResult.failure) return examplesResult.failure;
  if (scenarios.length) {
    const machine = checkExamples(
      unit.spec,
      scenarios,
      actual.slice(examples.length, examples.length + scenarios.length),
      "fsm",
      machineMatches,
    );
    if (machine.failure) return machine.failure;
    const terminal = await checkMachineTerminal(temp, index, unit);
    if (terminal) return terminal;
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
  reports: ReadonlyMap<string, unknown>,
): Promise<void> {
  const identity = await Deno.realPath(path).catch(() => path);
  if (checked.has(identity)) return;
  let temp: string | undefined;
  let active = path;
  let target: string | undefined;
  let expected: Spec["expectFailure"];
  const start = report.diagnostics.length;
  try {
    const markdown = await readMarkdown(path);
    const expectation = failureSection(markdown);
    if (expectation) {
      expected = parseFailureExpectation(
        expectation.content,
        expectation.heading,
      );
    }
    const core = parseCore(markdown);
    if (core.sections.includes("Tests")) {
      temp = await Deno.makeTempDir({ prefix: "portafilter-" });
      report.summary.specs_checked++;
      const suite = await runNativeSuite(temp, path, markdown, core, reports);
      report.extensions.native_tests_checked =
        (report.extensions.native_tests_checked ?? 0) + suite.checked;
      if (suite.failure) {
        report.diagnostics.push({ ...suite.failure, spec: path });
      } else checked.add(identity);
      return;
    }
    const document = await readSpec(path, markdown);
    const spec = document.functions[0];
    if (!spec) throw new VerificationError("parse", "Expected a function.");
    target = spec.signature.name;
    if (document.kind === "Interface") {
      await assertInterface(path, document);
      report.summary.specs_checked++;
      checked.add(identity);
      return;
    }
    temp = await Deno.makeTempDir({ prefix: "portafilter-" });
    if (spec.integers) {
      await verifyIntegerDocument(
        temp,
        path,
        document,
        report,
        checked,
        reports,
      );
      return;
    }
    if (isEffectDocument(document)) {
      await verifyEffects(temp, path, document, report, checked, reports);
      return;
    }
    await verifyGraph(
      temp,
      path,
      document,
      report,
      checked,
      reports,
      (unit) => {
        active = unit.path;
        target = unit.spec.signature.name;
      },
    );
  } catch (error) {
    const diagnostic = toDiagnostic(error);
    const isImplementation = diagnostic.stage === "check" ||
      diagnostic.stage === "capabilities" || diagnostic.stage === "export";
    const failedSpec = error instanceof VerificationError
      ? error.spec ?? active
      : active;
    report.diagnostics.push({
      ...diagnostic,
      message: temp
        ? diagnostic.message.replaceAll(temp, ".")
        : diagnostic.message,
      spec: failedSpec,
      file: isImplementation ? modulePaths(failedSpec).artifact : undefined,
      target: failedSpec === active ? target : undefined,
    });
  } finally {
    if (expected) matchExpected(report, start, expected, path);
    if (temp) await Deno.remove(temp, { recursive: true });
  }
}

async function verifyIntegerDocument(
  temp: string,
  path: string,
  document: SpecDocument,
  report: VerificationReport,
  checked: Set<string>,
  reports: ReadonlyMap<string, unknown>,
): Promise<void> {
  const result = await verifyIntegers(temp, path, document, checked, reports);
  report.summary.specs_checked += result.identities.length;
  report.summary.proofs_proved += result.proved;
  report.summary.examples_checked += result.examples;
  if (result.fuzz) {
    report.summary.fuzz_runs = (report.summary.fuzz_runs ?? 0) + result.fuzz;
  }
  if (result.sequences) {
    report.extensions.sequences_checked =
      (report.extensions.sequences_checked ?? 0) + result.sequences;
  }
  if (result.simulations) {
    report.summary.simulations_run = (report.summary.simulations_run ?? 0) +
      result.simulations;
  }
  if (result.failure) report.diagnostics.push(result.failure);
  else for (const identity of result.identities) checked.add(identity);
}

async function verifyGraph(
  temp: string,
  path: string,
  document: SpecDocument,
  report: VerificationReport,
  checked: Set<string>,
  reports: ReadonlyMap<string, unknown>,
  activate: (unit: Unit) => void,
): Promise<void> {
  const units = (await loadGraph(path, temp, document, undefined, reports))
    .filter((unit) => !checked.has(unit.identity));
  report.summary.specs_checked += new Set(units.map(({ path }) => path)).size;
  for (const unit of units) {
    activate(unit);
    const failure = await proveUnit(unit, report);
    if (failure) {
      report.diagnostics.push({
        ...failure,
        spec: unit.path,
        target: failure.target ?? unit.spec.signature.name,
      });
      return;
    }
  }
  for (const unit of units) {
    activate(unit);
    const budgetFailure = checkScalarBudget(unit);
    if (budgetFailure) {
      report.diagnostics.push({
        ...budgetFailure,
        spec: unit.path,
        target: budgetFailure.target ?? unit.spec.signature.name,
      });
      return;
    }
  }
  for (const [index, unit] of units.entries()) {
    activate(unit);
    const failure = await verifyUnit(temp, unit, index, report);
    if (failure) {
      report.diagnostics.push({
        ...failure,
        spec: unit.path,
        target: failure.target ?? unit.spec.signature.name,
      });
      return;
    }
    if (units[index + 1]?.path === unit.path) continue;
    const sequence = await checkSequences(
      temp,
      index,
      unit,
    );
    if (sequence.failure) {
      report.diagnostics.push({ ...sequence.failure, spec: unit.path });
      return;
    }
    if (sequence.checked) {
      report.extensions.sequences_checked =
        (report.extensions.sequences_checked ?? 0) + sequence.checked;
    }
    checked.add(unit.identity);
  }
}

async function proveUnit(
  unit: Unit,
  report: VerificationReport,
): Promise<Diagnostic | undefined> {
  const own = await prove(unit);
  report.summary.proofs_proved += own.proved;
  if (own.failure) return own.failure;

  const proofs = [
    ...unit.refinements.map((spec) => ({ unit, spec })),
    ...unit.bindingProofs,
  ];
  for (const proof of proofs) {
    const result = await prove({ ...proof.unit, spec: proof.spec });
    report.summary.proofs_proved += result.proved;
    if (result.failure) {
      return {
        ...result.failure,
        target: proof.spec.signature.name,
        message: `Interface refinement failed. ${result.failure.message}`,
      };
    }
  }
}

async function verifyEffects(
  temp: string,
  path: string,
  document: SpecDocument,
  report: VerificationReport,
  checked: Set<string>,
  reports: ReadonlyMap<string, unknown>,
): Promise<void> {
  const result = await runEffects(temp, path, document, checked, reports);
  report.summary.specs_checked += result.identities.length;
  if (result.scenarios) {
    report.extensions.scenarios_checked =
      (report.extensions.scenarios_checked ?? 0) + result.scenarios;
  }
  if (result.sequences) {
    report.extensions.sequences_checked =
      (report.extensions.sequences_checked ?? 0) + result.sequences;
  }
  if (result.simulations) {
    report.summary.simulations_run = (report.summary.simulations_run ?? 0) +
      result.simulations;
  }
  if (result.failure) report.diagnostics.push(result.failure);
  else for (const id of result.identities) checked.add(id);
}

async function collectDigests(
  identities: ReadonlySet<string>,
): Promise<Record<string, string> | undefined> {
  if (!identities.size) return undefined;
  const entries: [string, string][] = [];
  for (const identity of [...identities].sort()) {
    try {
      const parent = modulePaths(identity).parent || ".";
      const root = await workspaceRoot(parent);
      const relative = identity.startsWith(root)
        ? identity.slice(root.endsWith("/") ? root.length : root.length + 1)
        : modulePaths(identity).basename + ".v.md";
      const bytes = await Deno.readFile(identity);
      entries.push([relative, await sha256Digest(bytes)]);
    } catch {
      // Skip non-file or removed paths.
    }
  }
  if (!entries.length) return undefined;
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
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

export interface VerificationOptions {
  foreignAttestations?: readonly ForeignAttestation[];
}

/** Verify specs discovered under the provided files or directories. */
export async function verify(
  paths: readonly string[],
  options: VerificationOptions = {},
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
  const reports = await indexAttestations(options.foreignAttestations ?? []);
  const checked = new Set<string>();
  for (const path of [...specs].sort()) {
    await verifySpec(path, report, checked, reports);
  }
  const digests = await collectDigests(checked);
  if (digests) report.digests = digests;
  report.stage = report.diagnostics.at(0)?.stage ?? "ok";
  report.passed = report.diagnostics.length === 0;
  return report;
}
