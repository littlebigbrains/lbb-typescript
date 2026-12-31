import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LbbClient,
  LbbCapabilityError,
  LbbError,
  redactUploadUrl,
  type EvalExamplesImportSource,
  type EvalOrdinaryImportRequest,
  type EvalSyntheticRoutesImported,
  type FetchLike,
} from "./index.js";
import type {
  EvalDatasetVersion,
  EvalDatasetVersionRoot,
} from "./eval-versions.js";

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

type Answer = { status?: number; body?: unknown };

function client(answers: Answer[]) {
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
    const answer = answers.shift() ?? { body: {} };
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
      fetch,
      retryDelayMs: 0,
      maxRetries: 0,
    }),
    seen,
  };
}

const DS = "ds_1765263000000a1b2c3d4e5f6";
const REL = "rel_c9010ce7392c57e41328f47e";

// The root of a dataset version as the library writes it: copied byte for byte
// from `database/crates/lbb-examples/tests/fixtures/golden/release_drawing_root.json`.
// The type annotation makes the compiler check the fixture against the types
// of the client.
const ROOT: EvalDatasetVersionRoot = {
  format: "lbb-release/1",
  release: "rel_c9010ce7392c57e41328f47e",
  dataset: "ds_1765263000000a1b2c3d4e5f6",
  name: "v1",
  as_of_commit_seq: 1,
  created: "2026-12-09T10:00:00Z",
  created_by: "account:7",
  previous: null,
  profile: {
    rev: 1,
    blake3: "310a3b20cb212411f43a40cf67c7d804ef460f2fdeb0a44984eae16e2e07f34e",
  },
  labels: {
    blake3: "27d35f4dc3b2c83db364c2b11e46fd9cbeec8c5b8c84fb4cd15691f2e7374b82",
    codes: [1, 2, 3, 4],
  },
  split_rule: {
    rule: "hash",
    by: "independence",
    seed: "s1",
    train: 0.6,
    val: 0.2,
    test: 0.2,
  },
  counts: {
    examples: 6,
    done: 6,
    by_split: {
      test: 1,
      train: 5,
    },
    groups: 3,
    test_only: 1,
    excluded: 0,
    read_before_open_save: 0,
  },
  leak: {
    group_conflicts: 0,
    asset_overlap: 0,
    ancestor_overlap: 0,
    near_duplicates: 0,
    near_duplicate_pairs: [],
    near_duplicate_checks: {
      image: "checked",
      text: "checked",
    },
  },
  policy: [
    {
      action: "train",
      context: {
        processor: "gpu-eu-secure",
        region: "EU",
        purpose: null,
        date: null,
      },
      result: "partial",
      policies: ["pol_grant07", "pol_no09"],
      unknown: 0,
      excluded: 1,
    },
    {
      action: "evaluate",
      context: {
        processor: null,
        region: "EU",
        purpose: null,
        date: null,
      },
      result: "permit",
      policies: [],
      unknown: 0,
      excluded: 0,
    },
  ],
  test_only: [
    {
      key: "plan-09-c0",
      action: "train",
      detail: [
        {
          node: "file:b79d3a7f45fb844773dc15d8dfc28ddb32085fe1b294550263b731f60cce4226",
          policy: "pol_no09",
          rule: 0,
          why: "train is prohibited here",
        },
      ],
    },
  ],
  excluded: [],
  pages: [
    {
      key: "pages/0c5c8419a376bfd53e35e35452ed5924402d35febd6dd2745de3f44c03d35bff.jsonl",
      examples: 6,
      bytes: 14343,
    },
  ],
  digest:
    "blake3:ec2b2200cd2217d8993c7ccb70aab2104f28a8f31402dc3e4eb9372937f5f9a8",
};

/** The answer of the server: `Option` fields that are `None` are `null`, not left out. */
function version(
  state: EvalDatasetVersion["state"],
  extra: Record<string, unknown> = {},
) {
  return {
    object: "release",
    id: state === "dry_run" ? "" : REL,
    dataset: DS,
    name: "v1",
    state,
    job: state === "dry_run" ? null : "job_example_release",
    error: null,
    refusal: null,
    as_of_commit_seq: 1,
    root: null,
    ...extra,
  };
}

test("a dataset version is created with an idempotency key and the wire field names", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }]);
  const made = await lbb.evals.versions.create({
    dataset: DS,
    name: "v1",
    split_rule: {
      rule: "hash",
      by: "independence",
      seed: "s1",
      train: 0.6,
      val: 0.2,
      test: 0.2,
    },
    actions: ["train", "evaluate"],
    context: { processor: "gpu-eu-secure", region: "EU" },
  });
  assert.equal(made.state, "queued");
  assert.equal(made.id, REL);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/releases");
  assert.deepEqual(seen[0]?.body, {
    dataset: DS,
    name: "v1",
    split_rule: {
      rule: "hash",
      by: "independence",
      seed: "s1",
      train: 0.6,
      val: 0.2,
      test: 0.2,
    },
    actions: ["train", "evaluate"],
    context: { processor: "gpu-eu-secure", region: "EU" },
  });
  assert.match(
    String(seen[0]?.headers["idempotency-key"] ?? ""),
    /^eval-versions\.create:/,
  );
});

test("a caller's idempotency key is the one sent", async () => {
  const { client: lbb, seen } = client([{ body: version("queued") }]);
  await lbb.evals.versions.create(
    { dataset: DS, name: "v1" },
    { idempotencyKey: "my-key-1" },
  );
  assert.equal(seen[0]?.headers["idempotency-key"], "my-key-1");
});

test("a preview keeps the whole policy, the test-only and the excluded lists", async () => {
  const excluded = {
    key: "plan-11-p0",
    reason: "rights",
    action: "evaluate",
    detail: [
      {
        node: "file:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        policy: "pol_no11",
        rule: 0,
        why: "evaluate is prohibited here",
      },
    ],
  };
  const { client: lbb, seen } = client([
    {
      body: version("dry_run", {
        root: { ...ROOT, excluded: [excluded], graph: null, incarnation: null },
      }),
    },
  ]);
  const preview = await lbb.evals.versions.create({
    dataset: DS,
    name: "v1",
    dry_run: true,
  });
  assert.equal(seen[0]?.body?.dry_run, true);
  assert.equal(preview.state, "dry_run");
  assert.equal(preview.id, "");
  const root = preview.root;
  assert.ok(root);
  assert.deepEqual(
    root.policy.map((p) => [p.action, p.result]),
    [
      ["train", "partial"],
      ["evaluate", "permit"],
    ],
  );
  assert.deepEqual(root.policy[0]?.policies, ["pol_grant07", "pol_no09"]);
  assert.equal(root.test_only[0]?.key, "plan-09-c0");
  assert.equal(root.test_only[0]?.detail[0]?.why, "train is prohibited here");
  assert.equal(root.test_only[0]?.detail[0]?.rule, 0);
  assert.deepEqual(root.excluded, [excluded]);
  assert.equal(root.counts.test_only, 1);
  assert.equal(root.leak.near_duplicate_checks.image, "checked");
});

test("a refused preview is an answer with a refusal", async () => {
  const { client: lbb } = client([
    {
      body: version("dry_run", {
        refusal: {
          code: "release_split_conflict",
          message: "one group is in two splits",
          conflicts: [
            { kind: "group", key: "sheet-3", splits: ["test", "train"] },
          ],
        },
      }),
    },
  ]);
  const preview = await lbb.evals.versions.create({
    dataset: DS,
    name: "v1",
    dry_run: true,
  });
  assert.equal(preview.refusal?.code, "release_split_conflict");
  assert.deepEqual(preview.refusal?.conflicts[0]?.splits, ["test", "train"]);
  assert.equal(preview.root, null);
});

test("list and get name the version as the wire field release", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        object: "release_list",
        dataset: DS,
        data: [
          {
            id: REL,
            name: "v1",
            as_of_commit_seq: 1,
            profile_rev: 1,
            digest: ROOT.digest,
            by_split: { test: 1, train: 5 },
            previous: null,
          },
        ],
      },
    },
    { body: version("visible", { root: ROOT }) },
  ]);
  const list = await lbb.evals.versions.list(DS, { limit: 10 });
  assert.equal(list.data[0]?.id, REL);
  assert.equal(seen[0]?.path, "/v1/evals/releases");
  assert.equal(seen[0]?.query.get("dataset"), DS);
  assert.equal(seen[0]?.query.get("limit"), "10");
  const one = await lbb.evals.versions.get(DS, REL);
  assert.equal(seen[1]?.path, "/v1/evals/releases/get");
  assert.equal(seen[1]?.query.get("release"), REL);
  assert.equal(seen[1]?.query.get("version"), null);
  assert.equal(one.root?.digest, ROOT.digest);
});

test("wait reads until the version is visible, and returns a failed one", async () => {
  const { client: lbb, seen } = client([
    { body: version("queued") },
    { body: version("building") },
    { body: version("visible", { root: ROOT }) },
  ]);
  const done = await lbb.evals.versions.wait(DS, REL, { intervalMs: 1 });
  assert.equal(done.state, "visible");
  assert.equal(seen.length, 3);

  const failed = client([
    {
      body: version("failed", {
        error: "the graph was created again",
        refusal: {
          code: "release_split_conflict",
          message: "conflict",
          conflicts: [],
        },
      }),
    },
  ]);
  const result = await failed.client.evals.versions.wait(DS, REL, {
    intervalMs: 1,
  });
  assert.equal(result.state, "failed");
  assert.equal(result.refusal?.code, "release_split_conflict");
});

test("wait throws a TimeoutError while no worker claims the version", async () => {
  const { client: lbb } = client(
    Array.from({ length: 50 }, () => ({ body: version("queued") })),
  );
  await assert.rejects(
    lbb.evals.versions.wait(DS, REL, { intervalMs: 1, timeoutMs: 5 }),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "TimeoutError" &&
      /still queued/.test(error.message),
  );
});

test("pages pass the cursor and rows walks every page", async () => {
  const page = (n: number, next?: string) => ({
    object: "release_page",
    dataset: DS,
    release: REL,
    page: n,
    pages: 2,
    rows: [{ example: `ex_${n}`, key: `k${n}`, split: "train" }],
    ...(next ? { next_cursor: next } : {}),
  });
  const { client: lbb, seen } = client([
    { body: page(0, "1") },
    { body: page(1) },
  ]);
  const keys: unknown[] = [];
  for await (const row of lbb.evals.versions.rows(DS, REL)) keys.push(row.key);
  assert.deepEqual(keys, ["k0", "k1"]);
  assert.equal(seen[0]?.path, "/v1/evals/releases/pages");
  assert.equal(seen[0]?.query.get("release"), REL);
  assert.equal(seen[0]?.query.get("cursor"), null);
  assert.equal(seen[1]?.query.get("cursor"), "1");
});

test("a prohibition is applied at once and a permission waits as a draft", async () => {
  const draft = (state: string, extra: Record<string, unknown>) => ({
    object: "rights_draft",
    id: "pol_0123456789abcdef01234567",
    dataset: DS,
    state,
    nodes: [],
    effect: "prohibit",
    action: "train",
    constraints: [],
    evidence: null,
    by: "key:k1",
    commit_seq: 7,
    ...extra,
  });
  const { client: lbb, seen } = client([
    { body: draft("applied", { nodes: ["dataset"] }) },
    { body: draft("draft", { effect: "permit" }) },
    { body: draft("draft", { effect: "permit" }) },
  ]);
  const narrowed = await lbb.evals.rights.draft({
    dataset: DS,
    effect: "prohibit",
    action: "train",
  });
  assert.equal(narrowed.state, "applied");
  assert.deepEqual(narrowed.nodes, ["dataset"]);
  const grant = await lbb.evals.rights.draft(
    {
      dataset: DS,
      node: `file:${"b".repeat(64)}`,
      effect: "permit",
      action: "train",
    },
    { idempotencyKey: "grant-1" },
  );
  assert.equal(grant.state, "draft");
  assert.deepEqual(grant.nodes, []);
  assert.equal(seen[1]?.headers["idempotency-key"], "grant-1");
  const read = await lbb.evals.rights.getDraft(DS, grant.id);
  assert.equal(read.id, grant.id);
  assert.equal(seen[2]?.path, "/v1/evals/rights/draft");
  assert.equal(seen[2]?.method, "GET");
  assert.equal(seen[2]?.query.get("id"), grant.id);
});

test("the client has no method that signs a grant", () => {
  const { client: lbb } = client([]);
  assert.equal("sign" in lbb.evals.rights, false);
  assert.equal(
    Object.getOwnPropertyNames(Object.getPrototypeOf(lbb.evals.rights)).some(
      (name) => /sign|grant|approve/i.test(name),
    ),
    false,
  );
});

test("a rights check names its target and sends the context", async () => {
  const check = (target: string, extra: Record<string, unknown> = {}) => ({
    object: "rights_check",
    dataset: DS,
    target,
    name: null,
    action: "train",
    context: { processor: null, region: null, purpose: null, date: null },
    result: "partial",
    reasons: [],
    unknown_roots: 0,
    policies: ["pol_no09"],
    examples: 6,
    excluded: 1,
    left_out: [
      {
        key: "plan-09-c0",
        reasons: [
          {
            node: "file:b79d3a7f45fb844773dc15d8dfc28ddb32085fe1b294550263b731f60cce4226",
            policy: "pol_no09",
            rule: 0,
            why: "train is prohibited here",
          },
        ],
      },
    ],
    ...extra,
  });
  const { client: lbb, seen } = client([
    { body: check("dataset") },
    { body: check("release", { name: REL }) },
    { body: check("example", { name: "plan-09-c0", result: "deny" }) },
  ]);
  const whole = await lbb.evals.rights.check(DS, { rightsAction: "train" });
  assert.equal(seen[0]?.query.get("target"), "dataset");
  assert.equal(seen[0]?.query.get("rights_action"), "train");
  assert.equal(whole.left_out[0]?.reasons[0]?.why, "train is prohibited here");
  await lbb.evals.rights.check(DS, {
    version: REL,
    rightsAction: "send_to_processor",
    processor: "gpu-eu-secure",
    region: "EU",
  });
  assert.equal(seen[1]?.query.get("target"), "release");
  assert.equal(seen[1]?.query.get("release"), REL);
  assert.equal(seen[1]?.query.get("processor"), "gpu-eu-secure");
  assert.equal(seen[1]?.query.get("region"), "EU");
  await lbb.evals.rights.check(DS, { item: "plan-09-c0" });
  assert.equal(seen[2]?.query.get("target"), "example");
  assert.equal(seen[2]?.query.get("example"), "plan-09-c0");
  assert.throws(
    () => lbb.evals.rights.check(DS, { item: "a", version: REL }),
    /not both/,
  );
});

test("a refused grant is a permission error with its code", async () => {
  const { client: lbb } = client([
    {
      status: 403,
      body: {
        error: {
          type: "permission_error",
          code: "rights_needs_admin",
          message: "a grant is signed by a person in the console",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.rights.draft({ dataset: DS, effect: "permit", action: "train" }),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 403 &&
      error.code === "rights_needs_admin",
  );
});

test("the server's setting for datasets of labelled items off is a 409 with its code", async () => {
  const { client: lbb } = client([
    {
      status: 409,
      body: {
        error: {
          type: "conflict_error",
          code: "examples_not_enabled",
          message: "off",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.versions.list(DS),
    (error: unknown) =>
      error instanceof LbbError && error.code === "examples_not_enabled",
  );
});

// ---- upload URL and import ---------------------------------------------------

const SHA = "0".repeat(64);

test("an upload URL is asked for with the File's size, SHA-256 and media type", async () => {
  const url = "http://h/v1/files/upload?token=lbb_upl_deadbeef00";
  const { client: lbb, seen } = client([
    {
      body: {
        object: "file_upload_url",
        url,
        method: "PUT",
        expires_at: "2026-12-12T12:15:00Z",
        expires_in: 900,
        name: "plan.png",
        bytes: 12,
        sha256: SHA,
        media: "image/png",
        batch: false,
      },
    },
  ]);
  const made = await lbb.files.uploadUrl({
    name: "plan.png",
    bytes: 12,
    sha256: SHA,
    media: "image/png",
  });
  assert.equal(seen[0]?.path, "/v1/files/upload-url");
  assert.equal(seen[0]?.method, "POST");
  assert.deepEqual(seen[0]?.body, {
    name: "plan.png",
    bytes: 12,
    sha256: SHA,
    media: "image/png",
  });
  assert.equal(made.method, "PUT");
  assert.equal(made.expires_in, 900);
  assert.equal(made.url, url);
});

test("redactUploadUrl removes the token and nothing else", () => {
  assert.equal(
    redactUploadUrl("https://x.example/v1/files/upload?token=lbb_upl_abc123"),
    "https://x.example/v1/files/upload?token=…",
  );
  assert.equal(
    redactUploadUrl(
      "https://x.example/v1/files/upload?a=1&token=lbb_upl_abc&b=2",
    ),
    "https://x.example/v1/files/upload?a=1&token=…&b=2",
  );
  assert.equal(
    redactUploadUrl("failed: PUT /v1/files/upload?token=lbb_upl_zzz and more"),
    "failed: PUT /v1/files/upload?token=… and more",
  );
  assert.equal(redactUploadUrl("no token here"), "no token here");
});

test("an import is previewed and then written, each with its idempotency key", async () => {
  const imported = (dry: boolean) => ({
    object: "example_import",
    id: "imp_0123456789abcdef01234567",
    dataset: DS,
    dry_run: dry,
    state: dry ? "dry_run" : "done",
    source: { kind: "files", files: [SHA], file: null, dataset: null },
    mapping: {
      key: { from: "file_name", strip_ext: true },
      slots: { page: "file" },
      labels: {},
      drop_unmapped: false,
      group: null,
      independence: null,
      as: "gold",
    },
    counts: {
      total: 1,
      read: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      dropped_annotations: 0,
      files_stored: 0,
      skipped: 0,
    },
    unmapped_labels: [],
    sample: [
      {
        key: "plan-01",
        status: "todo",
        slots: [{ name: "page", file: SHA }],
        annotations: [],
      },
    ],
    rights: { origin: "upload", trainable_by_default: true },
  });
  const { client: lbb, seen } = client([
    { body: imported(true) },
    { body: imported(false) },
  ]);
  const request = {
    dataset: DS,
    source: { kind: "files" as const, files: [SHA] },
  };
  const preview = await lbb.evals.examples.importExamples({
    ...request,
    dry_run: true,
  });
  assert.equal(preview.state, "dry_run");
  assert.equal(preview.counts.created, 1);
  assert.equal(preview.rights?.trainable_by_default, true);
  assert.equal(preview.sample?.[0]?.key, "plan-01");
  assert.equal(seen[0]?.path, "/v1/evals/examples/import");
  assert.equal(seen[0]?.body?.dry_run, true);
  const done = await lbb.evals.examples.importExamples(request, {
    idempotencyKey: "import-1",
  });
  assert.equal(done.state, "done");
  assert.equal(seen[1]?.headers["idempotency-key"], "import-1");
  assert.equal(seen[1]?.body?.dry_run, undefined);
});

test("an import of a large source takes a window and answers where the next one starts", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        object: "example_import",
        id: "imp_0123456789abcdef01234567",
        dataset: DS,
        dry_run: false,
        state: "done",
        source: { kind: "archive", file: SHA, offset: 0, limit: 2 },
        mapping: { slots: { page: "file" }, labels: {}, drop_unmapped: false },
        counts: {
          total: 5,
          read: 2,
          created: 1,
          updated: 0,
          unchanged: 0,
          dropped_annotations: 0,
          files_stored: 2,
          skipped: 1,
        },
        unmapped_labels: [],
        sample: [],
        rights: { origin: "upload", trainable_by_default: true },
        next_offset: 2,
        problems: ["entry ../x.png leaves the archive"],
      },
    },
  ]);
  const done = await lbb.evals.examples.importExamples({
    dataset: DS,
    source: { kind: "archive", file: SHA, offset: 0, limit: 2 },
    via: "mcp",
  });
  assert.deepEqual(seen[0]?.body?.source, {
    kind: "archive",
    file: SHA,
    offset: 0,
    limit: 2,
  });
  assert.equal(seen[0]?.body?.via, "mcp");
  assert.equal(done.counts.total, 5);
  assert.equal(done.counts.skipped, 1);
  assert.equal(done.next_offset, 2);
  assert.deepEqual(done.problems, ["entry ../x.png leaves the archive"]);
});

const guardCapability = {
  body: { capabilities: ["examples_import_guard_v1"] },
};
const guard = {
  mode: "confirm",
  source_digest: "a".repeat(64),
  expected_preview_digest: "b".repeat(64),
  revisions: [null, "rev_2"],
};
function ordinary(
  source: EvalExamplesImportSource,
  dry_run: boolean,
  next_offset?: number,
) {
  return {
    object: "example_import",
    id: "imp_1",
    dataset: DS,
    dry_run,
    state: dry_run ? "dry_run" : "done",
    source: { files: [], file: null, dataset: null, ...source },
    mapping: { as: "gold" },
    counts: {
      read: 2,
      total: source.kind === "files" ? 2 : 52,
      created: 1,
      updated: 1,
      unchanged: 0,
      files_stored: 0,
      dropped_annotations: 0,
      skipped: next_offset ? 48 : 0,
    },
    ...(dry_run ? { guard } : {}),
    next_offset,
  };
}

test("ordinary approval binds request and ordered guard before mutation, including across windows", async () => {
  const source = {
    kind: "coco" as const,
    file: SHA,
    files: ["image-a", "image-b"],
  };
  const mapping = { key: { from: "name" }, labels: { source: "target" } };
  const first = {
    dataset: DS,
    source: { ...structuredClone(source), limit: 50 },
    mapping: structuredClone(mapping),
    via: "mcp" as const,
  };
  const second = { ...first, source: { ...first.source, offset: 50 } };
  const secondGuard = {
    ...guard,
    revisions: ["rev_3", null],
    expected_preview_digest: "c".repeat(64),
  };
  const { client: lbb, seen } = client([
    guardCapability,
    { body: ordinary(first.source, true, 50) },
    { body: ordinary(first.source, false, 50) },
    { body: ordinary(first.source, false, 50) },
    { body: { ...ordinary(second.source, true), guard: secondGuard } },
    { body: ordinary(second.source, false) },
  ]);
  const pending = lbb.evals.examples.previewOrdinaryImport({
    dataset: DS,
    source,
    mapping,
    via: "mcp",
  });
  // Even the capability read must not open a mutation race.
  source.files.reverse();
  mapping.key.from = "changed";
  const plan = await pending;
  assert.deepEqual(
    seen.map((r) => [r.method, r.path]),
    [
      ["GET", "/version"],
      ["POST", "/v1/evals/examples/import"],
    ],
  );
  assert.deepEqual(seen[1]?.body, {
    ...first,
    dry_run: true,
    guard: { mode: "preview" },
  });
  plan.preview.guard.revisions.reverse();
  plan.preview.guard.source_digest = "f".repeat(64);
  plan.preview.guard.expected_preview_digest = "0".repeat(64);
  plan.preview.source.files?.reverse();
  plan.preview.next_offset = 7;
  assert.equal((await plan.confirm()).state, "done");
  await plan.confirm(); // replay exactly, never a new preview
  for (const r of seen.slice(2))
    assert.deepEqual(r.body, { ...first, dry_run: false, guard });
  const following = await plan.previewNext();
  assert.ok(following);
  assert.deepEqual(seen[4]?.body, {
    ...second,
    dry_run: true,
    guard: { mode: "preview", expected_source_digest: guard.source_digest },
  });
  assert.equal(await following.previewNext(), null);
  assert.equal(seen.length, 5);
  await following.confirm();
  assert.deepEqual(seen[5]?.body, {
    ...second,
    dry_run: false,
    guard: secondGuard,
  });
  assert.ok(plan.idempotencyKey);
  for (const r of seen.slice(1)) {
    assert.equal(r.headers["idempotency-key"], plan.idempotencyKey);
    assert.equal(r.query.get("graph"), "plans");
  }
});

test("files stay unpaginated; no new preview or legacy fallback on capability refusal or conflict", async () => {
  const source = { kind: "files" as const, files: ["a", "b"] };
  const request = { dataset: DS, source };
  const old = client([{ body: { capabilities: ["examples_import_v1"] } }]);
  await assert.rejects(
    old.client.evals.examples.previewOrdinaryImport(request),
    (e) =>
      e instanceof LbbCapabilityError &&
      e.capability === "examples_import_guard_v1",
  );
  assert.deepEqual(
    old.seen.map((r) => r.method),
    ["GET"],
  );
  const { client: lbb, seen } = client([
    guardCapability,
    { body: ordinary(source, true) },
    {
      status: 409,
      body: { error: { code: "import_preview_changed", message: "changed" } },
    },
  ]);
  const opts = { idempotencyKey: "explicit" };
  const plan = await lbb.evals.examples.previewOrdinaryImport(request, opts);
  opts.idempotencyKey = "other";
  source.files.reverse();
  assert.equal(await plan.previewNext(), null);
  await assert.rejects(
    plan.confirm(),
    (e) => e instanceof LbbError && e.code === "import_preview_changed",
  );
  assert.deepEqual(
    seen.slice(1).map((r) => r.body?.dry_run),
    [true, false],
  );
  for (const r of seen.slice(1)) {
    assert.equal(r.headers["idempotency-key"], "explicit");
    assert.deepEqual(r.body?.source, { kind: "files", files: ["a", "b"] });
  }
});

test("invalid ordinary inputs do not even read capabilities", async () => {
  const { client: lbb, seen } = client([]);
  for (const source of [
    { kind: "files", files: Array(51).fill(SHA) },
    { kind: "files", offset: 0, files: [SHA] },
    { kind: "files", limit: 1, files: [SHA] },
    { kind: "jsonl", file: SHA, limit: 51 },
    { kind: "dataset", dataset: DS, offset: 2 },
    { kind: "archive", offset: -1 },
    { kind: "unknown" },
    { kind: "synthetic_routes" },
    { kind: "reviews" },
  ]) {
    await assert.rejects(
      lbb.evals.examples.previewOrdinaryImport(
        { dataset: DS, source } as EvalOrdinaryImportRequest,
        { idempotencyKey: "k" },
      ),
    );
  }
  for (const opts of [
    { idempotencyKey: " " },
    { expectedSourceDigest: "A".repeat(64) },
  ])
    await assert.rejects(
      lbb.evals.examples.previewOrdinaryImport(
        { dataset: DS, source: { kind: "archive", file: SHA } },
        opts,
      ),
    );
  assert.equal(seen.length, 0);
});

test("a valid guard for more rows than requested cannot be approved", async () => {
  const source = { kind: "jsonl" as const, file: SHA, limit: 1 };
  const { client: lbb, seen } = client([
    guardCapability,
    { body: ordinary(source, true) },
  ]);
  await assert.rejects(
    lbb.evals.examples.previewOrdinaryImport({ dataset: DS, source }),
    /confirmation guard/,
  );
  assert.deepEqual(
    seen.slice(1).map((r) => r.body?.dry_run),
    [true],
  );
});

test("ordinary confirmation requires the complete valid guard for the requested window", async () => {
  const source = {
    kind: "dataset" as const,
    dataset: "source",
    offset: 50,
    limit: 2,
  };
  const base = ordinary(source, true);
  for (const override of [
    { guard: undefined },
    { guard: null },
    { guard: { mode: "preview" } },
    { guard: { ...guard, source_digest: undefined } },
    { guard: { ...guard, expected_preview_digest: "a".repeat(64) + "\n" } },
    { guard: { ...guard, revisions: [false, null] } },
    { guard: { ...guard, revisions: [null] } },
    { guard: { ...guard, revisions: Array(51).fill(null) } },
    { guard: { ...guard, source_digest: "d".repeat(64) } },
    { dataset: "other" },
    { dry_run: false },
    { source: { ...source, offset: 0 } },
    { next_offset: 50 },
  ]) {
    const { client: lbb, seen } = client([
      guardCapability,
      { body: { ...base, ...override } },
    ]);
    await assert.rejects(
      lbb.evals.examples.previewOrdinaryImport(
        { dataset: DS, source },
        {
          idempotencyKey: "original",
          expectedSourceDigest: guard.source_digest,
        },
      ),
      /ordinary import/,
    );
    assert.deepEqual(seen[1]?.body?.guard, {
      mode: "preview",
      expected_source_digest: guard.source_digest,
    });
    assert.deepEqual(
      seen.map((r) => r.method),
      ["GET", "POST"],
    );
    assert.equal(seen[1]?.body?.dry_run, true);
  }
});

const routesAnswer: EvalSyntheticRoutesImported = {
  object: "example_import",
  id: "imp_routes",
  dataset: DS,
  dry_run: true,
  state: "dry_run",
  source: { kind: "synthetic_routes", seed: 0xffffffff, per_route: 8 },
  mapping: {},
  counts: { total: 48, read: 48, created: 48, updated: 0, unchanged: 0 },
  generation: { recipe: "route/1", model_calls: 0, review_required: true },
  sample: Array.from({ length: 6 }, (_, index) => ({
    key: `scene-${index}`,
    status: "todo",
    independence: `scene-${index}`,
    slots: [
      { name: "state", text: "Fictional town" },
      { name: "instructions", text: "Find the station" },
    ],
    annotations: [],
  })),
  rights: { origin: "synthetic", trainable_by_default: false },
};

test("synthetic routes send a seed, not examples, graph, labels or model input", async () => {
  const done = { ...routesAnswer, state: "done", dry_run: false };
  const { client: lbb, seen } = client([
    { body: routesAnswer },
    { body: done },
    {
      body: { ...done, counts: { ...done.counts, created: 0, unchanged: 48 } },
    },
  ]);
  const plan = await lbb.evals.examples.previewSyntheticRoutes({
    dataset: DS,
    seed: 0xffffffff,
    per_route: 8,
    via: "mcp",
  });
  const body = { dataset: DS, source: routesAnswer.source, via: "mcp" };
  assert.deepEqual(
    seen.map((r) => r.body),
    [{ ...body, dry_run: true }],
  );
  assert.equal(plan.preview.sample.length, 6);
  assert.equal(plan.preview.sample[0]?.status, "todo");
  assert.deepEqual(plan.preview.generation, routesAnswer.generation);
  plan.preview.source.seed = 0;
  assert.equal((await plan.confirm()).counts.created, 48);
  assert.equal((await plan.confirm()).counts.unchanged, 48);
  assert.deepEqual(
    seen.slice(1).map((r) => r.body),
    Array(2).fill({ ...body, dry_run: false }),
  );
  assert.ok(seen[0]?.headers["idempotency-key"]);
  assert.equal(new Set(seen.map((r) => r.headers["idempotency-key"])).size, 1);
});

test("review imports refuse invalid bounds and the ordinary write path before any request", async () => {
  const { client: lbb, seen } = client([]);
  for (const [seed, per_route] of [
    [-1, 1],
    [2 ** 32, 1],
    [1.5, 1],
    [0, 0],
    [1, 9],
    [1, 1.5],
  ]) {
    await assert.rejects(
      lbb.evals.examples.previewSyntheticRoutes({
        dataset: DS,
        seed,
        per_route,
      }),
      RangeError,
    );
  }
  for (const extra of [{ graph: "other" }, { labels: { pick: "gold" } }]) {
    const request = { dataset: DS, seed: 7, per_route: 1, ...extra };
    await assert.rejects(
      lbb.evals.examples.previewSyntheticRoutes(request),
      TypeError,
    );
  }
  assert.deepEqual(
    Object.getOwnPropertyNames(Object.getPrototypeOf(lbb.evals.examples))
      .filter((name) => name.startsWith("preview"))
      .sort(),
    ["previewOrdinaryImport", "previewSyntheticRoutes"],
  );
  for (const kind of ["unknown", "synthetic_routes"] as const) {
    await assert.rejects(
      // @ts-expect-error Untyped clients must not send these via the ordinary write path either.
      lbb.evals.examples.importExamples({ dataset: DS, source: { kind } }),
      /unsupported ordinary import source/,
    );
  }
  assert.deepEqual(seen, []);
});

test("a mismatched source echo never yields a confirmation", async () => {
  const { client: lbb, seen } = client([{ body: routesAnswer }]);
  await assert.rejects(
    lbb.evals.examples.previewSyntheticRoutes({
      dataset: DS,
      seed: 1,
      per_route: 8,
    }),
    /unexpected/,
  );
  assert.deepEqual(
    seen.map((r) => r.body?.dry_run),
    [true],
  );
});

test("preview leaves the server gates and conflicts intact", async () => {
  const refusal = (status: number, code: string) => ({
    status,
    body: {
      error: { type: "invalid_request_error", code, message: "refused" },
    },
  });
  const { client: lbb, seen } = client([
    refusal(400, "import_source_unsupported"),
    refusal(409, "examples_not_enabled"),
    { body: routesAnswer },
    refusal(409, "example_rev_mismatch"),
  ]);
  const preview = () =>
    lbb.evals.examples.previewSyntheticRoutes({
      dataset: DS,
      seed: routesAnswer.source.seed,
      per_route: routesAnswer.source.per_route,
    });
  const code = (expected: string) => (e: unknown) =>
    e instanceof LbbError && e.code === expected;
  await assert.rejects(preview(), code("import_source_unsupported"));
  await assert.rejects(preview(), code("examples_not_enabled"));
  const plan = await preview();
  await assert.rejects(plan.confirm(), code("example_rev_mismatch"));
  assert.deepEqual(
    seen.map((r) => r.body?.dry_run),
    [true, true, true, false],
  );
});

test("an import source the server does not read is a 400 with its code", async () => {
  const { client: lbb } = client([
    {
      status: 400,
      body: {
        error: {
          type: "invalid_request_error",
          code: "import_source_unsupported",
          message: "the import source `query` is not read yet",
          param: "source",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.examples.importExamples({
      dataset: DS,
      source: { kind: "query" },
    }),
    (error: unknown) =>
      error instanceof LbbError &&
      error.code === "import_source_unsupported" &&
      error.param === "source",
  );
});
