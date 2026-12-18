import { verify } from "../mod.ts";

const pin = "3dcc2150369b735473c713cfd31edaed0d92d289";
const root = Deno.cwd();
const checkout = Deno.args[0] ?? "../verifiedmark";
const profileCheckout = Deno.args[1];
const work = await Deno.makeTempDir({ prefix: "portafilter-conformance-" });

async function command(program: string, args: string[]): Promise<string> {
  const result = await new Deno.Command(program, {
    args,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decode = new TextDecoder();
  if (!result.success) {
    throw new Error(`${program} failed: ${decode.decode(result.stderr)}`);
  }
  return decode.decode(result.stdout).trim();
}

async function reference(path: string, expected: boolean): Promise<void> {
  const result = await new Deno.Command("python3", {
    args: ["-m", "verifiedmark", "validate-report", path],
    env: { PYTHONPATH: `${work}/src`, PYTHONDONTWRITEBYTECODE: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const output = new TextDecoder().decode(result.stdout) +
    new TextDecoder().decode(result.stderr);
  if (
    result.success !== expected || !result.success && !output.trim() ||
    result.code > 1
  ) {
    throw new Error(
      `Unexpected frozen reference verdict for ${path}:\n${output}`,
    );
  }
}

async function checkProfileVerdicts(checkout: string): Promise<void> {
  const corpus = `${checkout}/conformance`;
  const manifest: {
    profile: string;
    core: string;
    fixtures: Record<string, { passed: boolean; stage: string }>;
  } = JSON.parse(await Deno.readTextFile(`${corpus}/typescript-verdicts.json`));
  const cases = Object.entries(manifest.fixtures);
  if (
    manifest.profile !== "verifiedmark-ts/0.1" ||
    manifest.core !== "verifiedmark-core/0.2" || !cases.length
  ) {
    throw new Error(
      "Expected a populated upstream TypeScript verdict manifest.",
    );
  }
  for (const [index, [spec, expected]] of cases.entries()) {
    const report = await verify([`${corpus}/${spec}`]);
    if (
      report.profile !== manifest.profile ||
      report.extensions.core_baseline !== manifest.core ||
      report.passed !== expected.passed || report.stage !== expected.stage
    ) {
      throw new Error(
        `${spec}: expected ${manifest.profile} on ${manifest.core}, ` +
          `${expected.stage} (passed=${expected.passed}); ` +
          `got ${report.profile} on ${report.extensions.core_baseline}, ` +
          `${report.stage} (passed=${report.passed})\n` +
          JSON.stringify(report.diagnostics),
      );
    }
    const path = `${work}/profile-report-${index}.json`;
    await Deno.writeTextFile(path, JSON.stringify(report));
    await reference(path, true);
  }
  console.log(
    `Matched ${cases.length} upstream TypeScript and JavaScript verdicts.`,
  );
}

try {
  const version = await command("git", [
    "-C",
    checkout,
    "rev-parse",
    "v0.2.0^{commit}",
  ]);
  if (version !== pin) {
    throw new Error(`Unexpected VerifiedMark v0.2.0 commit. Expected ${pin}.`);
  }
  const archive = `${work}/reference.tar`;
  await command("git", [
    "-C",
    checkout,
    "archive",
    "--format=tar",
    "-o",
    archive,
    pin,
    "src/verifiedmark",
  ]);
  await command("tar", ["-xf", archive, "-C", work]);

  const fixtures = `${root}/conformance/core-0.2.0/conformance/reports`;
  let cases = 0;
  for await (const entry of Deno.readDir(fixtures)) {
    if (!entry.isFile || !entry.name.endsWith(".json")) continue;
    await reference(
      `${fixtures}/${entry.name}`,
      entry.name.startsWith("valid_"),
    );
    cases++;
  }
  const reports = [
    await verify(["src", "examples", "conformance/valid"]),
    await verify(["conformance/invalid/hidden-transition.ts.v.md"]),
  ];
  if (!reports[0]?.passed || reports[1]?.passed) {
    throw new Error("Expected one passing and one failing generated report.");
  }
  for (const [index, report] of reports.entries()) {
    const path = `${work}/report-${index}.json`;
    await Deno.writeTextFile(path, JSON.stringify(report));
    await reference(path, true);
  }
  console.log(
    `Frozen reference accepted the expected classifications for ${cases} report fixtures and ${reports.length} generated reports.`,
  );
  if (profileCheckout) await checkProfileVerdicts(profileCheckout);
} finally {
  await Deno.remove(work, { recursive: true });
}
