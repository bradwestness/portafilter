import { parseError, type SourceLine } from "./spec-blocks.ts";

export function tableCells(line: SourceLine): string[] {
  if (!line.text.startsWith("|") || !line.text.endsWith("|")) {
    return parseError(line, "Expected a pipe table row.");
  }
  return line.text.slice(1, -1).split(/(?<!\\)\|/).map((cell) =>
    cell.replaceAll("\\|", "|").trim()
  );
}
