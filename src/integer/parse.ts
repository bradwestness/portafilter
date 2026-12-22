import {
  exactLiteral,
  integerCase,
  integerExamples,
  parseByteValue,
} from "./examples.ts";
import { parseIntegerFuzz } from "./fuzz.ts";
import { parseIntegerScenario } from "./scenario.ts";
import { parseIntegerSequence } from "./sequence.ts";
import { parseIntegerSimulation } from "./simulate.ts";
import { parseUncheckedBullet } from "../core/v05-checks.ts";
import { VerificationError } from "../model.ts";
import { fencedSections, type SourceLine } from "../spec-blocks.ts";
import {
  binary,
  type Expression,
  type IntegerSpec,
  type InvariantDeclaration,
  type Operator,
} from "./expression.ts";
import type { Signature } from "../model.ts";

const token =
  /\s*(b"(?:[^"\\]|\\.)*"|b'(?:[^'\\]|\\.)*'|==|!=|<=|>=|<<|>>|-|[+*/%&^|<>().,]|(?:0[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|[0-9]+(?:_[0-9]+)*)|[A-Za-z_][\w]*)/y;
const comparison = new Set<Operator>(["<", "<=", ">", ">="]);
const priorities = new Map<string, number>([
  ["implies", 1],
  ["or", 2],
  ["and", 3],
  ["==", 4],
  ["!=", 4],
  ["<", 5],
  ["<=", 5],
  [">", 5],
  [">=", 5],
  ["|", 6],
  ["^", 7],
  ["&", 8],
  ["<<", 9],
  [">>", 9],
  ["+", 10],
  ["-", 10],
  ["*", 11],
  ["/", 11],
  ["%", 11],
]);
const tick = String.fromCharCode(96);

function fail(line: number, message: string): never {
  throw new VerificationError("parse", message, line);
}

class Parser {
  #offset = 0;
  #current = "";
  #bound = new Set<string>();
  #inOld = false;
  constructor(
    readonly text: string,
    readonly line: number,
    readonly names: ReadonlySet<string>,
    readonly constants: ReadonlyMap<string, Expression>,
    readonly allowOld = false,
  ) {
    this.#next();
  }

  #next(): string {
    const current = this.#current;
    if (!this.text.slice(this.#offset).trim()) {
      this.#current = "";
      return current;
    }
    token.lastIndex = this.#offset;
    const match = token.exec(this.text);
    if (!match?.[1]) {
      fail(this.line, "Unsupported token in integer expression.");
    }
    this.#current = match[1];
    this.#offset = token.lastIndex;
    return current;
  }

  #expect(value: string): void {
    if (this.#next() !== value) fail(this.line, `Expected ${value}.`);
  }

  #primary(): Expression {
    const text = this.#next();
    if (text === "-") {
      return { kind: "unary", operator: "-", operand: this.#primary() };
    }
    if (text === "not") {
      return { kind: "unary", operator: "not", operand: this.#primary() };
    }
    if (text === "(") {
      const expression = this.expression(1);
      this.#expect(")");
      return expression;
    }
    if (text === "if") {
      const condition = this.expression(1);
      this.#expect("then");
      const yes = this.expression(1);
      this.#expect("else");
      return { kind: "if", condition, yes, no: this.expression(1) };
    }
    if (text === "true" || text === "false") {
      return { kind: "boolean", value: text === "true" };
    }
    if (/^b["']/.test(text)) {
      return { kind: "bytes", value: parseByteValue(text, this.line) };
    }
    if (
      (text === "forall" || text === "exists" || text === "count") &&
      this.#current === "("
    ) {
      return this.#quantifier(text);
    }
    if (text === "permutation" && this.#current === "(") {
      return this.#permutation();
    }
    if (text === "old" && this.#current === "(") return this.#preState();
    if (
      ["len", "is_empty", "load", "load_u8"].includes(text) &&
      this.#current === "("
    ) {
      return this.#primitive(text);
    }
    if (/^\d/.test(text)) {
      return {
        kind: "integer",
        value: BigInt(text.replaceAll("_", "")).toString(),
      };
    }
    return this.#identifier(text);
  }

  #identifier(text: string): Expression {
    const optional = this.#optionalResult(text);
    if (optional) return optional;
    if (this.#inOld && text === "result") {
      fail(this.line, "result cannot appear inside old(...).");
    }
    if (this.names.has(text) || this.#bound.has(text)) {
      if (this.#current !== ".") return { kind: "name", name: text };
      this.#next();
      const field = this.#next();
      if (!/^[A-Za-z_][\w]*$/.test(field)) {
        fail(this.line, "Expected a field name.");
      }
      return { kind: "name", name: text + "." + field };
    }
    const constant = this.constants.get(text);
    if (constant) return constant;
    return fail(
      this.line,
      `Unknown integer expression operand ${JSON.stringify(text)}.`,
    );
  }

  #optionalResult(text: string): Expression | undefined {
    if (this.#inOld || !this.names.has("result")) return;
    if (
      text === "unwrap" && this.#current === "("
    ) {
      this.#expect("(");
      this.#expect("result");
      this.#expect(")");
      this.#expect(".");
      const field = this.#next();
      if (!/^[A-Za-z_][\w]*$/.test(field)) {
        return fail(this.line, "Expected an optional payload field.");
      }
      return { kind: "unwrap", field };
    }
    if (
      text === "result" && this.#current === "is"
    ) {
      this.#next();
      const token = this.#next();
      const negated = token === "not";
      const variant = negated ? this.#next() : token;
      if (variant !== "Some" && variant !== "None") {
        return fail(this.line, "Expected Some or None.");
      }
      const present: Expression = { kind: "name", name: "result#present" };
      return (variant === "None") !== negated
        ? { kind: "unary", operator: "not", operand: present }
        : present;
    }
  }

  #preState(): Expression {
    if (!this.allowOld || this.#inOld) {
      fail(this.line, "old(...) is valid only in postconditions.");
    }
    this.#expect("(");
    this.#inOld = true;
    const operand = this.expression(1);
    this.#inOld = false;
    this.#expect(")");
    return { kind: "old", operand };
  }

  #quantifier(kind: "forall" | "exists" | "count"): Expression {
    this.#expect("(");
    const name = this.#next();
    if (
      !/^[A-Za-z_][\w]*$/.test(name) || this.names.has(name) ||
      this.#bound.has(name) || name.toLowerCase() === "result"
    ) {
      return fail(this.line, "Expected an unshadowed quantified index.");
    }
    this.#expect(",");
    const low = this.expression(1);
    this.#expect(",");
    const high = this.expression(1);
    this.#expect(",");
    this.#bound.add(name);
    const body = this.expression(1);
    this.#bound.delete(name);
    this.#expect(")");
    return { kind, name, low, high, body };
  }

  #permutation(): Expression {
    this.#expect("(");
    const left = this.expression(1);
    this.#expect(",");
    const right = this.expression(1);
    this.#expect(")");
    return { kind: "permutation", left, right };
  }

  #primitive(name: string): Expression {
    this.#expect("(");
    const operand = this.expression(1);
    if (name === "len" || name === "is_empty") {
      this.#expect(")");
      const length: Expression = { kind: "length", operand };
      return name === "len"
        ? length
        : binary("==", length, { kind: "integer", value: "0" });
    }
    this.#expect(",");
    const index = this.expression(1);
    this.#expect(")");
    return { kind: "load", operand, index };
  }

  expression(minimum: number): Expression {
    let left = this.#primary();
    let lastComparison: Expression | undefined;
    while (true) {
      const priority = priorities.get(this.#current);
      if (priority === undefined || priority < minimum) return left;
      const operator = this.#next() as Operator;
      const right = this.expression(
        operator === "implies" ? priority : priority + 1,
      );
      if (comparison.has(operator)) {
        left = lastComparison
          ? binary("and", left, binary(operator, lastComparison, right))
          : binary(operator, left, right);
        lastComparison = right;
      } else {
        if (
          (operator === "==" || operator === "!=") && left.kind === "binary" &&
          (left.operator === "==" || left.operator === "!=")
        ) {
          fail(this.line, "Equality comparisons do not chain.");
        }
        left = binary(operator, left, right);
        lastComparison = undefined;
      }
    }
  }

  finish(): Expression {
    const expression = this.expression(1);
    if (this.#current) fail(this.line, `Unexpected token ${this.#current}.`);
    return expression;
  }
}

export function integerConstants(
  lines: SourceLine[],
): Map<string, Expression> {
  const result = new Map<string, Expression>();
  for (const line of lines) {
    const [, expression] = line.text.split(tick);
    const [, name, literal] =
      /^([A-Za-z_][\w]*)\s*=\s*(.+)$/.exec(expression ?? "") ?? [];
    if (!name || !literal) fail(line.line, "Expected a named constant.");
    const value = exactLiteral(literal, line.line);
    result.set(
      name,
      typeof value === "boolean"
        ? { kind: "boolean", value }
        : { kind: "integer", value },
    );
  }
  return result;
}

function parseIntegerSubsection(
  plan: IntegerSpec,
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  declared: Map<string, Expression>,
  source: readonly string[],
): void {
  const parse = (value: string, line: number, scope: ReadonlySet<string>) =>
    new Parser(value, line, scope, declared).finish();
  if (heading.text.startsWith("#### Case: ")) {
    plan.examples.push(
      integerCase(lines, heading, signature, declared, source),
    );
  } else if (heading.text.startsWith("#### Simulate ")) {
    plan.simulations.push(
      parseIntegerSimulation(heading, lines, signature, declared, parse),
    );
  } else if (/^#### Sequence(?:: .+)?$/.test(heading.text)) {
    (plan.sequences ??= []).push(parseIntegerSequence(heading, lines));
  } else if (heading.text.startsWith("#### Scenario: ")) {
    (plan.scenarios ??= []).push(
      parseIntegerScenario(heading, lines, signature, declared),
    );
  } else if (heading.text.startsWith("#### Fuzz ")) {
    plan.fuzz.push(
      parseIntegerFuzz(heading, lines, signature, parse, declared),
    );
  } else {
    fail(
      heading.line,
      "Unsupported executable subsection for an integer function.",
    );
  }
}

export function integerBody(
  body: SourceLine[],
  signature: Signature,
  constants: SourceLine[],
  source: readonly string[],
): IntegerSpec {
  const declared = integerConstants(constants);
  const names = new Set(signature.parameters.map(({ name }) => name));
  const returns = new Set([...names, "result"]);
  const plan: IntegerSpec = {
    requires: [],
    ensures: [],
    examples: [],
    fuzz: [],
    simulations: [],
  };
  const subsection = body.findIndex(({ text }) => text.startsWith("#### "));
  const content = subsection < 0 ? body : body.slice(0, subsection);
  const table = content.findIndex(({ text }) => text.startsWith("|"));
  const prose = table < 0 ? content : content.slice(0, table);
  for (const { text, line } of prose) {
    if (/^(?:#|~{3}|`{3})/.test(text)) {
      fail(line, "Unsupported executable subsection for an integer function.");
    }
    if (
      !text.startsWith("- ") || text.startsWith("- Param ") ||
      parseUncheckedBullet({ text, line }) !== undefined
    ) continue;
    const [directive, first, , second] = text.split(tick);
    const parse = (
      value: string,
      scope: ReadonlySet<string>,
      allowOld = false,
    ) => new Parser(value, line, scope, declared, allowOld).finish();
    if (!first) fail(line, "Expected a quoted integer contract.");
    if (directive === "- Given ") {
      plan.requires.push({ line, condition: parse(first, names) });
    } else if (directive === "- Returns ") {
      plan.ensures.push({ line, condition: parse(first, returns, true) });
    } else if (directive === "- When " && second) {
      plan.ensures.push({
        line,
        when: parse(first, names),
        condition: parse(second, returns, true),
      });
    } else fail(line, "Expected Given, When, or Returns.");
  }
  if (table >= 0) {
    plan.examples = integerExamples(content.slice(table), signature, declared);
  }
  if (subsection >= 0) {
    for (
      const [heading, ...lines] of fencedSections(
        body.slice(subsection),
        "####",
      )
    ) {
      if (heading) {
        parseIntegerSubsection(
          plan,
          heading,
          lines,
          signature,
          declared,
          source,
        );
      }
    }
  }
  return plan;
}

export function parseInvariant(
  declaration: InvariantDeclaration,
  fields: string[],
  constants: SourceLine[],
): Expression {
  return new Parser(
    declaration.expression,
    declaration.line,
    new Set(fields),
    integerConstants(constants),
  ).finish();
}

export function invariantDeclarations(
  lines: SourceLine[],
): InvariantDeclaration[] {
  return lines.map(({ text, line }) => {
    const [, type, , expression] = text.split(tick);
    if (!type || !expression) fail(line, "Expected a named invariant.");
    return { type, expression, line };
  });
}
