import { type Capability, VerificationError } from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";

import { capabilities } from "./core/syntax.ts";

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
    const permissions = capabilities(raw, line);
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
