import { verify } from "../mod.ts";
import { blake3Hex, sha256Digest } from "../src/blake3.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }.`,
    );
  }
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-pr2-" });
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}");
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("effectful sequences share virtual host state and check non-empty stdout", async () => {
  await withTemp(async (dir) => {
    const spec = `${dir}/ledger.ts.v.md`;
    await Deno.writeTextFile(
      spec,
      [
        "# app/ledger",
        "## Permissions",
        "- Only: `db, io`",
        "## Behavior",
        "### `put(key: string, val: string, host: Host) -> string`",
        '- Given `key != ""`',
        '- Returns `result == "ok"`',
        "### `get(key: string, host: Host) -> string`",
        "## Sequence",
        "- Seed: 42",
        "```mermaid",
        "sequenceDiagram",
        "  participant L as app/ledger",
        '  Client->>L: put("k1", "v1")',
        '  L-->>Client: "ok"',
        '  Note over L: stdout "k1"',
        '  Client->>L: get("k1")',
        '  L-->>Client: "v1"',
        '  Note over L: stdout ""',
        "```",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/ledger.ts`,
      [
        "type Host = { dbGet(k: string): string | null; dbSet(k: string, v: string): void; write(s: string): void };",
        "export function put(key: string, val: string, host: Host): string {",
        "  host.dbSet(key, val);",
        "  host.write(key);",
        '  return "ok";',
        "}",
        "export function get(key: string, host: Host): string {",
        "  const v = host.dbGet(key);",
        '  if (v !== null) return v; return "missing";',
        "}",
      ].join("\n"),
    );
    const report = await verify([spec]);
    equal(report.passed, true);
    equal(report.extensions.sequences_checked, 1);

    // Mismatched stdout fails at scenario with witness
    await Deno.writeTextFile(
      spec,
      (await Deno.readTextFile(spec)).replace('stdout "k1"', 'stdout "wrong"'),
    );
    const badStdout = await verify([spec]);
    equal(badStdout.stage, "scenario");
    equal(badStdout.diagnostics[0]?.witness?.seed, 42);
    equal(badStdout.diagnostics[0]?.witness?.expected, "wrong");
    equal(badStdout.diagnostics[0]?.witness?.actual, "k1");
  });
});

Deno.test("multi-module effectful sequences enforce Imports, Topology, and participant bindings", async () => {
  await withTemp(async (dir) => {
    const readerSpec = `${dir}/reader.js.v.md`;
    await Deno.writeTextFile(
      readerSpec,
      [
        "# app/reader",
        "## Permissions",
        "- Only: `db`",
        "## Behavior",
        "### `read(key: string, host: Host) -> string`",
        "- Unchecked: `exercised by writer sequence`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/reader.js`,
      [
        "/** @typedef {{ dbGet(k: string): string | null }} Host */",
        "/** @param {string} key @param {Host} host @returns {string} */",
        "export function read(key, host) {",
        '  const v = host.dbGet(key); if (v !== null) return v; return "";',
        "}",
      ].join("\n"),
    );
    const writerSpec = `${dir}/writer.ts.v.md`;
    await Deno.writeTextFile(
      writerSpec,
      [
        "# app/writer",
        "## Permissions",
        "- Only: `db, io`",
        "## Imports",
        "- `reader.js.v.md` (allow: `db`)",
        "## Topology",
        "```mermaid",
        "flowchart LR",
        "  writer -->|db| reader",
        "```",
        "## Behavior",
        "### `write(key: string, val: string, host: Host) -> string`",
        "## Sequence",
        "```mermaid",
        "sequenceDiagram",
        "  participant W as app/writer",
        "  participant R as app/reader",
        '  Client->>W: write("k", "hello")',
        '  W-->>Client: "ok"',
        '  Note over W: stdout "k"',
        '  Client->>R: read("k")',
        '  R-->>Client: "hello"',
        "```",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/writer.ts`,
      [
        "type Host = { dbSet(k: string, v: string): void; write(s: string): void };",
        "export function write(key: string, val: string, host: Host): string {",
        '  host.dbSet(key, val); host.write(key); return "ok";',
        "}",
      ].join("\n"),
    );
    const ok = await verify([writerSpec]);
    equal(ok.passed, true);
    equal(ok.extensions.sequences_checked, 1);

    // Unknown participant target fails at dependencies
    await Deno.writeTextFile(
      writerSpec,
      (await Deno.readTextFile(writerSpec)).replace("app/reader", "app/ghost"),
    );
    const badBinding = await verify([writerSpec]);
    equal(badBinding.stage, "dependencies");
  });
});

Deno.test("BigInt sequences execute exact 64-bit calls and reject Given violations", async () => {
  await withTemp(async (dir) => {
    const spec = `${dir}/math.js.v.md`;
    await Deno.writeTextFile(
      spec,
      [
        "# math",
        "## Permissions",
        "- Only: `pure`",
        "## Limits",
        "- Overflow: checked",
        "## Behavior",
        "### `inc(value: i64) -> i64`",
        "- Given `value < 9223372036854775807`",
        "- Returns `result == value + 1`",
        "#### Sequence: wide increment",
        "- Seed: 9",
        "```mermaid",
        "sequenceDiagram",
        "  Client->>Math: inc(9007199254740993)",
        "  Math-->>Client: 9007199254740994",
        "```",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/math.js`,
      "/** @param {bigint} value @returns {bigint} */\nexport function inc(value) { return value + 1n; }\n",
    );
    const ok = await verify([spec]);
    equal(ok.passed, true);
    equal(ok.extensions.sequences_checked, 1);

    await Deno.writeTextFile(
      spec,
      (await Deno.readTextFile(spec)).replace(
        "9007199254740994",
        "9007199254740995",
      ),
    );
    const mismatch = await verify([spec]);
    equal(mismatch.stage, "scenario");
    equal(mismatch.diagnostics[0]?.witness?.seed, 9);
    equal(mismatch.diagnostics[0]?.witness?.actual, "9007199254740994");
    equal(mismatch.diagnostics[0]?.witness?.expected, "9007199254740995");
  });
});

Deno.test("native Tests suites exercise BigInt, records, and effectful modules in TS and JS", async () => {
  await withTemp(async (dir) => {
    await Deno.writeTextFile(
      `${dir}/counter.ts`,
      [
        "export type Counter = { readonly value: bigint };",
        "export function add(c: Counter, d: bigint): Counter { return { value: c.value + d }; }",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/store.js`,
      [
        "/** @param {string} id @param {{ dbSet(k: string, v: string): void, dbGet(k: string): string | null }} host @returns {string} */",
        "export function save(id, host) {",
        '  host.dbSet(id, "ok");',
        '  return host.dbGet(id) ?? "";',
        "}",
      ].join("\n"),
    );

    const tsSuite = `${dir}/suite.ts.v.md`;
    await Deno.writeTextFile(
      tsSuite,
      [
        "# suite",
        "## Permissions",
        "- Only: `alloc, db`",
        "## Tests",
        "### `testBigIntRecord() -> bool`",
        "### `testEffectHost() -> unit`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/suite.ts`,
      [
        'import { add } from "./counter.ts";',
        'import { save } from "./store.js";',
        "function testBigIntRecord(): boolean {",
        "  const out = add({ value: 9007199254740993n }, 2n);",
        "  return out.value === 9007199254740995n;",
        "}",
        "function testEffectHost(): void {",
        "  const map = new Map<string, string>();",
        "  const host = { dbSet: (k: string, v: string) => { map.set(k, v); }, dbGet: (k: string) => map.get(k) ?? null };",
        '  if (save("a", host) !== "ok") throw new Error("mismatch");',
        "}",
      ].join("\n"),
    );
    const tsReport = await verify([tsSuite]);
    equal(tsReport.passed, true);
    equal(tsReport.extensions.native_tests_checked, 2);

    const jsSuite = `${dir}/suite.js.v.md`;
    await Deno.writeTextFile(
      jsSuite,
      [
        "# js-suite",
        "## Permissions",
        "- Only: `alloc, db`",
        "## Tests",
        "### `testJsStore() -> bool`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/suite.js`,
      [
        'import { save } from "./store.js";',
        "/** @returns {boolean} */",
        "function testJsStore() {",
        "  /** @type {Map<string, string>} */",
        "  const map = new Map();",
        "  /** @type {{ dbSet(k: string, v: string): void, dbGet(k: string): string | null }} */",
        "  const host = { dbSet: (k, v) => { map.set(k, v); }, dbGet: (k) => map.get(k) ?? null };",
        '  return save("x", host) === "ok";',
        "}",
      ].join("\n"),
    );
    const jsReport = await verify([jsSuite]);
    equal(jsReport.passed, true);
    equal(jsReport.extensions.native_tests_checked, 1);

    // Exported function in a Tests suite fails at export
    await Deno.writeTextFile(
      `${dir}/suite.js`,
      (await Deno.readTextFile(`${dir}/suite.js`)) +
        "\nexport function leaked() { return true; }\n",
    );
    equal((await verify([jsSuite])).stage, "export");
  });
});

Deno.test("reports emit sha256 digests and attestations accept blake3, Python, and Go profiles", async () => {
  const vec = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);
  equal(
    blake3Hex(new Uint8Array(0)),
    "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
  );
  equal(
    blake3Hex(new TextEncoder().encode("abc")),
    "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
  );
  equal(
    blake3Hex(vec(1025)),
    "d00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444",
  );

  await withTemp(async (dir) => {
    const pySpec = `${dir}/pricing.py.v.md`;
    const goSpec = `${dir}/quota.go.v.md`;
    const consumerSpec = `${dir}/app.ts.v.md`;
    await Deno.writeTextFile(
      pySpec,
      "# pricing\n## Permissions\n- Only: `pure`\n## Behavior\n### `price(n: i64) -> i64`\n- Returns `result == n`\n",
    );
    await Deno.writeTextFile(
      goSpec,
      "# quota\n## Permissions\n- Only: `pure`\n## Behavior\n### `allowed(n: i64) -> bool`\n- Returns `result == (n > 0)`\n",
    );
    await Deno.writeTextFile(
      consumerSpec,
      [
        "# app",
        "## Permissions",
        "- Only: `pure`",
        "## Imports",
        "- `pricing.py.v.md` (allow: `pure`)",
        "- `quota.go.v.md` (allow: `pure`)",
        "## Behavior",
        "### `ok(value: bool) -> bool`",
        "- When `value == true`, returns `result == true`",
        "- When `value == false`, returns `result == false`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/app.ts`,
      "export function ok(value: boolean): boolean { return value; }\n",
    );
    const pyBytes = await Deno.readFile(pySpec);
    const goBytes = await Deno.readFile(goSpec);
    const appBytes = await Deno.readFile(consumerSpec);

    const report = await verify([consumerSpec], {
      foreignAttestations: [
        {
          spec: pySpec,
          report: {
            schema_version: "verifiedmark-report/0.3",
            profile: "verifiedmark-python/0.2",
            passed: true,
            stage: "ok",
            diagnostics: [],
            digests: { "pricing.py.v.md": "blake3:" + blake3Hex(pyBytes) },
            evidence: [{
              spec: "pricing.py.v.md",
              spec_digest: "blake3:" + blake3Hex(pyBytes),
              core: "verifiedmark-core/0.3",
              profile: "verifiedmark-python/0.2",
              effective_policy: {
                permissions: { mode: "only", capabilities: ["pure"] },
                overflow: "unbounded",
              },
              checked_inputs: {},
              eligible: true,
            }],
          },
        },
        {
          spec: goSpec,
          report: {
            schema_version: "verifiedmark-report/0.3",
            profile: "verifiedmark-go/0.2",
            passed: true,
            stage: "ok",
            diagnostics: [],
            digests: { "quota.go.v.md": "blake3:" + blake3Hex(goBytes) },
            evidence: [{
              spec: "quota.go.v.md",
              spec_digest: "blake3:" + blake3Hex(goBytes),
              core: "verifiedmark-core/0.3",
              profile: "verifiedmark-go/0.2",
              effective_policy: {
                permissions: { mode: "only", capabilities: ["pure"] },
                overflow: "unbounded",
              },
              checked_inputs: {},
              eligible: true,
            }],
          },
        },
      ],
    });
    equal(report.passed, true);
    equal(report.digests?.["app.ts.v.md"], await sha256Digest(appBytes));
    equal(report.evidence?.[0]?.spec_digest, await sha256Digest(appBytes));

    // Tampered foreign spec fails BLAKE3 check at dependencies
    await Deno.writeTextFile(
      pySpec,
      "# pricing\n\n## Permissions\n- Only: `pure`\n## Behavior\n### `price(n: i64) -> i64`\n- Returns `result == n`\n",
    );
    const tampered = await verify([consumerSpec], {
      foreignAttestations: [
        {
          spec: pySpec,
          report: {
            schema_version: "verifiedmark-report/0.3",
            profile: "verifiedmark-python/0.2",
            passed: true,
            stage: "ok",
            diagnostics: [],
            digests: { "pricing.py.v.md": "blake3:" + blake3Hex(pyBytes) },
            evidence: [{
              spec: "pricing.py.v.md",
              spec_digest: "blake3:" + blake3Hex(pyBytes),
              core: "verifiedmark-core/0.3",
              profile: "verifiedmark-python/0.2",
              effective_policy: {
                permissions: { mode: "only", capabilities: ["pure"] },
                overflow: "unbounded",
              },
              checked_inputs: {},
              eligible: true,
            }],
          },
        },
        {
          spec: goSpec,
          report: {
            schema_version: "verifiedmark-report/0.3",
            profile: "verifiedmark-go/0.2",
            passed: true,
            stage: "ok",
            diagnostics: [],
            digests: { "quota.go.v.md": "blake3:" + blake3Hex(goBytes) },
            evidence: [{
              spec: "quota.go.v.md",
              spec_digest: "blake3:" + blake3Hex(goBytes),
              core: "verifiedmark-core/0.3",
              profile: "verifiedmark-go/0.2",
              effective_policy: {
                permissions: { mode: "only", capabilities: ["pure"] },
                overflow: "unbounded",
              },
              checked_inputs: {},
              eligible: true,
            }],
          },
        },
      ],
    });
    equal(tampered.stage, "dependencies");
  });
});
