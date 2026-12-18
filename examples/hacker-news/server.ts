import { loadReaderAssets } from "./assets.ts";
import { fixtureFetch } from "./fixtures/sample.ts";
import { type Feed, itemId } from "./model.ts";
import {
  createHackerNews,
  type HackerNews,
  UpstreamError,
} from "./upstream.ts";

export interface ReaderOptions {
  upstream: HackerNews;
  mode: Feed["mode"];
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function numericPath(path: string, prefix: string): number | undefined {
  if (!path.startsWith(prefix)) return;
  const part = path.slice(prefix.length);
  if (!/^\d+$/.test(part)) return;
  const id = Number(part);
  return itemId(id) ? id : undefined;
}

async function apiResponse(
  path: string,
  { upstream, mode }: ReaderOptions,
): Promise<Response> {
  if (path === "/api/stories") {
    return json({ mode, ...await upstream.topStories() } satisfies Feed);
  }
  const id = numericPath(path, "/api/stories/");
  if (id === undefined) return json({ error: "Route not found." }, 404);
  const result = await upstream.story(id);
  return result
    ? json({ ...result, mode })
    : json({ error: "Story not found." }, 404);
}

export function createReader(
  options: ReaderOptions,
): (request: Request) => Promise<Response> {
  let site: ReturnType<typeof loadReaderAssets> | undefined;
  return async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    }
    try {
      if (path.startsWith("/api/")) return await apiResponse(path, options);
      if (path === "/" || numericPath(path, "/stories/") !== undefined) {
        site ??= loadReaderAssets();
        return (await site).page();
      }
      if (path.startsWith("/assets/")) {
        site ??= loadReaderAssets();
        const asset = (await site).asset(path);
        if (asset) return asset;
      }
      return new Response("Page not found.", { status: 404 });
    } catch (error) {
      if (error instanceof UpstreamError) {
        return json({ error: error.message }, 502);
      }
      console.error(error);
      return json({ error: "The reader could not load this resource." }, 500);
    }
  };
}

if (import.meta.main) {
  const live = Deno.args.includes("--live");
  const upstream = live ? createHackerNews() : createHackerNews(
    fixtureFetch(),
    () => Date.parse("2026-12-16T12:00:00Z"),
  );
  Deno.serve(
    { hostname: "127.0.0.1", port: 8000 },
    createReader({ upstream, mode: live ? "live" : "sample" }),
  );
}
