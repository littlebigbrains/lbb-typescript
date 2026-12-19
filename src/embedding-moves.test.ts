import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike } from "./client.js";

interface Seen {
  method: string;
  path: string;
  body: unknown;
}

function client() {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      text: async () => JSON.stringify({ embeddings: [] }),
    };
  };
  return {
    client: new LbbClient({
      baseUrl: "http://h",
      graph: "tender",
      fetch,
      retryDelayMs: 0,
      maxRetries: 0,
    }),
    seen,
  };
}

test("an embedding move onto an LBB model, its check, the revert and the end of the burn-in", async () => {
  const { client: lbb, seen } = client();
  await lbb.embeddings.setModel({
    provider: "lbb",
    model: "base:qwen3-embedding-0.6b",
    dim: 512,
    availability: "on_demand",
  });
  await lbb.embeddings.check({ queries: ["fraud checks"], max_graded: 60 });
  await lbb.embeddings.check();
  await lbb.embeddings.revert();
  await lbb.embeddings.finalize();
  assert.deepEqual(
    seen.map((call) => [call.method, call.path]),
    [
      ["PUT", "/v1/embeddings/model"],
      ["POST", "/v1/embeddings/model/check"],
      ["POST", "/v1/embeddings/model/check"],
      ["POST", "/v1/embeddings/model/revert"],
      ["POST", "/v1/embeddings/model/finalize"],
    ],
  );
  assert.deepEqual(seen[0].body, {
    provider: "lbb",
    model: "base:qwen3-embedding-0.6b",
    dim: 512,
    availability: "on_demand",
  });
  assert.deepEqual(seen[1].body, {
    queries: ["fraud checks"],
    max_graded: 60,
  });
  assert.deepEqual(seen[2].body, {});
});
