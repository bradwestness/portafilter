export type ItemResponse = "decode" | "missing" | "unavailable";

export function itemResponse(status: number): ItemResponse {
  if (status === 200) return "decode";
  if (status === 404) return "missing";
  return "unavailable";
}
