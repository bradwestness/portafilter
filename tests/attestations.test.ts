import { type ForeignAttestation, verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`,
    );
  }
}

async function sha256(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  const bytes = typeof data === "string"
    ? new TextEncoder().encode(data)
    : data;
  const hex = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    .toHex();
  return `sha256:${hex}`;
}

interface ReceiptOpts {
  profile?: string;
  overflow?: "unbounded" | "checked" | "bv";
  capabilities?: string[];
  checkedInputs?: Record<string, string>;
  artifact?: { path: string; digest: string; abi: string };
  eligible?: boolean;
  core?: string;
}

async function receipt(
  relative: string,
  spec: string,
  opts: ReceiptOpts = {},
) {
  const specDigest = await sha256(spec);
  const profile = opts.profile ?? "verifiedmark-rust/0.3";
  return {
    schema_version: "verifiedmark-report/0.3",
    profile,
    tool: { name: "trusted-fixture", version: "0.3.0" },
    stage: "ok",
    passed: true,
    diagnostics: [],
    digests: { [relative]: specDigest },
    evidence: [
      {
        spec: relative,
        spec_digest: specDigest,
        core: opts.core ?? "verifiedmark-core/0.3",
        profile,
        effective_policy: {
          permissions: {
            mode: "only",
            capabilities: opts.capabilities ?? ["pure"],
          },
          overflow: opts.overflow ?? "unbounded",
        },
        checked_inputs: opts.checkedInputs ?? {},
        ...(opts.artifact ? { artifact: opts.artifact } : {}),
        eligible: opts.eligible ?? true,
      },
    ],
  };
}

Deno.test("a trusted foreign dependency validates v0.3 evidence, sidecars, checked_inputs, and policy", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-attestation-" });
  try {
    await Deno.writeTextFile(`${root}/deno.json`, "{}");
    const path = `${root}/local.ts.v.md`;
    const relative = "pricing.rs.v.md";
    const foreign = `${root}/${relative}`;
    const srcRel = "pricing.rs";
    const srcBody = "pub fn price(amount: i64) -> i64 { amount }\n";
    await Deno.writeTextFile(`${root}/${srcRel}`, srcBody);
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
        "### `ready(flag: bool) -> bool`",
        "- When `flag == true`, returns `result == true`",
        "- When `flag == false`, returns `result == false`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${root}/local.ts`,
      "export const ready = (flag: boolean): boolean => flag;",
    );
    const checkedInputs = { [srcRel]: await sha256(srcBody) };
    const report = await receipt(relative, spec, { checkedInputs });
    const options = { foreignAttestations: [{ spec: foreign, report }] };
    equal((await verify([path])).stage, "dependencies");

    const ok = await verify([path], options);
    equal(ok.passed, true);
    equal(ok.schema_version, "verifiedmark-report/0.5");
    equal(ok.profile, "verifiedmark-ts/0.4");
    equal(ok.evidence?.length, 1);
    equal(ok.evidence?.[0]?.core, "verifiedmark-core/0.5");
    equal(ok.evidence?.[0]?.profile, "verifiedmark-ts/0.4");
    equal(ok.evidence?.[0]?.eligible, true);
    equal(
      ok.evidence?.[0]?.checked_inputs["local.ts"],
      await sha256("export const ready = (flag: boolean): boolean => flag;"),
    );

    // Sibling <spec>.verified.json sidecar works without --attestations
    const sidecar = `${foreign}.verified.json`;
    await Deno.writeTextFile(sidecar, JSON.stringify(report));
    equal((await verify([path])).passed, true);
    await Deno.remove(sidecar);

    // Ineligible evidence fails closed at dependencies
    const ineligible = await receipt(relative, spec, {
      checkedInputs,
      eligible: false,
    });
    equal(
      (await verify([path], {
        foreignAttestations: [{ spec: foreign, report: ineligible }],
      })).stage,
      "dependencies",
    );

    // Tampered checked_inputs source fails closed at dependencies
    await Deno.writeTextFile(`${root}/${srcRel}`, srcBody + "// edited\n");
    equal((await verify([path], options)).stage, "dependencies");
    await Deno.writeTextFile(`${root}/${srcRel}`, srcBody);

    // Stale spec fails closed at dependencies
    await Deno.writeTextFile(foreign, spec + "\n");
    equal((await verify([path], options)).stage, "dependencies");

    // Widened permissions fail closed at dependencies
    const widened = spec.replace("pure", "http");
    await Deno.writeTextFile(foreign, widened);
    const widenedOptions = {
      foreignAttestations: [{
        spec: foreign,
        report: await receipt(relative, widened, {
          checkedInputs,
          capabilities: ["http"],
        }),
      }],
    };
    equal(
      (await verify([path], widenedOptions)).diagnostics[0]?.message,
      "Foreign import pricing.rs.v.md widens permissions.",
    );

    await Deno.writeTextFile(foreign, spec);
    const wrongProfile: ForeignAttestation = {
      spec: foreign,
      report: await receipt(relative, spec, {
        profile: "verifiedmark-dotnet/0.3",
        checkedInputs,
      }),
    };
    equal(
      (await verify([path], { foreignAttestations: [wrongProfile] })).stage,
      "dependencies",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a linked WebAssembly import checks v0.3 evidence.artifact, ABI, policy, and foreign Given", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-wasm-abi-" });
  try {
    await Deno.writeTextFile(`${root}/deno.json`, "{}");
    const relative = "native.wasm.v.md";
    const srcRel = "native.trn";
    const srcText = "(module native)\n";
    await Deno.writeTextFile(`${root}/${srcRel}`, srcText);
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
    const artifactDigest = await sha256(binary);
    const checkedInputs = { [srcRel]: await sha256(srcText) };
    const report = await receipt(relative, spec, {
      profile: "verifiedmark-wasm/0.3",
      overflow: "checked",
      checkedInputs,
      artifact: {
        path: "native.wasm",
        digest: artifactDigest,
        abi: "wasm-core-v1",
      },
    });
    const options = {
      foreignAttestations: [{ spec: `${root}/${relative}`, report }],
    };
    const local = `${root}/local.ts.v.md`;
    const markdown = [
      "# local",
      "## Limits",
      "- Overflow: checked",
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

    // Incompatible effective_policy.overflow fails at dependencies
    const badOverflow = await receipt(relative, spec, {
      profile: "verifiedmark-wasm/0.3",
      overflow: "unbounded",
      checkedInputs,
      artifact: {
        path: "native.wasm",
        digest: artifactDigest,
        abi: "wasm-core-v1",
      },
    });
    equal(
      (await verify([local], {
        foreignAttestations: [{
          spec: `${root}/${relative}`,
          report: badOverflow,
        }],
      })).stage,
      "dependencies",
    );

    // Unsupported ABI fails at dependencies
    const badAbi = await receipt(relative, spec, {
      profile: "verifiedmark-wasm/0.3",
      overflow: "checked",
      checkedInputs,
      artifact: {
        path: "native.wasm",
        digest: artifactDigest,
        abi: "unknown-abi",
      },
    });
    equal(
      (await verify([local], {
        foreignAttestations: [{ spec: `${root}/${relative}`, report: badAbi }],
      })).stage,
      "dependencies",
    );

    // Proof-only evidence (missing artifact) cannot authorize executable .wasm linking
    const proofOnly = await receipt(relative, spec, {
      profile: "verifiedmark-wasm/0.3",
      overflow: "checked",
      checkedInputs,
    });
    equal(
      (await verify([local], {
        foreignAttestations: [{
          spec: `${root}/${relative}`,
          report: proofOnly,
        }],
      })).stage,
      "dependencies",
    );

    // Unguarded call fails at proof with i64 boundary witness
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

    // Substituted artifact bytes report "artifact digest" even if producer source also changed
    await Deno.writeTextFile(`${root}/${srcRel}`, "(module native_swapped)\n");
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
