import type {
  IntegerSequence,
  IntegerSpec,
  InvariantDeclaration,
} from "./integer/expression.ts";

export type Scalar = string | boolean | number;
export type Value =
  | Scalar
  | readonly Scalar[]
  | Readonly<Record<string, Scalar>>
  | null;
export type Inputs = Readonly<Record<string, Scalar>>;
export type Capability =
  | "alloc"
  | "async"
  | "http"
  | "clock"
  | "io"
  | "rng"
  | "fs"
  | "db"
  | "net"
  | "proc";
export type Reference = { kind: "input"; name: string } | {
  kind: "result";
  field?: string;
};

export type Comparison = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

export type StringTest =
  | { kind: "empty" | "ascii" | "printable" | "alphanumeric" | "control" }
  | { kind: "starts" | "ends" | "contains"; text: string }
  | { kind: "length"; operator: Comparison; units: number };

export type Condition =
  | { kind: "constant"; value: boolean }
  | {
    kind: "compare";
    reference: Reference;
    operator: Comparison;
    value: Scalar;
  }
  | {
    kind: "compareRef";
    left: Reference;
    operator: Comparison;
    right: Reference;
  }
  | { kind: "string"; reference: Reference; test: StringTest }
  | { kind: "not"; operand: Condition }
  | { kind: "and" | "or"; left: Condition; right: Condition };

export interface Parameter {
  name: string;
  type: string;
  mutable?: boolean;
}

export interface Signature {
  name: string;
  parameters: Parameter[];
  returns: string;
}

export interface Contract {
  line: number;
  when?: Condition;
  ensures: Condition;
}

export interface Example {
  line: number;
  seed?: number;
  args: Scalar[];
  expected: Value;
}

export type CaseCell =
  | { kind: "value"; value: Value }
  | { kind: "file"; path: string };

export interface ConcreteCase {
  line: number;
  seed?: number;
  args: CaseCell[];
  expected: CaseCell;
}

export interface Transition {
  from: string;
  event: string;
  to: string;
  line: number;
}

export interface Machine {
  line: number;
  initial?: string;
  terminalCheck?: string;
  accepted?: string;
  rejected?: string;
  terminal: string[];
  transitions: Transition[];
}

export type Fixture =
  | {
    kind: "response";
    method: string;
    url: string;
    status: number;
    body: string | number[];
  }
  | { kind: "timeout"; method: string; url: string }
  | {
    kind: "store";
    capability: "db" | "fs";
    key: string;
    value: string | null;
  }
  | { kind: "stdin"; value: string };

export type ScenarioStep =
  | { kind: "fixture"; line: number; fixture: Fixture }
  | { kind: "invoke"; line: number; args: Scalar[] }
  | { kind: "advance"; line: number; milliseconds: number }
  | { kind: "returns"; line: number; expected: Value }
  | { kind: "contains"; line: number; expected: string }
  | { kind: "failsWith"; line: number; fault: string }
  | { kind: "stdout"; line: number; contains: boolean; expected: string }
  | { kind: "stderr"; line: number; contains: boolean; expected: string }
  | {
    kind: "store";
    line: number;
    capability: "db" | "fs";
    key: string;
    expected: string | null;
  }
  | {
    kind: "called";
    line: number;
    method: string;
    url: string;
    called: boolean;
    body?: number[];
  }
  | {
    kind: "calledCount";
    line: number;
    method: string;
    url: string;
    count: number;
    lastCall: boolean;
  };

export interface Scenario {
  title: string;
  seed: number;
  line: number;
  clock: number;
  fixtures: Fixture[];
  steps: ScenarioStep[];
}

export type SimulationItem =
  | { kind: "let"; line: number; name: string; args: Scalar[] }
  | {
    kind: "property";
    line: number;
    args?: Scalar[];
    condition: Condition;
  };

export interface Simulation {
  line: number;
  seeds: number;
  start: bigint;
  clock: number;
  fixtures: Fixture[];
  items: SimulationItem[];
}

export interface TopologyEdge {
  from: string;
  to: string;
  permissions: Capability[];
  line: number;
}

export interface FuzzRange {
  kind: "int" | "ascii" | "ascii_printable" | "ascii_alphanumeric";
  min: number;
  max: number;
}

export interface FuzzBlock {
  line: number;
  runs: number;
  ranges: FuzzRange[];
  properties: { line: number; condition: Condition }[];
}

export type OverflowMode = "checked" | "unbounded" | "bv";

export interface BudgetLimit {
  kind: "Steps" | "Operations";
  max: number;
  line?: number;
}

export interface Spec {
  signature: Signature;
  permissions: Capability[];
  overflow: OverflowMode;
  budget?: BudgetLimit;
  uncheckedReason?: string;
  integers?: IntegerSpec;
  given: Condition[];
  contracts: Contract[];
  examples: Example[];
  cases: ConcreteCase[];
  machine?: Machine;
  topology?: TopologyEdge[];
  expectFailure?: { stage: FailureStage; contains?: string };
  scenarios: Scenario[];
  simulations: Simulation[];
  fuzz: FuzzBlock[];
  sequences?: Sequence[];
}

export interface Sequence {
  seed: number;
  participants: Map<string, string | undefined>;
  calls: SequenceCall[];
}

export interface SequenceCall {
  line: number;
  receiver: string;
  name: string;
  args: Scalar[];
  expected?: Value;
  stdout?: string;
}

export interface SpecImport {
  path: string;
  alias?: string;
  allow?: Capability[];
  line: number;
}

export interface SpecDocument {
  title: string;
  kind: "Behavior" | "Interface" | "Tests";
  functions: Spec[];
  sequences: Sequence[];
  integerSequences?: IntegerSequence[];
  implements: string[];
  imports: SpecImport[];
  bindings: Map<string, string>;
  invariants?: InvariantDeclaration[];
  integerConstants?: { text: string; line: number }[];
}

export type Atom = { kind: "literal"; value: Scalar } | {
  kind: "input";
  name: string;
};
export type Returned =
  | Atom
  | { kind: "unit" }
  | { kind: "record"; value: Readonly<Record<string, Scalar>> }
  | { kind: "call"; name: string; args: Atom[]; line?: number };

export interface Implementation {
  signature: Signature;
  cases: { when: Condition; value: Returned }[];
  otherwise: Returned;
}

export interface Binding {
  local: string;
  imported: string;
  source: string;
  start: number;
  end: number;
}

export interface Module {
  exports: Implementation[];
  helpers: Implementation[];
  aliases: Record<string, string[]>;
  imports: Binding[];
}

export const canonicalStages = [
  "parse",
  "dependencies",
  "check",
  "capabilities",
  "export",
  "proof",
  "budget",
  "scenario",
  "simulate",
  "vacuity",
  "coverage",
  "mutation",
] as const;

export type FailureStage = typeof canonicalStages[number] | "tool";

export type SpecialNumber = { number: "NaN" | "Infinity" | "-Infinity" };

/** An exact integer token for replay seeds outside JavaScript's safe range. */
export interface RawReplaySeed {
  readonly rawJSON: string;
}

export interface CompletenessMetric {
  count: number;
  total: number;
}

export interface Witness {
  kind:
    | "smt"
    | "example"
    | "fsm"
    | "scenario"
    | "fuzz"
    | "simulate"
    | "vacuity";
  seed?: number | RawReplaySeed;
  inputs: Readonly<Record<string, Scalar | SpecialNumber | readonly Scalar[]>>;
  actual?: Value | SpecialNumber;
  expected?: Value;
}

export interface Diagnostic {
  stage: FailureStage;
  severity: "error";
  message: string;
  spec?: string;
  file?: string;
  target?: string;
  line?: number;
  column?: number;
  witness?: Witness;
}

export interface EffectivePolicy {
  permissions: {
    mode: "only" | "allow" | "deny" | "unspecified";
    capabilities: string[];
    denied?: string[];
  };
  overflow: OverflowMode;
  limits?: Record<string, string>;
}

export interface ArtifactBinding {
  path: string;
  digest: string;
  abi: string;
}

export interface VerificationEvidence {
  spec: string;
  spec_digest: string;
  core: "verifiedmark-core/0.5";
  profile: "verifiedmark-ts/0.4";
  effective_policy: EffectivePolicy;
  checked_inputs: Record<string, string>;
  artifact?: ArtifactBinding;
  eligible: boolean;
}

export class VerificationError extends Error {
  constructor(
    readonly stage: FailureStage,
    message: string,
    readonly line?: number,
    readonly column?: number,
    readonly spec?: string,
  ) {
    super(message);
  }

  inSpec(spec: string): VerificationError {
    return this.spec ? this : new VerificationError(
      this.stage,
      this.message,
      this.line,
      this.column,
      spec,
    );
  }
}
