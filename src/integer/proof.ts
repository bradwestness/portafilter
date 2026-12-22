import type { PortableCall } from "./calls.ts";
import { stringDomain } from "../string-proof.ts";
import {
  fieldTerms,
  type Invariants,
  layout,
  returnFields,
} from "./records.ts";
import { arrayElementWidth } from "./arrays.ts";
import type { Expression, RecordShapes } from "./expression.ts";
import {
  type Diagnostic,
  type OverflowMode,
  type Spec,
  VerificationError,
} from "../model.ts";
import { solve } from "../solver.ts";
import { solverVerdict } from "../solver-verdict.ts";
import { integerWidth, optionType } from "./expression.ts";
import type { IntegerFunction } from "./lower.ts";
import {
  conjunction,
  Encoder,
  sort,
  type Term,
  widthGuard,
  within,
} from "./smt.ts";
import { decodeWitness, type ProofGoal, type ProofQuery } from "./witness.ts";

export function widthsOf(spec: Spec, records: RecordShapes): Set<number> {
  const parameters = [...spec.signature.parameters, {
    name: "result",
    type: spec.signature.returns,
  }];
  const widths = new Set<number>();
  for (const { name, type } of parameters) {
    for (const [, primitive] of layout(name, type, records)) {
      const w = integerWidth(primitive) ?? arrayElementWidth(primitive);
      if (w) widths.add(w);
    }
  }
  if (!widths.size) widths.add(64);
  return widths;
}

export function widthOf(spec: Spec, records: RecordShapes): number {
  return Math.max(...widthsOf(spec, records));
}

function sortFor(type: string): Term["sort"] {
  if (type === "boolean") return "Bool";
  if (type === "bytes") return "Bytes";
  if (arrayElementWidth(type)) return "Array";
  return "Int";
}

function inputDomain(
  spec: Spec,
  records: RecordShapes,
): { inputs: Map<string, Term>; header: string[] } {
  const inputs = new Map<string, Term>();
  const header = ["(set-logic ALL)", "(set-option :timeout 3000)"];
  const parameters = spec.signature.parameters.flatMap(({ name, type }) =>
    layout(name, type, records)
  );
  for (const [index, [name, type]] of parameters.entries()) {
    const code = `p${index}`;
    const termSort = sortFor(type);
    const elemWidth = arrayElementWidth(type);
    if (termSort === "Bytes") {
      inputs.set(name, { code, sort: "Bytes" });
      header.push(
        ...stringDomain(code, 255),
        `(assert ${widthGuard(code)})`,
      );
    } else if (termSort === "Array" && elemWidth) {
      const lenCode = `${code}_len`;
      inputs.set(name, {
        code,
        sort: "Array",
        lengthCode: lenCode,
        elementWidth: elemWidth,
      });
      header.push(
        `(declare-const ${code} (Array Int Int))`,
        `(declare-const ${lenCode} Int)`,
        `(assert (and (<= 0 ${lenCode}) (<= ${lenCode} 9007199254740991)))`,
        `(assert (forall ((ai Int)) (=> (and (<= 0 ai) (< ai ${lenCode})) ${
          within(`(select ${code} ai)`, elemWidth)
        })))`,
      );
    } else if (termSort === "Int") {
      const width = integerWidth(type) ?? 64;
      inputs.set(name, { code, sort: "Int", width });
      header.push(
        `(declare-const ${code} Int)`,
        `(assert ${within(code, width)})`,
      );
    } else {
      inputs.set(name, { code, sort: "Bool" });
      header.push(`(declare-const ${code} Bool)`);
    }
  }
  return { inputs, header };
}

function checkExitInvariants(
  spec: Spec,
  invariants: Invariants,
  width: number,
  allowedWidths: ReadonlySet<number>,
  given: string,
  postInputs: ReadonlyMap<string, Term>,
  outputs: ReadonlyMap<string, Term>,
  checks: ProofQuery[],
): void {
  const inner = optionType(spec.signature.returns);
  const invariantType = inner ?? spec.signature.returns;
  const fieldScope = fieldTerms(inner ? "result#payload" : "result", outputs);
  const invariantGuard = conjunction([
    given,
    outputs.get("result#present")?.code ?? "true",
  ]);
  for (const { line, expression } of invariants.get(invariantType) ?? []) {
    const context = new Encoder(
      spec.overflow,
      width,
      false,
      undefined,
      undefined,
      allowedWidths,
    );
    const condition = sort(
      context.encode(expression, fieldScope, invariantGuard),
      "Bool",
    );
    const preamble = context.preamble.length ? context.preamble : undefined;
    checks.push(
      ...context.obligations.map((check) => ({ ...check, line, preamble })),
      {
        test: `(and ${invariantGuard} (not ${condition}))`,
        line,
        postcondition: true,
        preamble,
        message:
          `Z3 found an input that violates the ${invariantType} invariant.`,
      },
    );
  }
  for (const param of spec.signature.parameters) {
    if (!param.mutable) continue;
    const scope = fieldTerms(param.name, postInputs);
    for (const { line, expression } of invariants.get(param.type) ?? []) {
      const context = new Encoder(
        spec.overflow,
        width,
        false,
        undefined,
        undefined,
        allowedWidths,
      );
      const condition = sort(context.encode(expression, scope, given), "Bool");
      const preamble = context.preamble.length ? context.preamble : undefined;
      checks.push(
        ...context.obligations.map((check) => ({ ...check, line, preamble })),
        {
          test: `(and ${given} (not ${condition}))`,
          line,
          postcondition: true,
          preamble,
          message:
            `Z3 found an input that violates the ${param.type} exit invariant on ${param.name}.`,
        },
      );
    }
  }
}

function encodeMutations(
  spec: Spec,
  implementation: IntegerFunction,
  records: RecordShapes,
  inputs: ReadonlyMap<string, Term>,
  runtime: Encoder,
  given: string,
): Map<string, Term> {
  const postInputs = new Map(inputs);
  const mutations = implementation.mutations;
  if (!mutations) return postInputs;
  const fieldTypes = new Map(
    spec.signature.parameters.flatMap(({ name, type }) =>
      layout(name, type, records)
    ),
  );
  for (const [key, expr] of Object.entries(mutations)) {
    const fieldType = fieldTypes.get(key);
    if (!fieldType) {
      throw new VerificationError("check", `Unknown mutated field ${key}.`);
    }
    const term = runtime.encode(expr, inputs, given);
    const expected = sortFor(fieldType);
    const value = sort(term, expected);
    const fieldWidth = integerWidth(fieldType);
    if (fieldWidth && term.bits?.width !== fieldWidth) {
      runtime.require(
        within(value, fieldWidth),
        given,
        `Mutated field ${key} exceeds signed i${fieldWidth}.`,
      );
    }
    postInputs.set(
      key,
      fieldWidth ? { ...term, width: fieldWidth } : term,
    );
  }
  return postInputs;
}

function goal(
  spec: Spec,
  implementation: IntegerFunction,
  records: RecordShapes,
  invariants: Invariants,
  runtimeMode: OverflowMode,
  call?: PortableCall,
): ProofGoal {
  const plan = spec.integers;
  if (!plan) {
    throw new VerificationError("tool", "Missing integer specification.");
  }
  const allowedWidths = widthsOf(spec, records);
  const width = Math.max(...allowedWidths);
  const { header, inputs } = inputDomain(spec, records);
  const requires: ProofQuery[] = [];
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
    const context = new Encoder(
      spec.overflow,
      width,
      false,
      undefined,
      undefined,
      allowedWidths,
    );
    assumptions.push(
      sort(context.encode(condition, scope, conjunction(assumptions)), "Bool"),
    );
    header.push(...context.preamble);
    requires.push(...context.obligations.map((check) => ({ ...check, line })));
  }

  const given = conjunction(assumptions);
  const runtime = new Encoder(
    runtimeMode,
    width,
    true,
    call,
    undefined,
    allowedWidths,
  );
  const postInputs = encodeMutations(
    spec,
    implementation,
    records,
    inputs,
    runtime,
    given,
  );
  const outputs = new Map<string, Term>();
  for (const field of returnFields(implementation.body, spec, records)) {
    const result = runtime.encode(field.expression, inputs, given);
    const expected = sortFor(field.type);
    const value = sort(result, expected);
    const returnWidth = integerWidth(field.type);
    if (returnWidth && result.bits?.width !== returnWidth) {
      runtime.require(
        within(value, returnWidth),
        given,
        `Return value exceeds signed i${returnWidth}.`,
      );
    }
    outputs.set(
      field.name,
      returnWidth ? { ...result, width: returnWidth } : result,
    );
  }
  const checks: ProofQuery[] = [...runtime.obligations];
  checkExitInvariants(
    spec,
    invariants,
    width,
    allowedWidths,
    given,
    postInputs,
    outputs,
    checks,
  );
  const postNames = new Map([...postInputs, ...outputs]);
  for (const clause of plan.ensures) {
    const context = new Encoder(
      spec.overflow,
      width,
      false,
      undefined,
      inputs,
      allowedWidths,
    );
    const when = clause.when
      ? sort(context.encode(clause.when, inputs, given), "Bool")
      : "true";
    const active = conjunction([given, when]);
    const ensures = sort(
      context.encode(clause.condition, postNames, active),
      "Bool",
    );
    const preamble = context.preamble.length ? context.preamble : undefined;
    checks.push(
      ...context.obligations.map((check) => ({
        ...check,
        line: clause.line,
        preamble,
      })),
      {
        test: `(and ${active} (not ${ensures}))`,
        line: clause.line,
        postcondition: true,
        preamble,
        message: "Z3 found an input that violates the integer contract.",
      },
    );
  }
  return { header, given, requires, checks, inputs, outputs };
}

function query(check: Pick<ProofQuery, "test" | "preamble">): string[] {
  return [
    "(push)",
    ...(check.preamble ?? []),
    `(assert ${check.test})`,
    "(check-sat)",
    "(pop)",
  ];
}

async function checkQueries(
  proofGoal: ProofGoal,
): Promise<{ proved: number; failure?: Diagnostic }> {
  const checks = [
    ...proofGoal.requires,
    { test: proofGoal.given, message: "" },
    ...proofGoal.checks,
  ];
  const verdicts = (await solve([
    ...proofGoal.header,
    ...checks.flatMap((check) => query(check)),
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
    if (index === proofGoal.requires.length) {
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
        witness: await decodeWitness(proofGoal, check),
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
  const allowedWidths = widthsOf(spec, {});
  const width = Math.max(...allowedWidths);
  const { inputs } = inputDomain(spec, {});
  const output = spec.signature.returns;
  const posts = new Map<string, Term>(inputs);
  if (output !== "void") {
    const elemWidth = arrayElementWidth(output);
    posts.set("result", {
      code: "result",
      sort: sortFor(output),
      width: integerWidth(output),
      lengthCode: elemWidth ? "result_len" : undefined,
      elementWidth: elemWidth,
    });
  }
  const encoder = new Encoder(
    spec.overflow,
    width,
    false,
    undefined,
    inputs,
    allowedWidths,
  );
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
  condition: Expression,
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
