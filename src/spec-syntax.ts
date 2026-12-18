import { and, not } from "./condition.ts";
import {
  type Comparison,
  type Condition,
  type Parameter,
  type Reference,
  type Scalar,
  type Value,
  VerificationError,
} from "./model.ts";

const TOKEN =
  /\s*(==|!=|<=|>=|<|>|"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|[().:{},])/y;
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
    const value = Number(literal);
    if (Number.isFinite(value)) return value;
    tokens.fail("Expected a finite number literal.");
  }
  if (literal === "true" || literal === "false") return literal === "true";
  if (!literal.startsWith('"')) {
    tokens.fail("Expected a scalar literal or declared constant.");
  }
  try {
    return JSON.parse(literal) as string;
  } catch {
    return tokens.fail("Invalid string literal.");
  }
}

function reference(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
): Reference {
  const name = tokens.next();
  if (parameters.some((parameter) => parameter.name === name)) {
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

function comparison(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
): Condition {
  const target = reference(tokens, parameters, allowResult);
  const operator = tokens.next();
  const operations = new Map<string, Comparison>([
    ["==", "eq"],
    ["!=", "ne"],
    ["<", "lt"],
    ["<=", "le"],
    [">", "gt"],
    [">=", "ge"],
  ]);
  const operation = operations.get(operator);
  if (!operation) tokens.fail("Expected a comparison operator.");
  return {
    kind: "compare",
    reference: target,
    operator: operation,
    value: scalar(tokens),
  };
}

function atom(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
): Condition {
  if (tokens.take("(")) {
    const inner = disjunction(tokens, parameters, allowResult);
    tokens.expect(")");
    return inner;
  }
  if (tokens.take("not")) return not(atom(tokens, parameters, allowResult));
  if (tokens.take("true")) return { kind: "constant", value: true };
  if (tokens.take("false")) return { kind: "constant", value: false };
  return comparison(tokens, parameters, allowResult);
}

function conjunction(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
): Condition {
  let result = atom(tokens, parameters, allowResult);
  while (tokens.take("and")) {
    result = and(result, atom(tokens, parameters, allowResult));
  }
  return result;
}

function disjunction(
  tokens: Tokens,
  parameters: readonly Parameter[],
  allowResult: boolean,
): Condition {
  let result = conjunction(tokens, parameters, allowResult);
  while (tokens.take("or")) {
    result = {
      kind: "or",
      left: result,
      right: conjunction(tokens, parameters, allowResult),
    };
  }
  return result;
}

export function parseCondition(
  text: string,
  parameters: readonly Parameter[],
  allowResult: boolean,
  line: number,
  constants?: Constants,
): Condition {
  const tokens = new Tokens(text, line, constants);
  const result = disjunction(tokens, parameters, allowResult);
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
