import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  acquireToken,
  fragmentWithoutToken,
  memoryTokenStore,
  readTokenFromFragment,
  searchWithoutToken,
  sessionTokenStore,
  type StorageLike,
} from "./token.ts";

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

test("the token is read from the fragment only", () => {
  assert.equal(readTokenFromFragment("#token=abc"), "abc");
  assert.equal(readTokenFromFragment("#view=x&token=a%2Bb"), "a+b");
  assert.equal(readTokenFromFragment("#token="), null);
  assert.equal(readTokenFromFragment(""), null);
  assert.equal(readTokenFromFragment("#other=1"), null);
});

test("the fragment keeps everything but the token", () => {
  assert.equal(fragmentWithoutToken("#token=abc"), "");
  assert.equal(fragmentWithoutToken("#view=x&token=abc"), "#view=x");
});

test("acquiring a token stores it and removes it from the address bar", () => {
  const storage = memoryStorage();
  const store = sessionTokenStore(storage);
  const replaced: string[] = [];
  const token = acquireToken({ hash: "#token=s3cret", pathname: "/network", search: "" }, store, (u) => replaced.push(u));
  assert.equal(token, "s3cret");
  assert.deepEqual(replaced, ["/network"]);
  assert.equal(storage.data.get("sandtable.session-token"), "s3cret");

  // After a reload the fragment is gone and the stored token is used.
  const again = acquireToken({ hash: "", pathname: "/network", search: "" }, sessionTokenStore(storage), () => {
    throw new Error("nothing to replace");
  });
  assert.equal(again, "s3cret");
});

test("a token in the query string is never used, and is taken out of the address bar", () => {
  const storage = memoryStorage();
  const replaced: string[] = [];
  const token = acquireToken({ hash: "", pathname: "/", search: "?token=leaked" }, sessionTokenStore(storage), (u) => replaced.push(u));
  assert.equal(token, null);
  assert.deepEqual(replaced, ["/"]);
  assert.equal(storage.data.size, 0);

  // Other query parameters stay, and a fragment token still wins.
  const both: string[] = [];
  const fromFragment = acquireToken({ hash: "#token=good", pathname: "/network", search: "?view=x&token=leaked" }, sessionTokenStore(storage), (u) =>
    both.push(u),
  );
  assert.equal(fromFragment, "good");
  assert.deepEqual(both, ["/network?view=x"]);
  assert.equal(searchWithoutToken("?a=1"), "?a=1");
  assert.equal(searchWithoutToken(""), "");
});

test("the token is kept in session storage, never in local storage", async () => {
  // A guard on the source: the code that handles the token never names local storage, and the
  // entry point hands the store the tab's session storage.
  const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
  const [token, main] = await Promise.all([read("./token.ts"), read("../main.tsx")]);
  assert.doesNotMatch(token, /localStorage/);
  assert.doesNotMatch(main, /localStorage/);
  assert.match(main, /sessionTokenStore\(sessionStorageOrNull\(\)\)/);
  // The mock's own token never reaches the tab's storage.
  assert.match(main, /tokens = memoryTokenStore\(MOCK_TOKEN\)/);
  assert.match(main, /return window\.sessionStorage;/);
});

test("storage that throws does not lose the token for this page", () => {
  const throwing: StorageLike = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
    removeItem() {
      throw new Error("blocked");
    },
  };
  const store = sessionTokenStore(throwing);
  assert.equal(store.get(), null);
  store.set("t");
  assert.equal(store.get(), "t");
  store.clear();
  assert.equal(store.get(), null);
  assert.equal(sessionTokenStore(null).get(), null);
});

test("a token held in memory is not written anywhere", () => {
  const store = memoryTokenStore("mock");
  assert.equal(store.get(), "mock");
  store.clear();
  assert.equal(store.get(), null);
});
