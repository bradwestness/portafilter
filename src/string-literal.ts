const escapes = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["0", "\0"],
  ['"', '"'],
  ["'", "'"],
  ["\\", "\\"],
  ["|", "|"],
]);
const jsEscapes = new Map([["b", "\b"], ["f", "\f"], ["v", "\v"]]);

function hex(value: string, width: number): number {
  if (value.length !== width || !/^[0-9a-f]+$/i.test(value)) {
    throw new Error("Malformed hexadecimal escape.");
  }
  return Number.parseInt(value, 16);
}

function codePointEscape(
  body: string,
  index: number,
): { text: string; end: number } {
  const end = body.indexOf("}", index + 2);
  if (end < 0) throw new Error("Malformed Unicode code point escape.");
  const digits = body.slice(index + 2, end);
  return { text: String.fromCodePoint(hex(digits, digits.length)), end };
}

/** Decode from source so the linter's Rust string representation cannot replace surrogates. */
export function decodeLiteral(source: string, javascript = false): string {
  const quote = source.charAt(0);
  if (!['"', "'"].includes(quote) || source.at(-1) !== quote) {
    throw new Error("Expected a quoted string.");
  }
  const body = source.slice(1, -1);
  let decoded = "";
  for (let index = 0; index < body.length; index++) {
    const char = body.charAt(index);
    if (char !== "\\") {
      decoded += char;
      continue;
    }
    const marker = body.charAt(++index);
    const common = escapes.get(marker);
    if (common !== undefined) {
      decoded += common;
    } else if (marker === "u" && javascript && body.charAt(index + 1) === "{") {
      const point = codePointEscape(body, index);
      decoded += point.text;
      index = point.end;
    } else if (marker === "u" || marker === "x") {
      const width = marker === "u" ? 4 : 2;
      decoded += String.fromCharCode(
        hex(body.slice(index + 1, index + 1 + width), width),
      );
      index += width;
    } else if (javascript && /[\r\n\u2028\u2029]/.test(marker)) {
      if (marker === "\r" && body.charAt(index + 1) === "\n") index++;
    } else if (javascript && marker && !/\d/.test(marker)) {
      decoded += jsEscapes.get(marker) ?? marker;
    } else {
      throw new Error("Unsupported string escape.");
    }
  }
  return decoded;
}
