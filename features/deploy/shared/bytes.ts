// How DAR bytes travel in the JSON control API: standard base64, padded. Written here rather than
// with btoa or Buffer so the browser and the tests use the same code.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  // Chunks of a multiple of 3 bytes, so padding appears only at the very end.
  const chunk = 3 * 4096;
  for (let start = 0; start < bytes.length; start += chunk) {
    const end = Math.min(start + chunk, bytes.length);
    let text = "";
    for (let i = start; i < end; i += 3) {
      const a = bytes[i] ?? 0;
      const b = bytes[i + 1] ?? 0;
      const c = bytes[i + 2] ?? 0;
      const remaining = end - i;
      text += ALPHABET[a >> 2];
      text += ALPHABET[((a & 3) << 4) | (b >> 4)];
      text += remaining > 1 ? ALPHABET[((b & 15) << 2) | (c >> 6)] : "=";
      text += remaining > 2 ? ALPHABET[c & 63] : "=";
    }
    parts.push(text);
  }
  return parts.join("");
}

// Why a string is not padded standard base64, or null when it is.
export function base64Problem(text: string): string | null {
  if (text.length % 4 !== 0) return "the content is not base64: its length is not a multiple of 4";
  if (!BASE64.test(text)) return "the content is not base64: it has characters outside the base64 alphabet";
  return null;
}

// The number of bytes a padded base64 string decodes to.
export function decodedSize(text: string): number {
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
