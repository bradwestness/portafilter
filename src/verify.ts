import { type ForeignAttestation, indexAttestations } from "./attestations.ts";
import { collectDigestsAndEvidence } from "./evidence.ts";
import { isEffectDocument } from "./effect-sequence.ts";
import { verifyIntegers } from "./integer/verify.ts";
import { runNativeSuite } from "./native-tests.ts";
import { failureSection, parseCore } from "./core/document.ts";
import type { Unit } from "./graph.ts";
import {
  type CompletenessMetric,
  type Diagnostic,
  type Spec,
  type SpecDocument,
  VerificationError,
  type VerificationEvidence,
} from "./model.ts";
import { runScalarGraph } from "./scalar-verify.ts";
import { runEffects } from "./scenarios.ts";
import { readMarkdown } from "./read-spec.ts";
import { readSpec } from "./workspace-spec.ts";
import { parseFailureExpectation } from "./spec.ts";
import { assertInterface } from "./interfaces.ts";
import { collectSpecs, modulePaths } from "./workspace.ts";

export interface VerificationReport {
  schema_version: "verifiedmark-report/0.5";
  profile: "verifiedmark-ts/0.4";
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
    unchecked_exports?: number;
    stub_checks?: CompletenessMetric;
  };
  diagnostics: Diagnostic[];
  digests?: Record<string, string>;
  evidence?: VerificationEvidence[];
  extensions: {
    core_baseline: "verifiedmark-core/0.5";
    core_conformance: "partial";
    scenarios_checked?: number;
    sequences_checked?: number;
    expected_failures?: number;
    native_tests_checked?: number;
  };
}

const version = "0.6.0";

function recordVacuity(
  report: VerificationReport,
  checked: number,
  refuted: number,
  unchecked: number,
): void {
  if (unchecked > 0) {
    report.summary.unchecked_exports = (report.summary.unchecked_exports ?? 0) +
      unchecked;
  }
  if (checked > 0) {
    const prev = report.summary.stub_checks ?? { count: 0, total: 0 };
    report.summary.stub_checks = {
      count: prev.count + refuted,
      total: prev.total + checked,
    };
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
  recordVacuity(
    report,
    result.stubChecked,
    result.stubRefuted,
    result.uncheckedExports,
  );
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
  const result = await runScalarGraph(
    temp,
    path,
    document,
    checked,
    reports,
    activate,
  );
  report.summary.specs_checked += result.specsChecked;
  report.summary.proofs_proved += result.proofsProved;
  report.summary.examples_checked += result.examplesChecked;
  if (result.stateMachinesVerified) {
    report.summary.state_machines_verified =
      (report.summary.state_machines_verified ?? 0) +
      result.stateMachinesVerified;
  }
  if (result.fuzzRuns) {
    report.summary.fuzz_runs = (report.summary.fuzz_runs ?? 0) +
      result.fuzzRuns;
  }
  if (result.sequencesChecked) {
    report.extensions.sequences_checked =
      (report.extensions.sequences_checked ?? 0) + result.sequencesChecked;
  }
  recordVacuity(
    report,
    result.stubChecked,
    result.stubRefuted,
    result.uncheckedExports,
  );
  if (result.failure) report.diagnostics.push(result.failure);
  else for (const identity of result.identities) checked.add(identity);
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
  recordVacuity(
    report,
    result.stubChecked,
    result.stubRefuted,
    result.uncheckedExports,
  );
  if (result.failure) report.diagnostics.push(result.failure);
  else for (const id of result.identities) checked.add(id);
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
    schema_version: "verifiedmark-report/0.5",
    profile: "verifiedmark-ts/0.4",
    tool: { name: "portafilter", version },
    passed: true,
    stage: "ok",
    summary: { specs_checked: 0, proofs_proved: 0, examples_checked: 0 },
    diagnostics: [],
    extensions: {
      core_baseline: "verifiedmark-core/0.5",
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
  const { digests, evidence } = await collectDigestsAndEvidence(checked);
  if (digests) report.digests = digests;
  if (evidence) report.evidence = evidence;
  report.stage = report.diagnostics.at(0)?.stage ?? "ok";
  report.passed = report.diagnostics.length === 0;
  return report;
}
