import assert from "node:assert/strict";
import { test } from "node:test";
import { accessWith, bodyOf, fixture, replay } from "../test-support.ts";

const admin = { userId: "ledger-api-user" };

interface VettingBody {
  vettedPackages: { participantId: string; synchronizerId: string; packages: { packageId: string; packageName?: string; packageVersion?: string }[] }[];
}

test("uploadDar() posts the bytes to /v2/dars with the vetting parameters", async () => {
  const exchange = fixture("ledger/upload-dar");
  const fake = replay(exchange);
  const dar = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const synchronizerId = exchange.request.query?.synchronizerId ?? "";
  await accessWith(fake.fetch).ledger("bank-a", admin).uploadDar(dar, { vetAllPackages: true, synchronizerId });
  const seen = fake.seen[0];
  assert.equal(seen?.url.searchParams.get("vetAllPackages"), "true");
  assert.equal(seen?.url.searchParams.get("synchronizerId"), synchronizerId);
  assert.equal(seen?.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(seen?.body, dar);
});

test("uploadDar() without a synchronizer leaves the parameter out", async () => {
  const fake = replay(fixture("ledger/upload-dar"));
  await accessWith(fake.fetch)
    .ledger("bank-a", admin)
    .uploadDar(new Uint8Array([1]), { vetAllPackages: false });
  assert.equal(fake.seen[0]?.url.search, "?vetAllPackages=false");
});

test("packages() lists ids and names them from the vetting list", async () => {
  const fake = replay(fixture("ledger/packages"), fixture("ledger/packages-vetting"));
  const packages = await accessWith(fake.fetch).ledger("bank-a", admin).packages();
  const ids = bodyOf<{ packageIds: string[] }>("ledger/packages").packageIds;
  assert.deepEqual(
    packages.map((ref) => ref.packageId),
    ids,
  );
  assert.deepEqual(
    packages.map((ref) => [ref.name, ref.version]),
    [
      ["splice-amulet", "1.0.0"],
      ["splice-wallet", "1.0.0"],
      // Uploaded, vetted by nobody: no name.
      [null, null],
    ],
  );
  assert.deepEqual(fake.seen[1]?.body, { packageMetadataFilter: { packageIds: ids } });
});

test("packages() on a participant with no packages makes one call", async () => {
  const fake = replay({ request: { method: "GET", path: "/v2/packages" }, response: { status: 200, body: { packageIds: [] } } });
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", admin).packages(), []);
  assert.equal(fake.seen.length, 1);
});

test("vetting() reads every page and returns every participant's entries", async () => {
  const fake = replay(fixture("ledger/vetting-page-1"), fixture("ledger/vetting-page-2"));
  const entries = await accessWith(fake.fetch).ledger("bank-a", admin).vetting();
  const wire = [...bodyOf<VettingBody>("ledger/vetting-page-1").vettedPackages, ...bodyOf<VettingBody>("ledger/vetting-page-2").vettedPackages];
  assert.deepEqual(
    entries,
    wire.map((entry) => ({
      participantId: entry.participantId,
      unit: null,
      synchronizerId: entry.synchronizerId,
      packages: entry.packages.map((vetted) => ({ packageId: vetted.packageId, name: vetted.packageName ?? null, version: vetted.packageVersion ?? null })),
    })),
  );
  assert.deepEqual(fake.seen[0]?.body, {});
  assert.deepEqual(fake.seen[1]?.body, { pageToken: "dmV0dGluZy0y" });
});

test("vetting() names the unit of each participant it knows", async () => {
  const fake = replay(fixture("ledger/vetting-page-1"), fixture("ledger/vetting-page-2"));
  const access = accessWith(fake.fetch, { unitOfParticipant: (id) => (id.startsWith("bank-a::") ? "bank-a" : null) });
  const entries = await access.ledger("bank-a", admin).vetting();
  assert.deepEqual(
    entries.map((entry) => entry.unit),
    ["bank-a", null, null],
  );
});
