import { parseCore, verify } from "../mod.ts";
import { sha256Digest } from "../src/blake3.ts";
import { VerificationError } from "../src/model.ts";

function equal(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`,
    );
  }
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-core05-" });
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}");
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

function expectParseError(markdown: string, label: string): void {
  try {
    parseCore(markdown);
    throw new Error(`Expected parse error for ${label}, but succeeded.`);
  } catch (error) {
    if (!(error instanceof VerificationError) || error.stage !== "parse") {
      throw error;
    }
  }
}

Deno.test("Core 0.5 AST 0.5 serializes unchecked_reason and validates - Unchecked rules", () => {
  const ok = parseCore([
    "# demo",
    "## Permissions",
    "- Only: `pure`",
    "## Behavior",
    "### `shim(x: i64) -> i64`",
    "- Unchecked: `FFI shim awaiting contract`",
    "### `real(x: i64) -> i64`",
    "- Returns `result == x`",
  ].join("\n"));
  equal(ok.schema_version, "verifiedmark-ast/0.5");
  equal(ok.functions[0]?.unchecked_reason, "FFI shim awaiting contract");
  equal(ok.functions[1]?.unchecked_reason, null);
  const json = JSON.parse(JSON.stringify(ok));
  equal(json.schema_version, "verifiedmark-ast/0.5");
  equal(json.functions[0].unchecked_reason, "FFI shim awaiting contract");

  // Invalid - Unchecked forms
  for (
    const [label, spec] of [
      [
        "empty backticks",
        "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Unchecked: ``\n",
      ],
      [
        "whitespace-only reason",
        "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Unchecked: `   `\n",
      ],
      [
        "un-backticked reason",
        "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Unchecked: plain text\n",
      ],
      [
        "missing colon",
        "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Unchecked `reason`\n",
      ],
      [
        "duplicate Unchecked",
        "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Unchecked: `one`\n- Unchecked: `two`\n",
      ],
      [
        "Unchecked on Interface",
        "# m\n## Interface\n### `f(x: i64) -> i64`\n- Unchecked: `nope`\n",
      ],
      [
        "Unchecked on Tests",
        "# m\n## Tests\n### `t() -> bool`\n- Unchecked: `nope`\n",
      ],
    ] as const
  ) {
    expectParseError(spec, label);
  }
});

Deno.test("Core 0.5 §6.1 no silent prose and §6.5 balanced concrete-only bool checks", () => {
  expectParseError(
    "# m\n## Behavior\n### `f(x: i64) -> i64`\nJust prose.\n",
    "prose only",
  );
  expectParseError(
    "# m\n## Behavior\n### `f(x: i64) -> i64`\n- Given `x >= 0`\n",
    "Given only without postcondition or check",
  );
  expectParseError(
    [
      "# m",
      "## Behavior",
      "### `ok(x: i64) -> bool`",
      "| x | returns |",
      "| --- | --- |",
      "| 1 | true |",
      "| 2 | true |",
    ].join("\n"),
    "true-only table on bool export",
  );
  expectParseError(
    [
      "# m",
      "## Behavior",
      "### `ok(x: i64) -> boolean`",
      "#### Case: only false",
      "- `x`: `1`",
      "- `returns`: `false`",
    ].join("\n"),
    "false-only Case on boolean export",
  );

  // Balanced table passes
  const balanced = parseCore([
    "# m",
    "## Behavior",
    "### `ok(x: i64) -> bool`",
    "| x | returns |",
    "| --- | --- |",
    "| 1 | true |",
    "| 2 | false |",
  ].join("\n"));
  equal(balanced.functions.length, 1);
});

Deno.test("Core 0.5 §6.3 exists, count, and permutation arity/binder validation", () => {
  // Valid arity and binders parse cleanly
  parseCore([
    "# m",
    "## Behavior",
    "### `check(a: Array<i64>, b: Array<i64>) -> bool`",
    "- Returns `exists(i, 0, len(a), load(a, i) > 0) == (count(j, 0, len(a), load(a, j) > 0) > 0)`",
    "- Returns `permutation(a, b) implies len(a) == len(b)`",
  ].join("\n"));

  for (
    const [label, expr] of [
      ["exists 3 args", "exists(i, 0, len(a))"],
      ["count 3 args", "count(i, 0, len(a)) == 0"],
      ["forall reserved binder", "forall(result, 0, 2, true)"],
      ["exists reserved binder", "exists(result, 0, 2, true)"],
      ["count invalid binder", "count(123, 0, 2, true) == 0"],
      ["permutation 1 arg", "permutation(a)"],
      ["permutation 3 args", "permutation(a, b, a)"],
      ["unclosed exists", "exists(i, 0, 2, true"],
    ] as const
  ) {
    expectParseError(
      `# m\n## Behavior\n### \`f(a: Array<i64>, b: Array<i64>) -> bool\`\n- Returns \`${expr}\`\n`,
      label,
    );
  }
});

Deno.test("Core 0.5 §6.3 SMT proofs, refutations, and concrete evaluation for exists, count, permutation", async () => {
  await withTemp(async (dir) => {
    const tsSrc = [
      "export function hasPositive(xs: readonly bigint[]): boolean {",
      "  if (BigInt(xs.length) === 0n) return false;",
      "  if (xs[0]! > 0n) return true;",
      "  if (BigInt(xs.length) === 1n) return false;",
      "  return xs[1]! > 0n;",
      "}",
      "export function countPos2(xs: readonly bigint[]): bigint {",
      "  return (xs[0]! > 0n ? 1n : 0n) + (xs[1]! > 0n ? 1n : 0n);",
      "}",
      "export function sameBytes(data: Uint8Array): Uint8Array {",
      "  return data;",
      "}",
    ].join("\n");
    const spec = `${dir}/quant.ts.v.md`;
    await Deno.writeTextFile(`${dir}/quant.ts`, tsSrc);
    await Deno.writeTextFile(
      spec,
      [
        "# quant",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `hasPositive(xs: Array<i64>) -> bool`",
        "- Given `len(xs) <= 2`",
        "- Returns `result == exists(i, 0, len(xs), load(xs, i) > 0)`",
        "- Returns `result == (count(i, 0, len(xs), load(xs, i) > 0) > 0)`",
        "",
        "| xs | returns |",
        "| --- | --- |",
        "| [] | false |",
        "| [-1, 5] | true |",
        "",
        "#### Fuzz (6 runs, `xs`: buf(0..=2, -5..=5))",
        "- `hasPositive(xs) == exists(i, 0, len(xs), load(xs, i) > 0)`",
        "",
        "### `countPos2(xs: Array<i64>) -> i64`",
        "- Given `len(xs) == 2`",
        "- Returns `result == count(i, 0, 2, load(xs, i) > 0)`",
        "- Returns `0 <= result <= 2`",
        "",
        "| xs | returns |",
        "| --- | --- |",
        "| [-1, -2] | 0 |",
        "| [3, -2] | 1 |",
        "| [3, 4] | 2 |",
        "",
        "### `sameBytes(data: bytes) -> bytes`",
        "- Returns `permutation(result, data)`",
        "",
        "| data | returns |",
        "| --- | --- |",
        '| b"\\x01\\x02" | b"\\x01\\x02" |',
      ].join("\n"),
    );
    const ok = await verify([spec]);
    if (!ok.passed) throw new Error(JSON.stringify(ok, null, 2));
    equal(ok.schema_version, "verifiedmark-report/0.5");
    equal(ok.profile, "verifiedmark-ts/0.4");
    equal(ok.summary.proofs_proved, 5);
    equal(ok.summary.stub_checks, { count: 3, total: 3 });

    // Refute false exists / count / permutation contracts via Z3
    const badSpec = `${dir}/badperm.ts.v.md`;
    await Deno.writeTextFile(
      `${dir}/badperm.ts`,
      "export function bad(a: Uint8Array, b: Uint8Array): boolean { return BigInt(a.length) === BigInt(b.length); }\n",
    );
    await Deno.writeTextFile(
      badSpec,
      [
        "# badperm",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `bad(a: bytes, b: bytes) -> bool`",
        "- Given `len(a) == 1 and len(b) == 1`",
        "- Returns `result == permutation(a, b)`",
      ].join("\n"),
    );
    const refuted = await verify([badSpec]);
    equal(refuted.passed, false);
    equal(refuted.stage, "proof");
  });
});

Deno.test("Core 0.5 Stage 10 vacuity detects surviving bool, int, and string stubs in TS and JS", async () => {
  await withTemp(async (dir) => {
    // 1. Vacuous bool (TS and JS)
    await Deno.writeTextFile(
      `${dir}/vacbool.ts`,
      "export function f(x: bigint): boolean { return x <= 7n; }\n",
    );
    await Deno.writeTextFile(
      `${dir}/vacbool.js`,
      "/** @param {bigint} x @returns {boolean} */\nexport function f(x) { return x <= 7n; }\n",
    );
    for (const ext of ["ts", "js"] as const) {
      const spec = `${dir}/vacbool.${ext}.v.md`;
      await Deno.writeTextFile(
        spec,
        [
          "# vacbool",
          "## Permissions",
          "- Only: `pure`",
          "## Behavior",
          "### `f(x: i64) -> bool`",
          "- Returns `result == true or result == false`",
        ].join("\n"),
      );
      const res = await verify([spec]);
      equal(res.passed, false);
      equal(res.stage, "vacuity");
      equal(res.diagnostics[0]?.witness?.kind, "vacuity");
      equal(res.diagnostics[0]?.witness?.actual, true);
      equal(res.summary.stub_checks, { count: 0, total: 1 });

      // Expect Failure with Stage: vacuity passes
      await Deno.writeTextFile(
        spec,
        [
          "# vacbool",
          "## Permissions",
          "- Only: `pure`",
          "## Expect Failure",
          "- Stage: `vacuity`",
          "## Behavior",
          "### `f(x: i64) -> bool`",
          "- Returns `result == true or result == false`",
        ].join("\n"),
      );
      const exp = await verify([spec]);
      equal(exp.passed, true);
      equal(exp.stage, "ok");
    }

    // 2. Half-constrained bool (only specifies true branch) fails at vacuity
    const halfSpec = `${dir}/vacbool.ts.v.md`;
    await Deno.writeTextFile(
      halfSpec,
      [
        "# vacbool",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `f(x: i64) -> bool`",
        "- When `x <= 7`, returns `result == true`",
      ].join("\n"),
    );
    const halfRes = await verify([halfSpec]);
    equal(halfRes.stage, "vacuity");
    equal(halfRes.diagnostics[0]?.witness?.actual, true);

    // 3. Vacuous i64 (0 stub satisfies result >= 0)
    await Deno.writeTextFile(
      `${dir}/vacint.ts`,
      "export function abs(x: bigint): bigint { return x < 0n ? -x : x; }\n",
    );
    const intSpec = `${dir}/vacint.ts.v.md`;
    await Deno.writeTextFile(
      intSpec,
      [
        "# vacint",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `abs(x: i64) -> i64`",
        "- Given `-100 <= x <= 100`",
        "- Returns `result >= 0`",
      ].join("\n"),
    );
    const intRes = await verify([intSpec]);
    equal(intRes.stage, "vacuity");
    equal(intRes.diagnostics[0]?.witness?.kind, "vacuity");
    equal(intRes.diagnostics[0]?.witness?.actual, 0);

    // 4. Vacuous string ("" stub satisfies is_ascii(result))
    await Deno.writeTextFile(
      `${dir}/vacstr.ts`,
      'export function tag(x: string): string { if (x === "a") return "ok"; return "no"; }\n',
    );
    const strSpec = `${dir}/vacstr.ts.v.md`;
    await Deno.writeTextFile(
      strSpec,
      [
        "# vacstr",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `tag(x: string) -> string`",
        "- Returns `is_ascii(result)`",
      ].join("\n"),
    );
    const strRes = await verify([strSpec]);
    equal(strRes.stage, "vacuity");
    equal(strRes.diagnostics[0]?.witness?.kind, "vacuity");
    equal(strRes.diagnostics[0]?.witness?.actual, "");

    // 5. Explicit - Unchecked skips vacuity and increments summary.unchecked_exports
    await Deno.writeTextFile(
      strSpec,
      [
        "# vacstr",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `tag(x: string) -> string`",
        "- Unchecked: `migration baseline`",
      ].join("\n"),
    );
    const uncheckedRes = await verify([strSpec]);
    equal(uncheckedRes.passed, true);
    equal(uncheckedRes.summary.unchecked_exports, 1);
  });
});

Deno.test("Core 0.5 federation accepts v0.3, v0.4, and v0.5 attestations", async () => {
  await withTemp(async (dir) => {
    const foreign = `${dir}/dep.rs.v.md`;
    const foreignBody = [
      "# dep",
      "## Permissions",
      "- Only: `pure`",
      "## Behavior",
      "### `ok(n: i64) -> bool`",
      "- Returns `result == (n > 0)`",
    ].join("\n");
    await Deno.writeTextFile(foreign, foreignBody);
    const digest = await sha256Digest(new TextEncoder().encode(foreignBody));

    const local = `${dir}/app.ts.v.md`;
    await Deno.writeTextFile(
      local,
      [
        "# app",
        "## Permissions",
        "- Only: `pure`",
        "## Imports",
        "- `dep.rs.v.md` (allow: `pure`)",
        "## Behavior",
        "### `id(flag: bool) -> bool`",
        "- When `flag == true`, returns `result == true`",
        "- When `flag == false`, returns `result == false`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/app.ts`,
      "export function id(flag: boolean): boolean { return flag; }\n",
    );

    for (
      const [schema, core, profile] of [
        [
          "verifiedmark-report/0.3",
          "verifiedmark-core/0.3",
          "verifiedmark-rust/0.3",
        ],
        [
          "verifiedmark-report/0.4",
          "verifiedmark-core/0.4",
          "verifiedmark-rust/0.4",
        ],
        [
          "verifiedmark-report/0.5",
          "verifiedmark-core/0.5",
          "verifiedmark-rust/0.5",
        ],
      ] as const
    ) {
      const report = await verify([local], {
        foreignAttestations: [{
          spec: foreign,
          report: {
            schema_version: schema,
            profile,
            passed: true,
            stage: "ok",
            diagnostics: [],
            digests: { "dep.rs.v.md": digest },
            evidence: [{
              spec: "dep.rs.v.md",
              spec_digest: digest,
              core,
              profile,
              effective_policy: {
                permissions: { mode: "only", capabilities: ["pure"] },
                overflow: "unbounded",
              },
              checked_inputs: {},
              eligible: true,
            }],
          },
        }],
      });
      equal(report.passed, true);
      equal(report.schema_version, "verifiedmark-report/0.5");
    }
  });
});
