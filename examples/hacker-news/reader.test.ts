import { fixtureFetch } from "./fixtures/sample.ts";
import { type Feed, readStory, type Story, type StoryDetail } from "./model.ts";
import { createReader } from "./server.ts";
import { initialFeed, reduceFeed } from "./state.ts";
import { createHackerNews } from "./upstream.ts";

function equal(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function story(id: number): Story {
  return {
    id,
    title: `Story ${id}`,
    author: "reader",
    score: 2,
    time: 0,
    comments: 0,
  };
}

function request(path: string): Request {
  return new Request(`http://reader.test${path}`);
}

Deno.test("the reader retries a 503 once and returns the ranked fixture feed", async () => {
  const paths: string[] = [];
  const upstream = createHackerNews(fixtureFetch((path) => paths.push(path)));
  const handle = createReader({ upstream, mode: "sample" });

  const response = await handle(request("/api/stories"));
  equal(response.status, 200);
  const data = await response.json() as Feed;
  equal(paths.slice(0, 2), ["/v0/topstories.json", "/v0/topstories.json"]);
  equal(paths.length, 14);
  equal(data.mode, "sample");
  equal(
    data.stories.map(({ id }) => id),
    Array.from({ length: 12 }, (_, index) => index + 101),
  );
});

Deno.test("the story route returns readable comments and omits deleted comments", async () => {
  const handle = createReader({
    upstream: createHackerNews(fixtureFetch()),
    mode: "sample",
  });
  const response = await handle(request("/api/stories/101"));
  equal(response.status, 200);
  const detail = await response.json() as StoryDetail;
  equal(detail.story.id, 101);
  equal(detail.comments.map(({ id }) => id), [201, 202]);
  equal(
    detail.comments.at(1)?.text,
    "Worth keeping two test cases here: raw path length & the encoded form. They can differ by a lot.",
  );
  equal((await handle(request("/api/stories/999"))).status, 404);
  equal((await handle(request("/api/stories/x"))).status, 404);
});

Deno.test("feed responses keep valid stories when some upstream items are missing or malformed", async () => {
  const upstream = createHackerNews((input) => {
    const path = new URL(String(input)).pathname;
    const response = new Map([
      ["/v0/topstories.json", Response.json([10, 11, 12, 13, 10, "bad"])],
      [
        "/v0/item/10.json",
        Response.json({ type: "story", id: 10, title: "Ten", by: "reader" }),
      ],
      ["/v0/item/11.json", new Response("missing", { status: 404 })],
      ["/v0/item/12.json", Response.json({ type: "story", id: 12, title: 4 })],
      [
        "/v0/item/13.json",
        Response.json({ type: "story", id: 13, title: "Banned", dead: true }),
      ],
    ]).get(path);
    if (!response) throw new Error(`Unexpected fixture request: ${path}`);
    return Promise.resolve(response);
  });
  equal((await upstream.topStories()).stories.map(({ id }) => id), [10]);
});

Deno.test("a persistent upstream 503 produces a gateway error after a single retry", async () => {
  let calls = 0;
  const upstream = createHackerNews(() => {
    calls++;
    return Promise.resolve(new Response("unavailable", { status: 503 }));
  });
  const response = await createReader({ upstream, mode: "sample" })(
    request("/api/stories"),
  );
  equal(response.status, 502);
  equal(calls, 2);
});

Deno.test("the feed retains stories on refresh and ignores responses from older requests", () => {
  const loading = reduceFeed(initialFeed, { type: "refresh", request: 1 });
  const first = reduceFeed(loading, {
    type: "loaded",
    request: 1,
    stories: [story(1)],
  });
  const slow = reduceFeed(first, { type: "refresh", request: 2 });
  equal(slow.stories, [story(1)]);
  const latest = reduceFeed(slow, { type: "refresh", request: 3 });
  equal(
    reduceFeed(latest, { type: "loaded", request: 2, stories: [story(2)] }),
    latest,
  );
  equal(reduceFeed(latest, { type: "failed", request: 2 }), latest);
  const failed = reduceFeed(latest, { type: "failed", request: 3 });
  equal(failed.stories, [story(1)]);
  equal(failed.phase, "error");
});

Deno.test("the JSON boundary admits web links and returns sanitized plain text", () => {
  const raw = {
    id: 5,
    title: "Test",
    type: "story",
    text:
      "<p>One &amp; two</p><a href='javascript:alert(1)'>Three</a><p>&lt;four&gt;</p>",
  };
  const rejected = readStory({ ...raw, url: "javascript:alert(1)" });
  equal(rejected?.story.url, undefined);
  equal(rejected?.text, "One & two\nThree\n<four>");
  equal(
    readStory({ ...raw, url: "https://example.org/" })?.story.url,
    "https://example.org/",
  );
});

Deno.test("the feed and direct story pages use the same reader shell", async () => {
  const handle = createReader({
    upstream: createHackerNews(fixtureFetch()),
    mode: "sample",
  });
  for (const path of ["/", "/stories/101"]) {
    const response = await handle(request(path));
    equal(response.status, 200);
    equal(
      /\/assets\/[0-9a-f]{64}\/reader\.js/.test(await response.text()),
      true,
    );
  }
  equal((await handle(request("/private"))).status, 404);
  equal(
    (await handle(new Request("http://reader.test/", { method: "POST" })))
      .status,
    405,
  );
});

Deno.test("the browser entry and its relative module are served as immutable JavaScript", async () => {
  const handle = createReader({
    upstream: createHackerNews(fixtureFetch()),
    mode: "sample",
  });
  const page = await handle(request("/"));
  const html = await page.text();
  const entryPath = /src="(\/assets\/[0-9a-f]{64}\/reader\.js)"/.exec(html)
    ?.[1];
  if (!entryPath) throw new Error("Expected a fingerprinted browser module.");
  const script = await handle(request(entryPath));
  equal(script.status, 200);
  equal(
    script.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
  equal((await script.text()).includes('from "./state.ts"'), true);

  const state = await handle(
    new Request(new URL("./state.ts", request(entryPath).url)),
  );
  equal(state.status, 200);
  equal(state.headers.get("content-type"), "text/javascript; charset=utf-8");
  equal((await state.text()).includes("function reduceFeed"), true);
});
