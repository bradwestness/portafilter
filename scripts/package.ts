const root = Deno.cwd();
const fixtures = [`${root}/examples`, `${root}/conformance/valid`];
const temp = await Deno.makeTempDir({ prefix: "portafilter-package-" });

async function command(
  program: string,
  args: string[],
  cwd = root,
): Promise<string> {
  const result = await new Deno.Command(program, {
    args,
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  if (!result.success) {
    throw new Error(
      `${program} ${args.join(" ")} failed\n${decoder.decode(result.stderr)}`,
    );
  }
  return decoder.decode(result.stdout);
}

function verified(output: string): void {
  const result = JSON.parse(output) as { passed?: boolean };
  if (result.passed !== true) {
    throw new Error("The installed command did not verify the fixture.");
  }
}

async function local(): Promise<void> {
  const raw = `${temp}/deno-pack.tgz`;
  await command("deno", ["publish", "--dry-run", "--allow-dirty"]);
  await command("deno", [
    "install",
    "--global",
    "--no-config",
    "--root",
    `${temp}/jsr`,
    "--name",
    "portafilter",
    "--allow-read",
    "--allow-write",
    "--allow-run=deno,z3",
    `${root}/cli.ts`,
  ]);
  verified(
    await command(
      `${temp}/jsr/bin/portafilter`,
      ["verify", ...fixtures, "--json"],
      temp,
    ),
  );
  console.log("Deno package dry run and installed entry point passed.");

  await command("deno", ["pack", "--allow-dirty", "--output", raw]);
  await command("tar", ["-xzf", raw, "-C", temp]);
  const packageDir = `${temp}/package`;
  const manifest = `${packageDir}/package.json`;
  const metadata = JSON.parse(await Deno.readTextFile(manifest)) as Record<
    string,
    unknown
  >;
  metadata.bin = { portafilter: "./portafilter.mjs" };
  metadata.engines = { node: ">=20" };
  metadata.publishConfig = { access: "public" };
  await Deno.writeTextFile(manifest, JSON.stringify(metadata, null, 2) + "\n");
  await Deno.copyFile(
    `${root}/scripts/npm-entry.mjs`,
    `${packageDir}/portafilter.mjs`,
  );
  await Deno.chmod(`${packageDir}/portafilter.mjs`, 0o755);
  const output = await command("npm", [
    "pack",
    packageDir,
    "--pack-destination",
    temp,
    "--cache",
    `${temp}/npm-cache`,
    "--ignore-scripts",
    "--json",
  ], temp);
  const [file] = JSON.parse(output) as { filename: string }[];
  if (!file) throw new Error("npm did not create a package.");
  await npmSmoke(`${temp}/${file.filename}`, true);

  const destination = Deno.args[0];
  if (destination) await Deno.copyFile(`${temp}/${file.filename}`, destination);
  console.log("npm tarball and installed entry point passed.");
}

async function npmSmoke(packageName: string, offline: boolean): Promise<void> {
  const install = `${temp}/npm-consumer`;
  await Deno.mkdir(install);
  await command("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--cache",
    `${temp}/npm-cache`,
    "--prefix",
    install,
    ...(offline ? ["--offline"] : []),
    packageName,
  ], temp);
  verified(
    await command(`${install}/node_modules/.bin/portafilter`, [
      "verify",
      ...fixtures,
      "--json",
    ], temp),
  );
}

async function registries(version: string): Promise<void> {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
    throw new Error("Expected an exact package version.");
  }
  await command("deno", [
    "install",
    "--global",
    "--no-config",
    "--root",
    `${temp}/jsr`,
    "--name",
    "portafilter",
    "--allow-read",
    "--allow-write",
    "--allow-run=deno,z3",
    `jsr:@bradwestness/portafilter@${version}/cli`,
  ], temp);
  verified(
    await command(
      `${temp}/jsr/bin/portafilter`,
      ["verify", ...fixtures, "--json"],
      temp,
    ),
  );
  await npmSmoke(`@bradwestness/portafilter@${version}`, false);
  console.log(`Both public registries passed for ${version}.`);
}

try {
  if (Deno.args[0] === "--registries") await registries(Deno.args[1] ?? "");
  else await local();
} finally {
  await Deno.remove(temp, { recursive: true });
}
