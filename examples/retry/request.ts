import { retryDecision } from "./retry.ts";

/** Fetch a URL with at most one retry for a retryable HTTP response. */
export async function fetchWithRetry(
  url: URL,
  { fetch: request = globalThis.fetch }: { fetch?: typeof fetch } = {},
): Promise<Response> {
  const response = await request(url);
  if (retryDecision(response.status).kind === "stop") return response;
  await response.body?.cancel();
  return await request(url);
}
