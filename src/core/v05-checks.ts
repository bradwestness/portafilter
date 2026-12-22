import { bad, type Line } from "./syntax.ts";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PRIMITIVES = new Set(["forall", "exists", "count", "permutation"]);

export interface BehaviorFunctionObligations {
  name: string;
  returns: string;
  line: number;
  unchecked_reason: string | null;
  hasPostcondition: boolean;
  hasTableRow: boolean;
  hasCase: boolean;
  hasScenario: boolean;
  hasFuzz: boolean;
  hasSimulate: boolean;
  hasFnDiagram: boolean;
  exampleOutcomes: Set<string>;
}

function unwrapBackticks(value: string): string | undefined {
  const trimmed = value.trim();
  if (
    trimmed.length >= 3 && trimmed.startsWith("`") && trimmed.endsWith("`") &&
    !trimmed.slice(1, -1).includes("`")
  ) {
    return trimmed.slice(1, -1);
  }
  return undefined;
}

/** Parse `- Unchecked: \`<reason>\`` if the line is an Unchecked directive. */
export function parseUncheckedBullet(line: Line): string | undefined {
  if (!line.text.startsWith("- ")) return undefined;
  const body = line.text.slice(2).trim();
  if (!body.startsWith("Unchecked")) return undefined;
  const rest = body.slice("Unchecked".length);
  if (rest && rest[0] !== ":" && rest[0] !== " " && rest[0] !== "\t") {
    return undefined;
  }
  const trimmedRest = rest.trim();
  if (!trimmedRest.startsWith(":")) {
    bad(
      line,
      "Malformed '- Unchecked' directive; expected '- Unchecked: `<reason>`'.",
    );
  }
  const reason = unwrapBackticks(trimmedRest.slice(1));
  if (!reason || !reason.trim()) {
    bad(
      line,
      "'- Unchecked:' requires a non-empty backtick-delimited reason.",
    );
  }
  return reason.trim();
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depthParen = 0;
  let depthAngle = 0;
  let depthBracket = 0;
  let quote: string | undefined;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") escaped = true;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (
      ch === "," && depthParen === 0 && depthAngle === 0 && depthBracket === 0
    ) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function findMatchingParen(expr: string, openIndex: number): number {
  let depth = 0;
  let quote: string | undefined;
  let escaped = false;
  for (let k = openIndex; k < expr.length; k++) {
    const ch = expr[k];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") escaped = true;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function checkPrimitiveArgs(ident: string, inner: string, line: Line): void {
  const args = inner ? splitTopLevelCommas(inner).map((a) => a.trim()) : [];
  if (ident === "permutation") {
    if (args.length !== 2 || args.some((a) => !a)) {
      bad(
        line,
        `permutation(a, b) requires exactly 2 arguments, got ${args.length}.`,
      );
    }
    return;
  }
  if (args.length !== 4 || args.some((a) => !a)) {
    bad(
      line,
      `${ident}(i, lo, hi, body) requires exactly 4 arguments, got ${args.length}.`,
    );
  }
  const binder = args[0] ?? "";
  if (!IDENT.test(binder) || binder.toLowerCase() === "result") {
    bad(
      line,
      `${ident} binder '${binder}' must be a valid non-reserved identifier.`,
    );
  }
}

function skipQuoted(expr: string, start: number): number {
  const quote = expr[start];
  let i = start + 1;
  while (i < expr.length) {
    if (expr[i] === "\\") i += 2;
    else if (expr[i] === quote) return i + 1;
    else i++;
  }
  return i;
}

function checkPrimitiveAt(
  expr: string,
  ident: string,
  start: number,
  end: number,
  line: Line,
): void {
  let prev = start - 1;
  while (prev >= 0 && /\s/.test(expr[prev] ?? "")) prev--;
  if (prev >= 0 && expr[prev] === ".") return;
  if (!PRIMITIVES.has(ident)) return;
  let open = end;
  while (open < expr.length && /\s/.test(expr[open] ?? "")) open++;
  if (expr[open] !== "(") return;
  const close = findMatchingParen(expr, open);
  if (close < 0) bad(line, `Unclosed ${ident}(...) expression.`);
  checkPrimitiveArgs(ident, expr.slice(open + 1, close).trim(), line);
}

/** Validate Core v0.5 §6.3 quantifier/collection primitive arity and binders. */
export function validateContractPrimitives(expr: string, line: Line): void {
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i] ?? "";
    if (ch === '"' || ch === "'") {
      i = skipQuoted(expr, i);
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i] ?? "")) i++;
      checkPrimitiveAt(expr, expr.slice(start, i), start, i, line);
      continue;
    }
    i++;
  }
}

/** Split a Markdown table row into trimmed cells respecting quotes and backticks. */
export function splitTableCells(text: string): string[] {
  let inner = text.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let inTicks = false;
  let inQuotes = false;
  let escaped = false;
  for (const ch of inner) {
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && (inQuotes || !inTicks)) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "`" && !inQuotes) {
      inTicks = !inTicks;
      cur += ch;
    } else if (ch === '"' && !inTicks) {
      inQuotes = !inQuotes;
      cur += ch;
    } else if (ch === "|" && !inTicks && !inQuotes) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** Record a boolean return outcome from a table cell or Case returns binding. */
export function recordBoolOutcome(raw: string, outcomes: Set<string>): void {
  const cleaned = raw.trim().replace(/^`(.*)`$/, "$1").trim().toLowerCase();
  if (cleaned === "true" || cleaned === "false") outcomes.add(cleaned);
}

function isBoolReturn(type: string): boolean {
  const low = type.trim().toLowerCase();
  return low === "bool" || low === "boolean";
}

function validateOneBehaviorExport(
  fn: BehaviorFunctionObligations,
  hasModuleDiagram: boolean,
): void {
  if (fn.unchecked_reason !== null) return;
  const hasExamples = fn.hasTableRow || fn.hasCase;
  const hasOtherCheck = fn.hasScenario || fn.hasFuzz || fn.hasSimulate;
  const hasDiagram = hasModuleDiagram || fn.hasFnDiagram;
  if (!fn.hasPostcondition && !hasExamples && !hasOtherCheck && !hasDiagram) {
    bad(
      { text: fn.name, line: fn.line },
      `Behavior export '${fn.name}' has no contract, executable check, or '- Unchecked: \`<reason>\`' justification.`,
    );
  }
  const concreteOnlyBool = isBoolReturn(fn.returns) && !fn.hasPostcondition &&
    !hasOtherCheck && !hasDiagram && hasExamples;
  if (!concreteOnlyBool) return;
  const hasTrue = fn.exampleOutcomes.has("true");
  const hasFalse = fn.exampleOutcomes.has("false");
  if (!hasTrue || !hasFalse) {
    const missing = hasTrue ? "false" : "true";
    bad(
      { text: fn.name, line: fn.line },
      `bool export '${fn.name}' verified by concrete examples only must cover both 'true' and 'false' outcomes (missing '${missing}').`,
    );
  }
}

/** Enforce Core v0.5 §6.1 (no silent prose) and §6.5 (balanced concrete-only bool). */
export function validateBehaviorObligations(
  obligations: readonly BehaviorFunctionObligations[],
  hasModuleDiagram: boolean,
): void {
  for (const fn of obligations) {
    validateOneBehaviorExport(fn, hasModuleDiagram);
  }
}
