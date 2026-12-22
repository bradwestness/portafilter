import { evaluate } from "./condition.ts";
import type { EffectModule } from "./effect-sequence.ts";
import { equals } from "./examples.ts";
import { checkFuzz, type FuzzInput } from "./fuzz.ts";
import type { Unit } from "./graph.ts";
import { decodeValue, evaluateInteger } from "./integer/evaluate.ts";
import type { Expression, IntegerValue } from "./integer/expression.ts";
import { checkIntegerFuzz, fuzzRuns } from "./integer/fuzz.ts";
import type { IntegerUnit } from "./integer/graph.ts";
import { proveInteger, widthOf } from "./integer/proof.ts";
import { matchExample } from "./integer/verify.ts";
import type {
  Diagnostic,
  Example,
  Implementation,
  Inputs,
  Scalar,
  Scenario,
  Sequence,
  Spec,
  Value,
} from "./model.ts";
import { prove } from "./proof.ts";

export interface VacuityOutcome {
  checked: number;
  refuted: number;
  unchecked: number;
  failure?: Diagnostic;
}

interface ScalarStub {
  value: Scalar;
  actual: Value;
}

interface IntegerStub {
  value: IntegerValue;
  expr: Expression;
  actual: Value;
}

function scalarStubsFor(returnType: string): ScalarStub[] {
  if (returnType === "boolean" || returnType === "Promise<boolean>") {
    return [
      { value: true, actual: true },
      { value: false, actual: false },
    ];
  }
  if (returnType === "number" || returnType === "Promise<number>") {
    return [{ value: 0, actual: 0 }];
  }
  if (returnType === "string" || returnType === "Promise<string>") {
    return [{ value: "", actual: "" }];
  }
  return [];
}

function integerStubsFor(returnType: string): IntegerStub[] {
  if (returnType === "boolean") {
    return [
      { value: true, expr: { kind: "boolean", value: true }, actual: true },
      { value: false, expr: { kind: "boolean", value: false }, actual: false },
    ];
  }
  if (returnType === "i32" || returnType === "i64") {
    return [{ value: "0", expr: { kind: "integer", value: "0" }, actual: 0 }];
  }
  if (returnType === "bytes") {
    return [{
      value: { bytes: [] },
      expr: { kind: "bytes", value: { bytes: [] } },
      actual: "",
    }];
  }
  return [];
}

function vacuityFailure(
  specPath: string,
  target: string,
  actual: Value,
): Diagnostic {
  return {
    stage: "vacuity",
    severity: "error",
    spec: specPath,
    target,
    message: `Vacuous specification for ${target}: trivial constant stub ${
      JSON.stringify(actual)
    } satisfies all declared contracts and checks.`,
    witness: {
      kind: "vacuity",
      inputs: {},
      actual,
    },
  };
}

function scalarSequencesRefute(
  name: string,
  stub: Scalar,
  sequences: readonly Sequence[],
): boolean {
  return sequences.some((seq) =>
    seq.calls.some((call) =>
      call.name === name && (
        (call.expected !== undefined && !equals(stub, call.expected)) ||
        (call.stdout !== undefined && call.stdout !== "")
      )
    )
  );
}

function isTerminalCheckRefuted(unit: Unit, stub: Scalar): boolean {
  const fnName = unit.spec.signature.name;
  for (const fn of unit.document.functions) {
    if (fn.machine?.terminalCheck !== fnName) continue;
    const states = new Set<string>();
    if (fn.machine.initial) states.add(fn.machine.initial);
    for (const t of fn.machine.transitions) {
      states.add(t.from);
      states.add(t.to);
    }
    const hasTerminal = fn.machine.terminal.length > 0;
    const hasNonTerminal = [...states].some((s) =>
      !fn.machine!.terminal.includes(s)
    );
    if (stub === true && hasNonTerminal) return true;
    if (stub === false && hasTerminal) return true;
  }
  return false;
}

async function scalarStubRefutedByProof(
  unit: Unit,
  stub: Scalar,
): Promise<boolean> {
  const stubFn: Implementation = {
    signature: unit.fn.signature,
    cases: [],
    otherwise: { kind: "literal", value: stub },
  };
  const specs = [unit.spec, ...unit.refinements];
  for (const spec of specs) {
    if (!spec.contracts.length) continue;
    try {
      const result = await prove({ ...unit, spec, fn: stubFn });
      if (result.failure) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** Stage 10 vacuity check for a scalar proof unit. */
export async function checkScalarVacuity(
  unit: Unit,
  examples: readonly Example[],
  fuzz: readonly FuzzInput[],
): Promise<VacuityOutcome> {
  if (unit.spec.uncheckedReason !== undefined) {
    return { checked: 0, refuted: 0, unchecked: 1 };
  }
  const stubs = scalarStubsFor(unit.spec.signature.returns);
  if (!stubs.length) return { checked: 0, refuted: 0, unchecked: 0 };

  const sequences = unit.document.sequences;
  for (const stub of stubs) {
    const refutedConcrete = examples.some((row) =>
      !equals(stub.value, row.expected)
    ) ||
      isTerminalCheckRefuted(unit, stub.value) ||
      scalarSequencesRefute(unit.spec.signature.name, stub.value, sequences) ||
      (fuzz.length > 0 &&
        checkFuzz(
            unit.spec.signature,
            unit.spec.given,
            [...fuzz],
            fuzz.map(() => stub.value),
          ).failure !== undefined);
    if (refutedConcrete) continue;
    if (await scalarStubRefutedByProof(unit, stub.value)) continue;
    return {
      checked: 1,
      refuted: 0,
      unchecked: 0,
      failure: vacuityFailure(unit.path, unit.spec.signature.name, stub.actual),
    };
  }
  return { checked: 1, refuted: 1, unchecked: 0 };
}

function integerScenariosRefute(spec: Spec, stub: IntegerValue): boolean {
  for (const scenario of spec.integers?.scenarios ?? []) {
    for (const step of scenario.steps) {
      if (step.kind === "returns") {
        const expected = step.expected;
        if (
          expected !== null && typeof expected === "object" &&
          "fixturePath" in expected
        ) continue;
        if (!matchExample(stub, expected)) return true;
      } else if (step.kind === "stdout" || step.kind === "stderr") {
        if (step.expected !== "") return true;
      }
    }
  }
  return false;
}

function integerSimulationsRefute(
  spec: Spec,
  stub: IntegerValue,
  width: number,
): boolean {
  const decoded = decodeValue(stub as string | boolean);
  for (const sim of spec.integers?.simulations ?? []) {
    const bindings = new Map<string, ReturnType<typeof decodeValue>>();
    for (const item of sim.items) {
      if (item.kind === "let") {
        bindings.set(
          item.name,
          item.args !== undefined
            ? decoded
            : evaluateInteger(item.expression, bindings, spec.overflow, width),
        );
      } else {
        const scope = new Map(bindings);
        if (item.args !== undefined) scope.set("result", decoded);
        try {
          if (
            evaluateInteger(item.condition, scope, spec.overflow, width) !==
              true
          ) {
            return true;
          }
        } catch {
          return true;
        }
      }
    }
  }
  return false;
}

function integerSequencesRefute(
  unit: IntegerUnit,
  stub: IntegerStub,
): boolean {
  const name = unit.spec.signature.name;
  for (const seq of unit.document.integerSequences ?? []) {
    for (const call of seq.calls) {
      if (call.name !== name) continue;
      if (call.stdout !== undefined && call.stdout !== "") return true;
      if (call.rawExpected === undefined) continue;
      const raw = call.rawExpected.trim();
      if (stub.actual === true && raw !== "true") return true;
      if (stub.actual === false && raw !== "false") return true;
      if (stub.actual === 0 && raw !== "0") return true;
      if (stub.actual === "" && raw !== 'b""' && raw !== "b''") return true;
    }
  }
  return false;
}

async function integerStubRefutedByProof(
  unit: IntegerUnit,
  stub: IntegerStub,
): Promise<boolean> {
  const stubFn = { signature: unit.fn.signature, body: stub.expr };
  const specs = [unit.spec, ...unit.overlays];
  for (const spec of specs) {
    if (!spec.integers?.ensures.length) continue;
    try {
      const result = await proveInteger(
        spec,
        stubFn,
        unit.records,
        unit.constraints,
        spec.overflow,
      );
      if (result.failure) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** Stage 10 vacuity check for a portable integer/bytes/array unit. */
export async function checkIntegerVacuity(
  unit: IntegerUnit,
  resolvedExpected: readonly IntegerValue[],
): Promise<VacuityOutcome> {
  if (unit.spec.uncheckedReason !== undefined) {
    return { checked: 0, refuted: 0, unchecked: 1 };
  }
  const stubs = integerStubsFor(unit.spec.signature.returns);
  if (!stubs.length) return { checked: 0, refuted: 0, unchecked: 0 };

  const width = widthOf(unit.spec, unit.records);
  const runs = fuzzRuns(unit.spec.integers?.fuzz ?? []);
  for (const stub of stubs) {
    const refutedConcrete = resolvedExpected.some((exp) =>
      !matchExample(stub.value, exp)
    ) ||
      integerScenariosRefute(unit.spec, stub.value) ||
      integerSequencesRefute(unit, stub) ||
      integerSimulationsRefute(unit.spec, stub.value, width) ||
      (runs.length > 0 &&
        checkIntegerFuzz(
            unit.spec,
            width,
            runs,
            runs.map(() => stub.value),
          ).failure !== undefined);
    if (refutedConcrete) continue;
    if (await integerStubRefutedByProof(unit, stub)) continue;
    return {
      checked: 1,
      refuted: 0,
      unchecked: 0,
      failure: vacuityFailure(unit.path, unit.spec.signature.name, stub.actual),
    };
  }
  return { checked: 1, refuted: 1, unchecked: 0 };
}

function stepRefutesStub(
  step: Scenario["steps"][number],
  stub: Scalar,
  store: Map<string, string | null>,
): boolean {
  switch (step.kind) {
    case "fixture":
      if (step.fixture.kind === "store") {
        store.set(
          `${step.fixture.capability}:${step.fixture.key}`,
          step.fixture.value,
        );
      }
      return false;
    case "returns":
      return !equals(stub, step.expected);
    case "contains":
      return !(typeof stub === "string" && stub.includes(step.expected));
    case "failsWith":
      return true;
    case "stdout":
    case "stderr":
      return step.expected !== "";
    case "called":
      return step.called;
    case "calledCount":
      return step.count > 0;
    case "store":
      return (store.get(`${step.capability}:${step.key}`) ?? null) !==
        step.expected;
    default:
      return false;
  }
}

function scenarioRefutesStub(scenario: Scenario, stub: Scalar): boolean {
  const store = new Map<string, string | null>();
  for (const fixture of scenario.fixtures) {
    if (fixture.kind === "store") {
      store.set(`${fixture.capability}:${fixture.key}`, fixture.value);
    }
  }
  return scenario.steps.some((step) => stepRefutesStub(step, stub, store));
}

function effectSimulationsRefute(spec: Spec, stub: Scalar): boolean {
  for (const sim of spec.simulations) {
    const bindings: Record<string, Scalar> = {};
    for (const item of sim.items) {
      if (item.kind === "let") {
        bindings[item.name] = stub;
      } else {
        const inputs: Inputs = { ...bindings };
        if (!evaluate(item.condition, inputs, stub)) return true;
      }
    }
  }
  return false;
}

function effectContractsRefute(spec: Spec, stub: Scalar): boolean {
  return spec.contracts.some((c) => !c.when && !evaluate(c.ensures, {}, stub));
}

/** Stage 10 vacuity check for an effectful virtual-host module. */
export function checkEffectVacuity(mod: EffectModule): VacuityOutcome {
  let checked = 0;
  let refuted = 0;
  let unchecked = 0;
  for (const spec of mod.document.functions) {
    if (spec.uncheckedReason !== undefined) {
      unchecked++;
      continue;
    }
    const stubs = scalarStubsFor(spec.signature.returns);
    if (!stubs.length) continue;
    checked++;
    for (const stub of stubs) {
      const killed = spec.scenarios.some((s) =>
        scenarioRefutesStub(s, stub.value)
      ) ||
        scalarSequencesRefute(
          spec.signature.name,
          stub.value,
          mod.document.sequences,
        ) ||
        effectSimulationsRefute(spec, stub.value) ||
        effectContractsRefute(spec, stub.value);
      if (!killed) {
        return {
          checked,
          refuted,
          unchecked,
          failure: vacuityFailure(mod.path, spec.signature.name, stub.actual),
        };
      }
    }
    refuted++;
  }
  return { checked, refuted, unchecked };
}
