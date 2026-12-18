const maxLines = 500;

async function oversized(path: string): Promise<string[]> {
  const stat = await Deno.lstat(path);
  if (stat.isDirectory) {
    const entries = [];
    for await (const entry of Deno.readDir(path)) {
      entries.push(...await oversized(`${path}/${entry.name}`));
    }
    return entries;
  }
  if (!stat.isFile || !path.endsWith(".ts")) return [];
  const contents = await Deno.readTextFile(path);
  const lines = contents.replace(/\n$/, "").split("\n").length;
  return lines > maxLines
    ? [`${path} has ${lines} lines (limit ${maxLines}).`]
    : [];
}

const paths = ["src", "scripts", "tests", "examples", "cli.ts", "mod.ts"];
const violations = (await Promise.all(paths.map(oversized))).flat().sort();
if (violations.length > 0) {
  console.error(violations.join("\n"));
  Deno.exit(1);
}
