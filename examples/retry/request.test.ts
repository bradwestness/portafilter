import { fetchWithRetry } from "./request.ts";

Deno.test("a 503 response is retried and the successful response is returned", async () => {
  let calls = 0;
  const url = new URL("https://example.test/health");
  const unavailable = new Response("unavailable", { status: 503 });

  const response = await fetchWithRetry(url, {
    fetch: (input) => {
      if (input !== url) throw new Error("Retry changed the URL.");
      calls++;
      return Promise.resolve(calls === 1 ? unavailable : new Response("ready"));
    },
  });
  if (
    calls !== 2 || !unavailable.bodyUsed || response.status !== 200 ||
    await response.text() !== "ready"
  ) {
    throw new Error(
      "Expected the 503 body to be discarded and the retry to succeed.",
    );
  }
});
