// In-process events for the daemon's Server-Sent Events stream. Core topics are "network" and "plan"
// (model api.ts CORE_TOPICS). A feature publishes under "<feature>/<name>" through a scoped
// publisher, so it cannot publish on another feature's topics or the core's.

import type { EventPublisher } from "@sandtable/model";

export type EventListener = (topic: string, data: unknown) => void;

export class EventBus implements EventPublisher {
  readonly #listeners = new Set<EventListener>();

  publish(topic: string, data: unknown): void {
    for (const listener of this.#listeners) {
      try {
        listener(topic, data);
      } catch {
        // One broken subscriber, such as a closed connection, does not stop the others.
      }
    }
  }

  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get subscribers(): number {
    return this.#listeners.size;
  }

  // A publisher for one feature: topics must be "<feature>/<name>".
  scoped(feature: string): EventPublisher {
    return {
      publish: (topic, data) => {
        if (!topic.startsWith(`${feature}/`) || topic.length === feature.length + 1) {
          throw new Error(`feature ${feature} may publish only on topics "${feature}/<name>", not "${topic}"`);
        }
        this.publish(topic, data);
      },
    };
  }
}
