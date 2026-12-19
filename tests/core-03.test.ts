import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`,
    );
  }
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-core03-" });
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}");
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("#43 one-run fuzz validates constant-substituted endpoints in TS and JS", async () => {
  await withTemp(async (dir) => {
    await Deno.writeTextFile(
      `${dir}/lim.ts`,
      "export function ok(v: bigint): boolean { return v <= 7n; }\n",
    );
    await Deno.writeTextFile(
      `${dir}/lim.js`,
      "/** @param {bigint} v @returns {boolean} */\nexport function ok(v) { return v <= 7n; }\n",
    );
    for (const ext of ["ts", "js"] as const) {
      const spec = `${dir}/lim.${ext}.v.md`;
      await Deno.writeTextFile(
        spec,
        `# lim\n## Constants\n- \`LIMIT = 7\`\n- \`HI = 9\`\n## Behavior\n` +
          `### \`ok(v: i64) -> bool\`\n- Returns \`result == (v <= LIMIT)\`\n` +
          `#### Fuzz (1 runs, \`v\`: int(7..=LIMIT))\n- \`ok(v) == true\`\n` +
          `#### Fuzz (2 runs, \`v\`: int(6..=HI))\n- \`ok(v) == (v <= LIMIT)\`\n`,
      );
      equal((await verify([spec])).passed, true);

      await Deno.writeTextFile(
        spec,
        `# lim\n## Constants\n- \`HI = 9\`\n## Behavior\n` +
          `### \`ok(v: i64) -> bool\`\n- Returns \`result == (v <= 7)\`\n` +
          `#### Fuzz (1 runs, \`v\`: int(7..=HI))\n- \`ok(v) == (v <= 7)\`\n`,
      );
      equal((await verify([spec])).stage, "parse");
    }

    await Deno.writeTextFile(
      `${dir}/buf.ts`,
      "export function count(xs: readonly bigint[]): bigint { return BigInt(xs.length); }\n",
    );
    const bufSpec = `${dir}/buf.ts.v.md`;
    const bufBody = `# buf\n## Constants\n- \`MAX = 9\`\n## Behavior\n` +
      `### \`count(xs: Array<i64>) -> i64\`\n- Returns \`result == len(xs)\`\n` +
      `#### Fuzz (1 runs, \`xs\`: buf(1..=1, 7..=MAX))\n- \`count(xs) == len(xs)\`\n`;
    await Deno.writeTextFile(bufSpec, bufBody);
    equal((await verify([bufSpec])).stage, "parse");
    await Deno.writeTextFile(bufSpec, bufBody.replace("7..=MAX", "7..=7"));
    equal((await verify([bufSpec])).passed, true);
  });
});

Deno.test("#67 scoped HTTP request counts track cumulative, last call, timeouts, and clock advances", async () => {
  await withTemp(async (dir) => {
    const tsSrc = [
      "type Host = { fetch(url: string, init?: { method?: string }): Promise<{ status: number }>; now(): number };",
      "export async function probe(retries: number, host: Host): Promise<string> {",
      '  try { const r = await host.fetch("https://api.test/ping"); if (r.status === 200) return "ok"; } catch { }',
      '  if (retries === 0) return "timeout";',
      '  const r2 = await host.fetch("https://api.test/ping");',
      '  return r2.status === 200 ? "recovered" : "err";',
      "}",
    ].join("\n");
    const jsSrc = [
      "/** @typedef {{ fetch(url: string): Promise<{ status: number }>, now(): number }} Host */",
      "/** @param {number} retries @param {Host} host @returns {Promise<string>} */",
      "export async function probe(retries, host) {",
      '  try { const r = await host.fetch("https://api.test/ping"); if (r.status === 200) return "ok"; } catch { }',
      '  if (retries === 0) return "timeout";',
      '  const r2 = await host.fetch("https://api.test/ping");',
      '  if (r2.status === 200) return "recovered";',
      '  return "err";',
      "}",
    ].join("\n");
    await Deno.writeTextFile(
      `${dir}/probe.ts`,
      tsSrc.replace(
        'return r2.status === 200 ? "recovered" : "err";',
        'if (r2.status === 200) return "recovered"; return "err";',
      ),
    );
    await Deno.writeTextFile(`${dir}/probe.js`, jsSrc);

    for (const ext of ["ts", "js"] as const) {
      const spec = `${dir}/probe.${ext}.v.md`;
      await Deno.writeTextFile(
        spec,
        [
          "# probe",
          "## Permissions",
          "- Only: `async, http, clock`",
          "## Behavior",
          "### `probe(retries: number, host: Host) -> Promise<string>`",
          "#### Scenario: counts timeout attempt and preserves last call across advance_clock",
          '- Given `http GET "https://api.test/ping" -> timeout`',
          '- Given `http GET "https://api.test/ping" -> 200 "ok"`',
          '- Given `http GET "https://api.test/ping" -> 200 "ok"`',
          "- When `probe(1)`",
          '- Then `returns == "recovered"`',
          '- Then `http GET "https://api.test/ping" was called 2 times in last call`',
          '- Then `http GET "https://api.test/ping" was called 2 times`',
          "- When `advance_clock(30s)`",
          '- Then `http GET "https://api.test/ping" was called 2 times in last call`',
          "- When `probe(0)`",
          '- Then `returns == "ok"`',
          '- Then `http GET "https://api.test/ping" was called 1 times in last call`',
          '- Then `http GET "https://api.test/ping" was called 3 times`',
        ].join("\n"),
      );
      const ok = await verify([spec]);
      if (!ok.passed) throw new Error(JSON.stringify(ok));

      // Calling in last call before any invocation fails at scenario
      await Deno.writeTextFile(
        spec,
        [
          "# probe",
          "## Permissions",
          "- Only: `async, http, clock`",
          "## Behavior",
          "### `probe(retries: number, host: Host) -> Promise<string>`",
          "#### Scenario: last call before invocation",
          "- When `advance_clock(5s)`",
          '- Then `http GET "https://api.test/ping" was called 0 times in last call`',
        ].join("\n"),
      );
      equal((await verify([spec])).stage, "scenario");

      // Negative or non-integer count rejected at parse
      for (const bad of ["-1", "1.5", "two"]) {
        await Deno.writeTextFile(
          spec,
          [
            "# probe",
            "## Permissions",
            "- Only: `async, http, clock`",
            "## Behavior",
            "### `probe(retries: number, host: Host) -> Promise<string>`",
            "#### Scenario: bad count",
            '- Given `http GET "https://api.test/ping" -> 200 "ok"`',
            "- When `probe(0)`",
            `- Then \`http GET "https://api.test/ping" was called ${bad} times\``,
          ].join("\n"),
        );
        equal((await verify([spec])).stage, "parse");
      }
    }
  });
});

Deno.test("#68 fails with settles modeled faults in TS and JS while rejecting infra and Given failures", async () => {
  await withTemp(async (dir) => {
    const tsSrc = [
      "type Host = { fetch(url: string, init?: { method?: string }): Promise<{ status: number }>; dbSet(k: string, v: string): void };",
      "export async function charge(id: string, host: Host): Promise<string> {",
      '  const res = await host.fetch("https://pay.test/charge", { method: "POST" });',
      "  if (res.status === 503) {",
      '    host.dbSet("failed", id);',
      '    throw Object.assign(new Error("unavailable"), { code: "service_unavailable" });',
      "  }",
      '  if (res.status === 429) throw new DOMException("slow down", "rate_limited");',
      '  host.dbSet("paid", id);',
      '  return "ok";',
      "}",
    ].join("\n");
    const jsSrc = [
      "/** @typedef {{ fetch(url: string, init?: { method?: string }): Promise<{ status: number }>, dbSet(k: string, v: string): void }} Host */",
      "/** @param {string} id @param {Host} host @returns {Promise<string>} */",
      "export async function charge(id, host) {",
      '  const res = await host.fetch("https://pay.test/charge", { method: "POST" });',
      "  if (res.status === 503) {",
      '    host.dbSet("failed", id);',
      '    throw Object.assign(new Error("unavailable"), { code: "service_unavailable" });',
      "  }",
      '  if (res.status === 429) throw new DOMException("slow down", "rate_limited");',
      '  host.dbSet("paid", id);',
      '  return "ok";',
      "}",
    ].join("\n");
    await Deno.writeTextFile(`${dir}/charge.ts`, tsSrc);
    await Deno.writeTextFile(`${dir}/charge.js`, jsSrc);

    for (const ext of ["ts", "js"] as const) {
      const spec = `${dir}/charge.${ext}.v.md`;
      await Deno.writeTextFile(
        spec,
        [
          "# charge",
          "## Permissions",
          "- Only: `alloc, async, http, db`",
          "## Behavior",
          "### `charge(id: string, host: Host) -> Promise<string>`",
          '- Given `id != ""`',
          "#### Scenario: modeled faults settle and let host assertions and later calls continue",
          '- Given `http POST "https://pay.test/charge" -> 503 "retry"`',
          '- Given `http POST "https://pay.test/charge" -> 429 "limit"`',
          '- Given `http POST "https://pay.test/charge" -> 200 "done"`',
          '- When `charge("ord1")`',
          '- Then `fails with "service_unavailable"`',
          '- Then `db["failed"] == "ord1"`',
          '- Then `http POST "https://pay.test/charge" was called 1 times in last call`',
          '- When `charge("ord2")`',
          "- Then `fails with 'rate_limited'`",
          '- When `charge("ord3")`',
          '- Then `returns == "ok"`',
          '- Then `db["paid"] == "ord3"`',
          '- Then `http POST "https://pay.test/charge" was called 3 times`',
        ].join("\n"),
      );
      const ok = await verify([spec]);
      if (!ok.passed) throw new Error(JSON.stringify(ok));

      // Unresolved effect (no HTTP fixture) NEVER satisfies fails with
      await Deno.writeTextFile(
        spec,
        [
          "# charge",
          "## Permissions",
          "- Only: `alloc, async, http, db`",
          "## Behavior",
          "### `charge(id: string, host: Host) -> Promise<string>`",
          '- Given `id != ""`',
          "#### Scenario: missing fixture cannot satisfy fails with",
          '- When `charge("ord1")`',
          '- Then `fails with "Error"`',
        ].join("\n"),
      );
      equal((await verify([spec])).stage, "scenario");

      // Violated Given precondition NEVER satisfies fails with
      await Deno.writeTextFile(
        spec,
        [
          "# charge",
          "## Permissions",
          "- Only: `alloc, async, http, db`",
          "## Behavior",
          "### `charge(id: string, host: Host) -> Promise<string>`",
          '- Given `id != ""`',
          "#### Scenario: Given violation cannot satisfy fails with",
          '- Given `http POST "https://pay.test/charge" -> 503 "retry"`',
          '- When `charge("")`',
          '- Then `fails with "service_unavailable"`',
        ].join("\n"),
      );
      equal((await verify([spec])).stage, "scenario");

      // Malformed fails with rejected at parse
      for (
        const bad of ["fails", "fails with", 'fails with ""', "fails with bare"]
      ) {
        await Deno.writeTextFile(
          spec,
          [
            "# charge",
            "## Permissions",
            "- Only: `alloc, async, http, db`",
            "## Behavior",
            "### `charge(id: string, host: Host) -> Promise<string>`",
            "#### Scenario: bad fails with",
            '- Given `http POST "https://pay.test/charge" -> 503 "retry"`',
            '- When `charge("ord1")`',
            `- Then \`${bad}\``,
          ].join("\n"),
        );
        equal((await verify([spec])).stage, "parse");
      }
    }
  });
});

Deno.test("#70 Simulate let evaluates once per seed without re-invoking in TS and JS", async () => {
  await withTemp(async (dir) => {
    const tsSrc = [
      "type Host = { dbGet(k: string): string | null; dbSet(k: string, v: string): void; random(): number };",
      "export function nextState(host: Host): string {",
      '  const cur = host.dbGet("calls");',
      '  if (cur === "0") { host.dbSet("calls", "1"); return "one"; }',
      '  if (cur === "1") { host.dbSet("calls", "2"); return "two"; }',
      '  host.dbSet("calls", "many");',
      '  return "many";',
      "}",
    ].join("\n");
    const jsSrc = [
      "/** @typedef {{ dbGet(k: string): string | null, dbSet(k: string, v: string): void, random(): number }} Host */",
      "/** @param {Host} host @returns {string} */",
      "export function nextState(host) {",
      '  const cur = host.dbGet("calls");',
      '  if (cur === "0") { host.dbSet("calls", "1"); return "one"; }',
      '  if (cur === "1") { host.dbSet("calls", "2"); return "two"; }',
      '  host.dbSet("calls", "many");',
      '  return "many";',
      "}",
    ].join("\n");
    await Deno.writeTextFile(`${dir}/counter.ts`, tsSrc);
    await Deno.writeTextFile(`${dir}/counter.js`, jsSrc);

    for (const ext of ["ts", "js"] as const) {
      const spec = `${dir}/counter.${ext}.v.md`;
      await Deno.writeTextFile(
        spec,
        [
          "# counter",
          "## Permissions",
          "- Only: `db, rng`",
          "## Behavior",
          "### `nextState(host: Host) -> string`",
          "#### Simulate (4 seeds, seed_start: 10)",
          '- Given `db["calls"] = "0"`',
          "- `let first = nextState()`",
          '- `first == "one"`',
          '- `first == "one"`',
          "- `let second = nextState()`",
          '- `second == "two"`',
          "- `first != second`",
        ].join("\n"),
      );
      const ok = await verify([spec]);
      if (!ok.passed) throw new Error(JSON.stringify(ok));
      equal(ok.summary.simulations_run, 4);

      // Given after let rejected at parse
      await Deno.writeTextFile(
        spec,
        [
          "# counter",
          "## Permissions",
          "- Only: `db, rng`",
          "## Behavior",
          "### `nextState(host: Host) -> string`",
          "#### Simulate (2 seeds, seed_start: 1)",
          "- `let first = nextState()`",
          '- Given `db["calls"] = "0"`',
          '- `first == "one"`',
        ].join("\n"),
      );
      equal((await verify([spec])).stage, "parse");

      // let result and duplicate let rejected at parse
      for (
        const lines of [
          ["- `let result = nextState()`", '- `result == "one"`'],
          [
            "- `let first = nextState()`",
            "- `let first = nextState()`",
            '- `first == "one"`',
          ],
        ]
      ) {
        await Deno.writeTextFile(
          spec,
          [
            "# counter",
            "## Permissions",
            "- Only: `db, rng`",
            "## Behavior",
            "### `nextState(host: Host) -> string`",
            "#### Simulate (2 seeds, seed_start: 1)",
            '- Given `db["calls"] = "0"`',
            ...lines,
          ].join("\n"),
        );
        equal((await verify([spec])).stage, "parse");
      }
    }
  });
});

Deno.test("#45 sequence actor/participant bindings resolve targets and reject duplicates/ambiguity", async () => {
  await withTemp(async (dir) => {
    await Deno.writeTextFile(
      `${dir}/leaf.js`,
      "/** @param {bigint} x @returns {bigint} */\nexport function dbl(x) { return x + x; }\n",
    );
    await Deno.writeTextFile(
      `${dir}/leaf.js.v.md`,
      [
        "# billing/leaf",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `dbl(x: i64) -> i64`",
        "- Given `-1000 <= x <= 1000`",
        "- Returns `result == x + x`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/main.ts`,
      'import { dbl } from "./leaf.js";\nexport function run(x: bigint): bigint { return dbl(x); }\n',
    );
    const spec = `${dir}/main.ts.v.md`;
    await Deno.writeTextFile(
      spec,
      [
        "# checkout/main",
        "## Permissions",
        "- Only: `pure`",
        "## Imports",
        "- `leaf.js.v.md`",
        "## Behavior",
        "### `run(x: i64) -> i64`",
        "- Given `-1000 <= x <= 1000`",
        "- Returns `result == x + x`",
        "## Sequence: actor and multi-receiver",
        "```mermaid",
        "sequenceDiagram",
        "  actor User",
        "  participant Main as checkout/main",
        "  actor Leaf as billing/leaf",
        "  User->>Main: run(4)",
        "  Main-->>User: 8",
        "  Main->>Leaf: dbl(4)",
        "  Leaf-->>Main: 8",
        "```",
      ].join("\n"),
    );
    const ok = await verify([spec]);
    if (!ok.passed) throw new Error(JSON.stringify(ok));
    equal(ok.extensions.sequences_checked, 1);

    // Duplicate alias across participant and actor fails at parse
    await Deno.writeTextFile(
      spec,
      (await Deno.readTextFile(spec)).replace(
        "actor Leaf as billing/leaf",
        "actor Main as billing/leaf",
      ),
    );
    equal((await verify([spec])).stage, "parse");

    // Ambiguous target (two modules sharing title) fails at dependencies
    await Deno.writeTextFile(
      `${dir}/leaf2.ts`,
      "export function triple(x: bigint): bigint { return x + x + x; }\n",
    );
    await Deno.writeTextFile(
      `${dir}/leaf2.ts.v.md`,
      [
        "# billing/leaf",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `triple(x: i64) -> i64`",
        "- Given `-1000 <= x <= 1000`",
        "- Returns `result == x + x + x`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/main.ts`,
      'import { dbl } from "./leaf.js";\nimport { triple } from "./leaf2.ts";\nexport function run(x: bigint): bigint { return dbl(x) + triple(x); }\n',
    );
    await Deno.writeTextFile(
      spec,
      [
        "# checkout/main",
        "## Permissions",
        "- Only: `pure`",
        "## Imports",
        "- `leaf.js.v.md`",
        "- `leaf2.ts.v.md`",
        "## Behavior",
        "### `run(x: i64) -> i64`",
        "- Given `-1000 <= x <= 1000`",
        "- Returns `result == x + x + x + x + x`",
        "## Sequence: ambiguous target",
        "```mermaid",
        "sequenceDiagram",
        "  actor User",
        "  participant Leaf as billing/leaf",
        "  User->>Leaf: dbl(4)",
        "  Leaf-->>User: 8",
        "```",
      ].join("\n"),
    );
    equal((await verify([spec])).stage, "dependencies");
  });
});
