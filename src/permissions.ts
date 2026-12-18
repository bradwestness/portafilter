import { type Capability, VerificationError } from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";

const supported = new Set<string>(["alloc", "async", "http", "clock"]);
const tick = String.fromCharCode(96);

export function effectivePermissions(
  directives: SourceLine[],
  ceiling?: readonly Capability[],
): Capability[] {
  let allowed = new Set<Capability>(ceiling);
  const denied = new Set<Capability>();
  for (const line of directives) {
    const [, directive, raw] =
      /^- (Only|Allow|Deny):\s*(.+)$/.exec(line.text) ?? [];
    if (!raw) {
      throw new VerificationError(
        "parse",
        "Expected an Only, Allow, or Deny permission directive.",
        line.line,
      );
    }
    const tokens = raw.replaceAll(tick, "").split(",").map((name) =>
      name.trim()
    );
    const permissions = tokens.length === 1 && tokens[0] === "pure"
      ? []
      : tokens.map((name) => {
        if (!supported.has(name)) {
          throw new VerificationError(
            "parse",
            `Unsupported profile capability ${name}.`,
            line.line,
          );
        }
        return name as Capability;
      });
    if (directive === "Only") allowed = new Set(permissions);
    else if (directive === "Allow") {
      for (const permission of permissions) allowed.add(permission);
    } else for (const permission of permissions) denied.add(permission);
  }
  const effective = [...allowed].filter((capability) =>
    !denied.has(capability)
  );
  if (
    ceiling && effective.some((capability) => !ceiling.includes(capability))
  ) {
    throw new VerificationError(
      "parse",
      "Permissions exceed the inherited directory ceiling.",
    );
  }
  return effective.sort();
}
