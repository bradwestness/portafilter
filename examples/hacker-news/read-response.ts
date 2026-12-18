export type Fetch = (url: URL) => Promise<Response>;
export type Clock = () => number;
export type Observation = { status: number; body: string; readAt: number };

export const readResponse = async (
  url: string,
  request: Fetch,
  now: Clock,
): Promise<Observation> => {
  const response = await request(new URL(url));
  const body = await response.text();
  return { status: response.status, body, readAt: now() };
};
