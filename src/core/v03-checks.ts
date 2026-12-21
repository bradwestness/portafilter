import { bad, inline, type Line } from "./syntax.ts";

const TICK = String.fromCharCode(96);
const FENCE = TICK.repeat(3);

export interface SimulateCheckState {
  bindings: Set<string>;
  seenBody: boolean;
  properties: number;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "]" || ch === ">") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseBoundInt(
  raw: string,
  constants: ReadonlyMap<string, string>,
): bigint | undefined {
  const token = (constants.get(raw.trim()) ?? raw.trim())
    .replaceAll("_", "")
    .replaceAll(",", "");
  if (!/^[+-]?(?:0[xX][0-9a-fA-F]+|\d+)$/.test(token)) return undefined;
  const neg = token.startsWith("-");
  const body = token.replace(/^[+-]/, "");
  return neg ? -BigInt(body) : BigInt(body);
}

function extractConstantMap(lines: readonly Line[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of lines) {
    const [, expr] = inline(line);
    const [, name, value] = /^([A-Za-z_][\w]*)\s*=\s*(.+)$/.exec(expr ?? "") ??
      [];
    if (name && value) map.set(name, value.trim());
  }
  return map;
}

export function validateFuzzOneRun(
  fuzzHeaders: readonly Line[],
  constantLines: readonly Line[],
): void {
  if (!fuzzHeaders.length) return;
  const constants = extractConstantMap(constantLines);
  for (const line of fuzzHeaders) {
    const match = /^#### Fuzz \((\d+) runs(?:,\s*(.+))?\)$/.exec(line.text);
    if (!match || Number(match[1]) !== 1 || !match[2]) continue;
    for (const entry of splitTopLevelCommas(match[2])) {
      const colon = entry.indexOf(":");
      if (colon < 0) continue;
      const spec = entry.slice(colon + 1).trim();
      const gen =
        /^(?:int|i32|i64|bytes|ascii|ascii_printable|ascii_alphanumeric|buf)\((.*)\)$/
          .exec(spec);
      if (!gen?.[1]) continue;
      for (const range of splitTopLevelCommas(gen[1])) {
        const sep = range.indexOf("..=");
        if (sep < 0) continue;
        const lo = parseBoundInt(range.slice(0, sep), constants);
        const hi = parseBoundInt(range.slice(sep + 3), constants);
        if (lo !== undefined && hi !== undefined && lo !== hi) {
          bad(
            line,
            "One-run Fuzz block cannot use a generator with distinct endpoints.",
          );
        }
      }
    }
  }
}

const FAILS_WITH =
  /^fails\s+with\s+(?:"((?:[^"\\]|\\.)+)"|'((?:[^'\\]|\\.)+)')$/;
const HTTP_COUNT =
  /^http\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s+was\s+called\s+(\d+)\s+times(?:\s+in\s+last\s+call)?$/;
const PROC_COUNT =
  /^proc\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s+\[.*\])?\s+was\s+called\s+(\d+)\s+times(?:\s+in\s+last\s+call)?$/;
const HTTP_RESP_STATUS = /^http\s+response\s+status\s*==\s*(\d{3})$/;
const FIELD_PATH = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;

export function validateCaseBullet(
  line: Line,
  parameters: readonly string[],
  seenKeys: Set<string>,
): void {
  if (!line.text.startsWith("- ")) return;
  const [prefix, key, rest] = inline(line);
  if (prefix !== "- " || !key || !rest?.startsWith(":")) return;
  const trimmed = key.trim();
  if (trimmed === "returns") {
    if ([...seenKeys].some((k) => k.startsWith("returns."))) {
      bad(line, "Cannot mix returns and returns.<field> in the same Case.");
    }
  } else if (trimmed.startsWith("returns.")) {
    if (seenKeys.has("returns")) {
      bad(line, "Cannot mix returns and returns.<field> in the same Case.");
    }
    if (!FIELD_PATH.test(trimmed.slice(8))) {
      bad(line, `Invalid Case field path ${trimmed}.`);
    }
  } else if (trimmed.startsWith("after ")) {
    const target = trimmed.slice(6).trim();
    if (!FIELD_PATH.test(target)) {
      bad(line, `Invalid post-call target ${trimmed}.`);
    }
    const param = target.split(".")[0] ?? "";
    if (!parameters.includes(param)) {
      bad(line, `Unknown parameter ${param} in Case binding ${trimmed}.`);
    }
  }
  seenKeys.add(trimmed);
}

function validateCount(
  line: Line,
  trimmed: string,
  pattern: RegExp,
  label: string,
): void {
  const match = pattern.exec(trimmed);
  if (!match?.[1] || !Number.isSafeInteger(Number(match[1]))) {
    bad(line, `Scenario ${label} call count must be a non-negative integer.`);
  }
}

export function validateScenarioThen(line: Line): void {
  const [prefix, expr, suffix, ...extra] = inline(line);
  if (prefix !== "- Then " || !expr || suffix !== "" || extra.length) return;
  const trimmed = expr.trim();
  if (trimmed === "fails" || trimmed.startsWith("fails with")) {
    if (!FAILS_WITH.test(trimmed)) {
      bad(
        line,
        'Malformed scenario failure assertion; expected fails with "<fault>".',
      );
    }
    return;
  }
  if (trimmed.startsWith("http response status")) {
    const match = HTTP_RESP_STATUS.exec(trimmed);
    const code = match?.[1] ? Number(match[1]) : 0;
    if (code < 100 || code > 599) {
      bad(line, "Scenario HTTP response status must be an integer 100..599.");
    }
    return;
  }
  if (trimmed.startsWith("proc ") && /\btimes\b/.test(trimmed)) {
    validateCount(line, trimmed, PROC_COUNT, "proc");
  } else if (trimmed.startsWith("http ") && /\btimes\b/.test(trimmed)) {
    validateCount(line, trimmed, HTTP_COUNT, "HTTP");
  }
}

export function validateSimulateBullet(
  line: Line,
  state: SimulateCheckState,
): void {
  if (line.text.startsWith("- Given ")) {
    if (/^- Given `seed\s*=/.test(line.text)) {
      bad(line, "Simulation seeds belong in the Simulate header.");
    }
    if (state.seenBody) {
      bad(line, "Simulation Given setup must precede bindings and properties.");
    }
    return;
  }
  const [prefix, expr, suffix, ...extra] = inline(line);
  if (prefix !== "- " || !expr || suffix !== "" || extra.length) return;
  const trimmed = expr.trim();
  state.seenBody = true;
  if (trimmed === "let" || trimmed.startsWith("let ")) {
    const match = /^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(trimmed);
    if (!match?.[1] || !match[2]?.trim()) {
      bad(line, "Malformed Simulate let binding.");
    }
    if (match[1] === "result") {
      bad(line, "Simulate let binding cannot use reserved name result.");
    }
    if (state.bindings.has(match[1])) {
      bad(line, `Duplicate Simulate let binding ${match[1]}.`);
    }
    state.bindings.add(match[1]);
    return;
  }
  state.properties++;
}

export function validateSequenceParticipants(lines: readonly Line[]): void {
  let inMermaid = false;
  let seenHeader = false;
  const aliases = new Set<string>();
  for (const line of lines) {
    if (!inMermaid) {
      if (line.text === FENCE + "mermaid") {
        inMermaid = true;
        seenHeader = false;
        aliases.clear();
      }
      continue;
    }
    if (line.text === FENCE) {
      inMermaid = false;
      continue;
    }
    if (!seenHeader) {
      seenHeader = true;
      if (line.text !== "sequenceDiagram") inMermaid = false;
      continue;
    }
    if (
      !line.text.startsWith("participant ") && !line.text.startsWith("actor ")
    ) continue;
    const match =
      /^(?:participant|actor)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+(.+))?$/
        .exec(line.text);
    if (!match?.[1] || (match[2] !== undefined && !match[2].trim())) {
      bad(line, "Malformed sequence participant declaration.");
    }
    if (aliases.has(match[1])) {
      bad(line, `Duplicate sequence participant alias ${match[1]}.`);
    }
    aliases.add(match[1]);
  }
}
