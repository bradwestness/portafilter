type RequestFacts = {
  readonly refresh: boolean;
  readonly mayRefresh: boolean;
  readonly matchesActive: boolean;
};

const acceptFeedEvent = (event: RequestFacts): boolean =>
  event.refresh ? event.mayRefresh : event.matchesActive;

export { acceptFeedEvent };
