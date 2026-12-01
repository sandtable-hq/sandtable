import assert from "node:assert/strict";
import { test } from "node:test";
import { accessWith, bodyOf, fixture, refusingFetch, replay } from "../test-support.ts";

interface LicensesBody {
  validator_licenses: { contract_id: string; payload: { validator: string } }[];
}

test("validatorApp(unit).ready() asks the unit's validator app, with no token", async () => {
  const fake = replay(fixture("splice/validator-readyz"));
  assert.equal(await accessWith(fake.fetch).validatorApp("bank-a").ready(), true);
  assert.equal(fake.seen[0]?.url.toString(), "http://127.0.0.1:21103/api/validator/readyz");
  assert.equal(fake.seen[0]?.headers.get("authorization"), null);
});

test("validatorApp(unit).ready() is false on 503 and when nothing answers", async () => {
  assert.equal(
    await accessWith(replay(fixture("splice/validator-readyz-unavailable")).fetch)
      .validatorApp("bank-a")
      .ready(),
    false,
  );
  assert.equal(await accessWith(refusingFetch).validatorApp("bank-a").ready(), false);
});

test("validatorApp(unit).operatorParty() reads party_id from /v0/validator-user", async () => {
  const fake = replay(fixture("splice/validator-user"));
  assert.equal(await accessWith(fake.fetch).validatorApp("bank-a").operatorParty(), bodyOf("splice/validator-user").party_id);
  assert.equal(fake.seen[0]?.url.pathname, "/api/validator/v0/validator-user");
});

test("validatorApp(unit).operatorParty() maps a Splice error body", async () => {
  const fake = replay(fixture("splice/not-found"));
  await assert.rejects(accessWith(fake.fetch).validatorApp("bank-a").operatorParty(), { reason: "not-found", code: null, message: /answered 404: Not found/ });
});

test("the sv unit's own validator app is found the same way", async () => {
  const fake = replay(fixture("splice/validator-readyz"));
  assert.equal(await accessWith(fake.fetch).validatorApp("global").ready(), true);
  assert.equal(fake.seen[0]?.url.host, "127.0.0.1:21003");
});

test("svApp().ready() asks the sv unit's SV app", async () => {
  const fake = replay(fixture("splice/sv-readyz"));
  assert.equal(await accessWith(fake.fetch).svApp().ready(), true);
  assert.equal(fake.seen[0]?.url.toString(), "http://127.0.0.1:21014/api/sv/readyz");
});

test("svApp().issueOnboardingSecret() posts with no body and returns the secret text", async () => {
  const exchange = fixture("splice/onboarding-secret");
  const fake = replay(exchange);
  assert.equal(await accessWith(fake.fetch).svApp().issueOnboardingSecret(), exchange.response.body);
  assert.equal(fake.seen[0]?.method, "POST");
  assert.equal(fake.seen[0]?.url.toString(), "http://127.0.0.1:21014/api/sv/v0/devnet/onboard/validator/prepare");
  assert.equal(fake.seen[0]?.body, null);
  assert.equal(fake.seen[0]?.headers.get("authorization"), null);
});

test("svApp().issueOnboardingSecret() accepts the secret as a JSON string too", async () => {
  const exchange = fixture("splice/onboarding-secret");
  const fake = replay({ ...exchange, response: { status: 200, contentType: "application/json", body: JSON.stringify(exchange.response.body) } });
  assert.equal(await accessWith(fake.fetch).svApp().issueOnboardingSecret(), exchange.response.body);
});

test("svApp().issueOnboardingSecret() refuses an empty answer", async () => {
  const fake = replay({
    request: { method: "POST", path: "/api/sv/v0/devnet/onboard/validator/prepare" },
    response: { status: 200, contentType: "text/plain", body: "" },
  });
  await assert.rejects(accessWith(fake.fetch).svApp().issueOnboardingSecret(), { reason: "protocol" });
});

test("svApp().issueOnboardingSecret() reports a refusal as rejected", async () => {
  const fake = replay(fixture("splice/bad-request"));
  await assert.rejects(accessWith(fake.fetch).svApp().issueOnboardingSecret(), { reason: "rejected" });
});

test("scan().ready() asks the sv unit's Scan", async () => {
  const fake = replay(fixture("splice/scan-readyz"));
  assert.equal(await accessWith(fake.fetch).scan().ready(), true);
  assert.equal(fake.seen[0]?.url.toString(), "http://127.0.0.1:21012/api/scan/readyz");
});

test("scan().validatorLicenses() reads every page, newest first, with the validator from each payload", async () => {
  const fake = replay(fixture("splice/validator-licenses-page-1"), fixture("splice/validator-licenses-page-2"));
  const licenses = await accessWith(fake.fetch).scan().validatorLicenses();
  const wire = [
    ...bodyOf<LicensesBody>("splice/validator-licenses-page-1").validator_licenses,
    ...bodyOf<LicensesBody>("splice/validator-licenses-page-2").validator_licenses,
  ];
  assert.deepEqual(
    licenses,
    wire.map((license) => ({ validatorParty: license.payload.validator, contractId: license.contract_id })),
  );
  assert.deepEqual(
    fake.seen.map((seen) => seen.url.search),
    ["?limit=1000", "?limit=1000&after=42"],
  );
  // A removed validator keeps its license: two for the same party hint (spike, F16).
  assert.equal(licenses.filter((license) => license.validatorParty.startsWith("st-c1-1::")).length, 2);
});
