import { type Diagnostic, VerificationError } from "../model.ts";
import { solve } from "../solver.ts";
import { decodeString } from "../string-proof.ts";
import type { IntegerScalar } from "./expression.ts";
import { type Obligation, solverSort, type Term } from "./smt.ts";

export interface ProofQuery extends Obligation {
  line?: number;
  postcondition?: boolean;
  preamble?: string[];
}

export interface ProofGoal {
  header: string[];
  given: string;
  requires: ProofQuery[];
  checks: ProofQuery[];
  inputs: Map<string, Term>;
  outputs: Map<string, Term>;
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

function parseValues(result: string): Map<string, IntegerScalar> {
  return new Map(
    [...result.matchAll(
      /\(((?:p\d+(?:_len)?|out\d+|arr_\d+_\d+))\s+(true|false|\d+|\(-\s+\d+\)|"[^"]*")\)/g,
    )].map(([, symbol, value]) => [symbol ?? "", decoded(value ?? "")]),
  );
}

function requireValue(
  values: ReadonlyMap<string, IntegerScalar>,
  symbol: string,
): IntegerScalar {
  const value = values.get(symbol);
  if (value === undefined) {
    throw new VerificationError(
      "tool",
      "The Z3 integer counterexample could not be decoded.",
    );
  }
  return value;
}

export async function decodeWitness(
  goal: ProofGoal,
  failure: ProofQuery,
): Promise<Diagnostic["witness"]> {
  const outputs = failure.postcondition
    ? [...goal.outputs].filter(([, term]) => term.sort !== "Array")
    : [];
  const scalarInputs = [...goal.inputs].filter(([, term]) =>
    term.sort !== "Array"
  );
  const arrayInputs = [...goal.inputs].filter(([, term]) =>
    term.sort === "Array"
  );
  const symbols = [
    ...scalarInputs.map(([, { code }]) => code),
    ...arrayInputs.map(([, term]) => term.lengthCode!),
    ...outputs.map((_, index) => `out${index}`),
  ];
  if (!symbols.length) return { kind: "smt", inputs: {} };
  const result = await solve([
    ...goal.header,
    ...(failure.preamble ?? []),
    `(assert ${failure.test})`,
    ...outputs.map(([, term], index) =>
      `(define-fun out${index} () ${solverSort(term)} ${term.code})`
    ),
    "(check-sat)",
    `(get-value (${symbols.join(" ")}))`,
  ]);
  const values = parseValues(result);
  const inputs: Record<string, IntegerScalar | string[]> = Object.fromEntries(
    scalarInputs.map(([name, { code }]) => [name, requireValue(values, code)]),
  );
  if (arrayInputs.length) {
    const elemDefs: string[] = [];
    const elemSyms: string[] = [];
    const lengths = arrayInputs.map(([, term]) => {
      const len = Number(requireValue(values, term.lengthCode!));
      return Math.max(0, Math.min(len, 16));
    });
    for (const [arrIdx, [, term]] of arrayInputs.entries()) {
      const len = lengths[arrIdx] ?? 0;
      for (let i = 0; i < len; i++) {
        const sym = `arr_${arrIdx}_${i}`;
        elemDefs.push(`(define-fun ${sym} () Int (select ${term.code} ${i}))`);
        elemSyms.push(sym);
      }
    }
    const elemValues = elemSyms.length
      ? parseValues(
        await solve([
          ...goal.header,
          ...(failure.preamble ?? []),
          `(assert ${failure.test})`,
          ...arrayInputs.map(([, term]) =>
            `(assert (= ${term.lengthCode} ${
              requireValue(values, term.lengthCode!)
            }))`
          ),
          ...elemDefs,
          "(check-sat)",
          `(get-value (${elemSyms.join(" ")}))`,
        ]),
      )
      : new Map<string, IntegerScalar>();
    for (const [arrIdx, [name]] of arrayInputs.entries()) {
      const len = lengths[arrIdx] ?? 0;
      inputs[name] = Array.from(
        { length: len },
        (_, i) => String(requireValue(elemValues, `arr_${arrIdx}_${i}`)),
      );
    }
  }
  const returned = new Map(outputs.map(([name], index) => [
    name,
    requireValue(values, `out${index}`),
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
  return { kind: "smt", inputs, actual };
}
