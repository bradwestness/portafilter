import { capabilities } from "./core/syntax.ts";
import {
  type Capability,
  type TopologyEdge,
  VerificationError,
} from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";

const fence = String.fromCharCode(96).repeat(3);
const edge = /^([A-Za-z_][\w-]*)\s+-->\|([^|]+)\|\s*([A-Za-z_][\w-]*)$/;

function key(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

export function parseTopology(
  lines: SourceLine[],
  heading: SourceLine,
): TopologyEdge[] {
  const [open, kind, ...body] = lines;
  if (
    open?.text !== fence + "mermaid" ||
    !/^flowchart (LR|RL|TB|TD|BT)$/.test(kind?.text ?? "") ||
    body.pop()?.text !== fence
  ) {
    return parseError(heading, "Expected a fenced Mermaid flowchart.");
  }
  const seen = new Set<string>();
  return body.map((line) => {
    const [, from, label, to] = edge.exec(line.text) ?? [];
    if (!from || !label || !to) {
      return parseError(line, "Expected a capability-labeled dependency edge.");
    }
    const identity = key(from, to);
    if (seen.has(identity)) return parseError(line, "Duplicate topology edge.");
    seen.add(identity);
    const permissions = capabilities(label, line);
    if (new Set(permissions).size !== permissions.length) {
      return parseError(
        line,
        "Expected unique capabilities on a topology edge.",
      );
    }
    return {
      from,
      to,
      permissions,
      line: line.line,
    };
  });
}

export interface TopologyUnit {
  path: string;
  basename: string;
  dependencies: ReadonlyMap<
    string,
    { unit: TopologyUnit; permissions: Capability[] }
  >;
  attestedDependencies?: TopologyUnit["dependencies"];
}

function moduleName(unit: TopologyUnit): string {
  return unit.basename.replace(/\.[^.]+$/, "");
}

export function checkTopology(
  unit: TopologyUnit,
  declared: TopologyEdge[],
): void {
  const visited = new Set<string>();
  const units = new Map<string, TopologyUnit>();
  const actual = new Map<string, Capability[]>();

  function walk(node: TopologyUnit): void {
    if (visited.has(node.path)) return;
    const name = moduleName(node);
    if (units.has(name)) {
      throw new VerificationError(
        "dependencies",
        `Ambiguous topology module name ${name}.`,
      );
    }
    units.set(name, node);
    visited.add(node.path);
    const edges = [
      ...node.dependencies.values(),
      ...node.attestedDependencies?.values() ?? [],
    ];
    for (const { unit: child, permissions } of edges) {
      actual.set(key(name, moduleName(child)), permissions);
      walk(child);
    }
  }

  walk(unit);
  for (const { from, to, permissions, line } of declared) {
    const identity = key(from, to);
    const effective = actual.get(identity);
    if (
      !effective || permissions.length !== effective.length ||
      permissions.some((capability) => !effective.includes(capability))
    ) {
      throw new VerificationError(
        "dependencies",
        `Topology edge ${from} to ${to} does not match the closed import graph.`,
        line,
      );
    }
    actual.delete(identity);
  }
  if (actual.size) {
    throw new VerificationError(
      "dependencies",
      "Topology omits a closed import graph edge.",
    );
  }
}
