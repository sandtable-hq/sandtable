// Fans messages from the one event stream out to topic subscribers, and keeps
// the stream state for the header and for screens.

import type { EventHub, StreamState } from "../provisional-contracts.ts";
import type { SseMessage } from "./sse.ts";

export interface EventHubControl {
  hub: EventHub;
  /** Hands a message to the subscribers of its topic. Data that is not JSON is reported and dropped. */
  dispatch(message: SseMessage): void;
  setState(state: StreamState): void;
}

export function createEventHub(onBadMessage: (message: SseMessage, error: unknown) => void = () => {}): EventHubControl {
  const topics = new Map<string, Set<(data: unknown) => void>>();
  const stateListeners = new Set<() => void>();
  let state: StreamState = "closed";

  const hub: EventHub = {
    subscribe(topic, handler) {
      let handlers = topics.get(topic);
      if (!handlers) {
        handlers = new Set();
        topics.set(topic, handlers);
      }
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    getState: () => state,
    subscribeState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };

  return {
    hub,
    dispatch(message) {
      const handlers = topics.get(message.event);
      if (!handlers || handlers.size === 0) return;
      let data: unknown;
      try {
        data = JSON.parse(message.data);
      } catch (error) {
        onBadMessage(message, error);
        return;
      }
      for (const handler of [...handlers]) handler(data);
    },
    setState(next) {
      if (next === state) return;
      state = next;
      for (const listener of [...stateListeners]) listener();
    },
  };
}
