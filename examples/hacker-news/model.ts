export interface Story {
  id: number;
  title: string;
  author: string;
  score: number;
  time: number;
  comments: number;
  url?: string;
}

export interface Comment {
  id: number;
  author: string;
  text: string;
  time: number;
}

export interface StoryDetail {
  story: Story;
  text?: string;
  comments: Comment[];
}

export interface Feed {
  stories: Story[];
  fetchedAt: number;
  mode: "sample" | "live";
}

export function itemId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

function timestamp(value: unknown): number {
  const seconds = count(value);
  return seconds <= 8_640_000_000_000 ? seconds : 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function itemIds(input: unknown): number[] {
  return Array.isArray(input) ? [...new Set(input.filter(itemId))] : [];
}

function webUrl(input: unknown): string | undefined {
  if (typeof input !== "string") return;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
}

function author(input: unknown): string {
  return typeof input === "string" && input.length > 0 ? input : "unknown";
}

function visibleItem(
  input: unknown,
): input is Record<string, unknown> & { id: number } {
  return record(input) && itemId(input.id) && input.deleted !== true &&
    input.dead !== true;
}

export function readStory(
  input: unknown,
): { story: Story; text?: string; children: number[] } | undefined {
  if (
    !visibleItem(input) || (input.type !== "story" && input.type !== "job") ||
    typeof input.title !== "string" || input.title.trim() === ""
  ) return;
  return {
    story: {
      id: input.id,
      title: input.title.trim(),
      author: author(input.by),
      time: timestamp(input.time),
      score: count(input.score),
      comments: count(input.descendants),
      url: webUrl(input.url),
    },
    text: typeof input.text === "string" ? plainText(input.text) : undefined,
    children: itemIds(input.kids),
  };
}

export function readComment(input: unknown): Comment | undefined {
  if (
    !visibleItem(input) || input.type !== "comment" ||
    typeof input.text !== "string"
  ) return;
  const text = plainText(input.text);
  if (!text) return;
  return {
    id: input.id,
    author: author(input.by),
    text,
    time: timestamp(input.time),
  };
}

const entities: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function decodeEntity(match: string, value: string): string {
  if (!value.startsWith("#")) {
    return Object.hasOwn(entities, value) ? entities[value] ?? match : match;
  }
  const hex = value.startsWith("#x");
  const codePoint = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
  return codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
    ? String.fromCodePoint(codePoint)
    : match;
}

function plainText(html: string): string {
  return html.replace(/<\/?(?:p|pre|blockquote)\b[^>]*>|<br\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
