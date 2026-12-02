import assert from "node:assert/strict";
import { test } from "node:test";
import { createHistoryRouter, shouldHandleClick, type BrowserLike } from "./history.ts";

function fakeBrowser(start = "/") {
  const entries: string[] = [start];
  let index = 0;
  let popListeners: Array<() => void> = [];
  const location = { pathname: start, search: "", hash: "", origin: "http://127.0.0.1:7000" };
  function setFrom(url: string) {
    const u = new URL(url, location.origin);
    location.pathname = u.pathname;
    location.search = u.search;
    location.hash = u.hash;
  }
  const browser: BrowserLike = {
    location,
    history: {
      pushState(_data, _unused, url) {
        entries.splice(index + 1);
        entries.push(String(url));
        index = entries.length - 1;
        setFrom(String(url));
      },
      replaceState(_data, _unused, url) {
        entries[index] = String(url);
        setFrom(String(url));
      },
    },
    addEventListener(_type, listener) {
      popListeners.push(listener);
    },
    removeEventListener(_type, listener) {
      popListeners = popListeners.filter((l) => l !== listener);
    },
  };
  return {
    browser,
    entries,
    back() {
      index -= 1;
      setFrom(entries[index] ?? "/");
      for (const l of popListeners) l();
    },
    listenerCount: () => popListeners.length,
  };
}

test("navigate pushes, notifies, and keeps the snapshot stable between changes", () => {
  const fake = fakeBrowser("/network");
  const router = createHistoryRouter(fake.browser);
  let calls = 0;
  const unsubscribe = router.subscribe(() => calls++);
  const before = router.getSnapshot();
  assert.equal(router.getSnapshot(), before);

  router.navigate("/ledger?party=alice");
  assert.equal(calls, 1);
  assert.deepEqual(router.getSnapshot(), { pathname: "/ledger", search: "?party=alice" });
  assert.notEqual(router.getSnapshot(), before);
  assert.deepEqual(fake.entries, ["/network", "/ledger?party=alice"]);

  router.navigate("/ledger?party=alice");
  assert.equal(calls, 1, "navigating to the current location does nothing");
  unsubscribe();
});

test("relative paths resolve against the current one, and replace does not add an entry", () => {
  const fake = fakeBrowser("/network/units");
  const router = createHistoryRouter(fake.browser);
  router.navigate("bank-a");
  assert.equal(router.getSnapshot().pathname, "/network/bank-a");
  router.navigate("/kit", { replace: true });
  assert.deepEqual(fake.entries, ["/network/units", "/kit"]);
});

test("back and forward notify through popstate, and the listener goes with the last subscriber", () => {
  const fake = fakeBrowser("/a");
  const router = createHistoryRouter(fake.browser);
  const seen: string[] = [];
  const unsubscribe = router.subscribe(() => seen.push(router.getSnapshot().pathname));
  assert.equal(fake.listenerCount(), 1);
  router.navigate("/b");
  fake.back();
  assert.deepEqual(seen, ["/b", "/a"]);
  unsubscribe();
  assert.equal(fake.listenerCount(), 0);
});

test("other origins are refused", () => {
  const router = createHistoryRouter(fakeBrowser().browser);
  assert.throws(() => router.navigate("https://example.com/"), /another origin/);
});

test("only plain same-origin clicks are handled by the router", () => {
  const origin = "http://127.0.0.1:7000";
  const plain = { button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const anchor = (href: string, target = "", download = false) => ({
    href,
    target,
    hasAttribute: (name: string) => name === "download" && download,
  });
  assert.equal(shouldHandleClick(plain, anchor(`${origin}/network`), origin), true);
  assert.equal(shouldHandleClick({ ...plain, metaKey: true }, anchor(`${origin}/network`), origin), false);
  assert.equal(shouldHandleClick({ ...plain, button: 1 }, anchor(`${origin}/network`), origin), false);
  assert.equal(shouldHandleClick({ ...plain, defaultPrevented: true }, anchor(`${origin}/n`), origin), false);
  assert.equal(shouldHandleClick(plain, anchor(`${origin}/network`, "_blank"), origin), false);
  assert.equal(shouldHandleClick(plain, anchor(`${origin}/logs.txt`, "", true), origin), false);
  assert.equal(shouldHandleClick(plain, anchor("https://docs.canton.network/"), origin), false);
});

test("the app filter comes along to every screen, until it is changed on purpose", () => {
  const fake = fakeBrowser("/network");
  const router = createHistoryRouter(fake.browser);
  router.navigate("/network?app=dex", { keepApps: false });
  router.navigate("/ledger/updates?unit=market");
  assert.equal(`${router.getSnapshot().pathname}${router.getSnapshot().search}`, "/ledger/updates?unit=market&app=dex");
  router.navigate("?unit=bank-a");
  assert.equal(router.getSnapshot().search, "?unit=bank-a&app=dex", "a screen that writes its own search keeps it");
  router.navigate("/topology?app=registry");
  assert.equal(router.getSnapshot().search, "?app=registry", "a target that names apps is taken as it is");
  router.navigate("/topology", { keepApps: false });
  assert.equal(router.getSnapshot().search, "", "the filter is cleared");
});
