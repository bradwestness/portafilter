import { fetchWithRetry } from "../retry/request.ts";
import { itemResponse } from "./item-response.ts";
import { type Clock, type Observation, readResponse } from "./read-response.ts";
import {
  type Comment,
  itemIds,
  readComment,
  readStory,
  type Story,
  type StoryDetail,
} from "./model.ts";

const api = new URL("https://hacker-news.firebaseio.com/v0/");
const limit = 12;

type ItemReader<T> = (input: unknown) => T | undefined;

export class UpstreamError extends Error {}

function readJson(response: Observation): unknown {
  try {
    return JSON.parse(response.body) as unknown;
  } catch (error) {
    throw new UpstreamError("Hacker News returned invalid JSON.", {
      cause: error,
    });
  }
}

export function createHackerNews(
  request: typeof fetch = fetch,
  now: Clock = Date.now,
) {
  async function get(path: string): Promise<Observation> {
    try {
      return await readResponse(
        new URL(path, api).href,
        (url) =>
          fetchWithRetry(new URL(url), {
            fetch: (target) =>
              request(target, { signal: AbortSignal.timeout(5000) }),
          }),
        now,
      );
    } catch (error) {
      throw new UpstreamError("Hacker News could not be reached.", {
        cause: error,
      });
    }
  }

  async function item(id: number): Promise<unknown> {
    const response = await get(`item/${id}.json`);
    const action = itemResponse(response.status);
    if (action === "decode") {
      const value = readJson(response);
      return typeof value === "object" && value !== null && "id" in value &&
          value.id === id
        ? value
        : null;
    }
    if (action === "missing") return null;
    throw new UpstreamError("Hacker News did not return the item.");
  }

  async function items<T>(ids: number[], read: ItemReader<T>): Promise<T[]> {
    const settled = await Promise.allSettled(
      ids.slice(0, limit).map(async (id) => read(await item(id))),
    );
    const readable = settled.flatMap((entry) =>
      entry.status === "fulfilled" && entry.value !== undefined
        ? [entry.value]
        : []
    );
    const failure = settled.find((entry) => entry.status === "rejected");
    if (readable.length === 0 && failure) throw failure.reason;
    return readable;
  }

  return {
    async topStories(): Promise<{ stories: Story[]; fetchedAt: number }> {
      const response = await get("topstories.json");
      if (response.status !== 200) {
        throw new UpstreamError("Hacker News did not return the feed.");
      }
      const payload = readJson(response);
      if (!Array.isArray(payload)) {
        throw new UpstreamError("Hacker News returned an invalid feed.");
      }
      return {
        stories: await items(
          itemIds(payload),
          (input) => readStory(input)?.story,
        ),
        fetchedAt: response.readAt,
      };
    },

    async story(id: number): Promise<StoryDetail | undefined> {
      const result = readStory(await item(id));
      if (!result) return;
      const comments: Comment[] = await items(result.children, readComment);
      return { story: result.story, text: result.text, comments };
    },
  };
}

export type HackerNews = ReturnType<typeof createHackerNews>;
