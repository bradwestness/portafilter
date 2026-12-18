/// <reference lib="dom" />

import type { Comment, Feed, Story, StoryDetail } from "./model.ts";
import { type FeedState, initialFeed, reduceFeed } from "./state.ts";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function required(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing reader element ${id}`);
  return node;
}

function link(
  href: string,
  label: string,
  className: string,
): HTMLAnchorElement {
  const node = element("a", className, label);
  node.href = href;
  return node;
}

const number = new Intl.NumberFormat("en");
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const plural = new Intl.PluralRules("en");

function quantity(
  value: number,
  word: string,
  pluralWord = `${word}s`,
): string {
  return `${number.format(value)} ${
    plural.select(value) === "one" ? word : pluralWord
  }`;
}

function metadata(story: Story): string {
  const fields = [quantity(story.score, "point"), `by ${story.author}`];
  if (story.time) fields.push(date.format(story.time * 1000));
  if (story.url) fields.push(new URL(story.url).hostname.replace(/^www\./, ""));
  return fields.join(" · ");
}

function row(story: Story): HTMLLIElement {
  const path = `/stories/${story.id}`;
  const item = element("li", "story");
  const summary = element("div");
  summary.append(
    link(path, story.title, "story-title"),
    element("p", "story-meta", metadata(story)),
  );
  const comments = link(
    `${path}#comments`,
    quantity(story.comments, "comment"),
    "story-comments",
  );
  comments.setAttribute(
    "aria-label",
    `${comments.textContent} on ${story.title}`,
  );
  item.append(summary, comments);
  return item;
}

function updateStatus(
  node: HTMLElement,
  message: string,
  state: "ok" | "error" = "ok",
): void {
  node.textContent = message;
  node.toggleAttribute("data-error", state === "error");
}

class ReaderRequestError extends Error {
  constructor(readonly status: number) {
    super("Reader request failed.");
  }
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new ReaderRequestError(response.status);
  return await response.json() as T;
}

function displayStatus(
  node: HTMLElement,
  state: FeedState,
  mode: Feed["mode"],
  fetchedAt: number | undefined,
): void {
  if (state.phase === "loading") {
    updateStatus(
      node,
      state.stories.length ? "Refreshing stories…" : "Loading stories…",
    );
    return;
  }
  if (state.phase === "error") {
    updateStatus(
      node,
      state.stories.length
        ? "Refresh failed. Showing previous stories."
        : "Stories couldn’t load. Try Refresh.",
      "error",
    );
    return;
  }
  const count = state.stories.length
    ? quantity(state.stories.length, "story", "stories")
    : "No stories";
  const updated = fetchedAt === undefined
    ? ""
    : ` · Updated ${
      new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(fetchedAt)
    }`;
  updateStatus(
    node,
    mode === "sample" ? `${count} · Sample data` : count + updated,
  );
}

function showFeed(): void {
  required("feed").hidden = false;
  const status = required("feed-status");
  const list = required("stories");
  let state = initialFeed;
  let sequence = 0;
  let mode: Feed["mode"] = "live";
  let fetchedAt: number | undefined;

  async function refresh(): Promise<void> {
    const request = ++sequence;
    state = reduceFeed(state, { type: "refresh", request });
    displayStatus(status, state, mode, fetchedAt);
    try {
      const result = await get<Feed>("/api/stories");
      const next = reduceFeed(state, {
        type: "loaded",
        request,
        stories: result.stories,
      });
      if (next === state) return;
      mode = result.mode;
      fetchedAt = result.fetchedAt;
      state = next;
      list.replaceChildren(...state.stories.map(row));
    } catch {
      const next = reduceFeed(state, { type: "failed", request });
      if (next === state) return;
      state = next;
    }
    displayStatus(status, state, mode, fetchedAt);
  }

  required("refresh").addEventListener("click", () => void refresh());
  void refresh();
}

function commentView(comment: Comment): HTMLElement {
  const node = element("article", "comment");
  const byline = element("p", "story-meta", comment.author);
  if (comment.time) byline.append(` · ${date.format(comment.time * 1000)}`);
  node.append(byline, element("p", "comment-copy", comment.text));
  return node;
}

function renderDetail({ story, text, comments }: StoryDetail): void {
  const article = element("article", "detail-article");
  article.append(
    element("h1", undefined, story.title),
    element("p", "story-meta", metadata(story)),
  );
  if (text) article.append(element("p", "detail-copy", text));
  if (story.url) {
    article.append(link(story.url, "Read article", "article-link"));
  }

  const discussion = element("section");
  discussion.id = "comments";
  const heading = element("h2", "comments-heading", "Discussion");
  heading.id = "discussion-title";
  discussion.setAttribute("aria-labelledby", heading.id);
  discussion.append(heading);
  if (comments.length) discussion.append(...comments.map(commentView));
  else {discussion.append(
      element("p", "story-meta", "No top-level comments to display."),
    );}
  discussion.append(
    link(
      `https://news.ycombinator.com/item?id=${story.id}`,
      "View discussion on Hacker News",
      "article-link",
    ),
  );
  required("discussion").replaceChildren(article, discussion);
  document.title = `${story.title} · Portafilter`;
  if (location.hash === "#comments") discussion.scrollIntoView();
}

async function showDetail(id: string): Promise<void> {
  required("detail").hidden = false;
  const status = required("detail-status");
  try {
    const result = await get<StoryDetail & { mode: Feed["mode"] }>(
      `/api/stories/${id}`,
    );
    renderDetail(result);
    if (result.mode === "sample") updateStatus(status, "Sample data");
    else status.hidden = true;
  } catch (error) {
    const message = error instanceof ReaderRequestError && error.status === 404
      ? "Story not found."
      : "The story couldn’t load. Try reloading the page.";
    updateStatus(status, message, "error");
  }
}

const id = /^\/stories\/(\d+)$/.exec(location.pathname)?.[1];
if (id) void showDetail(id);
else showFeed();
