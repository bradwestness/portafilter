import type { Fixture } from "../model.ts";
import type { ArrayValue } from "./arrays.ts";
import type { BytesValue } from "./bytes.ts";

export type Operator =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "<<"
  | ">>"
  | "&"
  | "^"
  | "|"
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "and"
  | "or"
  | "implies";

export type Expression =
  | { kind: "integer"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "name"; name: string }
  | { kind: "call"; name: string; args: Expression[] }
  | { kind: "bytes"; value: BytesValue }
  | { kind: "none" }
  | { kind: "unit" }
  | { kind: "old"; operand: Expression }
  | { kind: "unwrap"; field: string }
  | { kind: "length"; operand: Expression }
  | { kind: "load"; operand: Expression; index: Expression }
  | {
    kind: "forall";
    name: string;
    low: Expression;
    high: Expression;
    body: Expression;
  }
  | {
    kind: "exists";
    name: string;
    low: Expression;
    high: Expression;
    body: Expression;
  }
  | {
    kind: "count";
    name: string;
    low: Expression;
    high: Expression;
    body: Expression;
  }
  | { kind: "permutation"; left: Expression; right: Expression }
  | { kind: "record"; fields: { name: string; value: Expression }[] }
  | { kind: "unary"; operator: "-" | "not" | "~"; operand: Expression }
  | { kind: "binary"; operator: Operator; left: Expression; right: Expression }
  | { kind: "if"; condition: Expression; yes: Expression; no: Expression }
  | { kind: "wrap"; width: number; operand: Expression };

export type RecordShapes = Readonly<Record<string, Record<string, string>>>;
export type MutableRecordFields = Readonly<Record<string, readonly string[]>>;

export interface InvariantDeclaration {
  type: string;
  line: number;
  expression: string;
}

export type IntegerScalar = string | boolean;

export function optionType(type: string): string | undefined {
  return /^Option<([A-Za-z_][\w]*)>$/.exec(type)?.[1];
}

export type IntegerValue =
  | IntegerScalar
  | BytesValue
  | ArrayValue
  | null
  | Readonly<Record<string, IntegerScalar>>;

export type IntegerCell = IntegerValue | { fixturePath: [string] };

export interface IntegerExample {
  line: number;
  seed?: number;
  args: IntegerCell[];
  expected: IntegerCell;
}

export type IntegerFuzzRange =
  | {
    variable: string;
    kind: "int" | "bytes";
    min: bigint;
    max: bigint;
  }
  | {
    variable: string;
    kind: "buf";
    lenMin: bigint;
    lenMax: bigint;
    valMin: bigint;
    valMax: bigint;
    element: "i32" | "i64" | "u8";
  };

export interface IntegerFuzz {
  line: number;
  runs: number;
  ranges: IntegerFuzzRange[];
  properties: { line: number; condition: Expression }[];
}

export type IntegerSimulationItem =
  | {
    kind: "let";
    line: number;
    name: string;
    args?: IntegerCell[];
    expression: Expression;
  }
  | {
    kind: "property";
    line: number;
    args?: IntegerCell[];
    condition: Expression;
  };

export interface IntegerSimulation {
  line: number;
  seeds: number;
  start: bigint;
  clock: number;
  fixtures: Fixture[];
  items: IntegerSimulationItem[];
}

export interface IntegerSequenceCall {
  line: number;
  receiver: string;
  name: string;
  rawArgs: string;
  rawExpected?: string;
  stdout?: string;
}

export interface IntegerSequence {
  seed: number;
  participants: Map<string, string | undefined>;
  calls: IntegerSequenceCall[];
}

export type IntegerScenarioStep =
  | { kind: "invoke"; line: number; args: IntegerCell[] }
  | { kind: "returns"; line: number; expected: IntegerCell }
  | {
    kind: "stdout" | "stderr";
    line: number;
    mode: "equals" | "contains";
    expected: string;
  };

export interface IntegerScenario {
  line: number;
  title: string;
  usesIo: boolean;
  steps: IntegerScenarioStep[];
}

export interface IntegerSpec {
  requires: { line: number; condition: Expression }[];
  ensures: { line: number; when?: Expression; condition: Expression }[];
  examples: IntegerExample[];
  fuzz: IntegerFuzz[];
  simulations: IntegerSimulation[];
  sequences?: IntegerSequence[];
  scenarios?: IntegerScenario[];
}

export function binary(
  operator: Operator,
  left: Expression,
  right: Expression,
): Expression {
  return { kind: "binary", operator, left, right };
}

export function integerWidth(type: string): 32 | 64 | undefined {
  if (type === "i32") return 32;
  if (type === "i64") return 64;
}
