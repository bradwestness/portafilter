import { VerificationError } from "../model.ts";
import type { Expression } from "./expression.ts";
import {
  bool,
  conjunction,
  int,
  numeral,
  type Obligation,
  sort,
  type Term,
} from "./smt-terms.ts";

export interface QuantifierContext {
  readonly obligations: Obligation[];
  readonly preamble: string[];
  readonly boundVars: readonly string[];
  readonly runtime: boolean;
  nextId(): number;
  withBound<T>(symbol: string, fn: () => T): T;
  require(condition: string, guard: string, message: string): void;
  encode(
    expression: Expression,
    names: ReadonlyMap<string, Term>,
    guard: string,
  ): Term;
}

export function encodeLoad(
  ctx: QuantifierContext,
  expression: Extract<Expression, { kind: "load" }>,
  names: ReadonlyMap<string, Term>,
  guard: string,
): Term {
  const collection = ctx.encode(expression.operand, names, guard);
  const index = sort(ctx.encode(expression.index, names, guard), "Int");
  if (collection.sort === "Array" && collection.lengthCode) {
    ctx.require(
      `(and (<= 0 ${index}) (< ${index} ${collection.lengthCode}))`,
      guard,
      "Array index can be out of bounds.",
    );
    if (ctx.runtime) {
      ctx.require(
        `(<= ${index} 9007199254740991)`,
        guard,
        "Array index must be exactly representable as a JavaScript number.",
      );
    }
    return int(`(select ${collection.code} ${index})`, collection.elementWidth);
  }
  const bytes = sort(collection, "Bytes");
  ctx.require(
    `(and (<= 0 ${index}) (< ${index} (str.len ${bytes})))`,
    guard,
    "Byte index can be out of bounds.",
  );
  if (ctx.runtime) {
    ctx.require(
      `(<= ${index} 9007199254740991)`,
      guard,
      "Byte index must be exactly representable as a JavaScript number.",
    );
  }
  return int(`(- (str.to_code (str.at ${bytes} ${index})) 65536)`);
}

export function encodeQuantifier(
  ctx: QuantifierContext,
  expression: Extract<Expression, { kind: "forall" | "exists" }>,
  names: ReadonlyMap<string, Term>,
  guard: string,
): Term {
  const low = sort(ctx.encode(expression.low, names, guard), "Int");
  const high = sort(ctx.encode(expression.high, names, guard), "Int");
  const code = `q${ctx.nextId()}`;
  const range = `(and (<= ${low} ${code}) (< ${code} ${high}))`;
  const scope = new Map([...names, [expression.name, int(code)]]);
  const first = ctx.obligations.length;
  const body = ctx.withBound(
    code,
    () =>
      sort(
        ctx.encode(expression.body, scope, conjunction([guard, range])),
        "Bool",
      ),
  );
  const pending = ctx.obligations.splice(first);
  ctx.obligations.push(
    ...pending.map((item) => ({
      ...item,
      test: `(exists ((${code} Int)) ${item.test})`,
    })),
  );
  return expression.kind === "forall"
    ? bool(`(forall ((${code} Int)) (=> ${range} ${body}))`)
    : bool(`(exists ((${code} Int)) (and ${range} ${body}))`);
}

function unrollSmallCount(
  ctx: QuantifierContext,
  expression: Extract<Expression, { kind: "count" }>,
  names: ReadonlyMap<string, Term>,
  guard: string,
): Term | undefined {
  if (
    expression.low.kind !== "integer" || expression.high.kind !== "integer"
  ) {
    return undefined;
  }
  const lo = BigInt(expression.low.value);
  const hi = BigInt(expression.high.value);
  if (hi <= lo) return int("0");
  if (hi - lo > 16n) return undefined;
  const items: string[] = [];
  for (let i = lo; i < hi; i++) {
    const scope = new Map([...names, [expression.name, int(numeral(i))]]);
    const cond = sort(ctx.encode(expression.body, scope, guard), "Bool");
    items.push(`(ite ${cond} 1 0)`);
  }
  return int(items.length === 1 ? items[0]! : `(+ ${items.join(" ")})`);
}

export function encodeCount(
  ctx: QuantifierContext,
  expression: Extract<Expression, { kind: "count" }>,
  names: ReadonlyMap<string, Term>,
  guard: string,
): Term {
  const unrolled = unrollSmallCount(ctx, expression, names, guard);
  if (unrolled) return unrolled;

  const low = sort(ctx.encode(expression.low, names, guard), "Int");
  const high = sort(ctx.encode(expression.high, names, guard), "Int");
  const id = ctx.nextId();
  const qSym = `q${id}`;
  const rangeQ = `(and (<= ${low} ${qSym}) (< ${qSym} ${high}))`;
  const scopeQ = new Map([...names, [expression.name, int(qSym)]]);
  const first = ctx.obligations.length;
  const bodyQ = ctx.withBound(qSym, () =>
    sort(
      ctx.encode(expression.body, scopeQ, conjunction([guard, rangeQ])),
      "Bool",
    ));
  const pending = ctx.obligations.splice(first);
  ctx.obligations.push(
    ...pending.map((item) => ({
      ...item,
      test: `(exists ((${qSym} Int)) ${item.test})`,
    })),
  );

  const fnName = `vm_cnt_${id}`;
  const kSym = `ck${id}`;
  const loSym = `clo${id}`;
  const idxSym = `(- ${kSym} 1)`;
  const extraParams = ctx.boundVars.map((v) => ` (${v} Int)`).join("");
  const extraArgs = ctx.boundVars.map((v) => ` ${v}`).join("");
  const recScope = new Map([...names, [expression.name, int(idxSym)]]);
  const obMark = ctx.obligations.length;
  const bodyRec = ctx.withBound(
    kSym,
    () => sort(ctx.encode(expression.body, recScope, guard), "Bool"),
  );
  ctx.obligations.splice(obMark);

  ctx.preamble.push(
    `(define-fun-rec ${fnName} ((${kSym} Int) (${loSym} Int)${extraParams}) Int (ite (<= ${kSym} ${loSym}) 0 (+ (${fnName} (- ${kSym} 1) ${loSym}${extraArgs}) (ite ${bodyRec} 1 0))))`,
  );
  const call = `(${fnName} ${high} ${low}${extraArgs})`;
  if (ctx.boundVars.length === 0) {
    ctx.preamble.push(
      `(assert (and (<= 0 ${call}) (<= ${call} (ite (<= ${low} ${high}) (- ${high} ${low}) 0))))`,
      `(assert (=> (and (<= ${low} ${high}) (forall ((${qSym} Int)) (=> ${rangeQ} ${bodyQ}))) (= ${call} (- ${high} ${low}))))`,
      `(assert (= (= ${call} 0) (not (exists ((${qSym} Int)) (and ${rangeQ} ${bodyQ})))))`,
    );
  }
  return int(call);
}

function collectionInfo(
  term: Term,
): { len: string; elem: (idx: string) => string } | undefined {
  if (term.sort === "Array" && term.lengthCode) {
    return {
      len: term.lengthCode,
      elem: (idx) => `(select ${term.code} ${idx})`,
    };
  }
  if (term.sort === "Bytes") {
    return {
      len: `(str.len ${term.code})`,
      elem: (idx) => `(- (str.to_code (str.at ${term.code} ${idx})) 65536)`,
    };
  }
  return undefined;
}

export function encodePermutation(
  ctx: QuantifierContext,
  expression: Extract<Expression, { kind: "permutation" }>,
  names: ReadonlyMap<string, Term>,
  guard: string,
): Term {
  const left = ctx.encode(expression.left, names, guard);
  const right = ctx.encode(expression.right, names, guard);
  const infoA = collectionInfo(left);
  const infoB = collectionInfo(right);
  if (!infoA || !infoB || left.sort !== right.sort) {
    throw new VerificationError(
      "proof",
      "permutation(a, b) requires two arrays or two byte sequences of the same kind.",
    );
  }
  if (left.code === right.code && infoA.len === infoB.len) {
    return bool("true");
  }
  const id = ctx.nextId();
  const mulA = `vm_mula_${id}`;
  const mulB = `vm_mulb_${id}`;
  const kSym = `pk${id}`;
  const vSym = `pv${id}`;
  const prev = `(- ${kSym} 1)`;
  const extraParams = ctx.boundVars.map((v) => ` (${v} Int)`).join("");
  const extraArgs = ctx.boundVars.map((v) => ` ${v}`).join("");
  ctx.preamble.push(
    `(define-fun-rec ${mulA} ((${kSym} Int) (${vSym} Int)${extraParams}) Int (ite (<= ${kSym} 0) 0 (+ (${mulA} ${prev} ${vSym}${extraArgs}) (ite (= ${
      infoA.elem(prev)
    } ${vSym}) 1 0))))`,
    `(define-fun-rec ${mulB} ((${kSym} Int) (${vSym} Int)${extraParams}) Int (ite (<= ${kSym} 0) 0 (+ (${mulB} ${prev} ${vSym}${extraArgs}) (ite (= ${
      infoB.elem(prev)
    } ${vSym}) 1 0))))`,
  );
  return bool(
    `(and (= ${infoA.len} ${infoB.len}) (forall ((${vSym} Int)) (= (${mulA} ${infoA.len} ${vSym}${extraArgs}) (${mulB} ${infoB.len} ${vSym}${extraArgs}))))`,
  );
}
