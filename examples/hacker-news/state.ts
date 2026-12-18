import { acceptFeedEvent } from "./feed-request.ts";
import { feedPhase, type Phase } from "./feed-phase.ts";
import type { Story } from "./model.ts";

export interface FeedState {
  stories: Story[];
  request: number;
  phase: Phase;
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
  if (
    !acceptFeedEvent({
      refresh: event.type === "refresh",
      mayRefresh: !(event.request <= state.request),
      matchesActive: event.request === state.request,
    })
  ) return state;
  const phase = feedPhase(state.phase, event.type);
  if (phase === "rejected") return state;
  if (event.type === "loaded") {
    return { ...state, stories: event.stories, phase };
  }
  return { ...state, request: event.request, phase };
}
