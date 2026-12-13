// The pin of a dataset version create: `expectedCommitSeq`, `expectedGraphEpoch` and
// `expectedProfileRev` go in the query of `POST /v1/evals/releases`, never in the body, and a
// request without them is the request that has always worked.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LbbCapabilityError,
  LbbClient,
  LbbError,
  type FetchLike,
} from "./index.js";
import type { EvalDatasetVersion } from "./eval-versions.js";

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

type Answer = { status?: number; body?: unknown };

const CAPABILITIES = [
  "dataset_versions_v1",
  "dataset_versions_pin_v1",
  "examples_read_v1",
];

/** A client over a fake server: `/version` answers `capabilities`, each other call the next answer. */
function client(
  answers: Answer[],
  options: {
    capabilities?: string[];
    epoch?: string;
  } = {},
) {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      headers: init?.headers ?? {},
    });
    const answer =
      url.pathname === "/version"
        ? { body: { capabilities: options.capabilities ?? CAPABILITIES } }
        : (answers.shift() ?? { body: {} });
    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      text: async () => JSON.stringify(answer.body ?? {}),
    };
  };
  return {
    client: new LbbClient({
      baseUrl: "http://h",
      graph: "plans",
      ...(options.epoch ? { expectedGraphEpoch: options.epoch } : {}),
      fetch,
      retryDelayMs: 0,
      maxRetries: 0,
    }),
    seen,
  };
}

const DS = "ds_1765263000000a1b2c3d4e5f6";
const REL = "rel_c9010ce7392c57e41328f47e";

function version(
  state: EvalDatasetVersion["state"],
  extra: Partial<EvalDatasetVersion> = {},
): EvalDatasetVersion {
  return {
    object: "release",
    id: state === "dry_run" ? "" : REL,
    dataset: DS,
    name: "v1",
    state,
    job: null,
    error: null,
    refusal: null,
    as_of_commit_seq: 41,
    graph_epoch: "7",
    profile_rev: 3,
    root: null,
    ...extra,
  };
}

const posts = (seen: Seen[]) => seen.filter((call) => call.method === "POST");

test("a create without a pin is the request that has always worked: no query, no capability read", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }]);
  await lbb.evals.versions.create(
    { dataset: DS, name: "v1" },
    { idempotencyKey: "k-old" },
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.path, "/v1/evals/releases");
  assert.deepEqual([...(seen[0]?.query.keys() ?? [])].sort(), ["graph"]);
  assert.deepEqual(seen[0]?.body, { dataset: DS, name: "v1" });
  assert.equal(seen[0]?.headers["idempotency-key"], "k-old");
});

test("the pin goes in the query as canonical strings, never in the body", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }]);
  await lbb.evals.versions.create(
    { dataset: DS, name: "v1", actions: ["train"] },
    {
      idempotencyKey: "k-1",
      expectedCommitSeq: "18446744073709551615",
      expectedGraphEpoch: 7,
      expectedProfileRev: "3",
    },
  );
  const [send] = posts(seen);
  assert.equal(send?.query.get("expected_commit_seq"), "18446744073709551615");
  assert.equal(send?.query.get("expected_graph_epoch"), "7");
  assert.equal(send?.query.get("expected_profile_rev"), "3");
  assert.equal(send?.query.getAll("expected_graph_epoch").length, 1);
  // The body is the request that the idempotency key binds: no pin field in it.
  assert.deepEqual(send?.body, {
    dataset: DS,
    name: "v1",
    actions: ["train"],
  });
  assert.equal(send?.headers["idempotency-key"], "k-1");
  // One read of the capabilities, before the POST.
  assert.deepEqual(
    seen.map((call) => call.path),
    ["/version", "/v1/evals/releases"],
  );
});

test("a pinned preview carries the same query and dry_run in the body", async () => {
  const { client: lbb, seen } = client([
    { body: version("dry_run", { as_of_commit_seq: 41 }) },
  ]);
  await lbb.evals.versions.create(
    { dataset: DS, name: "v1", dry_run: true },
    { expectedCommitSeq: 41, expectedGraphEpoch: 7, expectedProfileRev: 3 },
  );
  const [send] = posts(seen);
  assert.equal(send?.query.get("expected_commit_seq"), "41");
  assert.equal(send?.body?.dry_run, true);
});

test("a server without the pin capability fails closed: the call sends nothing", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }], {
    capabilities: ["dataset_versions_v1"],
  });
  await assert.rejects(
    lbb.evals.versions.create(
      { dataset: DS, name: "v1" },
      {
        expectedCommitSeq: "41",
        expectedGraphEpoch: "7",
        expectedProfileRev: "3",
      },
    ),
    (error: unknown) =>
      error instanceof LbbCapabilityError &&
      error.capability === "dataset_versions_pin_v1",
  );
  assert.equal(posts(seen).length, 0);
});

test("a server that answers no capabilities fails closed too", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }], {
    capabilities: [],
  });
  await assert.rejects(
    lbb.evals.versions.create(
      { dataset: DS, name: "v1" },
      {
        expectedCommitSeq: "41",
        expectedGraphEpoch: "7",
        expectedProfileRev: "3",
      },
    ),
    LbbCapabilityError,
  );
  assert.equal(posts(seen).length, 0);
});

test("a number that JavaScript cannot hold exactly is refused before any request", async () => {
  const { client: lbb, seen } = client([]);
  const create = (pin: Record<string, string | number>) =>
    lbb.evals.versions.create({ dataset: DS, name: "v1" }, pin);
  for (const unsafe of [
    2 ** 53,
    Number.MAX_SAFE_INTEGER + 2,
    1e21,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    await assert.rejects(
      create({
        expectedCommitSeq: unsafe,
        expectedGraphEpoch: "7",
        expectedProfileRev: "3",
      }),
      RangeError,
      String(unsafe),
    );
    await assert.rejects(
      create({
        expectedCommitSeq: "41",
        expectedGraphEpoch: unsafe,
        expectedProfileRev: "3",
      }),
      RangeError,
      String(unsafe),
    );
    await assert.rejects(
      create({
        expectedCommitSeq: "41",
        expectedGraphEpoch: "7",
        expectedProfileRev: unsafe,
      }),
      RangeError,
      String(unsafe),
    );
  }
  // The biggest safe integer still goes, as a string.
  const ok = client([{ body: version("queued") }]);
  await ok.client.evals.versions.create(
    { dataset: DS, name: "v1" },
    {
      expectedCommitSeq: Number.MAX_SAFE_INTEGER,
      expectedGraphEpoch: "7",
      expectedProfileRev: "3",
    },
  );
  assert.equal(
    posts(ok.seen)[0]?.query.get("expected_commit_seq"),
    "9007199254740991",
  );
  assert.equal(seen.length, 0);
});

test("a string that is not a canonical decimal or is past the field's range is refused", async () => {
  const { client: lbb, seen } = client([]);
  const create = (pin: Record<string, unknown>) =>
    lbb.evals.versions.create(
      { dataset: DS, name: "v1" },
      pin as { expectedCommitSeq: string },
    );
  for (const bad of ["", "01", "+1", "-1", " 1", "1 ", "1.0", "0x10", "1e3"]) {
    await assert.rejects(
      create({
        expectedCommitSeq: bad,
        expectedGraphEpoch: "7",
        expectedProfileRev: "3",
      }),
      RangeError,
      JSON.stringify(bad),
    );
  }
  await assert.rejects(
    create({
      expectedCommitSeq: "18446744073709551616",
      expectedGraphEpoch: "7",
      expectedProfileRev: "3",
    }),
    RangeError,
  );
  await assert.rejects(
    create({
      expectedCommitSeq: "41",
      expectedGraphEpoch: "7",
      expectedProfileRev: "4294967296",
    }),
    RangeError,
  );
  await assert.rejects(
    create({
      expectedCommitSeq: true,
      expectedGraphEpoch: "7",
      expectedProfileRev: "3",
    }),
    TypeError,
  );
  await assert.rejects(
    create({
      expectedCommitSeq: null,
      expectedGraphEpoch: "7",
      expectedProfileRev: "3",
    }),
    TypeError,
  );
  assert.equal(seen.length, 0);
});

test("a pin is all three or none: a partial pin is refused before any request, as the server does with 400", async () => {
  const { client: lbb, seen } = client([]);
  const all = {
    expectedCommitSeq: "41",
    expectedGraphEpoch: "7",
    expectedProfileRev: "3",
  };
  for (const left of Object.keys(all) as (keyof typeof all)[]) {
    const partial = { ...all };
    delete partial[left];
    await assert.rejects(
      lbb.evals.versions.create({ dataset: DS, name: "v1" }, partial),
      (error: unknown) =>
        error instanceof TypeError && error.message.includes(left),
      left,
    );
  }
  assert.equal(seen.length, 0);
});

test("the epoch of a scoped client is kept: the pin adds the commit and never replaces the epoch", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }], {
    epoch: "7",
  });
  await lbb.evals.versions.create(
    { dataset: DS, name: "v1" },
    { expectedCommitSeq: "41", expectedProfileRev: "3" },
  );
  const [send] = posts(seen);
  assert.equal(send?.query.getAll("expected_graph_epoch").length, 1);
  assert.equal(send?.query.get("expected_graph_epoch"), "7");
  assert.equal(send?.query.get("expected_commit_seq"), "41");
  // The same epoch passed again is still one parameter.
  const again = client([{ body: version("queued") }], { epoch: "7" });
  await again.client.evals.versions.create(
    { dataset: DS, name: "v1" },
    { expectedCommitSeq: "41", expectedGraphEpoch: 7, expectedProfileRev: "3" },
  );
  assert.equal(
    posts(again.seen)[0]?.query.getAll("expected_graph_epoch").length,
    1,
  );
});

test("a pin epoch that differs from the client's epoch is a RangeError and no create is sent", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }], {
    epoch: "7",
  });
  await assert.rejects(
    lbb.evals.versions.create(
      { dataset: DS, name: "v1" },
      {
        expectedCommitSeq: "41",
        expectedGraphEpoch: "8",
        expectedProfileRev: "3",
      },
    ),
    /cannot change the client graph epoch/,
  );
  assert.equal(posts(seen).length, 0);
  // The client's epoch is unchanged for the next call.
  assert.equal(lbb.graphEpoch, "7");
});

test("pinOf reads the pin of a preview as canonical strings", () => {
  const { client: lbb } = client([]);
  assert.deepEqual(
    lbb.evals.versions.pinOf(
      version("dry_run", {
        as_of_commit_seq: "18446744073709551615",
        graph_epoch: "9",
        profile_rev: 3,
      }),
    ),
    {
      expectedCommitSeq: "18446744073709551615",
      expectedGraphEpoch: "9",
      expectedProfileRev: "3",
    },
  );
  assert.deepEqual(lbb.evals.versions.pinOf(version("dry_run")), {
    expectedCommitSeq: "41",
    expectedGraphEpoch: "7",
    expectedProfileRev: "3",
  });
});

test("pinOf refuses an answer that is not a preview, one that lacks a field, and an unsafe number", () => {
  const { client: lbb } = client([]);
  assert.throws(() => lbb.evals.versions.pinOf(version("queued")), TypeError);
  assert.throws(() => lbb.evals.versions.pinOf(version("visible")), TypeError);
  for (const field of [
    "as_of_commit_seq",
    "graph_epoch",
    "profile_rev",
  ] as const) {
    assert.throws(
      () =>
        lbb.evals.versions.pinOf(
          version("dry_run", { [field]: undefined as never }),
        ),
      new RegExp(`no ${field}`),
    );
    assert.throws(
      () => lbb.evals.versions.pinOf(version("dry_run", { [field]: null })),
      TypeError,
    );
    assert.throws(
      () => lbb.evals.versions.pinOf(version("dry_run", { [field]: 2 ** 53 })),
      RangeError,
    );
  }
  assert.throws(
    () =>
      lbb.evals.versions.pinOf(
        version("dry_run", { graph_epoch: "007" as never }),
      ),
    RangeError,
  );
});

test("a preview pins the create that follows, and the same key and pin repeat the same request", async () => {
  const preview = version("dry_run", {
    as_of_commit_seq: "41",
    graph_epoch: "7",
    profile_rev: "3",
  });
  const { client: lbb, seen } = client([
    { body: preview },
    { body: version("queued") },
    { body: version("queued") },
  ]);
  const shown = await lbb.evals.versions.create({
    dataset: DS,
    name: "v1",
    dry_run: true,
  });
  const pin = lbb.evals.versions.pinOf(shown);
  const request = { dataset: DS, name: "v1" };
  await lbb.evals.versions.create(request, { ...pin, idempotencyKey: "k-2" });
  // A retry after the head moved: the same key and the same pin.
  await lbb.evals.versions.create(request, { ...pin, idempotencyKey: "k-2" });
  const [, first, second] = posts(seen);
  assert.equal(first?.query.toString(), second?.query.toString());
  assert.deepEqual(first?.body, second?.body);
  assert.equal(first?.headers["idempotency-key"], "k-2");
  assert.equal(second?.headers["idempotency-key"], "k-2");
  assert.equal(first?.query.get("expected_commit_seq"), "41");
});

test("a moved head is a 409 with its code; the client does not retry or change the pin", async () => {
  const { client: lbb, seen } = client([
    {
      status: 409,
      body: {
        error: {
          type: "conflict_error",
          code: "release_head_moved",
          message: "the graph is at commit 42, not 41",
          param: "expected_commit_seq",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.versions.create(
      { dataset: DS, name: "v1" },
      {
        expectedCommitSeq: "41",
        expectedGraphEpoch: "7",
        expectedProfileRev: "3",
      },
    ),
    (error: unknown) =>
      error instanceof LbbError &&
      error.code === "release_head_moved" &&
      error.status === 409,
  );
  assert.equal(posts(seen).length, 1);
});

test("a failed capability read is not remembered: the next pinned create reads it again", async () => {
  let versionReads = 0;
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const reply = (status: number, body: unknown) => ({
      ok: status < 300,
      status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      text: async () => JSON.stringify(body),
    });
    if (url.pathname === "/version") {
      versionReads += 1;
      return versionReads === 1
        ? reply(500, {
            error: { type: "api_error", code: "boom", message: "down" },
          })
        : reply(200, { capabilities: CAPABILITIES });
    }
    void init;
    return reply(200, version("queued"));
  };
  const lbb = new LbbClient({
    baseUrl: "http://h",
    graph: "plans",
    fetch,
    retryDelayMs: 0,
    maxRetries: 0,
  });
  const pin = {
    expectedCommitSeq: "41",
    expectedGraphEpoch: "7",
    expectedProfileRev: "3",
  };
  await assert.rejects(
    lbb.evals.versions.create({ dataset: DS, name: "v1" }, pin),
    LbbError,
  );
  const made = await lbb.evals.versions.create(
    { dataset: DS, name: "v1" },
    pin,
  );
  assert.equal(made.state, "queued");
  assert.equal(versionReads, 2);
});
