import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }.`,
    );
  }
}

async function fixture<T>(
  files: string[],
  check: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-core-execution-" });
  try {
    await Deno.mkdir(`${dir}/core`);
    await Deno.writeTextFile(`${dir}/deno.json`, "{}");
    for (const file of files) {
      await Deno.copyFile(
        `conformance/valid/core/${file}`,
        `${dir}/core/${file}`,
      );
    }
    return await check(`${dir}/core`);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function change(path: string, from: string, to: string): Promise<void> {
  const source = await Deno.readTextFile(path);
  if (!source.includes(from)) throw new Error(`Missing test text in ${path}.`);
  await Deno.writeTextFile(path, source.replace(from, to));
}

Deno.test("multiple exports back a closed machine and execute its sequence", async () => {
  const report = await verify(["conformance/valid/core/order.ts.v.md"]);
  equal(report.passed, true);
  equal(report.summary.specs_checked, 1);
  equal(report.summary.state_machines_verified, 1);
  equal(report.extensions.sequences_checked, 1);
});

Deno.test("sequence mismatches return a concrete witness", async () => {
  await fixture(["order.ts.v.md", "order.ts"], async (core) => {
    const path = `${core}/order.ts.v.md`;
    await change(
      path,
      'Orders-->>Client: "Closed"',
      'Orders-->>Client: "Open"',
    );
    const report = await verify([path]);
    equal(report.stage, "scenario");
    equal(report.diagnostics[0]?.target, "step");
    equal(report.diagnostics[0]?.witness?.actual, "Closed");
    equal(report.diagnostics[0]?.witness?.seed, 17);
    equal(report.diagnostics[0]?.witness?.expected, "Open");
  });
});

Deno.test("undocumented runtime exports fail at the export gate", async () => {
  await fixture(["order.ts.v.md", "order.ts"], async (core) => {
    await Deno.writeTextFile(
      `${core}/order.ts`,
      "\nexport function hidden(): boolean { return false; }\n",
      { append: true },
    );
    const report = await verify([`${core}/order.ts.v.md`]);
    equal(report.stage, "export");
    equal(report.summary.proofs_proved, 0);
  });
});

Deno.test("interface refinement overlays its guarantees and rejects stronger preconditions", async () => {
  await fixture(
    ["discount.ts.v.md", "discount.ts", "discount-policy.ts.v.md"],
    async (core) => {
      const path = `${core}/discount.ts.v.md`;
      equal((await verify([path])).passed, true);

      await change(`${core}/discount.ts`, "return eligible;", "return true;");
      const badReturn = await verify([path]);
      equal(badReturn.stage, "proof");
      equal(badReturn.diagnostics[0]?.witness?.inputs.eligible, false);

      await Deno.writeTextFile(
        path,
        "\n- Given `eligible == true`\n",
        { append: true },
      );
      const strongerGiven = await verify([path]);
      equal(strongerGiven.stage, "proof");
      equal(strongerGiven.diagnostics[0]?.witness?.inputs.eligible, false);
    },
  );
});

Deno.test("an interface with an artifact fails verification", async () => {
  await fixture(["discount-policy.ts.v.md"], async (core) => {
    const path = `${core}/discount-policy.ts.v.md`;
    equal((await verify([path])).passed, true);
    await Deno.writeTextFile(`${core}/discount-policy.ts`, "");
    equal((await verify([path])).stage, "check");
  });
});

Deno.test("UTF-16 proof witnesses preserve unpaired JavaScript surrogates", async () => {
  await fixture([], async (core) => {
    const path = `${core}/surrogate.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# surrogate",
        "## Behavior",
        "### `f(value: string) -> bool`",
        '- When `starts_with(value, "\\uD800")`, returns `result == true`',
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${core}/surrogate.ts`,
      [
        "export function f(value: string): boolean {",
        '  if (value.startsWith("\\u{D800}")) return false;',
        "  return true;",
        "}",
      ].join("\n"),
    );
    const report = await verify([path]);
    equal(report.stage, "proof");
    equal(report.diagnostics[0]?.witness?.actual, false);
    const value = report.diagnostics[0]?.witness?.inputs.value;
    equal(typeof value === "string" && value.startsWith("\uD800"), true);
  });
});

Deno.test("proofs reject undeclared result fields", async () => {
  await fixture(
    ["discount.ts", "discount.ts.v.md", "discount-policy.ts.v.md"],
    async (core) => {
      const path = `${core}/discount.ts.v.md`;
      await Deno.writeTextFile(
        path,
        '\n- Returns `result.missing != "anything"`\n',
        { append: true },
      );
      const report = await verify([path]);
      equal(report.stage, "proof");
      equal(
        report.diagnostics[0]?.witness?.actual,
        report.diagnostics[0]?.witness?.inputs.eligible,
      );
    },
  );
});

Deno.test("bindings link within snapshots and unbound interfaces fail at dependencies", async () => {
  await fixture([
    "checkout.ts",
    "checkout.ts.v.md",
    "discount.ts",
    "discount.ts.v.md",
    "discount-policy.ts.v.md",
  ], async (core) => {
    const path = `${core}/checkout.ts.v.md`;
    equal((await verify([path])).passed, true);

    await change(
      path,
      "## Bindings\n\n- `core/discount-policy` = `core/discount`\n\n",
      "",
    );
    const unbound = await verify([path]);
    equal(unbound.stage, "dependencies");
    equal(
      unbound.diagnostics[0]?.message,
      "Unbound interface core/discount-policy.",
    );

    await Deno.writeTextFile(
      `${core}/_directory.ts.v.md`,
      "# core/manifest\n\n## Bindings\n\n- `core/discount-policy` = `core/discount`\n",
    );
    equal((await verify([path])).passed, true);
  });
});

Deno.test("an invalid local binding fails even without a source import", async () => {
  await fixture(
    ["discount.ts", "discount.ts.v.md", "discount-policy.ts.v.md"],
    async (core) => {
      const path = `${core}/discount.ts.v.md`;
      await change(
        path,
        "## Behavior",
        "## Bindings\n\n- `core/missing` = `core/discount`\n\n## Behavior",
      );
      const report = await verify([path]);
      equal(report.stage, "dependencies");
      equal(
        report.diagnostics[0]?.message,
        "Specification core/missing was not found in the workspace.",
      );
    },
  );
});

Deno.test("a dependency failure cannot satisfy the caller's Expect Failure", async () => {
  await fixture([
    "checkout.ts",
    "checkout.ts.v.md",
    "discount.ts",
    "discount.ts.v.md",
    "discount-policy.ts.v.md",
  ], async (core) => {
    const path = `${core}/checkout.ts.v.md`;
    await change(
      path,
      "## Behavior",
      "## Expect Failure\n\n- Stage: `capabilities`\n\n## Behavior",
    );
    await change(
      `${core}/discount.ts`,
      "return eligible;",
      "return Boolean(Date.now());",
    );
    const report = await verify([path]);
    equal(report.passed, false);
    equal(report.diagnostics[0]?.stage, "capabilities");
    equal(report.diagnostics[0]?.spec, `${core}/discount.ts.v.md`);
    equal(report.extensions.expected_failures, undefined);
  });
});

Deno.test("a canonical parse expectation can assert a malformed declaration", async () => {
  await fixture([], async (core) => {
    const file = `${core}/negative.ts.v.md`;
    await Deno.writeTextFile(
      file,
      [
        "# negative",
        "## Expect Failure",
        "- Stage: `parse`",
        "- Contains: `reserved parameter`",
        "## Behavior",
        "### `bad(result: bool) -> bool`",
      ].join("\n"),
    );
    const report = await verify([file]);
    equal(report.passed, true);
    equal(report.extensions.expected_failures, 1);
  });
});

Deno.test("HTTP assertions check the outgoing method and exact body with a replay seed", async () => {
  await fixture(["http.ts", "http.ts.v.md"], async (core) => {
    const path = `${core}/http.ts.v.md`;
    equal((await verify([path])).passed, true);
    await change(`${core}/http.ts`, 'body: "order-1"', 'body: "order-2"');
    const failed = await verify([path]);
    equal(failed.stage, "scenario");
    equal(failed.diagnostics[0]?.witness?.seed, 11);
    equal(
      failed.diagnostics[0]?.message,
      "send an order body and read the response. Scenario HTTP call assertion failed.",
    );
    await change(`${core}/http.ts`, 'method: "POST"', 'method: "post"');
    await change(`${core}/http.ts`, 'body: "order-2"', 'body: "order-1"');
    equal((await verify([path])).passed, true);

    await change(`${core}/http.ts`, 'method: "post"', 'method: "GET"');
    await change(path, "Given `http POST", "Given `http GET");
    const invalid = await verify([path]);
    equal(invalid.stage, "scenario");
    equal(invalid.diagnostics[0]?.message.includes("body"), true);
  });
});

Deno.test("unsupported portable types cannot be reinterpreted as local aliases", async () => {
  await fixture([], async (core) => {
    const path = `${core}/numeric.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# numeric",
        "## Behavior",
        "### `fake(_value: i64) -> bool`",
        "- Returns `result == false`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${core}/numeric.ts`,
      [
        'type i64 = "fake";',
        "export function fake(_value: i64): boolean { return false; }",
      ].join("\n"),
    );
    const report = await verify([path]);
    equal(report.stage, "capabilities");
    equal(
      report.diagnostics[0]?.message,
      "Integer sources support named function exports and portable bigint aliases.",
    );
  });
});

Deno.test("specification decoding rejects malformed UTF-8", async () => {
  await fixture([], async (core) => {
    const path = `${core}/encoding.ts.v.md`;
    await Deno.writeFile(path, new Uint8Array([0x23, 0x20, 0xff, 0x0a]));
    const report = await verify([path]);
    equal(report.stage, "parse");
    equal(report.diagnostics[0]?.line, 1);
  });
});

Deno.test("foreign imports fail at dependencies before implementation checking", async () => {
  await fixture([], async (core) => {
    const path = `${core}/foreign.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# foreign",
        "## Imports",
        "- `../pricing.rs.v.md`",
        "## Behavior",
        "### `run() -> bool`",
        "- Unchecked: `foreign import gate test`",
      ].join("\n"),
    );
    const report = await verify([path]);
    equal(report.stage, "dependencies");
    equal(
      report.diagnostics[0]?.message,
      "Foreign profile import requires a supported verified ABI: ../pricing.rs.v.md.",
    );
  });
});

Deno.test("a nested workspace cannot import its parent's sibling through the root graph", async () => {
  await fixture([], async (core) => {
    const root = `${core}/..`;
    await Deno.mkdir(`${root}/nested`);
    await Deno.writeTextFile(`${root}/nested/deno.json`, "{}");
    for (
      const [file, fn, source] of [
        [
          `${root}/outer`,
          "outer",
          'import { nested } from "./nested/nested.ts";\nexport function outer(): boolean { return nested(); }',
        ],
        [
          `${root}/nested/nested`,
          "nested",
          'import { peer } from "../peer.ts";\nexport function nested(): boolean { return peer(); }',
        ],
        [
          `${root}/peer`,
          "peer",
          "export function peer(): boolean { return true; }",
        ],
      ] as const
    ) {
      await Deno.writeTextFile(`${file}.ts`, source);
      await Deno.writeTextFile(
        `${file}.ts.v.md`,
        [
          "# " + fn,
          "## Behavior",
          "### `" + fn + "() -> bool`",
          "- Unchecked: `nested workspace import boundary test`",
        ].join("\n"),
      );
    }
    const report = await verify([`${root}/outer.ts.v.md`]);
    equal(report.stage, "dependencies");
    equal(
      report.diagnostics[0]?.message,
      "Import path escapes the workspace: ../peer.ts.v.md.",
    );
  });
});

Deno.test("an ancestor manifest diagnostic cannot satisfy a leaf's parse expectation", async () => {
  await fixture(["order.ts", "order.ts.v.md"], async (core) => {
    const path = `${core}/order.ts.v.md`;
    await change(
      path,
      "## Behavior",
      "## Expect Failure\n\n- Stage: `parse`\n\n## Behavior",
    );
    const manifest = `${core}/_directory.ts.v.md`;
    await Deno.writeTextFile(
      manifest,
      "# manifest\n## Limits\n- Overflow: unknown\n",
    );
    const report = await verify([path]);
    equal(report.passed, false);
    equal(report.diagnostics[0]?.spec, manifest);
    equal(report.extensions.expected_failures, undefined);
  });
});

Deno.test("virtual host permissions, persistent fixtures, and seeded replay are enforced", async () => {
  await fixture(["store.ts", "store.ts.v.md"], async (core) => {
    const path = `${core}/store.ts.v.md`;
    const passing = await verify([path]);
    equal(passing.passed, true);
    equal(passing.extensions.scenarios_checked, 1);
    equal(passing.summary.simulations_run, 8);
    await change(path, "db, fs, io, rng", "fs, io, rng");
    const report = await verify([path]);
    equal(report.stage, "capabilities");
    equal(
      report.diagnostics[0]?.message,
      "Virtual host use requires the db capability.",
    );
  });
});

Deno.test("duplicate virtual storage fixtures cannot silently override absence", async () => {
  await fixture(["store.ts", "store.ts.v.md"], async (core) => {
    const path = `${core}/store.ts.v.md`;
    const absent = '- Given `db["order-1"] is absent`';
    await change(path, absent, '- Given `db["order-1"] = "paid"`\n' + absent);
    const report = await verify([path]);
    equal(report.stage, "parse");
    equal(
      report.diagnostics[0]?.message,
      "A storage key can be initialized only once per run.",
    );
  });
});

Deno.test("simulation rejects absent fields and preserves the full-width replay seed", async () => {
  await fixture(["store.ts", "store.ts.v.md"], async (core) => {
    const path = `${core}/store.ts.v.md`;
    await change(
      path,
      "4 seeds, seed_start: 7",
      "1 seed, seed_start: 9223372036854775807",
    );
    await change(
      path,
      'mark("order-1", "receipt") == "paid"',
      'mark("order-1", "receipt").missing != false',
    );
    const report = await verify([path]);
    equal(report.stage, "simulate");
    equal(
      JSON.stringify(report.diagnostics[0]?.witness).includes(
        '"seed":9223372036854775807',
      ),
      true,
    );
    await change(path, "1 seed, seed_start:", "2 seeds, seed_start:");
    equal((await verify([path])).stage, "parse");
  });
});

Deno.test("record HTTP options require allocation permission on the injected Host", async () => {
  await fixture([], async (core) => {
    const path = `${core}/submit.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# submit",
        "## Permissions",
        "- Only: `async, http`",
        "## Behavior",
        "### `send(url: string, host: Host) -> Promise<number>`",
        "#### Scenario: fixture",
        '- Given `http GET "https://test.invalid/" -> 200 ""`',
        '- When `send("https://test.invalid/")`',
        "- Then `returns == 200`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${core}/submit.ts`,
      [
        "type Host = { fetch(url: string, options?: RequestInit): Promise<Response> };",
        "export async function send(url: string, host: Host): Promise<number> {",
        '  const reply = await host.fetch(url, { method: "GET" });',
        "  return reply.status;",
        "}",
      ].join("\n"),
    );
    const report = await verify([path]);
    equal(report.stage, "capabilities");
    equal(
      report.diagnostics[0]?.message,
      "Virtual host use requires the alloc capability.",
    );
  });
});
