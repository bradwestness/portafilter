import type { PortableCall } from "./calls.ts";
import { smtString } from "../string-proof.ts";
import { type OverflowMode, VerificationError } from "../model.ts";
import type { Expression, Operator } from "./expression.ts";
import {
  absolute,
  bits,
  bool,
  conjunction,
  int,
  numeral,
  type Obligation,
  quotient,
  signed,
  solverSort,
  sort,
  type Term,
  widthGuard,
  within,
  wrap,
} from "./smt-terms.ts";

export {
  conjunction,
  numeral,
  type Obligation,
  solverSort,
  sort,
  type Term,
  widthGuard,
  within,
};

const bitwise = new Map<Operator, string>([
  ["&", "bvand"],
  ["|", "bvor"],
  ["^", "bvxor"],
  ["<<", "bvshl"],
  [">>", "bvashr"],
]);
const ordered = new Set<Operator>(["<", "<=", ">", ">="]);

export class Encoder {
  readonly obligations: Obligation[] = [];
  #quantifiers = 0;

  constructor(
    readonly mode: OverflowMode,
    readonly width: number,
    readonly runtime: boolean,
    readonly call?: PortableCall,
    readonly preState?: ReadonlyMap<string, Term>,
    readonly allowedWidths: ReadonlySet<number> = new Set([width]),
  ) {}

  require(condition: string, guard: string, message: string): void {
    this.obligations.push({
      test: `(and ${guard} (not ${condition}))`,
      message,
    });
  }

  #opWidth(left: Term, right: Term): number {
    if (left.width && right.width) return Math.max(left.width, right.width);
    return left.width ?? right.width ?? this.width;
  }

  #numeric(
    code: string,
    guard: string,
    raw: boolean,
    width = this.width,
    untyped = false,
  ): Term {
    const tagWidth = untyped ? undefined : width;
    if (this.runtime) {
      if (this.mode !== "unbounded" && !raw) {
        this.require(
          within(code, width),
          guard,
          `Integer operation overflows signed i${width}.`,
        );
      }
      return int(code, tagWidth);
    }
    return int(this.mode === "bv" ? wrap(code, width) : code, tagWidth);
  }

  #division(
    operator: "/" | "%",
    a: string,
    b: string,
    guard: string,
    opWidth: number,
  ): string {
    this.require(`(not (= ${b} 0))`, guard, "Integer divisor can be zero.");
    if (this.runtime && this.mode === "checked") {
      const minimum = numeral(-(1n << BigInt(opWidth - 1)));
      this.require(
        `(not (and (= ${a} ${minimum}) (= ${b} (- 1))))`,
        guard,
        "Signed minimum divided or reduced by -1 overflows.",
      );
    }
    if (operator === "/") return quotient(a, b);
    return `(let ((abs_remainder (mod ${absolute(a)} ${
      absolute(b)
    }))) (ite (< ${a} 0) (- abs_remainder) abs_remainder))`;
  }

  #bitOperation(
    operator: Operator,
    instruction: string,
    left: Term,
    right: Term,
    guard: string,
    raw: boolean,
    opWidth: number,
  ): Term {
    if (this.mode === "unbounded") {
      throw new VerificationError(
        "proof",
        "Bitwise and shift operations require a fixed-width arithmetic mode.",
      );
    }
    const a = sort(left, "Int");
    const b = sort(right, "Int");
    const shift = operator === "<<" || operator === ">>";
    if (this.runtime || this.mode === "checked") {
      if (left.bits?.width !== opWidth) {
        this.require(
          within(a, opWidth),
          guard,
          "Bitwise or shift left operand exceeds the integer width.",
        );
      }
      if (!shift && right.bits?.width !== opWidth) {
        this.require(
          within(b, opWidth),
          guard,
          "Bitwise right operand exceeds the integer width.",
        );
      }
    }
    if (shift) {
      this.require(
        `(and (<= 0 ${b}) (< ${b} ${opWidth}))`,
        guard,
        "Shift count must be within the integer width.",
      );
    }
    const width = shift && (this.runtime || this.mode === "checked")
      ? opWidth * 2
      : opWidth;
    const result = signed(
      `(${instruction} ${bits(left, width)} ${bits(right, width)})`,
      width,
    );
    return width === opWidth
      ? result
      : this.#numeric(result.code, guard, raw, opWidth);
  }

  #arithmetic(
    operator: Operator,
    left: Term,
    right: Term,
    guard: string,
    raw: boolean,
  ): Term {
    const a = sort(left, "Int");
    const b = sort(right, "Int");
    if (ordered.has(operator)) return bool(`(${operator} ${a} ${b})`);
    const opWidth = this.#opWidth(left, right);
    if (operator === "/" || operator === "%") {
      return this.#numeric(
        this.#division(operator, a, b, guard, opWidth),
        guard,
        raw,
        opWidth,
      );
    }
    const instruction = bitwise.get(operator);
    if (instruction) {
      return this.#bitOperation(
        operator,
        instruction,
        left,
        right,
        guard,
        raw,
        opWidth,
      );
    }
    return this.#numeric(`(${operator} ${a} ${b})`, guard, raw, opWidth);
  }

  #equality(operator: "==" | "!=", a: Term, b: Term): Term {
    if (this.runtime && (a.sort === "Bytes" || b.sort === "Bytes")) {
      throw new VerificationError(
        "proof",
        "JavaScript byte sequence identity is outside the content model.",
      );
    }
    if (this.runtime && (a.sort === "Array" || b.sort === "Array")) {
      throw new VerificationError(
        "proof",
        "JavaScript array identity is outside the content model.",
      );
    }
    const sameSort = sort(b, a.sort);
    let equality: string;
    if (a.sort === "Array" && a.lengthCode && b.lengthCode) {
      const idx = `eq${this.#quantifiers++}`;
      equality =
        `(and (= ${a.lengthCode} ${b.lengthCode}) (forall ((${idx} Int)) (=> (and (<= 0 ${idx}) (< ${idx} ${a.lengthCode})) (= (select ${a.code} ${idx}) (select ${sameSort} ${idx})))))`;
    } else if (a.bits && b.bits && a.bits.width === b.bits.width) {
      equality = `(= ${a.bits.code} ${b.bits.code})`;
    } else {
      equality = `(= ${a.code} ${sameSort})`;
    }
    return bool(operator === "==" ? equality : `(not ${equality})`);
  }

  #binary(
    expression: Extract<Expression, { kind: "binary" }>,
    names: ReadonlyMap<string, Term>,
    guard: string,
    raw: boolean,
  ): Term {
    const { operator, left, right } = expression;
    const a = this.encode(left, names, guard);
    if (operator === "and" || operator === "or" || operator === "implies") {
      const first = sort(a, "Bool");
      const condition = operator === "or" ? `(not ${first})` : first;
      const second = sort(
        this.encode(right, names, conjunction([guard, condition])),
        "Bool",
      );
      return bool(
        `(${operator === "implies" ? "=>" : operator} ${first} ${second})`,
      );
    }
    const b = this.encode(right, names, guard);
    if (operator === "==" || operator === "!=") {
      return this.#equality(operator, a, b);
    }
    return this.#arithmetic(operator, a, b, guard, raw);
  }

  #conditional(
    expression: Extract<Expression, { kind: "if" }>,
    names: ReadonlyMap<string, Term>,
    guard: string,
  ): Term {
    const test = sort(this.encode(expression.condition, names, guard), "Bool");
    const yes = this.encode(expression.yes, names, conjunction([guard, test]));
    const no = this.encode(
      expression.no,
      names,
      conjunction([guard, `(not ${test})`]),
    );
    const width = yes.width && no.width
      ? Math.max(yes.width, no.width)
      : yes.width ?? no.width;
    return {
      sort: yes.sort,
      code: `(ite ${test} ${yes.code} ${sort(no, yes.sort)})`,
      width,
    };
  }

  #universal(
    expression: Extract<Expression, { kind: "forall" }>,
    names: ReadonlyMap<string, Term>,
    guard: string,
  ): Term {
    const low = sort(this.encode(expression.low, names, guard), "Int");
    const high = sort(this.encode(expression.high, names, guard), "Int");
    const code = `q${this.#quantifiers++}`;
    const range = `(and (<= ${low} ${code}) (< ${code} ${high}))`;
    const scope = new Map([...names, [expression.name, int(code)]]);
    const first = this.obligations.length;
    const body = sort(
      this.encode(expression.body, scope, conjunction([guard, range])),
      "Bool",
    );
    const pending = this.obligations.splice(first);
    this.obligations.push(
      ...pending.map((item) => ({
        ...item,
        test: `(exists ((${code} Int)) ${item.test})`,
      })),
    );
    return bool(`(forall ((${code} Int)) (=> ${range} ${body}))`);
  }

  #load(
    expression: Extract<Expression, { kind: "load" }>,
    names: ReadonlyMap<string, Term>,
    guard: string,
  ): Term {
    const collection = this.encode(expression.operand, names, guard);
    const index = sort(this.encode(expression.index, names, guard), "Int");
    if (collection.sort === "Array" && collection.lengthCode) {
      this.require(
        `(and (<= 0 ${index}) (< ${index} ${collection.lengthCode}))`,
        guard,
        "Array index can be out of bounds.",
      );
      if (this.runtime) {
        this.require(
          `(<= ${index} 9007199254740991)`,
          guard,
          "Array index must be exactly representable as a JavaScript number.",
        );
      }
      return int(
        `(select ${collection.code} ${index})`,
        collection.elementWidth,
      );
    }
    const bytes = sort(collection, "Bytes");
    this.require(
      `(and (<= 0 ${index}) (< ${index} (str.len ${bytes})))`,
      guard,
      "Byte index can be out of bounds.",
    );
    if (this.runtime) {
      this.require(
        `(<= ${index} 9007199254740991)`,
        guard,
        "Byte index must be exactly representable as a JavaScript number.",
      );
    }
    return int(`(- (str.to_code (str.at ${bytes} ${index})) 65536)`);
  }

  encode(
    expression: Expression,
    names: ReadonlyMap<string, Term>,
    guard: string,
    raw = false,
  ): Term {
    switch (expression.kind) {
      case "unit":
        throw new VerificationError(
          "proof",
          "Unit expression cannot be used as a value.",
        );
      case "old": {
        if (!this.preState) {
          throw new VerificationError(
            "proof",
            "old(...) is valid only in postconditions.",
          );
        }
        const pre = new Encoder(
          this.mode,
          this.width,
          false,
          undefined,
          undefined,
          this.allowedWidths,
        );
        const term = pre.encode(expression.operand, this.preState, guard, raw);
        this.obligations.push(...pre.obligations);
        return term;
      }
      case "unwrap": {
        const present = names.get("result#present");
        const value = names.get("result#payload." + expression.field);
        if (!present || !value) {
          throw new VerificationError(
            "proof",
            "Unknown optional result payload field.",
          );
        }
        this.require(
          sort(present, "Bool"),
          guard,
          "Optional return can be absent when unwrapped.",
        );
        return value;
      }
      case "none":
        throw new VerificationError(
          "proof",
          "Null must return through a declared Option.",
        );
      case "call":
        if (!this.call) {
          throw new VerificationError(
            "proof",
            "Calls require a linked portable implementation.",
          );
        }
        return this.call(
          expression.name,
          expression.args.map((arg) => this.encode(arg, names, guard)),
          guard,
          this,
        );
      case "forall":
        return this.#universal(expression, names, guard);
      case "bytes":
        return {
          sort: "Bytes",
          code: smtString(
            expression.value.bytes.map((byte) => String.fromCharCode(byte))
              .join(""),
          ),
        };
      case "length": {
        const target = this.encode(expression.operand, names, guard);
        if (target.sort === "Array" && target.lengthCode) {
          return int(target.lengthCode);
        }
        return int(`(str.len ${sort(target, "Bytes")})`);
      }
      case "load":
        return this.#load(expression, names, guard);
      case "record":
        throw new VerificationError(
          "proof",
          "Expected a scalar integer expression.",
        );
      case "integer": {
        const val = BigInt(expression.value);
        const fits32 = BigInt.asIntN(32, val) === val;
        return this.#numeric(
          numeral(expression.value),
          guard,
          raw,
          this.width,
          fits32,
        );
      }
      case "boolean":
        return bool(String(expression.value));
      case "name": {
        const value = names.get(expression.name);
        if (!value) {
          throw new VerificationError(
            "proof",
            `Unbound integer operand ${expression.name}.`,
          );
        }
        return value;
      }
      case "unary": {
        const value = this.encode(expression.operand, names, guard);
        if (expression.operator === "not") {
          return bool(`(not ${sort(value, "Bool")})`);
        }
        const operand = sort(value, "Int");
        const code = expression.operator === "-"
          ? `(- ${operand})`
          : `(- (- ${operand}) 1)`;
        return this.#numeric(code, guard, raw, value.width ?? this.width);
      }
      case "binary":
        return this.#binary(expression, names, guard, raw);
      case "if":
        return this.#conditional(expression, names, guard);
      case "wrap":
        if (
          !this.allowedWidths.has(expression.width) || this.mode === "unbounded"
        ) {
          throw new VerificationError(
            "proof",
            "BigInt.asIntN requires a declared fixed integer width.",
          );
        }
        return int(
          wrap(
            sort(
              this.encode(expression.operand, names, guard, this.mode === "bv"),
              "Int",
            ),
            expression.width,
          ),
          expression.width,
        );
    }
  }
}
