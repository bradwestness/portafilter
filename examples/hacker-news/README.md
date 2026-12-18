# Hacker News reader

A Deno and vanilla TypeScript example modeled on the [HNPWA readers](https://hnpwa.com/).
The feed shows the first 12 entries from the [official Hacker News API](https://github.com/HackerNews/API).
Story pages show the article link, any story text, and up to 12 top-level comments.

## Run it

From the Portafilter repository root:

```sh
deno task hn
```

Open [localhost:8000](http://127.0.0.1:8000/). The default uses local sample data. Its first
feed request gets a 503 from the fixture, then succeeds on retry. Run `deno task hn:live`
to request the live Hacker News feed. Both commands build the browser module with Deno.

## Follow a refresh

1. The browser keeps the current stories visible while a refresh is in progress.
   The [phase diagram](feed-phase.ts.v.md) checks all state and event pairs. The
   [request coordinator](state.ts) associates each completion with its request.
   A [verified decision](feed-request.ts.v.md) checks the structured event facts
   that keep a slower refresh from overwriting newer state.
2. The server requests story IDs and their items from Hacker News. It uses the shared
   [retry contract](../retry/retry.ts.v.md) for a single retry and the
   [item response contract](item-response.ts.v.md) to distinguish a JSON response, a
   missing item, and an upstream error. The
   [HTTP adapter scenario](read-response.ts.v.md) reads two queued responses and
   advances an injected clock between them. It passes a standard `URL` to the
   same kind of injected Fetch port the live reader uses.
3. The [JSON boundary](model.ts) reads the response as `unknown`. Missing, dead,
   deleted, or malformed items can be omitted from a feed. Links are limited to HTTP(S),
   and story and comment text are rendered as text.
4. The [reader tests](reader.test.ts) exercise the retry, out-of-order refreshes, and
   malformed responses without network access. Portafilter proves the pure
   decisions, checks the closed phase diagram, and executes the declared scenario.

```sh
deno task verify examples/retry examples/hacker-news
deno task hn:build
deno test --allow-read examples/hacker-news/reader.test.ts
```

The UI uses [Lucide icons](https://lucide.dev/license).
