import { VerificationError } from "./model.ts";

/** Decode specification source strictly so invalid UTF-8 cannot change its meaning. */
export async function readMarkdown(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new VerificationError(
      "parse",
      "A specification must be valid UTF-8.",
      1,
    );
  }
}
