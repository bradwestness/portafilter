import { decodeLiteral } from "./string-literal.ts";
import { and, not } from "./condition.ts";
import {
  type Comparison,
  type Condition,
  type Parameter,
  type Reference,
  type Scalar,
  type StringTest,
  type Value,
  VerificationError,
} from "./model.ts";

const TOKEN =
  /\s*(==|!=|<=|>=|<|>|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|-?\d+(?:_\d+)*(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|[().:{},])/y;
const NAME = /^[A-Za-z_$][\w$]*$/;
export type Constants = ReadonlyMap<string, Scalar>;

class Tokens {
  #offset = 0;
  #token: string | undefined;

  constructor(
    private readonly text: string,
    private readonly line: number,
    readonly constants?: Constants,
  ) {
    this.#advance();
  }

  #advance(): void {
    if (this.text.slice(this.#offset).trim().length === 0) {
      this.#token = undefined;
      return;
    }
    TOKEN.lastIndex = this.#offset;
    const match = TOKEN.exec(this.text);
    if (!match) this.fail("Unsupported token in specification expression.");
    this.#offset = TOKEN.lastIndex;
    this.#token = match[1];
  }

  peek(): string | undefined {
    return this.#token;
  }

  take(token: string): boolean {
    if (this.#token !== token) return false;
    this.#advance();
    return true;
  }

  expect(token: string): void {
    if (!this.take(token)) this.fail(`Expected ${JSON.stringify(token)}.`);
  }

  next(): string {
    const token = this.#token;
    if (token === undefined) this.fail("Unexpected end of expression.");
    this.#advance();
    return token;
  }

  finish(): void {
    if (this.#token !== undefined) {
      this.fail(`Unexpected token ${JSON.stringify(this.#token)}.`);
    }
  }

  fail(message: string): never {
    throw new VerificationError("parse", message, this.line);
  }
}

function scalar(tokens: Tokens): Scalar {
  const literal = tokens.next();
  const constant = tokens.constants?.get(literal);
  if (constant !== undefined) return constant;
  if (/^-?\d/.test(literal)) {
    const text = literal.replaceAll("_", "");
    const value = /^-0x/i.test(text) ? -Number(text.slice(1)) : Number(text);
    if (/^-?(?:0x[0-9a-f]+|\d+)$/i.test(text) && !Number.isSafeInteger(value)) {
      tokens.fail("Integer literal exceeds the JavaScript safe integer range.");
    }
    if (Number.isFinite(value)) return value;
    tokens.fail("Expected a finite number literal.");
  }
  if (literal === "true" || literal === "false") return literal === "true";
  if (!literal.startsWith('"') && !literal.startsWith("'")) {
    tokens.fail("Expected a scalar literal or declared constant.");
  }
  try {
    return decodeLiteral(literal);
  } catch {
    return tokens.fail("Invalid string literal.");
  }
}

function reference(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowInputField = false,
): Reference {
  const name = tokens.next();
  if (parameters.some((parameter) => parameter.name === name)) {
    if (allowInputField && tokens.take(".")) {
      const field = tokens.next();
      if (!NAME.test(field)) tokens.fail("Expected a record field name.");
      return { kind: "input", name: `${name}.${field}` };
    }
    return { kind: "input", name };
  }
  if (name !== "result" || !allowResult) {
    tokens.fail(`Unexpected reference ${name}.`);
  }
  if (!tokens.take(".")) return { kind: "result" };
  const field = tokens.next();
  if (!NAME.test(field)) tokens.fail("Expected a result field name.");
  return { kind: "result", field };
}

const comparisons = new Map<string, Comparison>([
  ["==", "eq"],
  ["!=", "ne"],
  ["<", "lt"],
  ["<=", "le"],
  [">", "gt"],
  [">=", "ge"],
]);

function comparisonOperator(operator: string, tokens: Tokens): Comparison {
  const comparison = comparisons.get(operator);
  if (!comparison) tokens.fail("Expected a comparison operator.");
  return comparison;
}

function comparison(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowBindings = false,
): Condition {
  const target = reference(tokens, parameters, allowResult, allowBindings);
  const operator = tokens.next();
  const operation = comparisonOperator(operator, tokens);
  if ((operation === "eq" || operation === "ne") && tokens.take("(")) {
    const right = implication(tokens, parameters, allowResult, allowBindings);
    tokens.expect(")");
    const equalsTrue: Condition = {
      kind: "compare",
      reference: target,
      operator: "eq",
      value: true,
    };
    const equalsFalse: Condition = { ...equalsTrue, value: false };
    const equality: Condition = {
      kind: "or",
      left: and(equalsTrue, right),
      right: and(equalsFalse, not(right)),
    };
    return operation === "eq" ? equality : not(equality);
  }
  const next = tokens.peek();
  if (
    allowBindings && next !== undefined &&
    (parameters.some((p) => p.name === next) ||
      (allowResult && next === "result"))
  ) {
    return {
      kind: "compareRef",
      left: target,
      operator: operation,
      right: reference(tokens, parameters, allowResult, allowBindings),
    };
  }
  return {
    kind: "compare",
    reference: target,
    operator: operation,
    value: scalar(tokens),
  };
}

const predicates = new Map<string, Exclude<StringTest["kind"], "length">>([
  ["is_empty", "empty"],
  ["is_ascii", "ascii"],
  ["is_ascii_printable", "printable"],
  ["is_ascii_alphanumeric", "alphanumeric"],
  ["has_control_chars", "control"],
  ["starts_with", "starts"],
  ["ends_with", "ends"],
  ["contains", "contains"],
]);

function predicateText(tokens: Tokens): string {
  tokens.expect(",");
  const text = scalar(tokens);
  if (typeof text !== "string") {
    return tokens.fail("Expected a string predicate argument.");
  }
  return text;
}

function atom(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowBindings = false,
): Condition {
  if (tokens.take("(")) {
    const inner = implication(tokens, parameters, allowResult, allowBindings);
    tokens.expect(")");
    return inner;
  }
  if (tokens.take("not")) {
    return not(atom(tokens, parameters, allowResult, allowBindings));
  }
  if (tokens.take("true")) return { kind: "constant", value: true };
  if (tokens.take("false")) return { kind: "constant", value: false };
  if (
    tokens.peek() === "len" && !parameters.some(({ name }) => name === "len")
  ) {
    tokens.next();
    tokens.expect("(");
    const target = reference(tokens, parameters, allowResult, allowBindings);
    tokens.expect(")");
    const operator = comparisonOperator(tokens.next(), tokens);
    const units = scalar(tokens);
    if (
      typeof units !== "number" || !Number.isSafeInteger(units) ||
      Math.abs(units) > 4096
    ) {
      tokens.fail(
        "String length comparisons require an integer bound within 4096 code units.",
      );
    }
    return {
      kind: "string",
      reference: target,
      test: { kind: "length", operator, units },
    };
  }
  const test = predicates.get(tokens.peek() ?? "");
  if (test && !parameters.some(({ name }) => name === tokens.peek())) {
    tokens.next();
    tokens.expect("(");
    const target = reference(tokens, parameters, allowResult, allowBindings);
    const predicate: StringTest =
      test === "starts" || test === "ends" || test === "contains"
        ? { kind: test, text: predicateText(tokens) }
        : { kind: test };
    tokens.expect(")");
    return { kind: "string", reference: target, test: predicate };
  }
  return comparison(tokens, parameters, allowResult, allowBindings);
}

function conjunction(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowBindings = false,
): Condition {
  let result = atom(tokens, parameters, allowResult, allowBindings);
  while (tokens.take("and")) {
    result = and(result, atom(tokens, parameters, allowResult, allowBindings));
  }
  return result;
}

function disjunction(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowBindings = false,
): Condition {
  let result = conjunction(tokens, parameters, allowResult, allowBindings);
  while (tokens.take("or")) {
    result = {
      kind: "or",
      left: result,
      right: conjunction(tokens, parameters, allowResult, allowBindings),
    };
  }
  return result;
}

function implication(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
  allowBindings = false,
): Condition {
  const left = disjunction(tokens, parameters, allowResult, allowBindings);
  return tokens.take("implies")
    ? {
      kind: "or",
      left: not(left),
      right: implication(tokens, parameters, allowResult, allowBindings),
    }
    : left;
}

export function parseCondition(
  text: string,
  parameters: readonly Parameter[],
  allowResult: boolean,
  line: number,
  constants?: Constants,
  allowBindings = false,
): Condition {
  const tokens = new Tokens(text, line, constants);
  const result = implication(tokens, parameters, allowResult, allowBindings);
  tokens.finish();
  return result;
}

export function parseInput(
  text: string,
  line: number,
  constants?: Constants,
): Scalar {
  const tokens = new Tokens(text, line, constants);
  const result = scalar(tokens);
  tokens.finish();
  return result;
}

function record(tokens: Tokens): Value {
  const fields: [string, Scalar][] = [];
  if (tokens.take("}")) return {};
  do {
    const key = tokens.next();
    if (!NAME.test(key) || key === "__proto__") {
      tokens.fail("Expected a plain record field name.");
    }
    if (fields.some(([field]) => field === key)) {
      tokens.fail(`Duplicate record field ${key}.`);
    }
    tokens.expect(":");
    fields.push([key, scalar(tokens)]);
  } while (tokens.take(","));
  tokens.expect("}");
  return Object.fromEntries(fields);
}

export function parseValue(
  text: string,
  line: number,
  constants?: Constants,
): Value {
  const tokens = new Tokens(text, line, constants);
  const value = tokens.take("{")
    ? record(tokens)
    : tokens.take("unit")
    ? null
    : scalar(tokens);
  tokens.finish();
  return value;
}

export function parseArguments(
  text: string,
  line: number,
  constants?: Constants,
): Scalar[] {
  if (!text.trim()) return [];
  const tokens = new Tokens(text, line, constants);
  const args: Scalar[] = [];
  do {
    args.push(scalar(tokens));
  } while (tokens.take(","));
  tokens.finish();
  return args;
}
