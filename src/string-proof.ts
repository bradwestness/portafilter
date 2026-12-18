import {
  type Comparison,
  type StringTest,
  VerificationError,
} from "./model.ts";

const offset = 0x10000;

// Encode each JavaScript UTF-16 code unit as one solver character, including
// unpaired surrogates. All mapped characters fit Z3's SMT-LIB alphabet.
export function smtString(value: string): string {
  const units = Array.from(
    { length: value.length },
    (_, index) => escape(value.charCodeAt(index)),
  );
  return '"' + units.join("") + '"';
}

function escape(unit: number): string {
  return "\\u{" + (offset + unit).toString(16) + "}";
}

function range(first: number, last: number): string {
  return `(re.range "${escape(first)}" "${escape(last)}")`;
}

const anyString = `(re.* ${range(0, 0xffff)})`;

export function stringDomain(symbol: string, last = 0xffff): string[] {
  return [
    `(declare-const ${symbol} String)`,
    `(assert (str.in_re ${symbol} (re.* ${range(0, last)})))`,
  ];
}

export function decodeString(encoded: string): string {
  const body = encoded.slice(1, -1);
  const units = [...body.matchAll(/\\u\{([0-9a-f]+)\}/gi)];
  if (units.reduce((size, [unit]) => size + unit.length, 0) !== body.length) {
    throw new VerificationError(
      "tool",
      "Unexpected string witness encoding from Z3.",
    );
  }
  return units.map(([, value]) => {
    const code = Number.parseInt(value ?? "", 16) - offset;
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) {
      throw new VerificationError(
        "tool",
        "Invalid UTF-16 code unit in Z3 witness.",
      );
    }
    return String.fromCharCode(code);
  }).join("");
}

function stringLength(
  symbol: string,
  operator: Comparison,
  units: number,
): string {
  const length = (count: number, exact: boolean): string => {
    if (count < 0) return String(!exact);
    if (count === 0) return exact ? `(= ${symbol} "")` : "true";
    const prefix = `((_ re.loop ${count} ${count}) ${range(0, 0xffff)})`;
    return `(str.in_re ${symbol} ${
      exact ? prefix : `(re.++ ${prefix} ${anyString})`
    })`;
  };
  switch (operator) {
    case "eq":
      return length(units, true);
    case "ne":
      return `(not ${length(units, true)})`;
    case "lt":
      return `(not ${length(units, false)})`;
    case "le":
      return `(not ${length(units + 1, false)})`;
    case "gt":
      return length(units + 1, false);
    case "ge":
      return length(units, false);
  }
}

function stringPredicate(symbol: string, test: StringTest): string {
  let pattern: string;
  switch (test.kind) {
    case "length":
      return stringLength(symbol, test.operator, test.units);
    case "empty":
      return `(= ${symbol} "")`;
    case "ascii":
      pattern = `(re.* ${range(0, 0x7f)})`;
      break;
    case "printable":
      pattern = `(re.* ${range(0x20, 0x7e)})`;
      break;
    case "alphanumeric":
      pattern = `(re.* (re.union ${range(48, 57)} ${range(65, 90)} ${
        range(97, 122)
      }))`;
      break;
    case "control":
      pattern = `(re.++ ${anyString} (re.union ${range(0, 31)} (str.to_re "${
        escape(127)
      }")) ${anyString})`;
      break;
    case "starts":
      pattern = `(re.++ (str.to_re ${smtString(test.text)}) ${anyString})`;
      break;
    case "ends":
      pattern = `(re.++ ${anyString} (str.to_re ${smtString(test.text)}))`;
      break;
    case "contains":
      pattern = `(re.++ ${anyString} (str.to_re ${
        smtString(test.text)
      }) ${anyString})`;
      break;
  }
  return `(str.in_re ${symbol} ${pattern})`;
}

export class StringPredicates {
  readonly #bindings = new Map<
    string,
    { name: string; kind: StringTest["kind"] }
  >();

  constructor(private readonly symbol: string) {}

  bind(test: StringTest): string {
    const expression = stringPredicate(this.symbol, test);
    const existing = this.#bindings.get(expression);
    if (existing) return existing.name;
    const name = `${this.symbol}_text${this.#bindings.size}`;
    this.#bindings.set(expression, { name, kind: test.kind });
    return name;
  }

  constraints(): string[] {
    const bindings = [...this.#bindings];
    const constraints = bindings.flatMap(([expression, { name }]) => [
      `(declare-const ${name} Bool)`,
      `(assert (= ${name} ${expression}))`,
    ]);
    const printable = bindings.find(([, { kind }]) => kind === "printable");
    const control = bindings.find(([, { kind }]) => kind === "control");
    if (printable && control) {
      // The printable ASCII range excludes every control code unit. Record
      // this implication so Z3 can use it without intersecting regexes.
      constraints.push(
        `(assert (=> ${control[1].name} (not ${printable[1].name})))`,
      );
    }
    return constraints;
  }
}
