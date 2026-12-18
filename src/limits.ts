import { type OverflowMode, VerificationError } from "./model.ts";

export function overflowMode(
  directive: string | undefined,
  ceiling?: OverflowMode,
): OverflowMode {
  const explicit = directive?.slice("- Overflow: ".length) as
    | OverflowMode
    | undefined;
  const mode = explicit ?? ceiling ?? "unbounded";
  if (ceiling) enforceOverflowCeiling(mode, ceiling, "parse");
  return mode;
}

/** Checked arithmetic strengthens unbounded reasoning with range obligations.
 * Wrapping changes the arithmetic model and is only compatible with itself.
 */
export function enforceOverflowCeiling(
  mode: OverflowMode,
  ceiling: OverflowMode,
  stage: "parse" | "dependencies",
): void {
  if (mode === ceiling || mode === "checked" && ceiling === "unbounded") return;
  throw new VerificationError(
    stage,
    `Overflow mode ${mode} is incompatible with the ${ceiling} ceiling.`,
  );
}
