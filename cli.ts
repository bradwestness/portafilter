import { type VerificationReport, verify } from "./mod.ts";
import { checkCore, type CheckReport } from "./src/core/check.ts";

const usage =
  "Usage: portafilter <check|verify> [--json] [FILE_OR_DIRECTORY ...]";

function location(file: string, line: number | undefined): string {
  return line === undefined ? file : `${file}:${line}`;
}

function printCheck(report: CheckReport, json: boolean): void {
  if (json) console.log(JSON.stringify(report, null, 2));
  else if (report.passed) {
    console.log(`Checked ${report.files_checked} Core spec(s).`);
  } else {
    for (const diagnostic of report.diagnostics) {
      console.error(
        `${
          location(diagnostic.spec, diagnostic.line)
        } [parse] ${diagnostic.message}`,
      );
    }
  }
}

function printVerification(report: VerificationReport, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (report.passed) {
    const {
      specs_checked,
      proofs_proved,
      examples_checked,
      state_machines_verified,
    } = report.summary;
    const stats = [
      `${proofs_proved} contract(s)`,
      `${examples_checked} example(s)`,
    ];
    if (state_machines_verified) {
      stats.push(`${state_machines_verified} state machine(s)`);
    }
    if (report.extensions.scenarios_checked) {
      stats.push(`${report.extensions.scenarios_checked} scenario(s)`);
    }
    console.log(`Verified ${specs_checked} spec(s) with ${stats.join(", ")}.`);
    return;
  }
  for (const diagnostic of report.diagnostics) {
    const file = diagnostic.file ?? diagnostic.spec ?? "portafilter";
    console.error(
      `${
        location(file, diagnostic.line)
      } [${diagnostic.stage}] ${diagnostic.message}`,
    );
    if (diagnostic.witness) console.error(JSON.stringify(diagnostic.witness));
  }
}

async function main(args: string[]): Promise<number> {
  const [command, ...options] = args;
  if (!command || [command, ...options].includes("--help")) {
    console.log(usage);
    return 0;
  }
  if (
    (command !== "verify" && command !== "check") ||
    options.some((option) => option.startsWith("-") && option !== "--json")
  ) {
    console.error(usage);
    return 2;
  }

  const paths = options.filter((option) => option !== "--json");
  if (!paths.length) paths.push(".");
  const json = options.includes("--json");
  if (command === "check") {
    const report = await checkCore(paths);
    printCheck(report, json);
    return report.passed ? 0 : 1;
  }
  const report = await verify(paths);
  printVerification(report, json);
  return report.passed ? 0 : 1;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
