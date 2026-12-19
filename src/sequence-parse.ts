import { VerificationError } from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";

const fence = String.fromCharCode(96).repeat(3);
const callPattern = /^(\w+)\s*->>\s*(\w+):\s*(\w+)\((.*)\)$/;
const replyPattern = /^(\w+)\s*-->>\s*(\w+):\s*(.+)$/;
const participantPattern =
  /^(?:participant|actor)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*))?$/;
const notePattern = /^Note (?:left of|right of|over) (\w+): stdout (.+)$/;

export interface RawSequenceCall {
  line: number;
  receiver: string;
  name: string;
  rawArgs: string;
  rawExpected?: string;
  rawStdout?: string;
  stdoutLine?: number;
}

export interface ParsedDiagram {
  seed: number;
  participants: Map<string, string | undefined>;
  calls: RawSequenceCall[];
}

function sequenceBody(
  heading: SourceLine,
  lines: SourceLine[],
): { seed: number; body: SourceLine[] } {
  const rawSeed = /^- Seed: (\d+)$/.exec(lines[0]?.text ?? "")?.[1];
  const seed = Number(rawSeed ?? 0);
  if (rawSeed !== undefined) {
    if (!Number.isSafeInteger(seed)) {
      parseError(heading, "Sequence seed exceeds the safe integer range.");
    }
    lines = lines.slice(1);
  }
  const [open, kind, ...body] = lines;
  if (
    open?.text !== fence + "mermaid" || kind?.text !== "sequenceDiagram" ||
    body.pop()?.text !== fence
  ) return parseError(heading, "Expected a fenced Mermaid sequenceDiagram.");
  return { seed, body };
}

function declareParticipant(
  line: SourceLine,
  participants: Map<string, string | undefined>,
): boolean {
  if (
    !line.text.startsWith("participant ") && !line.text.startsWith("actor ")
  ) return false;
  const [, name, title] = participantPattern.exec(line.text) ?? [];
  if (!name) {
    parseError(line, "Malformed sequence participant declaration.");
  }
  if (participants.has(name)) {
    parseError(line, "A sequence participant can be declared only once.");
  }
  participants.set(name, title);
  return true;
}

export function parseSequenceDiagram(
  heading: SourceLine,
  lines: SourceLine[],
): ParsedDiagram {
  const calls: RawSequenceCall[] = [];
  const participants = new Map<string, string | undefined>();
  const open: { from: string; to: string; step: RawSequenceCall }[] = [];
  let lastCall: RawSequenceCall | undefined;
  const { body, seed } = sequenceBody(heading, lines);
  for (const line of body) {
    if (line.text.startsWith("%%")) continue;
    const replyMatch = replyPattern.exec(line.text);
    if (replyMatch) {
      const [, sender, receiver, value] = replyMatch;
      const top = open.at(-1);
      if (!top || sender !== top.to || receiver !== top.from || !value) {
        parseError(line, "Expected a matching sequence return.");
      }
      if (value !== "_" && value !== "any") {
        top.step.rawExpected = value.trim();
      }
      open.pop();
      lastCall = top.step;
      continue;
    }
    const callMatch = callPattern.exec(line.text);
    if (callMatch) {
      const [, from = "", to = "", name = "", rawArgs = ""] = callMatch;
      const step: RawSequenceCall = {
        name,
        receiver: to,
        line: line.line,
        rawArgs,
      };
      calls.push(step);
      open.push({ from, to, step });
      lastCall = step;
      continue;
    }
    if (declareParticipant(line, participants)) continue;
    const [, receiver, text] = notePattern.exec(line.text) ?? [];
    if (
      !text || !lastCall || receiver !== lastCall.receiver ||
      lastCall.rawStdout !== undefined
    ) {
      parseError(
        line,
        "Expected a supported sequence call, participant, or stdout check.",
      );
    }
    lastCall.rawStdout = text;
    lastCall.stdoutLine = line.line;
  }
  if (!calls.length) {
    parseError(heading, "A sequence needs at least one call.");
  }
  const receivers = new Set(calls.map(({ receiver }) => receiver));
  if (
    receivers.size > 1 && [...receivers].some((name) => !participants.get(name))
  ) {
    parseError(
      heading,
      "Bind every receiver when a sequence targets multiple modules.",
    );
  }
  return { calls, seed, participants };
}

export interface ModuleGraphNode {
  path: string;
  document: { title: string };
  dependencies: ReadonlyMap<string, { unit: ModuleGraphNode }>;
}

export function collectModuleTitles<T extends ModuleGraphNode>(
  root: T,
): Map<string, T[]> {
  const seen = new Set<string>();
  const modules = new Map<string, T[]>();
  function visit(node: ModuleGraphNode): void {
    if (seen.has(node.path)) return;
    seen.add(node.path);
    const title = node.document.title;
    modules.set(title, [...(modules.get(title) ?? []), node as T]);
    for (const { unit } of node.dependencies.values()) visit(unit);
  }
  visit(root);
  return modules;
}

export function checkSequenceBindings(
  sequences: readonly {
    participants: ReadonlyMap<string, string | undefined>;
    calls: readonly { receiver: string; line: number }[];
  }[],
  root: ModuleGraphNode,
): void {
  if (!sequences.length) return;
  const modules = collectModuleTitles(root);
  for (const seq of sequences) {
    for (const call of seq.calls) {
      const title = seq.participants.get(call.receiver);
      if (title === undefined) continue;
      const candidates = modules.get(title) ?? [];
      if (candidates.length !== 1) {
        throw new VerificationError(
          "dependencies",
          candidates.length === 0
            ? `Sequence participant ${call.receiver} references missing module ${title}.`
            : `Sequence participant ${call.receiver} ambiguously matches multiple ${title} modules.`,
          call.line,
        );
      }
    }
  }
}
