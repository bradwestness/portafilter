import { type ForeignAttestation, verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`,
    );
  }
}

async function receipt(
  relative: string,
  spec: string,
  profile = "verifiedmark-rust/0.2",
) {
  const bytes = new TextEncoder().encode(spec);
  const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    .toHex();
  return {
    schema_version: "verifiedmark-report/0.2",
    profile,
    tool: { name: "trusted-fixture", version: "0.2.0" },
    stage: "ok",
    passed: true,
    diagnostics: [],
    digests: { [relative]: `sha256:${sha}` },
  };
}

Deno.test("a trusted foreign dependency is pinned to its spec, profile, and capability ceiling", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-attestation-" });
  try {
    await Deno.writeTextFile(`${root}/deno.json`, "{}");
    const path = `${root}/local.ts.v.md`;
    const relative = "pricing.rs.v.md";
    const foreign = `${root}/${relative}`;
    const spec = [
      "# pricing",
      "## Permissions",
      "- Only: `pure`",
      "## Behavior",
      "### `price(amount: i64) -> i64`",
      "- Returns `result == amount`",
    ].join("\n");
    await Deno.writeTextFile(foreign, spec);
    await Deno.writeTextFile(
      path,
      [
        "# local",
        "## Imports",
        "- `pricing.rs.v.md` (allow: `pure`)",
        "## Topology",
        "```mermaid",
        "flowchart LR",
        "local -->|pure| pricing",
        "```",
        "## Behavior",
        "### `ready() -> bool`",
        "- Returns `result == true`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${root}/local.ts`,
      "export const ready = (): boolean => true;",
    );
    const report = await receipt(relative, spec);
    const options = { foreignAttestations: [{ spec: foreign, report }] };
    equal((await verify([path])).stage, "dependencies");
    equal((await verify([path], options)).passed, true);

    await Deno.writeTextFile(foreign, spec + "\n");
    equal((await verify([path], options)).stage, "dependencies");

    const widened = spec.replace("pure", "http");
    await Deno.writeTextFile(foreign, widened);
    const widenedOptions = {
      foreignAttestations: [{
        spec: foreign,
        report: await receipt(relative, widened),
      }],
    };
    equal(
      (await verify([path], widenedOptions)).diagnostics[0]?.message,
      "Foreign import pricing.rs.v.md widens permissions.",
    );

    await Deno.writeTextFile(foreign, spec);
    const wrongProfile: ForeignAttestation = {
      spec: foreign,
      report: { ...report, profile: "verifiedmark-dotnet/0.2" },
    };
    equal(
      (await verify([path], { foreignAttestations: [wrongProfile] })).stage,
      "dependencies",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a linked WebAssembly import checks the exact artifact and proves the foreign Given", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-wasm-abi-" });
  try {
    await Deno.writeTextFile(`${root}/deno.json`, "{}");
    const relative = "native.wasm.v.md";
    const spec = [
      "# native",
      "## Permissions",
      "- Only: `pure`",
      "## Limits",
      "- Overflow: checked",
      "## Behavior",
      "### `inc(value: i64) -> i64`",
      "- Given `value < 9223372036854775807`",
      "- Returns `result == value + 1`",
    ].join("\n");
    await Deno.writeTextFile(`${root}/${relative}`, spec);
    // One exported (i64) -> (i64) function returning its argument plus one.
    const binary = new Uint8Array([
      0,
      97,
      115,
      109,
      1,
      0,
      0,
      0,
      1,
      6,
      1,
      96,
      1,
      126,
      1,
      126,
      3,
      2,
      1,
      0,
      7,
      7,
      1,
      3,
      105,
      110,
      99,
      0,
      0,
      10,
      9,
      1,
      7,
      0,
      32,
      0,
      66,
      1,
      124,
      11,
    ]);
    const artifact = `${root}/native.wasm`;
    await Deno.writeFile(artifact, binary);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", binary))
      .toHex();
    const report = {
      ...await receipt(relative, spec, "verifiedmark-wasm/0.2"),
      extensions: { artifact_digests: { "native.wasm": `sha256:${digest}` } },
    };
    const options = {
      foreignAttestations: [{ spec: `${root}/${relative}`, report }],
    };
    const local = `${root}/local.ts.v.md`;
    const markdown = [
      "# local",
      "## Imports",
      "- `native.wasm.v.md`",
      "## Behavior",
      "### `next(value: int) -> int`",
      "- Given `value < 9223372036854775807`",
      "- Returns `result == value + 1`",
      "| value | returns |",
      "| --- | --- |",
      "| 9007199254740993 | 9007199254740994 |",
    ].join("\n");
    await Deno.writeTextFile(local, markdown);
    await Deno.writeTextFile(
      `${root}/local.ts`,
      [
        'import { inc } from "./native.wasm";',
        "export const next = (value: bigint): bigint => inc(value);",
      ].join("\n"),
    );
    const valid = await verify([local], options);
    if (!valid.passed) throw new Error(JSON.stringify(valid));
    equal(valid.summary.examples_checked, 1);

    const unpinned = spec.replace("## Limits\n- Overflow: checked\n", "");
    await Deno.writeTextFile(`${root}/${relative}`, unpinned);
    const missingMode = await verify([local], {
      foreignAttestations: [{
        spec: `${root}/${relative}`,
        report: {
          ...await receipt(relative, unpinned, "verifiedmark-wasm/0.2"),
          extensions: report.extensions,
        },
      }],
    });
    equal(
      missingMode.diagnostics[0]?.message,
      "A linked WebAssembly spec requires an explicit Overflow mode.",
    );
    await Deno.writeTextFile(`${root}/${relative}`, spec);

    const splitReceipt = await verify([local], {
      foreignAttestations: [{
        spec: `${root}/${relative}`,
        report: { ...report, reports: [{ ...report, digests: {} }] },
      }],
    });
    equal(splitReceipt.stage, "dependencies");

    await Deno.writeTextFile(
      local,
      markdown.replace("- Given `value < 9223372036854775807`\n", ""),
    );
    const unguarded = await verify([local], options);
    equal(unguarded.stage, "proof");
    equal(
      unguarded.diagnostics[0]?.witness?.inputs.value,
      "9223372036854775807",
    );

    binary[binary.length - 3] = 2;
    await Deno.writeFile(artifact, binary);
    const mismatch = await verify([local], options);
    equal(mismatch.stage, "dependencies");
    equal(
      mismatch.diagnostics[0]?.message,
      "Trusted artifact digest does not match native.wasm.",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
