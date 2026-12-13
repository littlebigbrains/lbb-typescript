// The endpoint and the environment of a client, for a host that asks a person to confirm a write:
// the endpoint names the server and never carries a credential, a query or a fragment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike } from "./index.js";

const fetch: FetchLike = async () => {
  throw new Error("no request is made");
};

const make = (baseUrl: string, extra: Record<string, string> = {}) =>
  new LbbClient({ baseUrl, fetch, ...extra });

test("endpointUrl is the origin and path of baseUrl, without credentials, query or fragment", () => {
  assert.equal(
    make("https://T1--Prod.db.eu.example.test/").endpointUrl,
    "https://t1--prod.db.eu.example.test",
  );
  assert.equal(
    make("https://user:secret@h.example.test:8443/api//?token=abc#frag")
      .endpointUrl,
    "https://h.example.test:8443/api",
  );
  assert.equal(make("http://h").endpointUrl, "http://h");
  assert.equal(
    make("https://h.example.test:443/x").endpointUrl,
    "https://h.example.test/x",
  );
});

test("endpointUrl never carries the API key", () => {
  const client = make("https://h.example.test", {
    apiKey: "lbb_sk_live_SECRET",
  });
  assert.ok(!String(client.endpointUrl).includes("SECRET"));
});

test("endpointUrl is undefined for a baseUrl that is not an absolute URL", () => {
  assert.equal(make("not a url").endpointUrl, undefined);
});

test("environmentSlug is the environment the client is scoped to, and withScope keeps or changes it", () => {
  const client = make("https://h.example.test", { environment: "prod" });
  assert.equal(client.environmentSlug, "prod");
  assert.equal(client.withScope({ graph: "g" }).environmentSlug, "prod");
  assert.equal(
    client.withScope({ environment: "staging" }).environmentSlug,
    "staging",
  );
  assert.equal(make("https://h.example.test").environmentSlug, undefined);
  assert.equal(
    make("https://h.example.test", { stack: "legacy" }).environmentSlug,
    "legacy",
  );
});
