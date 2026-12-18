export type Verdict = "proved" | "satisfiable" | "unknown";

export function solverVerdict(token: string): Verdict {
  if (token === "unsat") return "proved";
  if (token === "sat") return "satisfiable";
  return "unknown";
}
