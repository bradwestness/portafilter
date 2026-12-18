export type Fetch = (url: string) => Promise<Response>;
export type Clock = () => number;
export type Observation = { status: number; body: string; readAt: number };

export async function readResponse(
  url: string,
  request: Fetch,
  now: Clock,
): Promise<Observation> {
  const response = await request(url);
  const body = await response.text();
  return { status: response.status, body, readAt: now() };
}
