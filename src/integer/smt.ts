import type { PortableCall } from "./calls.ts";
import { smtString } from "../string-proof.ts";
import { type OverflowMode, VerificationError } from "../model.ts";
import type { Expression, Operator } from "./expression.ts";

export interface Term {
  sort: "Bool" | "Int" | "Bytes";
  code: string;
  bits?: { width: number; code: string };
}

export interface Obligation {
  test: string;
  message: string;
}

export function numeral(value: string | bigint): string {
  const text = String(value);
  return text.startsWith("-") ? `(- ${text.slice(1)})` : text;
}

export function conjunction(parts: string[]): string {
  if (!parts.length) return "true";
  return parts.length === 1 ? parts[0] ?? "true" : `(and ${parts.join(" ")})`;
}

export function solverSort(term: Term): string {
  return term.sort === "Bytes" ? "String" : term.sort;
}

export function sort(term: Term, expected: Term["sort"]): string {
  if (term.sort !== expected) {
    throw new VerificationError(
      "proof",
      `Expected ${
        {
          Bool: "a boolean",
          Int: "an integer",
          Bytes: "a byte sequence",
        }[expected]
      } expression.`,
    );
  }
  return term.code;
}

const int = (code: string): Term => ({ sort: "Int", code });
const bool = (code: string): Term => ({ sort: "Bool", code });

export function within(value: string, width: number): string {
  const half = 1n << BigInt(width - 1);
  return `(and (<= ${numeral(-half)} ${value}) (< ${value} ${half}))`;
}

export function widthGuard(bytes: string): string {
  return `(<= (str.len ${bytes}) 9007199254740991)`;
}

function wrap(value: string, width: number): string {
  const half = 1n << BigInt(width - 1);
  return `(- (mod (+ ${value} ${half}) ${2n * half}) ${half})`;
}

function bits(value: Term, width: number): string {
  return value.bits?.width === width
    ? value.bits.code
    : `((_ int2bv ${width}) ${value.code})`;
}

function signed(value: string, width: number): Term {
  const power = 1n << BigInt(width);
  const code =
    `(let ((signed_bits ${value})) (ite (bvslt signed_bits (_ bv0 ${width})) (- (bv2int signed_bits) ${power}) (bv2int signed_bits)))`;
  return { sort: "Int", code, bits: { width, code: value } };
}

function absolute(term: string): string {
  return `(ite (< ${term} 0) (- ${term}) ${term})`;
}

function quotient(a: string, b: string): string {
  return `(let ((abs_quotient (div ${absolute(a)} ${
    absolute(b)
  }))) (ite (= (< ${a} 0) (< ${b} 0)) abs_quotient (- abs_quotient)))`;
}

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
  ) {}

  require(condition: string, guard: string, message: string): void {
    this.obligations.push({
      test: `(and ${guard} (not ${condition}))`,
      message,
    });
  }

  #numeric(code: string, guard: string, raw: boolean): Term {
    if (this.runtime) {
      if (this.mode !== "unbounded" && !raw) {
        this.require(
          within(code, this.width),
          guard,
          `Integer operation overflows signed i${this.width}.`,
        );
      }
      return int(code);
    }
    return int(this.mode === "bv" ? wrap(code, this.width) : code);
  }

  #division(operator: "/" | "%", a: string, b: string, guard: string): string {
    this.require(`(not (= ${b} 0))`, guard, "Integer divisor can be zero.");
    if (this.runtime && this.mode === "checked") {
      const minimum = numeral(-(1n << BigInt(this.width - 1)));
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
      if (left.bits?.width !== this.width) {
        this.require(
          within(a, this.width),
          guard,
          "Bitwise or shift left operand exceeds the integer width.",
        );
      }
      if (!shift && right.bits?.width !== this.width) {
        this.require(
          within(b, this.width),
          guard,
          "Bitwise right operand exceeds the integer width.",
        );
      }
    }
    if (shift) {
      this.require(
        `(and (<= 0 ${b}) (< ${b} ${this.width}))`,
        guard,
        "Shift count must be within the integer width.",
      );
    }
    const width = shift && (this.runtime || this.mode === "checked")
      ? this.width * 2
      : this.width;
    const result = signed(
      `(${instruction} ${bits(left, width)} ${bits(right, width)})`,
      width,
    );
    // Full-width signed bitwise results are in range by construction.
    return width === this.width
      ? result
      : this.#numeric(result.code, guard, raw);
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
    if (operator === "/" || operator === "%") {
      return this.#numeric(this.#division(operator, a, b, guard), guard, raw);
    }
    const instruction = bitwise.get(operator);
    if (instruction) {
      return this.#bitOperation(operator, instruction, left, right, guard, raw);
    }
    return this.#numeric(`(${operator} ${a} ${b})`, guard, raw);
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
      if (this.runtime && (a.sort === "Bytes" || b.sort === "Bytes")) {
        throw new VerificationError(
          "proof",
          "JavaScript byte sequence identity is outside the content model.",
        );
      }
      const sameSort = sort(b, a.sort);
      const equality = a.bits && b.bits && a.bits.width === b.bits.width
        ? `(= ${a.bits.code} ${b.bits.code})`
        : `(= ${a.code} ${sameSort})`;
      return bool(operator === "==" ? equality : `(not ${equality})`);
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
    return {
      sort: yes.sort,
      code: `(ite ${test} ${yes.code} ${sort(no, yes.sort)})`,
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

  encode(
    expression: Expression,
    names: ReadonlyMap<string, Term>,
    guard: string,
    raw = false,
  ): Term {
    switch (expression.kind) {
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
      case "length":
        return int(
          `(str.len ${
            sort(this.encode(expression.operand, names, guard), "Bytes")
          })`,
        );
      case "load": {
        const bytes = sort(
          this.encode(expression.operand, names, guard),
          "Bytes",
        );
        const index = sort(this.encode(expression.index, names, guard), "Int");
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
      case "record":
        throw new VerificationError(
          "proof",
          "Expected a scalar integer expression.",
        );
      case "integer":
        return this.#numeric(numeral(expression.value), guard, raw);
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
        return this.#numeric(code, guard, raw);
      }
      case "binary":
        return this.#binary(expression, names, guard, raw);
      case "if":
        return this.#conditional(expression, names, guard);
      case "wrap":
        if (expression.width !== this.width || this.mode === "unbounded") {
          throw new VerificationError(
            "proof",
            "BigInt.asIntN requires the declared fixed integer width.",
          );
        }
        return int(
          wrap(
            sort(
              this.encode(expression.operand, names, guard, this.mode === "bv"),
              "Int",
            ),
            this.width,
          ),
        );
    }
  }
}
