import { parseCore } from "../src/core/document.ts";
import { VerificationError } from "../src/model.ts";

const fixtures = new URL(
  "../conformance/core-0.2.0/conformance/",
  import.meta.url,
);

for (
  const [directory, accepts, count] of [["valid", true, 10], [
    "invalid",
    false,
    23,
  ]] as const
) {
  Deno.test(`the native Core parser matches all ${count} frozen ${directory} documents`, async () => {
    const folder = new URL(`${directory}/`, fixtures);
    const paths: string[] = [];
    for await (const file of Deno.readDir(folder)) {
      if (file.isFile && file.name.endsWith(".v.md")) paths.push(file.name);
    }
    if (paths.length !== count) {
      throw new Error(`Unexpected fixture count ${paths.length}`);
    }
    for (const path of paths.sort()) {
      try {
        const document = parseCore(
          await Deno.readTextFile(new URL(path, folder)),
        );
        if (!accepts) throw new Error(`Unexpectedly accepted ${path}`);
        if (!document.title) throw new Error(`Missing title in ${path}`);
      } catch (error) {
        if (
          accepts || !(error instanceof VerificationError) ||
          error.stage !== "parse"
        ) throw error;
      }
    }
  });
}
