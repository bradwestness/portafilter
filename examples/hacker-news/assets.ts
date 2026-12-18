const assets = [
  ["reader.js", "./.build/reader.js", "text/javascript; charset=utf-8"],
  // Deno preserves the TypeScript import specifier. Serve its compiled JS at that URL.
  ["state.ts", "./.build/state.js", "text/javascript; charset=utf-8"],
  ["feed-phase.ts", "./.build/feed-phase.js", "text/javascript; charset=utf-8"],
  [
    "feed-request.ts",
    "./.build/feed-request.js",
    "text/javascript; charset=utf-8",
  ],
  ["reader.css", "./public/reader.css", "text/css; charset=utf-8"],
] as const;

const policy =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

interface ReaderAssets {
  page(): Response;
  asset(path: string): Response | undefined;
}

export async function loadReaderAssets(): Promise<ReaderAssets> {
  const [template, files] = await Promise.all([
    Deno.readTextFile(new URL("./public/index.html", import.meta.url)),
    Promise.all(assets.map(async ([name, source, contentType]) => ({
      name,
      contentType,
      bytes: await Deno.readFile(new URL(source, import.meta.url)),
    }))),
  ]);
  const index = files.map(({ name, bytes }) => [name, bytes.length]);
  const payload = new Blob([
    JSON.stringify(index),
    ...files.map(({ bytes }) => bytes),
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await payload.arrayBuffer(),
  );
  const fingerprint = new Uint8Array(digest).toHex();
  const prefix = `/assets/${fingerprint}/`;
  const html = template.replaceAll('"/assets/', `"${prefix}`);
  const paths = new Map(files.map((file) => [prefix + file.name, file]));

  return {
    page: () =>
      new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": policy,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      }),
    asset(path) {
      const file = paths.get(path);
      if (!file) return;
      return new Response(file.bytes, {
        headers: {
          "Content-Type": file.contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  };
}
