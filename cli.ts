import { verify } from "./mod.ts";

const usage = "Usage: portafilter verify [--json] [FILE_OR_DIRECTORY ...]";

async function main(args: string[]): Promise<number> {
  const [command, ...options] = args;
  if (
    command === undefined || command === "--help" ||
    (command === "verify" && options.includes("--help"))
  ) {
    console.log(usage);
    return 0;
  }
  if (
    command !== "verify" ||
    options.some((option) => option.startsWith("-") && option !== "--json")
  ) {
    console.error(usage);
    return 2;
  }

  const paths = options.filter((option) => option !== "--json");
  const report = await verify(paths.length ? paths : ["."]);
  if (options.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.passed) {
    const { specs_checked, proofs_proved, examples_checked } = report.summary;
    console.log(
      `Verified ${specs_checked} spec(s), ${proofs_proved} contract(s), and ${examples_checked} example(s).`,
    );
  } else {
    for (const diagnostic of report.diagnostics) {
      const file = diagnostic.file ?? diagnostic.spec ?? "portafilter";
      const location = diagnostic.line === undefined
        ? file
        : `${file}:${diagnostic.line}`;
      console.error(`${location} [${diagnostic.stage}] ${diagnostic.message}`);
      if (diagnostic.witness) console.error(JSON.stringify(diagnostic.witness));
    }
  }
  return report.passed ? 0 : 1;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
