import { type Machine, type Transition, VerificationError } from "./model.ts";
export {
  addFixture,
  clock,
  parseScenario,
  parseSimulation,
  simulationBounds,
} from "./scenario-parse.ts";

export interface SourceLine {
  text: string;
  line: number;
}

export function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

export function fencedSections(
  lines: SourceLine[],
  level: string,
): SourceLine[][] {
  const sections: SourceLine[][] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const mark = /^(`{3,}|~{3,})/.exec(line.text)?.[0];
    if (!fence && line.text.startsWith(level + " ")) sections.push([]);
    sections.at(-1)?.push(line);
    if (!fence && mark) fence = mark;
    else if (fence && mark && mark.startsWith(fence) && line.text === mark) {
      fence = undefined;
    }
  }
  return sections;
}

const NAME = "[A-Za-z_$][\\w$]*";
const EDGE = new RegExp(`^(${NAME})\\s+-->\\s+(${NAME})\\s*:\\s*(${NAME})$`);
const START = new RegExp(`^\\[\\*\\]\\s+-->\\s+(${NAME})$`);
const END = new RegExp(`^(${NAME})\\s+-->\\s+\\[\\*\\]$`);
const FENCE = String.fromCharCode(96).repeat(3);

function machineDirectives(machine: Machine, lines: SourceLine[]): void {
  for (const line of lines) {
    const [, directive, value] =
      /^- (Terminal check|Accepted|Rejected): `([A-Za-z_][\w]*)`$/.exec(
        line.text,
      ) ?? [];
    if (!value) parseError(line, "Unsupported state machine directive.");
    const field = directive === "Rejected"
      ? "rejected"
      : directive === "Accepted"
      ? "accepted"
      : "terminalCheck";
    if (machine[field]) parseError(line, "Duplicate state machine directive.");
    machine[field] = value;
  }
}

export function parseMachine(
  lines: SourceLine[],
  heading: SourceLine,
): Machine {
  const start = lines.findIndex(({ text }) => text === FENCE + "mermaid");
  if (start < 0) {
    return parseError(heading, "Expected a Mermaid state diagram.");
  }
  const [fence, kind, ...body] = lines.slice(start);
  if (
    fence?.text !== FENCE + "mermaid" || kind?.text !== "stateDiagram-v2" ||
    body.pop()?.text !== FENCE
  ) {
    return parseError(heading, "Expected a fenced Mermaid stateDiagram-v2.");
  }
  const machine: Machine = {
    line: heading.line,
    terminal: [],
    transitions: [],
  };
  machineDirectives(machine, lines.slice(0, start));
  const keys = new Set<string>();
  for (const line of body) {
    const initial = START.exec(line.text)?.[1];
    const terminal = END.exec(line.text)?.[1];
    if (initial) {
      if (machine.initial) parseError(line, "Duplicate initial state.");
      machine.initial = initial;
    } else if (terminal) {
      if (machine.terminal.includes(terminal)) {
        parseError(line, "Duplicate terminal marker.");
      }
      machine.terminal.push(terminal);
    } else {
      const [, from, to, event] = EDGE.exec(line.text) ?? [];
      if (!from || !to || !event) {
        parseError(line, "Expected a state transition.");
      }
      const key = `${from}:${event}`;
      if (keys.has(key)) {
        parseError(line, "Duplicate state and event transition.");
      }
      keys.add(key);
      machine.transitions.push(
        { from, to, event, line: line.line } satisfies Transition,
      );
    }
  }
  if (!machine.transitions.length) {
    parseError(heading, "Expected a state transition.");
  }
  return machine;
}
