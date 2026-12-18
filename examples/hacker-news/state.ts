import type { Story } from "./model.ts";

export interface FeedState {
  stories: Story[];
  request: number;
  phase: "idle" | "loading" | "ready" | "error";
}

export type FeedEvent =
  | { type: "refresh"; request: number }
  | { type: "loaded"; request: number; stories: Story[] }
  | { type: "failed"; request: number };

export const initialFeed: FeedState = {
  stories: [],
  request: 0,
  phase: "idle",
};

export function reduceFeed(state: FeedState, event: FeedEvent): FeedState {
  if (event.type === "refresh") {
    return event.request > state.request
      ? { ...state, request: event.request, phase: "loading" }
      : state;
  }
  if (event.request !== state.request || state.phase !== "loading") {
    return state;
  }
  if (event.type === "loaded") {
    return { ...state, stories: event.stories, phase: "ready" };
  }
  return { ...state, phase: "error" };
}
