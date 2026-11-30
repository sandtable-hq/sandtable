// Everything the shell creates once and hands to screens.

import { createQueryCache } from "../data/cache.ts";
import { createEventHub, type EventHubControl } from "../data/events.ts";
import { createApiClient, type FetchLike } from "../data/http.ts";
import { connectEventStream } from "../data/sse.ts";
import type { TokenStore } from "../data/token.ts";
import type { HistoryRouter } from "../router/history.ts";
import { EVENTS_PATH, TOKEN_HEADER, tokenHeaderValue, type ApiClient, type QueryCache } from "../provisional-contracts.ts";
import { syncCoreResources } from "./core-sync.ts";

export interface Services {
  api: ApiClient;
  cache: QueryCache;
  events: EventHubControl;
  router: HistoryRouter;
  token: TokenStore;
  /** Opens the event stream and keeps it open until the returned function is called. */
  startEvents(): () => void;
}

export interface ServicesOptions {
  baseUrl: string;
  fetch: FetchLike;
  token: TokenStore;
  router: HistoryRouter;
}

export function createServices(options: ServicesOptions): Services {
  const cache = createQueryCache();
  const events = createEventHub((message, error) => {
    console.warn(`Dropped an event on "${message.event}": its data is not JSON.`, error);
  });
  const api = createApiClient({ baseUrl: options.baseUrl, getToken: options.token.get, fetch: options.fetch });

  return {
    api,
    cache,
    events,
    router: options.router,
    token: options.token,
    startEvents() {
      const controller = new AbortController();
      const stopSync = syncCoreResources(events.hub, cache, (topic) => {
        console.warn(`Dropped a "${topic}" event that does not have the expected shape.`);
      });
      let wasOpen = false;
      void connectEventStream({
        url: `${options.baseUrl}${EVENTS_PATH}`,
        fetch: options.fetch,
        headers: () => {
          const token = options.token.get();
          return token === null ? {} : { [TOKEN_HEADER]: tokenHeaderValue(token) };
        },
        // A stream that was stopped must not report into the hub of the one that replaced it.
        onMessage: (message) => {
          if (!controller.signal.aborted) events.dispatch(message);
        },
        onState: (state) => {
          if (controller.signal.aborted) return;
          // After a gap, reload the core resources: events may have been missed.
          if (state === "open" && wasOpen) cache.invalidate("core/");
          if (state === "open") wasOpen = true;
          events.setState(state);
        },
        signal: controller.signal,
      });
      return () => {
        controller.abort();
        stopSync();
        events.setState("closed");
      };
    },
  };
}
