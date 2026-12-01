// Server-Sent Events, both ways: the fixture daemon writes messages, and the control client reads
// them from a streaming fetch. The parser follows the event stream rules of the HTML standard for
// the fields the control API uses: event, data, id, retry, and comments.

export interface SseMessage {
  // The `event` field, "message" when absent.
  event: string;
  data: string;
  // The last id seen on the stream so far, "" if none.
  id: string;
}

export function formatSse(message: { event?: string; data: string; id?: string | number; retry?: number }): string {
  let text = "";
  if (message.retry !== undefined) text += `retry: ${message.retry}\n`;
  if (message.id !== undefined) text += `id: ${message.id}\n`;
  if (message.event !== undefined) text += `event: ${message.event}\n`;
  for (const line of message.data.split(/\r\n|\r|\n/)) text += `data: ${line}\n`;
  return `${text}\n`;
}

export class SseParser {
  #buffer = "";
  #data: string[] = [];
  #event = "";
  #id = "";
  #retry: number | null = null;

  get retry(): number | null {
    return this.#retry;
  }

  // Parses a chunk of any size and returns the messages it completed.
  push(chunk: string): SseMessage[] {
    this.#buffer += chunk;
    const messages: SseMessage[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.#buffer);
      // A trailing CR may be the first half of CRLF: wait for the next chunk.
      if (!match || (match[0] === "\r" && match.index === this.#buffer.length - 1)) break;
      const line = this.#buffer.slice(0, match.index);
      this.#buffer = this.#buffer.slice(match.index + match[0].length);
      const message = this.#line(line);
      if (message) messages.push(message);
    }
    return messages;
  }

  #line(line: string): SseMessage | null {
    if (line === "") {
      if (this.#data.length === 0) {
        this.#event = "";
        return null;
      }
      const message = { event: this.#event || "message", data: this.#data.join("\n"), id: this.#id };
      this.#data = [];
      this.#event = "";
      return message;
    }
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.#data.push(value);
    else if (field === "event") this.#event = value;
    else if (field === "id" && !value.includes("\u0000")) this.#id = value;
    else if (field === "retry" && /^\d+$/.test(value)) this.#retry = Number(value);
    return null;
  }
}
