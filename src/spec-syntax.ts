import { and, not } from "./condition.ts";
import {
  type Condition,
  type Reference,
  type Scalar,
  type Value,
  VerificationError,
} from "./model.ts";

const TOKEN =
  /\s*(==|!=|"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|[().:{},])/y;
const NAME = /^[A-Za-z_$][\w$]*$/;

class Tokens {
  #offset = 0;
  #token: string | undefined;

  constructor(private readonly text: string, private readonly line: number) {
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
  if (literal === "true" || literal === "false") return literal === "true";
  if (!literal.startsWith('"')) {
    tokens.fail("Expected a string or boolean literal.");
  }
  try {
    return JSON.parse(literal) as string;
  } catch {
    return tokens.fail("Invalid string literal.");
  }
}

function number(tokens: Tokens): number {
  const literal = tokens.next();
  const value = Number(literal);
  if (!/^-?\d/.test(literal) || !Number.isFinite(value)) {
    tokens.fail("Expected a finite number literal.");
  }
  return value;
}

function reference(
  tokens: Tokens,
  parameter: string,
  allowResult: boolean,
): Reference {
  const name = tokens.next();
  if (name === parameter) return { kind: "input" };
  if (name !== "result" || !allowResult) {
    tokens.fail(`Unexpected reference ${name}.`);
  }
  if (!tokens.take(".")) return { kind: "result" };
  const field = tokens.next();
  if (!NAME.test(field)) tokens.fail("Expected a result field name.");
  return { kind: "result", field };
}

function comparison(
  tokens: Tokens,
  parameter: string,
  allowResult: boolean,
): Condition {
  const target = reference(tokens, parameter, allowResult);
  const operator = tokens.next();
  if (operator !== "==" && operator !== "!=") tokens.fail("Expected == or !=.");
  return {
    kind: "compare",
    reference: target,
    operator: operator === "==" ? "eq" : "ne",
    value: target.kind === "input" ? number(tokens) : scalar(tokens),
  };
}

function atom(
  tokens: Tokens,
  parameter: string,
  allowResult: boolean,
): Condition {
  if (tokens.take("(")) {
    const inner = disjunction(tokens, parameter, allowResult);
    tokens.expect(")");
    return inner;
  }
  if (tokens.take("not")) return not(atom(tokens, parameter, allowResult));
  if (tokens.take("true")) return { kind: "constant", value: true };
  if (tokens.take("false")) return { kind: "constant", value: false };
  return comparison(tokens, parameter, allowResult);
}

function conjunction(
  tokens: Tokens,
  parameter: string,
  allowResult: boolean,
): Condition {
  let result = atom(tokens, parameter, allowResult);
  while (tokens.take("and")) {
    result = and(result, atom(tokens, parameter, allowResult));
  }
  return result;
}

function disjunction(
  tokens: Tokens,
  parameter: string,
  allowResult: boolean,
): Condition {
  let result = conjunction(tokens, parameter, allowResult);
  while (tokens.take("or")) {
    result = {
      kind: "or",
      left: result,
      right: conjunction(tokens, parameter, allowResult),
    };
  }
  return result;
}

export function parseCondition(
  text: string,
  parameter: string,
  allowResult: boolean,
  line: number,
): Condition {
  const tokens = new Tokens(text, line);
  const result = disjunction(tokens, parameter, allowResult);
  tokens.finish();
  return result;
}

export function parseInput(text: string, line: number): number {
  const tokens = new Tokens(text, line);
  const result = number(tokens);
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

export function parseValue(text: string, line: number): Value {
  const tokens = new Tokens(text, line);
  const value = tokens.take("{") ? record(tokens) : scalar(tokens);
  tokens.finish();
  return value;
}
