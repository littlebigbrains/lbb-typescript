import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { LbbClient, LbbError, type FetchLike } from "./client.js";
import {
  SANDBOX_GPU_TEMPLATE,
  SandboxBalanceError,
  SandboxCapacityUnavailableError,
  SandboxEgressNotAvailableError,
  SandboxGpuBusyError,
  SandboxGpuError,
  SandboxGpuNotEnabledError,
  SandboxResumeNotSupportedError,
  SandboxStartError,
  type Sandbox,
  type SandboxGpuOptionList,
  type SandboxStartProgress,
} from "./sandboxes.js";

// GPU sandboxes: the create fields, the answer fields, the wait for `running`, `gpuOptions` and the typed
// refusals. The stand-in answers the way the wire contract of the GPU sandbox says (plan G1a): a create
// answers `starting`, a read answers the next step of the script, and the refusals carry their codes.

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

interface Reply {
  status?: number;
  body: unknown;
}

const GPU_OPTIONS: SandboxGpuOptionList = {
  object: "list",
  data: [
    {
      type: "RTX 4090",
      memory_gb: 24,
      price: { per_hour: { amount: 0.89, currency: "eur" } },
      regions: [
        { id: "EU-RO-1", stock: "high" },
        { id: "EU-CZ-1", stock: "none" },
      ],
    },
  ],
};

/** A GPU sandbox record as the server answers it. */
function gpuRecord(
  id: string,
  status: Sandbox["status"],
  extra: Record<string, unknown> = {},
): Sandbox {
  return {
    id,
    object: "sandbox",
    created: 1_793_174_400,
    status,
    kind: "sandbox",
    template: { id: "sbt_lbb_python_gpu", name: SANDBOX_GPU_TEMPLATE },
    limits: {
      vcpus: 8,
      memory_mib: 32_768,
      disk_mib: 20_480,
    },
    network: true,
    network_mode: "supplier_open",
    backend: "runpod",
    gpu: { type: "RTX 4090", count: 1 },
    region: "EU-RO-1",
    price: { per_hour: { amount: 0.89, currency: "eur" } },
    resumable: false,
    cost: {
      settled_micro_usd: 0,
      estimate_micro_usd: 0,
      open_micro_usd: 0,
      so_far: { amount: 0, currency: "eur" },
      max: { amount: 2, currency: "eur" },
    },
    auto_stop_seconds: 900,
    expires_at: 1_793_188_800,
    owner: null,
    created_by: "key:test",
    usage: { vcpu_seconds: 0, memory_gib_seconds: 0, disk_gib_seconds: 0 },
    metadata: {},
    ...extra,
  } as unknown as Sandbox;
}

/**
 * A stand-in whose answers a test scripts: a queue for each `METHOD path`, the last answer repeating. A route
 * without a script answers 404.
 */
function host(script: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const position = new Map<string, number>();
  const fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(init?.headers ?? {}))
      headers[key.toLowerCase()] = String(value);
    const rawBody = init?.body;
    const call: Call = {
      method: init?.method ?? "GET",
      path: parsed.pathname,
      query: parsed.searchParams,
      headers,
      body:
        typeof rawBody === "string" && rawBody.length > 0
          ? (JSON.parse(rawBody) as Record<string, unknown>)
          : undefined,
    };
    calls.push(call);
    const key = `${call.method} ${call.path}`;
    const replies = script[key];
    const reply: Reply =
      replies === undefined
        ? {
            status: 404,
            body: { error: { code: "unknown_route", message: key } },
          }
        : replies[Math.min(position.get(key) ?? 0, replies.length - 1)];
    position.set(key, (position.get(key) ?? 0) + 1);
    const status = reply.status ?? 200;
    const text = JSON.stringify(reply.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => "application/json" },
      text: async () => text,
      arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    };
  };
  return { fetch, calls };
}

function clientOf(fetch: FetchLike) {
  return new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    retryDelayMs: 0,
  });
}

const refusal = (
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Reply => ({
  status,
  body: {
    error: {
      type: "invalid_request_error",
      code,
      message,
      ...(details ? { details } : {}),
    },
  },
});

const GPU_CALL = {
  gpu: "RTX 4090",
  maxEur: 2,
  networkMode: "supplier_open",
  maxRetries: 0,
  pollMs: 1,
} as const;

test("gpuOptions reads the live catalog and keeps every field of the answer", async () => {
  const stand = host({
    "GET /v1/sandboxes/gpu-options": [{ body: GPU_OPTIONS }],
  });
  const options = await clientOf(stand.fetch).sandboxes.gpuOptions();
  assert.deepEqual(options, GPU_OPTIONS);
  assert.equal(options.data[0].price.per_hour.amount, 0.89);
  assert.equal(options.data[0].regions[0].stock, "high");
  assert.equal(stand.calls.length, 1);
  assert.equal(stand.calls[0].method, "GET");
});

test("gpuOptions wraps a bare list in the envelope of every other list", async () => {
  const stand = host({
    "GET /v1/sandboxes/gpu-options": [{ body: GPU_OPTIONS.data }],
  });
  const options = await clientOf(stand.fetch).sandboxes.gpuOptions();
  assert.deepEqual(options, { object: "list", data: GPU_OPTIONS.data });
});

test("gpuOptions on an environment without GPU sandboxes throws SandboxGpuNotEnabledError", async () => {
  const stand = host({
    "GET /v1/sandboxes/gpu-options": [
      refusal(
        409,
        "sandbox_gpu_not_enabled",
        "GPU sandboxes are not enabled for this environment.",
      ),
    ],
  });
  await assert.rejects(
    clientOf(stand.fetch).sandboxes.gpuOptions({ maxRetries: 0 }),
    (error: unknown) =>
      error instanceof SandboxGpuNotEnabledError &&
      error.code === "sandbox_gpu_not_enabled",
  );
});

test("gpu makes the sandbox with the template, the cap, the consent and a key, and waits for running with progress", async () => {
  const stand = host({
    "POST /v1/sandboxes": [
      {
        body: gpuRecord("sbx_gpu1", "starting", {
          status_detail: "pulling_image",
        }),
      },
    ],
    "GET /v1/sandboxes/get": [
      {
        body: gpuRecord("sbx_gpu1", "starting", {
          status_detail: "pulling_image",
        }),
      },
      {
        body: gpuRecord("sbx_gpu1", "starting", {
          status_detail: "connecting",
        }),
      },
      { body: gpuRecord("sbx_gpu1", "running") },
    ],
  });
  const steps: SandboxStartProgress[] = [];
  const sandbox = await clientOf(stand.fetch).sandboxes.gpu({
    ...GPU_CALL,
    region: "EU-RO-1",
    diskMib: 20_480,
    onProgress: (step) => steps.push(step),
  });
  const [create, ...reads] = stand.calls;
  assert.equal(create.method, "POST");
  assert.equal(create.path, "/v1/sandboxes");
  assert.deepEqual(create.body, {
    template: "lbb/python-gpu",
    limits: { gpu: { type: "RTX 4090", count: 1 }, disk_mib: 20_480 },
    region: "EU-RO-1",
    max_eur: 2,
    network_mode: "supplier_open",
  });
  assert.match(create.headers["idempotency-key"] ?? "", /\S/);
  // The reads of the wait carry no key and ask for this sandbox.
  assert.equal(reads.length, 3);
  for (const read of reads) {
    assert.equal(read.path, "/v1/sandboxes/get");
    assert.equal(read.query.get("id"), "sbx_gpu1");
    assert.equal(read.headers["idempotency-key"], undefined);
  }
  // Progress: the create's answer, each change, then running. A repeat of the same step is not heard twice.
  assert.deepEqual(
    steps.map((step) => [step.status, step.detail]),
    [
      ["starting", "pulling_image"],
      ["starting", "connecting"],
      ["running", undefined],
    ],
  );
  assert.equal(sandbox.id, "sbx_gpu1");
  assert.equal(sandbox.record.status, "running");
  // The answer fields are typed and read as they are.
  assert.equal(sandbox.record.backend, "runpod");
  assert.deepEqual(sandbox.record.gpu, { type: "RTX 4090", count: 1 });
  assert.equal(sandbox.record.region, "EU-RO-1");
  assert.equal(sandbox.record.price?.per_hour.amount, 0.89);
  assert.equal(sandbox.record.cost?.max?.amount, 2);
  assert.equal(sandbox.record.cost?.so_far?.currency, "eur");
  assert.equal(sandbox.record.resumable, false);
  assert.equal(sandbox.record.network_mode, "supplier_open");
});

test("gpu sends the key the caller gives, so a second call finds the same sandbox", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu1", "running") }],
  });
  const client = clientOf(stand.fetch);
  await client.sandboxes.gpu({ ...GPU_CALL, idempotencyKey: "train-7" });
  await client.sandboxes.gpu({ ...GPU_CALL, idempotencyKey: "train-7" });
  assert.deepEqual(
    stand.calls.map((call) => call.headers["idempotency-key"]),
    ["train-7", "train-7"],
  );
});

test("gpu refuses a call without the type, the cap or the consent before any request", async () => {
  const stand = host({});
  const sandboxes = clientOf(stand.fetch).sandboxes;
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...GPU_CALL, gpu: "" }, /gpu is required/],
    [{ ...GPU_CALL, maxEur: undefined }, /maxEur is required/],
    [{ ...GPU_CALL, maxEur: 0 }, /maxEur is required/],
    [{ ...GPU_CALL, maxEur: Number.NaN }, /maxEur is required/],
    [{ ...GPU_CALL, networkMode: undefined }, /networkMode is required/],
    [{ ...GPU_CALL, networkMode: "closed" }, /networkMode is required/],
  ];
  for (const [spec, message] of bad)
    await assert.rejects(
      sandboxes.gpu(spec as unknown as Parameters<typeof sandboxes.gpu>[0]),
      message,
    );
  assert.equal(stand.calls.length, 0);
});

test("a GPU start that fails throws SandboxStartError with the record and the next step", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu2", "starting") }],
    "GET /v1/sandboxes/get": [
      {
        body: gpuRecord("sbx_gpu2", "failed", {
          status_reason: "start_timeout",
        }),
      },
    ],
  });
  await assert.rejects(
    clientOf(stand.fetch).sandboxes.gpu(GPU_CALL),
    (error: unknown) => {
      assert.ok(error instanceof SandboxStartError);
      assert.equal(error.reason, "ended");
      assert.equal(error.sandbox.status, "failed");
      assert.match(error.message, /did not start: failed \(start_timeout\)/);
      assert.match(error.nextStep, /cost\.so_far/);
      assert.match(error.nextStep, /gpuOptions\(\)/);
      assert.match(error.nextStep, /new idempotency key/);
      return true;
    },
  );
});

test("a wait that runs out says that the sandbox still costs money and how to end it", async () => {
  const stand = host({
    "POST /v1/sandboxes": [
      {
        body: gpuRecord("sbx_gpu3", "starting", {
          status_detail: "pulling_image",
        }),
      },
    ],
    "GET /v1/sandboxes/get": [
      {
        body: gpuRecord("sbx_gpu3", "starting", {
          status_detail: "pulling_image",
        }),
      },
    ],
  });
  await assert.rejects(
    clientOf(stand.fetch).sandboxes.gpu({ ...GPU_CALL, maxWaitMs: 30 }),
    (error: unknown) => {
      assert.ok(error instanceof SandboxStartError);
      assert.equal(error.reason, "timeout");
      assert.match(error.message, /still starting and costs money/);
      assert.match(error.nextStep, /retrieve\("sbx_gpu3"\)/);
      assert.match(error.nextStep, /delete\("sbx_gpu3"\)/);
      return true;
    },
  );
});

test("an error thrown by the progress callback does not stop the wait", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu4", "starting") }],
    "GET /v1/sandboxes/get": [{ body: gpuRecord("sbx_gpu4", "running") }],
  });
  const sandbox = await clientOf(stand.fetch).sandboxes.gpu({
    ...GPU_CALL,
    onProgress: () => {
      throw new Error("the callback broke");
    },
  });
  assert.equal(sandbox.record.status, "running");
});

test("a wait that is aborted stops and leaves the sandbox", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu5", "starting") }],
    "GET /v1/sandboxes/get": [{ body: gpuRecord("sbx_gpu5", "starting") }],
  });
  const controller = new AbortController();
  const waiting = clientOf(stand.fetch).sandboxes.gpu({
    ...GPU_CALL,
    signal: controller.signal,
    onProgress: () => controller.abort(),
  });
  await assert.rejects(waiting);
  assert.equal(
    stand.calls.some((call) => call.method === "DELETE"),
    false,
  );
});

test("create with a GPU limit sends it, and a create with none sends no GPU field", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu6", "starting") }],
  });
  const sandboxes = clientOf(stand.fetch).sandboxes;
  const handle = await sandboxes.create({
    template: "lbb/python-gpu",
    limits: { gpu: { type: "RTX 4090" } },
    maxEur: 1.5,
    networkMode: "supplier_open",
  });
  assert.equal(handle.record.status, "starting");
  assert.deepEqual(stand.calls[0].body, {
    template: "lbb/python-gpu",
    limits: { gpu: { type: "RTX 4090", count: 1 } },
    max_eur: 1.5,
    network_mode: "supplier_open",
  });
  await sandboxes.create({ template: "lbb/python", limits: { vcpus: 2 } });
  assert.deepEqual(stand.calls[1].body, {
    template: "lbb/python",
    limits: { vcpus: 2 },
  });
});

test("a GPU create that the balance refuses throws a SandboxBalanceError about the cap", async () => {
  const stand = host({
    "POST /v1/sandboxes": [
      {
        status: 402,
        body: {
          error: {
            type: "quota_error",
            code: "balance_insufficient",
            message: "the prepaid balance does not cover this sandbox",
            details: {
              balance_eur: 0.5,
              max_eur: 2,
              short_eur: 1.5,
              currency: "eur",
            },
          },
        },
      },
    ],
  });
  await assert.rejects(
    clientOf(stand.fetch).sandboxes.gpu(GPU_CALL),
    (error: unknown) => {
      assert.ok(error instanceof SandboxBalanceError);
      assert.ok(error instanceof LbbError);
      assert.equal(error.status, 402);
      assert.equal(error.scope, "cap");
      assert.equal(error.required, 2);
      assert.equal(error.shortfall, 1.5);
      assert.match(
        error.message,
        /^Your prepaid balance is short by €1\.50 for the cap of this GPU sandbox \(balance €0\.50, needed €2\.00\)\. Top up at https:\/\/cloud\.littlebigbrain\.com\//,
      );
      return true;
    },
  );
});

const REFUSALS: Array<{
  status: number;
  code: string;
  type: new (source: LbbError) => SandboxGpuError;
  next: RegExp;
}> = [
  {
    status: 409,
    code: "sandbox_gpu_not_enabled",
    type: SandboxGpuNotEnabledError,
    next: /Ask an owner of the environment, or LBB/,
  },
  {
    status: 409,
    code: "sandbox_gpu_busy",
    type: SandboxGpuBusyError,
    next: /one GPU job|already runs a GPU job/,
  },
  {
    status: 503,
    code: "sandbox_capacity_unavailable",
    type: SandboxCapacityUnavailableError,
    next: /gpuOptions\(\)[^]*under a new idempotency key/,
  },
  {
    status: 409,
    code: "sandbox_egress_not_available",
    type: SandboxEgressNotAvailableError,
    next: /networkMode: "supplier_open"/,
  },
];

for (const expected of REFUSALS) {
  test(`a GPU create answered ${expected.status} ${expected.code} throws its own error with a next step`, async () => {
    const stand = host({
      "POST /v1/sandboxes": [
        refusal(expected.status, expected.code, "The server's sentence."),
      ],
    });
    await assert.rejects(
      clientOf(stand.fetch).sandboxes.gpu(GPU_CALL),
      (error: unknown) => {
        assert.ok(error instanceof expected.type, String(error));
        assert.ok(error instanceof SandboxGpuError);
        assert.ok(error instanceof LbbError);
        assert.equal(error.status, expected.status);
        assert.equal(error.code, expected.code);
        assert.match(error.nextStep, expected.next);
        assert.ok(error.message.startsWith("The server's sentence. "));
        assert.ok(error.message.endsWith(error.nextStep));
        return true;
      },
    );
  });
}

test("a next step that the server sends wins, and is not said twice", async () => {
  const stand = host({
    "POST /v1/sandboxes": [
      refusal(
        409,
        "sandbox_gpu_busy",
        "A GPU job runs. Wait for sbx_other to end.",
        { next_step: "Wait for sbx_other to end." },
      ),
    ],
  });
  await assert.rejects(
    clientOf(stand.fetch).sandboxes.gpu(GPU_CALL),
    (error: unknown) => {
      assert.ok(error instanceof SandboxGpuBusyError);
      assert.equal(error.nextStep, "Wait for sbx_other to end.");
      assert.equal(error.message, "A GPU job runs. Wait for sbx_other to end.");
      return true;
    },
  );
});

test("a create with no GPU keeps the plain error of 503 sandbox_capacity_unavailable and 409 sandbox_egress_not_available", async () => {
  for (const [status, code] of [
    [503, "sandbox_capacity_unavailable"],
    [409, "sandbox_egress_not_available"],
  ] as const) {
    const stand = host({
      "POST /v1/sandboxes": [refusal(status, code, "no network")],
    });
    await assert.rejects(
      clientOf(stand.fetch).sandboxes.create({
        network: true,
        maxRetries: 0,
      }),
      (error: unknown) => {
        assert.ok(error instanceof LbbError);
        assert.equal(error.constructor, LbbError);
        assert.equal(error.code, code);
        assert.equal(error.message, "no network");
        return true;
      },
    );
  }
});

test("a resume of a GPU sandbox throws SandboxResumeNotSupportedError, from the namespace and from the handle", async () => {
  const stand = host({
    "POST /v1/sandboxes/resume": [
      refusal(
        409,
        "sandbox_resume_not_supported",
        "A GPU sandbox cannot resume.",
      ),
    ],
  });
  const sandboxes = clientOf(stand.fetch).sandboxes;
  const check = (error: unknown) => {
    assert.ok(error instanceof SandboxResumeNotSupportedError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "sandbox_resume_not_supported");
    assert.match(error.nextStep, /files\.keep/);
    assert.match(error.nextStep, /make a new GPU sandbox/);
    return true;
  };
  await assert.rejects(sandboxes.resume("sbx_gpu1"), check);
  await assert.rejects(
    sandboxes.handle(gpuRecord("sbx_gpu1", "destroyed")).resume(),
    check,
  );
});

test("run refuses a GPU before any request, because a lost run would go again with a new GPU", async () => {
  const stand = host({});
  const sandboxes = clientOf(stand.fetch).sandboxes;
  await assert.rejects(
    sandboxes.run({
      code: "def run(input, config): return 1",
      limits: { gpu: { type: "RTX 4090" } },
    }),
    TypeError,
  );
  await assert.rejects(sandboxes.run({ code: "x", maxEur: 2 }), TypeError);
  assert.equal(stand.calls.length, 0);
});

test("scoped waits for a GPU sandbox to run before the block, and deletes it after", async () => {
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu7", "starting") }],
    "GET /v1/sandboxes/get": [{ body: gpuRecord("sbx_gpu7", "running") }],
    "DELETE /v1/sandboxes": [{ body: gpuRecord("sbx_gpu7", "destroying") }],
  });
  const seen: string[] = [];
  await clientOf(stand.fetch).sandboxes.scoped(
    {
      template: "lbb/python-gpu",
      limits: { gpu: { type: "RTX 4090" } },
      maxEur: 2,
      networkMode: "supplier_open",
      pollMs: 1,
    },
    async (sandbox) => {
      seen.push(sandbox.record.status);
    },
  );
  assert.deepEqual(seen, ["running"]);
  assert.deepEqual(
    stand.calls.map((call) => `${call.method} ${call.path}`),
    ["POST /v1/sandboxes", "GET /v1/sandboxes/get", "DELETE /v1/sandboxes"],
  );
});

test("a handle that waits on a sandbox that is running answers at once", async () => {
  const stand = host({});
  const handle = clientOf(stand.fetch).sandboxes.handle(
    gpuRecord("sbx_gpu8", "running"),
  );
  const record = await handle.waitRunning();
  assert.equal(record.id, "sbx_gpu8");
  assert.equal(stand.calls.length, 0);
});

test("a handle that waits on a sandbox that ended throws SandboxStartError at once", async () => {
  const stand = host({});
  const handle = clientOf(stand.fetch).sandboxes.handle(
    gpuRecord("sbx_gpu9", "lost", { status_reason: "host_lost" }),
  );
  await assert.rejects(
    handle.waitRunning(),
    (error: unknown) =>
      error instanceof SandboxStartError && error.reason === "ended",
  );
  assert.equal(stand.calls.length, 0);
});

// ---- the examples of the guide, run ---------------------------------------------------

/** A page of the public docs, found in an ancestor of the working directory. */
function page(name: string): string | undefined {
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, "docs-site/src/content/docs", name);
    if (existsSync(candidate)) return readFileSync(candidate, "utf8");
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The guide "Train and debug a model on a GPU from Claude Code". */
const guide = () => page("guides/train-on-a-gpu-sandbox.mdx");

const AsyncFunction = Object.getPrototypeOf(async () => undefined)
  .constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

test("the TypeScript example of the GPU guide runs against the client as written", async (t) => {
  const text = guide();
  if (text === undefined) {
    t.skip("the guide is not in this checkout");
    return;
  }
  const block = /```ts\n([^]*?)```/g;
  const source = [...text.matchAll(block)]
    .map((match) => match[1])
    .find((code) => code.includes("lbb.sandboxes.gpu("));
  assert.ok(source, "the guide has a TypeScript example of sandboxes.gpu");
  const command = (status: string, exitCode: number, stderr = "") => ({
    id: "cmd_0000000000001",
    object: "sandbox_command",
    sandbox: "sbx_gpu1",
    status,
    exit_code: exitCode,
    stdout: { bytes: 0, truncated_bytes: 0, tail: "epoch 4 loss 0.1000" },
    stderr: { bytes: stderr.length, truncated_bytes: 0, tail: stderr },
  });
  const stand = host({
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu1", "running") }],
    "PUT /v1/sandboxes/files/content": [
      {
        body: {
          object: "sandbox_file",
          path: "/workspace/train.py",
          type: "file",
          bytes: 1,
          modified: 1_793_174_400,
        },
      },
    ],
    "POST /v1/sandboxes/commands": [
      { body: command("exited", 1, "RuntimeError: Expected all tensors") },
      { body: command("exited", 0) },
      { body: command("exited", 0) },
    ],
    "POST /v1/files": [{ body: { created: true } }],
    "POST /v1/sandboxes/stop": [{ body: gpuRecord("sbx_gpu1", "destroyed") }],
  });
  const output: unknown[][] = [];
  const quiet = { log: (...values: unknown[]) => output.push(values) };
  const run = new AsyncFunction(
    "lbb",
    "script",
    "fixedScript",
    "console",
    source,
  );
  await run(clientOf(stand.fetch), "print(1)", "print(2)", quiet);
  assert.deepEqual(
    stand.calls.map((call) => `${call.method} ${call.path}`),
    [
      "POST /v1/sandboxes",
      "PUT /v1/sandboxes/files/content",
      "POST /v1/sandboxes/commands",
      "PUT /v1/sandboxes/files/content",
      "POST /v1/sandboxes/commands",
      "POST /v1/files",
      "POST /v1/files",
      "POST /v1/sandboxes/stop",
    ],
  );
  assert.equal(stand.calls[0].body?.max_eur, 1);
  assert.equal(stand.calls[0].body?.network_mode, "supplier_open");
  assert.equal(stand.calls[0].headers["idempotency-key"], "train-demo-1");
  assert.equal(stand.calls[5].query.get("source_path"), "train.py");
  assert.equal(stand.calls[6].query.get("source_path"), "metrics.json");
  assert.equal(stand.calls[5].query.get("graph"), "main");
  // The script reads the error of the first run, then the output of the second.
  assert.match(String(output[1][1]), /RuntimeError/);
  assert.match(String(output[2][1]), /epoch 4/);
});

test("the TypeScript example of the SDK page runs against the client as written", async (t) => {
  const text = page("sdks/typescript.mdx");
  if (text === undefined) {
    t.skip("the docs are not in this checkout");
    return;
  }
  const source = [...text.matchAll(/```ts\n([^]*?)```/g)]
    .map((match) => match[1])
    .find((code) => code.includes("lbb.sandboxes.gpuOptions()"));
  assert.ok(source, "the SDK page has a TypeScript example of GPU sandboxes");
  const stand = host({
    "GET /v1/sandboxes/gpu-options": [{ body: GPU_OPTIONS }],
    "POST /v1/sandboxes": [{ body: gpuRecord("sbx_gpu1", "running") }],
    "POST /v1/sandboxes/commands": [
      {
        body: {
          id: "cmd_0000000000001",
          status: "exited",
          exit_code: 0,
          stdout: { bytes: 0, truncated_bytes: 0, tail: "" },
          stderr: { bytes: 0, truncated_bytes: 0, tail: "" },
        },
      },
    ],
    "POST /v1/sandboxes/stop": [{ body: gpuRecord("sbx_gpu1", "destroyed") }],
  });
  const run = new AsyncFunction("lbb", "console", source);
  await run(clientOf(stand.fetch), { log: () => undefined });
  assert.deepEqual(
    stand.calls.map((call) => `${call.method} ${call.path}`),
    [
      "GET /v1/sandboxes/gpu-options",
      "POST /v1/sandboxes",
      "POST /v1/sandboxes/commands",
      "POST /v1/sandboxes/stop",
    ],
  );
  assert.equal(stand.calls[1].body?.limits !== undefined, true);
  assert.deepEqual((stand.calls[1].body?.limits as { gpu: unknown }).gpu, {
    type: "RTX 4090",
    count: 1,
  });
});
