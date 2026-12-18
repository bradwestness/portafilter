import type { PortableCall } from "./calls.ts";
import { decodeString, stringDomain } from "../string-proof.ts";
import {
  fieldTerms,
  type Invariants,
  layout,
  returnFields,
} from "./records.ts";
import type { RecordShapes } from "./expression.ts";
import {
  type Diagnostic,
  type OverflowMode,
  type Spec,
  VerificationError,
} from "../model.ts";
import { solve } from "../solver.ts";
import { solverVerdict } from "../solver-verdict.ts";
import { type IntegerScalar, integerWidth, optionType } from "./expression.ts";
import type { IntegerFunction } from "./lower.ts";
import {
  conjunction,
  Encoder,
  type Obligation,
  solverSort,
  sort,
  type Term,
  widthGuard,
  within,
} from "./smt.ts";

interface Query extends Obligation {
  line?: number;
  postcondition?: boolean;
}

interface Goal {
  header: string[];
  given: string;
  requires: Query[];
  checks: Query[];
  inputs: Map<string, Term>;
  outputs: Map<string, Term>;
}

export function widthOf(spec: Spec, records: RecordShapes): number {
  const parameters = [...spec.signature.parameters, {
    name: "result",
    type: spec.signature.returns,
  }];
  const widths = new Set(
    parameters.flatMap(({ name, type }) =>
      layout(name, type, records).flatMap(([, primitive]) =>
        integerWidth(primitive) ?? []
      )
    ),
  );
  if (widths.size > 1) {
    throw new VerificationError(
      "check",
      "Mixed-width integer signatures require an explicit conversion model.",
    );
  }
  return widths.values().next().value ?? 64;
}

function inputDomain(
  spec: Spec,
  records: RecordShapes,
  width: number,
): { inputs: Map<string, Term>; header: string[] } {
  const inputs = new Map<string, Term>();
  const header = ["(set-logic ALL)", "(set-option :timeout 3000)"];
  const parameters = spec.signature.parameters.flatMap(({ name, type }) =>
    layout(name, type, records)
  );
  for (const [index, [name, type]] of parameters.entries()) {
    const code = `p${index}`;
    const sort = type === "boolean"
      ? "Bool"
      : type === "bytes"
      ? "Bytes"
      : "Int";
    inputs.set(name, { code, sort });
    if (sort === "Bytes") {
      header.push(
        ...stringDomain(code, 255),
        `(assert ${widthGuard(code)})`,
      );
    } else header.push(`(declare-const ${code} ${sort})`);
    if (sort === "Int") header.push(`(assert ${within(code, width)})`);
  }
  return { inputs, header };
}

function goal(
  spec: Spec,
  implementation: IntegerFunction,
  records: RecordShapes,
  invariants: Invariants,
  runtimeMode: OverflowMode,
  call?: PortableCall,
): Goal {
  const plan = spec.integers;
  if (!plan) {
    throw new VerificationError("tool", "Missing integer specification.");
  }
  const width = widthOf(spec, records);
  const { header, inputs } = inputDomain(spec, records, width);
  const requires: Query[] = [];
  const assumptions: string[] = [];
  const entry = spec.signature.parameters.flatMap(({ name, type }) =>
    (invariants.get(type) ?? []).map(({ line, expression }) => ({
      line,
      condition: expression,
      scope: fieldTerms(name, inputs),
    }))
  );
  for (
    const { line, condition, scope } of [
      ...entry,
      ...plan.requires.map((clause) => ({ ...clause, scope: inputs })),
    ]
  ) {
    const context = new Encoder(spec.overflow, width, false);
    assumptions.push(
      sort(context.encode(condition, scope, conjunction(assumptions)), "Bool"),
    );
    requires.push(...context.obligations.map((check) => ({ ...check, line })));
  }

  const given = conjunction(assumptions);
  const runtime = new Encoder(runtimeMode, width, true, call);
  const outputs = new Map<string, Term>();
  for (const field of returnFields(implementation.body, spec, records)) {
    const result = runtime.encode(field.expression, inputs, given);
    const expected = field.type === "boolean"
      ? "Bool"
      : field.type === "bytes"
      ? "Bytes"
      : "Int";
    const value = sort(result, expected);
    if (expected === "Int" && result.bits?.width !== width) {
      runtime.require(
        within(value, width),
        given,
        `Return value exceeds signed i${width}.`,
      );
    }
    outputs.set(field.name, result);
  }
  const checks: Query[] = [...runtime.obligations];
  const inner = optionType(spec.signature.returns);
  const invariantType = inner ?? spec.signature.returns;
  const fieldScope = fieldTerms(inner ? "result#payload" : "result", outputs);
  const invariantGuard = conjunction([
    given,
    outputs.get("result#present")?.code ?? "true",
  ]);
  for (
    const { line, expression } of invariants.get(invariantType) ?? []
  ) {
    const context = new Encoder(spec.overflow, width, false);
    const condition = sort(
      context.encode(expression, fieldScope, invariantGuard),
      "Bool",
    );
    checks.push(...context.obligations.map((check) => ({ ...check, line })), {
      test: `(and ${invariantGuard} (not ${condition}))`,
      line,
      postcondition: true,
      message:
        `Z3 found an input that violates the ${invariantType} invariant.`,
    });
  }
  const postNames = new Map([...inputs, ...outputs]);
  for (const clause of plan.ensures) {
    const context = new Encoder(spec.overflow, width, false);
    const when = clause.when
      ? sort(context.encode(clause.when, inputs, given), "Bool")
      : "true";
    const active = conjunction([given, when]);
    const ensures = sort(
      context.encode(clause.condition, postNames, active),
      "Bool",
    );
    checks.push(
      ...context.obligations.map((check) => ({ ...check, line: clause.line })),
      {
        test: `(and ${active} (not ${ensures}))`,
        line: clause.line,
        postcondition: true,
        message: "Z3 found an input that violates the integer contract.",
      },
    );
  }
  return { header, given, requires, checks, inputs, outputs };
}

function query(test: string): string[] {
  return ["(push)", `(assert ${test})`, "(check-sat)", "(pop)"];
}

function decoded(raw: string): IntegerScalar {
  if (raw === "true" || raw === "false") return raw === "true";
  if (raw.startsWith('"')) {
    return [...decodeString(raw)].map((unit) =>
      unit.charCodeAt(0).toString(16).padStart(2, "0")
    ).join("");
  }
  const negative = /^\(-\s+(\d+)\)$/.exec(raw)?.[1];
  return negative ? "-" + negative : raw;
}

async function witness(
  goal: Goal,
  failure: Query,
): Promise<Diagnostic["witness"]> {
  const outputs = failure.postcondition ? [...goal.outputs] : [];
  const symbols = [
    ...[...goal.inputs.values()].map(({ code }) => code),
    ...outputs.map((_, index) => `out${index}`),
  ];
  if (!symbols.length) return { kind: "smt", inputs: {} };
  const result = await solve([
    ...goal.header,
    `(assert ${failure.test})`,
    ...outputs.map(([, term], index) =>
      `(define-fun out${index} () ${solverSort(term)} ${term.code})`
    ),
    "(check-sat)",
    `(get-value (${symbols.join(" ")}))`,
  ]);
  const values = new Map(
    [...result.matchAll(
      /\((p\d+|out\d+)\s+(true|false|\d+|\(-\s+\d+\)|"[^"]*")\)/g,
    )]
      .map(([, symbol, value]) => [symbol, decoded(value ?? "")]),
  );
  const decodedValue = (symbol: string): IntegerScalar => {
    const value = values.get(symbol);
    if (value === undefined) {
      throw new VerificationError(
        "tool",
        "The Z3 integer counterexample could not be decoded.",
      );
    }
    return value;
  };
  const returned = new Map(outputs.map(([name], index) => [
    name,
    decodedValue(`out${index}`),
  ]));
  const fieldPrefix = returned.has("result#present")
    ? "result#payload."
    : "result.";
  const actual = returned.get("result") ??
    (returned.get("result#present") === false
      ? null
      : returned.size
      ? Object.fromEntries(
        [...returned].filter(([name]) => name.startsWith(fieldPrefix)).map((
          [name, value],
        ) => [name.slice(fieldPrefix.length), value]),
      )
      : undefined);
  return {
    kind: "smt",
    inputs: Object.fromEntries(
      [...goal.inputs].map(([name, { code }]) => [name, decodedValue(code)]),
    ),
    actual,
  };
}

async function checkQueries(
  goal: Goal,
): Promise<{ proved: number; failure?: Diagnostic }> {
  const checks = [
    ...goal.requires,
    { test: goal.given, message: "" },
    ...goal.checks,
  ];
  const verdicts = (await solve([
    ...goal.header,
    ...checks.flatMap(({ test }) => query(test)),
  ])).split(/\s+/);
  if (verdicts.length !== checks.length) {
    throw new VerificationError(
      "tool",
      "Unexpected number of Z3 integer verdicts.",
    );
  }
  let proved = 0;
  for (const [index, check] of checks.entries()) {
    const verdict = solverVerdict(verdicts[index] ?? "");
    if (index === goal.requires.length) {
      if (verdict !== "satisfiable") {
        throw new VerificationError(
          "proof",
          verdict === "proved"
            ? "Given clauses have no satisfying input."
            : "Z3 could not establish a satisfiable integer precondition.",
        );
      }
      continue;
    }
    if (verdict === "proved") {
      if (check.postcondition) proved++;
      continue;
    }
    if (verdict !== "satisfiable") {
      throw new VerificationError(
        "proof",
        "Z3 could not decide an integer obligation.",
        check.line,
      );
    }
    return {
      proved,
      failure: {
        stage: "proof",
        severity: "error",
        message: check.message,
        line: check.line,
        witness: await witness(goal, check),
      },
    };
  }
  return { proved };
}

export function validateIntegerInterface(spec: Spec): void {
  const plan = spec.integers;
  if (!plan) {
    throw new VerificationError(
      "check",
      "Expected portable interface contracts.",
    );
  }
  if (plan.examples.length || plan.fuzz.length) {
    throw new VerificationError(
      "parse",
      "Interfaces contain contracts and prose.",
    );
  }
  const width = widthOf(spec, {});
  const { inputs } = inputDomain(spec, {}, width);
  const output = spec.signature.returns;
  const sortName = output === "bytes"
    ? "Bytes"
    : output === "boolean"
    ? "Bool"
    : "Int";
  const posts = new Map<string, Term>([...inputs, ["result", {
    code: "result",
    sort: sortName,
  }]]);
  const encoder = new Encoder(spec.overflow, width, false);
  for (const { condition, line } of plan.requires) {
    validateInterfaceClause(encoder, condition, inputs, line);
  }
  for (const { condition, line, when } of plan.ensures) {
    if (when) validateInterfaceClause(encoder, when, inputs, line);
    validateInterfaceClause(encoder, condition, posts, line);
  }
}

function validateInterfaceClause(
  encoder: Encoder,
  condition: import("./expression.ts").Expression,
  scope: ReadonlyMap<string, Term>,
  line: number,
): void {
  try {
    sort(encoder.encode(condition, scope, "true"), "Bool");
  } catch (error) {
    if (!(error instanceof VerificationError)) throw error;
    throw new VerificationError("check", error.message, line);
  }
}

export async function proveInteger(
  spec: Spec,
  implementation: IntegerFunction,
  records: RecordShapes,
  invariants: Invariants,
  runtimeMode = spec.overflow,
  call?: PortableCall,
): Promise<{ proved: number; failure?: Diagnostic }> {
  return await checkQueries(
    goal(spec, implementation, records, invariants, runtimeMode, call),
  );
}
