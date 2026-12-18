const time = 1_797_417_600;

const titles: [string, string | null, string, number, number][] = [
  [
    "What happens when a URL is too long?",
    "https://example.com/url-length",
    "packetgarden",
    386,
    74,
  ],
  [
    "A field guide to debugging intermittent failures",
    "https://example.org/debugging",
    "bitfarmer",
    291,
    42,
  ],
  ["Show HN: A tiny feed reader that works offline", null, "margins", 245, 63],
  [
    "The surprisingly long history of the progress bar",
    "https://example.net/progress",
    "archivist",
    207,
    39,
  ],
  [
    "SQLite on a rainy afternoon",
    "https://example.com/sqlite",
    "slowqueries",
    196,
    21,
  ],
  [
    "Ask HN: How do you document decisions in a small codebase?",
    null,
    "ghostline",
    151,
    58,
  ],
  [
    "Building a quiet mechanical keyboard from scratch",
    "https://example.org/keyboard",
    "keyframe",
    134,
    28,
  ],
  [
    "What I learned writing an HTTP server by hand",
    "https://example.net/http",
    "tcpfin",
    112,
    15,
  ],
  [
    "The case for boring cache keys",
    "https://example.com/cache-keys",
    "cachemiss",
    98,
    12,
  ],
  [
    "Making a personal archive searchable",
    "https://example.org/archive",
    "filetree",
    86,
    19,
  ],
  [
    "A small experiment in local-first maps",
    "https://example.net/maps",
    "contourline",
    73,
    9,
  ],
  ["Ask HN: What are you reading this week?", null, "papertrail", 65, 24],
];

const stories = titles.map(([title, url, by, score, descendants], index) => ({
  type: "story",
  id: 101 + index,
  title,
  url,
  by,
  score,
  descendants,
  time: time - index * 870,
  text: index === 2
    ? "I built a reader for a spotty train connection. It keeps the most recent page around when the network drops."
    : null,
  kids: index === 0 ? [201, 202, 203] : [],
}));

const comments = [
  {
    id: 201,
    type: "comment",
    by: "netreader",
    time: time + 1400,
    text:
      "The interesting limit is usually the lowest one on the path. A proxy and an application server can apply very different limits.<p>That makes a good case for testing through the deployed route.",
  },
  {
    id: 202,
    type: "comment",
    by: "literalist",
    time: time + 2100,
    text:
      "Worth keeping two test cases here: raw path length &amp; the encoded form. They can differ by a lot.",
  },
  {
    id: 203,
    type: "comment",
    deleted: true,
  },
];

export function fixtureFetch(onRequest?: (path: string) => void): typeof fetch {
  let firstFeed = true;
  const byId = new Map(
    [...stories, ...comments].map((item) => [item.id, item]),
  );
  return (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    onRequest?.(url.pathname);
    if (url.pathname === "/v0/topstories.json") {
      if (firstFeed) {
        firstFeed = false;
        return Promise.resolve(new Response("try again", { status: 503 }));
      }
      return Promise.resolve(Response.json(stories.map(({ id }) => id)));
    }
    const id = /^\/v0\/item\/(\d+)\.json$/.exec(url.pathname)?.[1];
    return Promise.resolve(Response.json(byId.get(Number(id)) ?? null));
  };
}
