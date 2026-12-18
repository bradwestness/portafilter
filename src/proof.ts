import {
  and,
  evaluate,
  not,
  numericLiterals,
  readResult,
  truth,
} from "./condition.ts";
import {
  type Condition,
  type Diagnostic,
  type Implementation,
  type Spec,
  type Value,
  VerificationError,
} from "./model.ts";
import { run } from "./process.ts";

function resultFor(implementation: Implementation, input: number): Value {
  return implementation.cases.find(({ when }) => evaluate(when, input))
    ?.value ??
    implementation.otherwise;
}

function partition(spec: Spec, implementation: Implementation): number[] {
  const conditions = [
    ...spec.given,
    ...spec.contracts.flatMap(({ when, ensures }) => [when ?? truth, ensures]),
    ...implementation.cases.map(({ when }) => when),
  ];
  const constants = new Set(conditions.flatMap(numericLiterals));
  let other = 0;
  while (constants.has(other)) other++;
  // Every remaining number, including NaN and infinities, compares unequal to all literals.
  return [...constants].sort((left, right) => left - right).concat(other);
}

function encode(
  condition: Condition,
  numbers: number[],
  value?: Value,
): string {
  switch (condition.kind) {
    case "constant":
      return String(condition.value);
    case "and":
    case "or":
      return `(${condition.kind} ${encode(condition.left, numbers, value)} ${
        encode(condition.right, numbers, value)
      })`;
    case "not":
      return `(not ${encode(condition.operand, numbers, value)})`;
    case "compare": {
      if (condition.reference.kind === "result") {
        if (value === undefined) {
          throw new VerificationError("proof", "Unexpected result reference.");
        }
        const same =
          readResult(value, condition.reference.field) === condition.value;
        return String(condition.operator === "eq" ? same : !same);
      }
      const index = numbers.indexOf(condition.value as number);
      if (index < 0) {
        throw new VerificationError("proof", "Unknown numeric comparison.");
      }
      const equality = `(= input ${index})`;
      return condition.operator === "eq" ? equality : `(not ${equality})`;
    }
  }
}

function paths(
  implementation: Implementation,
): { when: Condition; value: Value }[] {
  let remaining = truth;
  const branches = implementation.cases.map(({ when, value }) => {
    const active = and(remaining, when);
    remaining = and(remaining, not(when));
    return { when: active, value };
  });
  return [...branches, { when: remaining, value: implementation.otherwise }];
}

function queries(
  spec: Spec,
  implementation: Implementation,
  numbers: number[],
): string {
  const header = [
    "(set-logic QF_LIA)",
    "(set-option :timeout 3000)",
    "(declare-const input Int)",
    `(assert (and (<= 0 input) (< input ${numbers.length})))`,
    ...spec.given.map((condition) => `(assert ${encode(condition, numbers)})`),
    "(check-sat)",
  ];
  const implementationPaths = paths(implementation);
  const checks = spec.contracts.flatMap(({ when, ensures }) => {
    const violations = implementationPaths.map(({ when: path, value }) =>
      `(and ${encode(path, numbers)} (not ${encode(ensures, numbers, value)}))`
    );
    return [
      "(push)",
      `(assert (and ${encode(when ?? truth, numbers)} (or false ${
        violations.join(" ")
      })))`,
      "(check-sat)",
      "(pop)",
    ];
  });
  return [...header, ...checks, "(exit)", ""].join("\n");
}

export async function prove(
  spec: Spec,
  implementation: Implementation,
): Promise<{ proved: number; failure?: Diagnostic }> {
  const numbers = partition(spec, implementation);
  let output;
  try {
    output = await run(
      "z3",
      ["-in", "-smt2"],
      queries(spec, implementation, numbers),
    );
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new VerificationError("tool", "Z3 was not found on PATH.");
    }
    throw error;
  }
  const [given, ...verdicts] = output.stdout.trim().split(/\s+/);
  if (!output.success || verdicts.length !== spec.contracts.length) {
    throw new VerificationError(
      "tool",
      "Z3 did not produce the expected proof results.",
    );
  }
  if (given === "unsat") {
    throw new VerificationError(
      "proof",
      "Given clauses have no satisfying input.",
    );
  }
  if (given !== "sat") {
    throw new VerificationError(
      "proof",
      "Z3 could not establish a satisfiable precondition.",
    );
  }

  const index = verdicts.findIndex((verdict) => verdict !== "unsat");
  if (index < 0) return { proved: verdicts.length };
  const contract = spec.contracts[index];
  if (verdicts[index] !== "sat" || !contract) {
    throw new VerificationError(
      "proof",
      "Z3 could not decide the contract.",
      contract?.line,
    );
  }

  const input = numbers.find((number) =>
    spec.given.every((condition) => evaluate(condition, number)) &&
    evaluate(contract.when ?? truth, number) &&
    !evaluate(contract.ensures, number, resultFor(implementation, number))
  );
  if (input === undefined) {
    throw new VerificationError(
      "tool",
      "The Z3 counterexample could not be decoded.",
    );
  }
  return {
    proved: index,
    failure: {
      severity: "error",
      stage: "proof",
      line: contract.line,
      message: "Z3 found an input that violates the contract.",
      witness: {
        kind: "smt",
        inputs: { [spec.signature.parameter]: input },
        actual: resultFor(implementation, input),
      },
    },
  };
}
