export type Scalar = string | boolean | number;
export type Value = Scalar | Readonly<Record<string, Scalar>> | null;
export type Inputs = Readonly<Record<string, Scalar>>;
export type Capability = "alloc" | "async" | "http" | "clock";
export type Reference = { kind: "input"; name: string } | {
  kind: "result";
  field?: string;
};

export type Comparison = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

export type Condition =
  | { kind: "constant"; value: boolean }
  | {
    kind: "compare";
    reference: Reference;
    operator: Comparison;
    value: Scalar;
  }
  | { kind: "not"; operand: Condition }
  | { kind: "and" | "or"; left: Condition; right: Condition };

export interface Parameter {
  name: string;
  type: string;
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
  args: Scalar[];
  expected: Value;
}

export type CaseCell =
  | { kind: "value"; value: Value }
  | { kind: "file"; path: string };

export interface ConcreteCase {
  line: number;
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
  terminal: string[];
  transitions: Transition[];
}

export type Fixture =
  | { kind: "response"; url: string; status: number; body: string }
  | { kind: "timeout"; url: string };

export type ScenarioStep =
  | { kind: "invoke"; line: number; url: string }
  | { kind: "advance"; line: number; milliseconds: number }
  | { kind: "returns"; line: number; expected: Value }
  | { kind: "called"; line: number; url: string; called: boolean };

export interface Scenario {
  title: string;
  line: number;
  clock: number;
  fixtures: Fixture[];
  steps: ScenarioStep[];
}

export interface Simulation {
  line: number;
  seeds: number;
  start: number;
  clock: number;
  fixtures: Fixture[];
  properties: { line: number; url: string; condition: Condition }[];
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

export interface Spec {
  signature: Signature;
  permissions: Capability[];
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
}

export interface Module {
  exported: Implementation;
  helpers: Implementation[];
  aliases: Record<string, string[]>;
  imports: Binding[];
}

export type FailureStage =
  | "parse"
  | "dependencies"
  | "check"
  | "capabilities"
  | "proof"
  | "scenario"
  | "simulate"
  | "tool";

export type SpecialNumber = { number: "NaN" | "Infinity" | "-Infinity" };

export interface Witness {
  kind: "smt" | "example" | "fsm" | "scenario" | "fuzz" | "simulate";
  seed?: number;
  inputs: Readonly<Record<string, Scalar | SpecialNumber>>;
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

export class VerificationError extends Error {
  constructor(
    readonly stage: FailureStage,
    message: string,
    readonly line?: number,
    readonly column?: number,
  ) {
    super(message);
  }
}
