type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Clock = () => number;

export async function submit(
  url: string,
  fetch: Fetch,
  _now: Clock,
): Promise<string> {
  const response = await fetch(url, { method: "POST", body: "order-1" });
  const text = await response.text();
  return text;
}
