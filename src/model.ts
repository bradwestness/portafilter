export type Scalar = string | boolean;
export type Value = Scalar | Readonly<Record<string, Scalar>>;

export type Reference =
  | { kind: "input" }
  | { kind: "result"; field?: string };

export type Condition =
  | { kind: "constant"; value: boolean }
  | {
    kind: "compare";
    reference: Reference;
    operator: "eq" | "ne";
    value: Scalar | number;
  }
  | { kind: "not"; operand: Condition }
  | { kind: "and" | "or"; left: Condition; right: Condition };

export interface Signature {
  name: string;
  parameter: string;
  returns: string;
}

export interface Contract {
  line: number;
  when?: Condition;
  ensures: Condition;
}

export interface Example {
  line: number;
  input: number;
  expected: Value;
}

export interface Spec {
  signature: Signature;
  permission: "pure" | "alloc";
  given: Condition[];
  contracts: Contract[];
  examples: Example[];
}

export interface Implementation {
  signature: Signature;
  cases: { when: Condition; value: Value }[];
  otherwise: Value;
}

export type FailureStage =
  | "parse"
  | "check"
  | "capabilities"
  | "proof"
  | "scenario"
  | "tool";

export interface Witness {
  kind: "smt" | "example";
  inputs: Record<string, number>;
  actual: Value;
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
