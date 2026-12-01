// What a code block shows above its text, and what its copy button copies. Pure.

const LANGUAGES: Readonly<Record<string, string>> = {
  sh: "Shell",
  shell: "Shell",
  bash: "Shell",
  zsh: "Shell",
  json: "JSON",
  ts: "TypeScript",
  typescript: "TypeScript",
  js: "JavaScript",
  text: "Text",
  http: "HTTP",
};

/** The name of a fence's language, such as "Shell" for `sh`. Unknown languages show as written. */
export function languageLabel(lang: string): string {
  return LANGUAGES[lang.toLowerCase()] ?? lang;
}

/**
 * The text the copy button copies. For a shell example: the commands without comments, whole-line or
 * trailing, and without a leading `$ `, so the copy runs in any shell. zsh reads a `#` typed at its
 * prompt as a word, not as a comment.
 */
export function copyText(lang: string, value: string): string {
  if (languageLabel(lang) !== "Shell") return value;
  return value
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#\s.*$/, "").replace(/^\$ /, ""))
    .join("\n")
    .trim();
}
