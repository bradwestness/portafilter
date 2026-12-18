import { VerificationError } from "./model.ts";
import { run } from "./process.ts";

export async function solve(lines: string[]): Promise<string> {
  try {
    const result = await run(
      "z3",
      ["-in", "-smt2"],
      [...lines, "(exit)", ""].join("\n"),
    );
    if (!result.success) {
      throw new VerificationError(
        "tool",
        "Z3 did not produce the expected proof results.",
      );
    }
    return result.stdout.trim();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new VerificationError("tool", "Z3 was not found on PATH.");
    }
    throw error;
  }
}
