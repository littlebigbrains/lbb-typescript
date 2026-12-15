// Sandboxes (`/v1/sandboxes*`): isolated code runs. A sandbox is a VM-like
// workspace with a disk. It has network (HTTPS to public hosts, through a proxy)
// when `network` says so, or when it says nothing and the server gives network by
// default; the sandbox, its template or the environment can turn it off. LBB keeps
// the records of what ran, on which inputs, with which result.
//
// One resource on three levels in this SDK, and the same records on each:
//
//   L1  `sandboxes.run({ code, input })`           one call, the sandbox is destroyed after
//   L2  `sandboxes.run({ template, input })`       a saved template names the code and limits
//   L3  `sandboxes.scoped(spec, fn)`, `create(spec)` the resource API: files, commands, stop, resume
//
// (Level 4, `ctx.sandboxes` in a workflow handler, is not in this SDK yet.)
//
// A GPU sandbox is the same resource with a GPU (`sandboxes.gpu({ gpu, maxEur,
// networkMode })`): the call names a price cap and accepts the supplier's open
// network, and it waits until the sandbox runs. `sandboxes.gpuOptions()` lists the
// GPU types, their prices and their stock.
//
// Every call that runs code carries an `Idempotency-Key`, which the SDK makes
// when the caller gives none, so a retry after a `5xx` or a lost connection
// answers the same record and never runs the code twice.
import type { LbbClient } from "./client.js";
import { LbbError, sleep, type CallOptions } from "./transport.js";
import type { Schemas } from "./types.js";

/**
 * A sandbox record: its status, template, limits, owner, usage and (for an L1 run) its `run`. A retrieve
 * also measures `usage` (read it only when `usage.state` is `"measured"`), `cost` and the times of the
 * latest run (`started_ms`, `ready_ms`, `ended_ms`, `create_to_ready_ms`); every other answer says
 * `usage.state: "not_read"`. Once the latest run has ended, a retrieve also has `machine`: how the run ended
 * (`end_reason`, with `"oom"` for a VM the kernel of the host killed for memory), its `billed_ms`, and what
 * the host measured of the machine (`cpu_time_ms`, `peak_memory_bytes`, `memory_limit_bytes`, `oom_kills`,
 * `exit_code`, `exit_signal`). A figure that the host did not measure is absent, never a zero.
 */
export type Sandbox = Schemas["Sandbox"];
/** A command record: its status, exit code, output tails and (for a `run`) its `result`. */
export type SandboxCommand = Schemas["SandboxCommand"];
/** A saved template version, or a base template (`lbb/python`, `lbb/node`, `lbb/shell`, `lbb/ocr`). */
export type SandboxTemplate = Schemas["SandboxTemplate"];
/** A file or directory of a sandbox's `/workspace`. */
export type SandboxFile = Schemas["SandboxFile"];
/** One page of a command's output, by byte offset. */
export type SandboxLog = Schemas["SandboxLog"];
/** One page of sandboxes. */
export type SandboxList = Schemas["SandboxList"];
/** One page of commands. */
export type SandboxCommandList = Schemas["SandboxCommandList"];
/** One page of workspace entries. */
export type SandboxFileList = Schemas["SandboxFileList"];
/** One page of templates. */
export type SandboxTemplateList = Schemas["SandboxTemplateList"];
/** Where a command stands. */
export type SandboxCommandStatus = Schemas["SandboxCommandStatus"];
/** Where a sandbox stands: `starting`, `running`, `stopping`, `stopped`, `destroying`, `destroyed`, `failed` or `lost`. */
export type SandboxStatus = Schemas["SandboxStatus"];
/** The GPU of a sandbox: its `type` and `count` (always 1). */
export type SandboxGpu = Schemas["SandboxGpu"];
/** One GPU type a sandbox can have: its memory, the price of an hour and the stock of each region. */
export type SandboxGpuOption = Schemas["SandboxGpuOption"];
/** The answer of `gpuOptions`. */
export type SandboxGpuOptionList = Schemas["SandboxGpuOptionList"];
/** An amount with its currency (`eur` with VAT, or `usd` before tax): the currency of your prepaid balance. */
export type SandboxMoney = Schemas["Money"];
/**
 * How a sandbox reaches the network besides `network`. `"supplier_open"`: a GPU sandbox runs in a pod of the GPU
 * supplier, whose network is open and cannot be limited by LBB. A GPU create must say it.
 */
export type SandboxNetworkMode = Schemas["SandboxNetworkMode"];

/** The most a `wait_ms` holds the answer of a create, and the SDK's default. */
export const SANDBOX_WAIT_MS_MAX = 30_000;

/** Where a person tops up the prepaid balance that pays for sandboxes: the Sandboxes page of the console. */
export const CONSOLE_TOP_UP_URL =
  "https://cloud.littlebigbrain.com/#/sandboxes";

/** The base template of a GPU sandbox: CUDA, Python, PyTorch and the LBB SDK. */
export const SANDBOX_GPU_TEMPLATE = "lbb/python-gpu";

/**
 * How long `gpu` and `waitRunning` wait for a start by default: 20 minutes. The server ends a GPU start that takes
 * 15 minutes, so a start that fails answers `failed` before this wait ends.
 */
export const SANDBOX_GPU_START_WAIT_MS = 20 * 60_000;

const amountOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * `402 balance_insufficient`: the prepaid balance does not cover the first hour of a sandbox. A start (`create`,
 * `run`, `scoped`) and a `resume` hold one hour of the sandbox's size before anything starts, so nothing was made
 * and nothing was held. Sandboxes and GPUs are paid from the prepaid balance, separate from the plan.
 *
 * A GPU sandbox holds its whole cap (`maxEur`) first, so a GPU start that the balance cannot cover raises the same
 * error, with `scope` `"cap"`: `required` is the cap.
 *
 * It is an `LbbError`, with its `status` (402), `code` (`"balance_insufficient"`) and `details`. It adds the
 * figures in the currency of the account (`currency`: `"eur"` with VAT, `"usd"` before tax): the `balance` that can
 * be spent, the amount the sandbox `required` for its first hour, the `shortfall`, and the `topUpUrl` in the console.
 * Top up, then send the same call again.
 */
export class SandboxBalanceError extends LbbError {
  /** What the balance can spend now. */
  readonly balance?: number;
  /** What the first hour of the sandbox holds back; for a GPU sandbox, its cap. */
  readonly required?: number;
  /** How far the balance is short of `required`. */
  readonly shortfall?: number;
  /** The currency of the three amounts, and of the account's balance. */
  readonly currency: "eur" | "usd";
  /** The console page where the balance is topped up. */
  readonly topUpUrl: string = CONSOLE_TOP_UP_URL;
  /** What `required` is: the `"first_hour"` of a sandbox, or the `"cap"` of a GPU sandbox. */
  readonly scope: "first_hour" | "cap";

  constructor(source: LbbError, scope: "first_hour" | "cap" = "first_hour") {
    super(source.status, source.body, source.error);
    const details = source.details ?? {};
    this.name = "SandboxBalanceError";
    this.scope = scope;
    this.balance = amountOf(details.balance_eur);
    this.required = amountOf(details.max_eur);
    this.shortfall = amountOf(details.short_eur);
    this.currency = details.currency === "usd" ? "usd" : "eur";
    const money = (amount: number): string =>
      `${this.currency === "usd" ? "$" : "€"}${amount.toFixed(2)}`;
    const what =
      scope === "cap"
        ? "the cap of this GPU sandbox"
        : "the first hour of this sandbox";
    const figures =
      this.shortfall !== undefined
        ? ` is short by ${money(this.shortfall)} for ${what}${
            this.balance !== undefined && this.required !== undefined
              ? ` (balance ${money(this.balance)}, needed ${money(this.required)})`
              : ""
          }`
        : ` does not cover ${what}`;
    this.message = `Your prepaid balance${figures}. Top up at ${this.topUpUrl}, then try again.`;
  }
}

/**
 * A refusal of a GPU sandbox call that has a next step. It is an `LbbError` with its `status`, `code` and `details`,
 * and `nextStep`: the server's `details.next_step` when it sends one, else the SDK's own sentence. The message ends
 * with the next step. Each refusal below has its own class, so `instanceof` tells them apart; `code` says the same.
 */
export class SandboxGpuError extends LbbError {
  /** What the caller does next. */
  readonly nextStep: string;

  constructor(source: LbbError, nextStep: string) {
    super(source.status, source.body, source.error);
    this.name = "SandboxGpuError";
    const given = source.details?.next_step;
    this.nextStep =
      typeof given === "string" && given !== "" ? given : nextStep;
    this.message = source.message.includes(this.nextStep)
      ? source.message
      : `${source.message} ${this.nextStep}`;
  }
}

/** `409 sandbox_gpu_not_enabled`: the environment has no GPU sandboxes. Retrying does not help. */
export class SandboxGpuNotEnabledError extends SandboxGpuError {
  constructor(source: LbbError) {
    super(
      source,
      "GPU sandboxes are not on for this environment, so nothing was made. Ask an owner of the environment, or LBB, to turn them on. Retrying does not help.",
    );
    this.name = "SandboxGpuNotEnabledError";
  }
}

/**
 * `409 sandbox_gpu_busy`: the environment runs one GPU job at a time (a GPU sandbox, a detect run or a training run),
 * and one is running. Nothing was made or held.
 */
export class SandboxGpuBusyError extends SandboxGpuError {
  constructor(source: LbbError) {
    super(
      source,
      "This environment already runs a GPU job: a GPU sandbox, a detect run or a training run. Nothing was made. Wait until it ends, or end it, then send the same call again.",
    );
    this.name = "SandboxGpuBusyError";
  }
}

/**
 * `503 sandbox_capacity_unavailable` on a GPU create: the supplier has no free GPU of this type now. Nothing was
 * started and the hold on the balance is given back. The refused sandbox is recorded as `failed`, so send the next try
 * under a new idempotency key.
 */
export class SandboxCapacityUnavailableError extends SandboxGpuError {
  constructor(source: LbbError) {
    super(
      source,
      "The supplier has no free GPU of this type now. Nothing was started and nothing is held. Read gpuOptions() and pick a type or a region with stock, or try again in a few minutes. Send the new call under a new idempotency key: the old key answers the sandbox that failed.",
    );
    this.name = "SandboxCapacityUnavailableError";
  }
}

/** `409 sandbox_resume_not_supported`: a GPU sandbox ends when it is stopped, so it cannot resume. */
export class SandboxResumeNotSupportedError extends SandboxGpuError {
  constructor(source: LbbError) {
    super(
      source,
      "A GPU sandbox ends when you stop it, so it cannot resume. Keep what you need as Files before you stop it (files.keep), then make a new GPU sandbox.",
    );
    this.name = "SandboxResumeNotSupportedError";
  }
}

/**
 * `409 sandbox_egress_not_available` on a GPU create: the create said `network: false`. A GPU sandbox always has
 * the open network of the supplier.
 */
export class SandboxEgressNotAvailableError extends SandboxGpuError {
  constructor(source: LbbError) {
    super(
      source,
      'A GPU sandbox always has the open network of the GPU supplier, and LBB cannot turn it off. Leave out network, and pass networkMode: "supplier_open" to accept it.',
    );
    this.name = "SandboxEgressNotAvailableError";
  }
}

/**
 * Turn the refusals of a call that starts or resumes a sandbox into their classes: `402 balance_insufficient`
 * into a {@link SandboxBalanceError}, and the codes below into the GPU errors. A `gpu` call is a create that asks
 * for a GPU; `sandbox_capacity_unavailable` and `sandbox_egress_not_available` also answer a create with no GPU, so
 * they get their GPU class only there. Any other error is returned as it is.
 */
function refused(error: unknown, gpu: boolean): unknown {
  if (!(error instanceof LbbError)) return error;
  if (error.status === 402 && error.code === "balance_insufficient")
    return new SandboxBalanceError(error, gpu ? "cap" : "first_hour");
  switch (error.code) {
    case "sandbox_gpu_not_enabled":
      return new SandboxGpuNotEnabledError(error);
    case "sandbox_gpu_busy":
      return new SandboxGpuBusyError(error);
    case "sandbox_resume_not_supported":
      return new SandboxResumeNotSupportedError(error);
    case "sandbox_capacity_unavailable":
      return gpu ? new SandboxCapacityUnavailableError(error) : error;
    case "sandbox_egress_not_available":
      return gpu ? new SandboxEgressNotAvailableError(error) : error;
    default:
      return error;
  }
}

/** Run a call that holds money from the balance; its refusals are the classes of {@link refused}. */
async function holding<T>(call: () => Promise<T>, gpu = false): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw refused(error, gpu);
  }
}

/** Resource limits of a sandbox. A field left out keeps the template's value, else the default. */
export interface SandboxLimits {
  /** Virtual CPUs: 1 to 4. */
  vcpus?: number;
  /** Memory in MiB: 128 to 8,192. */
  memoryMib?: number;
  /** Workspace disk in MiB: 256 to 10,240. */
  diskMib?: number;
  /**
   * A GPU for the sandbox (`type` from {@link SandboxesNamespace.gpuOptions}). It needs the template
   * `lbb/python-gpu`, a cap (`maxEur`) and `networkMode: "supplier_open"` on the spec; `sandboxes.gpu` sets all
   * three. `count` is 1: any other number is refused with 400.
   */
  gpu?: { type: string; count?: number };
}

/** What a sandbox is made from: the template, the limits, its life. */
export interface SandboxSpec extends CallOptions {
  /**
   * A base template (`lbb/python`, the default, `lbb/node`, `lbb/shell`,
   * `lbb/ocr`), a saved template's name (its newest version) or one version's `sbt_` id.
   */
  template?: string;
  limits?: SandboxLimits;
  /** Idle seconds before the sandbox stops: 30 to 3,600 (default 300). */
  autoStopSeconds?: number;
  /** Seconds before the sandbox is destroyed: 60 to 604,800 (default 3,600). */
  expiresInSeconds?: number;
  /** At most 16 keys of 40 characters, with values of 500. */
  metadata?: Record<string, string>;
  /**
   * Network for this sandbox. `true`: HTTPS (port 443) to any public host name,
   * through the proxy of the host. A program must honor `HTTPS_PROXY`, which
   * the sandbox sets for its commands. Private, loopback, link-local and
   * internal addresses stay blocked. `false`: no network. Left out: the
   * template decides, and a template that does not say gets the default of the
   * server (on where the server gives network by default, off otherwise).
   *
   * When an owner or an admin switched network off for the environment, every
   * create that does not pass `network: false` here answers
   * `409 sandbox_network_disabled`, also when its template says no network.
   * Pass `network: false`, or ask an owner. A template that was saved with a
   * retired network policy answers `409 sandbox_template_network_unset` to a
   * create that does not pass `network`: pass it, or save the template again
   * with `network`. A create that asks for network
   * answers `409 sandbox_egress_not_available` when the server cannot give
   * network at all (retrying does not help), and the retryable
   * `503 sandbox_capacity_unavailable` when it cannot right now. Nothing is made
   * then. The sandbox keeps what it got: `sandbox.network` says it.
   */
  network?: boolean;
  /**
   * A GPU sandbox only: the region (an `id` of `gpuOptions()`). Left out, the server tries the regions that
   * have stock.
   */
  region?: string;
  /**
   * A GPU sandbox only, and required for one: the most the sandbox may cost, in the currency of your prepaid
   * balance (the name says EUR), up to 2 decimals. The create holds the whole amount from the balance and
   * gives back what the sandbox did not use. The sandbox stops when its cost reaches the cap. A balance
   * below it raises {@link SandboxBalanceError}.
   */
  maxEur?: number;
  /**
   * A GPU sandbox only, and required for one: `"supplier_open"` says you accept that the pod of the GPU
   * supplier has an open network, which LBB cannot limit. `network: false` on a GPU sandbox is refused
   * (409 `sandbox_egress_not_available`).
   */
  networkMode?: SandboxNetworkMode;
}

/** The function a `run` calls: `run(input, config)`. */
export interface SandboxRunInput {
  /**
   * The code, 64 KiB at most, that defines `run(input, config)` (Python) or
   * `function run(input, config)` (Node). A saved template's code is the
   * default.
   */
  code?: string;
  /** JSON of 1 MiB at most. */
  input?: unknown;
  /** JSON of 1 MiB at most; it takes the place of the template's config. */
  config?: unknown;
}

/** An L1 or L2 call: the sandbox spec and the run. */
export interface SandboxRunSpec extends SandboxSpec, SandboxRunInput {
  /** The command's own timeout, in milliseconds: 1 to 3,600,000 (the template's by default). */
  commandTimeoutMs?: number;
  /** How long the first answer waits for the command to end: 0 to 30,000 (default 30,000). */
  waitMs?: number;
  /**
   * How long the SDK waits for a run that outlives `waitMs`, in
   * milliseconds, before it throws {@link SandboxWaitError}. Default 10
   * minutes. The wait is **per attempt**: a run that is lost and goes again
   * (see `lostRetries`) gets a new wait, so one call can wait up to
   * `maxWaitMs` times the number of attempts.
   */
  maxWaitMs?: number;
  /**
   * How often a run whose VM the host lost (`lost`) goes again in a new
   * sandbox under the next key: the effect class of an L1 call is `fresh`.
   * Default 2, which is also the most: the design allows a fresh run twice
   * again at most, so a larger number is 2. 0 turns it off.
   */
  lostRetries?: number;
  /**
   * The workflow turn that makes the sandbox: the server records it as the
   * sandbox's owner, and the call needs the step's effect id as its
   * `idempotencyKey`. `ctx.sandboxes.run` of a workflow worker sets both; set
   * it yourself only from a worker of your own. A run that goes again after a
   * loss sends the step `<step>.2` with the key `<key>.2`.
   */
  workflowFence?: Schemas["SandboxWorkflowFence"];
}

/** The most a lost run goes again: the design says twice for the class `fresh`. */
const LOST_RETRIES_MAX = 2;

/** What an L1 or L2 call comes to. */
export interface SandboxRunResult {
  /** What `run(input, config)` returned (JSON, 48 KiB at most); `undefined` when the run made no result. */
  result: unknown;
  /** The command's status: `exited` with `exitCode` 0 is a run that worked. */
  status: SandboxCommandStatus;
  exitCode?: number;
  /** The command's id (`cmd_`). */
  command: string;
  /** The run exited with code 0. Check it before you use `result`. */
  ok: boolean;
  /** The sandbox record of the run. */
  sandbox: Sandbox;
}

/** The run did not end within `maxWaitMs`. The sandbox and the command stay; read them by their ids. */
export class SandboxWaitError extends Error {
  constructor(
    readonly sandbox: Sandbox,
    readonly waitedMs: number,
  ) {
    super(
      `sandbox ${sandbox.id} did not finish its run within ${waitedMs} ms (status ${sandbox.run?.status ?? sandbox.status})`,
    );
    this.name = "SandboxWaitError";
  }
}

/** One step of the start of a sandbox, as {@link SandboxWaitRunningOptions.onProgress} gets it. */
export interface SandboxStartProgress {
  /** The status of the sandbox: `starting` until it runs. */
  status: SandboxStatus;
  /**
   * Where a GPU start is: `pulling_image` (the pod pulls the image) or `connecting` (the pod is up and the
   * guest has not answered yet). Absent when the server says nothing.
   */
  detail?: string;
  /** Milliseconds since the wait began. */
  elapsedMs: number;
  /** The sandbox record the step comes from. */
  sandbox: Sandbox;
}

/** What `waitRunning` and `gpu` take besides the call options. */
export interface SandboxWaitRunningOptions extends CallOptions {
  /**
   * How long the SDK waits for the start, in milliseconds, before it throws {@link SandboxStartError}.
   * Default 20 minutes ({@link SANDBOX_GPU_START_WAIT_MS}).
   */
  maxWaitMs?: number;
  /** How often the sandbox is read, in milliseconds. Default 2,000. */
  pollMs?: number;
  /**
   * Called once with the first record and again each time `status` or `detail` changes, the last time with
   * `running`. An error that the callback throws is ignored.
   */
  onProgress?: (step: SandboxStartProgress) => void;
}

/**
 * A sandbox did not reach `running`: its start ended (`reason: "ended"`, with the `status` it ended in) or the
 * wait ran out (`reason: "timeout"`). The sandbox record is on the error. A sandbox that is still starting costs
 * money; the message says how to read it and how to end it.
 */
export class SandboxStartError extends Error {
  /** What to do next. */
  readonly nextStep: string;

  constructor(
    readonly sandbox: Sandbox,
    readonly reason: "ended" | "timeout",
    readonly waitedMs: number,
  ) {
    const why = sandbox.status_reason ? ` (${sandbox.status_reason})` : "";
    const nextStep =
      reason === "timeout"
        ? `The sandbox is still starting and costs money. Read it with retrieve("${sandbox.id}"), or end it with delete("${sandbox.id}").`
        : `Read the record with retrieve("${sandbox.id}"): cost.so_far says what it cost. Then make a new sandbox under a new idempotency key, because the old key answers this one. After a start_timeout, try another GPU type or region from gpuOptions().`;
    super(
      reason === "timeout"
        ? `sandbox ${sandbox.id} did not run within ${waitedMs} ms (status ${sandbox.status}). ${nextStep}`
        : `sandbox ${sandbox.id} did not start: ${sandbox.status}${why}. ${nextStep}`,
    );
    this.name = "SandboxStartError";
    this.nextStep = nextStep;
  }
}

/** The statuses from which a sandbox never reaches `running` on its own. */
const START_ENDED: ReadonlySet<string> = new Set([
  "failed",
  "lost",
  "stopping",
  "stopped",
  "destroying",
  "destroyed",
]);

/** A command: `argv` or a `run`. */
export interface SandboxCommandSpec extends CallOptions {
  /** The program and its arguments. A shell is explicit: `["bash", "-lc", "…"]`. */
  argv?: string[];
  /** The function a harness calls, instead of `argv`. */
  run?: SandboxRunInput;
  /** A path under `/workspace`. */
  cwd?: string;
  /** Names that start with `LBB_` are refused. Values are never stored. */
  env?: Record<string, string>;
  /** 1 MiB at most; never stored. */
  stdin?: string;
  /** The command's own timeout, in milliseconds. */
  commandTimeoutMs?: number;
  /** How long the answer waits for the command to end: 0 to 30,000 (default 30,000). */
  waitMs?: number;
}

/** One page of a list. */
export interface SandboxListOptions extends CallOptions {
  /** One status: `running`, `stopped`, … */
  status?: string;
  /** A template name or id. */
  template?: string;
  workflow?: string;
  createdBy?: string;
  /** `run` for the sandboxes of an L1 call, `sandbox` for the others. */
  kind?: "run" | "sandbox";
  /** 1 to 200 (default 50). */
  limit?: number;
  /** The `next_cursor` of the page before. */
  cursor?: string;
}

/** A saved template: a new version of `name`. */
export interface SandboxTemplateSpec extends CallOptions {
  /** 1 to 64 of `a-z`, `0-9`, `.`, `_` and `-`. */
  name: string;
  /** A base template (`lbb/python` by default). */
  base?: string;
  /** The `run` code, 64 KiB at most. */
  code?: string;
  /** Files to copy into the new workspace, each from its source graph. */
  files?: Schemas["SandboxTemplateFile"][];
  limits?: SandboxLimits;
  /** The default command timeout, in milliseconds. */
  commandTimeoutMs?: number;
  /** The default config of a `run`. */
  config?: unknown;
  /**
   * Whether a sandbox of this template has network: `true` is HTTPS to public
   * hosts through the proxy of the host, `false` is none. A create may overrule
   * it with its own `network`. Left out: the default of the server applies, and
   * the record shows no `network`.
   */
  network?: boolean;
}

function limitsBody(
  limits: SandboxLimits | undefined,
): Schemas["SandboxLimitsInput"] | undefined {
  if (limits === undefined) return undefined;
  return {
    vcpus: limits.vcpus,
    memory_mib: limits.memoryMib,
    disk_mib: limits.diskMib,
    gpu:
      limits.gpu === undefined
        ? undefined
        : { type: limits.gpu.type, count: limits.gpu.count ?? 1 },
  };
}

function runBody(
  run: SandboxRunInput,
  commandTimeoutMs: number | undefined,
): Schemas["SandboxRunRequest"] {
  return {
    code: run.code,
    input: run.input,
    config: run.config,
    timeout_ms: commandTimeoutMs,
  };
}

/**
 * The key a call that runs code sends: the one the caller gave, else one the
 * SDK makes. An empty string is no key, as in the Python SDK: it would send an
 * `Idempotency-Key` header with nothing in it, which binds nothing.
 */
function keyOf(given: string | undefined, make: () => string): string {
  return given === undefined || given === "" ? make() : given;
}

/** The call options a spec carries, without the fields this module reads. */
function callOptions<T extends CallOptions>(spec: T): CallOptions {
  const {
    idempotencyKey,
    timeoutMs,
    maxRetries,
    retryBudgetMs,
    retry,
    signal,
    headers,
  } = spec;
  return {
    idempotencyKey: idempotencyKey === "" ? undefined : idempotencyKey,
    timeoutMs,
    maxRetries,
    retryBudgetMs,
    retry,
    signal,
    headers,
  };
}

function isFinal(status: SandboxCommandStatus | undefined): boolean {
  return status !== "queued" && status !== "running";
}

function createBody(spec: SandboxSpec): Schemas["SandboxCreateRequest"] {
  return {
    template: spec.template,
    limits: limitsBody(spec.limits),
    auto_stop_seconds: spec.autoStopSeconds,
    expires_in_seconds: spec.expiresInSeconds,
    metadata: spec.metadata,
    network: spec.network,
    region: spec.region,
    max_eur: spec.maxEur,
    network_mode: spec.networkMode,
  };
}

/** Whether a spec asks for a GPU: its start is long, it costs by the cap and it cannot resume. */
function asksForGpu(spec: SandboxSpec): boolean {
  return spec.limits?.gpu !== undefined;
}

/** Text or bytes, as the bytes a file write sends. */
function bytesOf(data: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof data === "string") return new TextEncoder().encode(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

/** The files of a sandbox's `/workspace`. */
export class SandboxFiles {
  constructor(
    private readonly client: LbbClient,
    private readonly sandbox: string,
  ) {}

  /**
   * A file's bytes (`GET /v1/sandboxes/files/content`), at most 4 MiB; a
   * larger file needs `range`. A path is under `/workspace`; a relative
   * path is.
   */
  read(
    path: string,
    options: CallOptions & { range?: { start: number; end?: number } } = {},
  ): Promise<Uint8Array> {
    const { range, ...opts } = options;
    const headers =
      range === undefined
        ? opts.headers
        : {
            ...opts.headers,
            range: `bytes=${range.start}-${range.end ?? ""}`,
          };
    return this.client.request("GET", "/v1/sandboxes/files/content", {
      ...opts,
      headers,
      query: { sandbox: this.sandbox, path },
      responseType: "bytes",
    });
  }

  /** A file's text, decoded as UTF-8. */
  async readText(path: string, options: CallOptions = {}): Promise<string> {
    return new TextDecoder().decode(await this.read(path, options));
  }

  /**
   * Write a file (`PUT /v1/sandboxes/files/content`), 4 MiB at most, and the
   * directories above it. The same bytes again change nothing, so a retry
   * is safe.
   */
  write(
    path: string,
    data: string | Uint8Array | ArrayBuffer,
    options: CallOptions = {},
  ): Promise<SandboxFile> {
    return this.client.request("PUT", "/v1/sandboxes/files/content", {
      ...options,
      retry: options.retry ?? true,
      query: { sandbox: this.sandbox, path },
      rawBody: bytesOf(data),
      contentType: "application/octet-stream",
    });
  }

  /** Copy a graph File into the workspace. */
  importFile(
    path: string,
    sourceGraph: string,
    sourceSha256: string,
    options: CallOptions = {},
  ): Promise<SandboxFile> {
    return this.client.request("PUT", "/v1/sandboxes/files/content", {
      ...options,
      query: {
        sandbox: this.sandbox,
        path,
        source_graph: sourceGraph,
        source_sha256: sourceSha256,
      },
    });
  }

  /** Save a workspace file in the chosen graph. */
  keep(
    path: string,
    graph: string,
    options: CallOptions = {},
  ): Promise<Schemas["FileUploadResponse"]> {
    const destination = this.client.withScope({
      graph,
      expectedGraphEpoch:
        graph === this.client.graphName ? this.client.graphEpoch : null,
    });
    return destination.request("POST", "/v1/files", {
      ...options,
      query: { source_sandbox: this.sandbox, source_path: path },
    });
  }

  /** One page of a directory (`GET /v1/sandboxes/files`), in path order. */
  list(
    path = "/workspace",
    options: CallOptions & {
      recursive?: boolean;
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<SandboxFileList> {
    const { recursive, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/sandboxes/files", {
      ...opts,
      query: {
        sandbox: this.sandbox,
        path,
        recursive: recursive ? true : undefined,
        limit,
        cursor,
      },
    });
  }

  /** Delete a file, or a directory with `recursive` (`DELETE /v1/sandboxes/files`). */
  delete(
    path: string,
    options: CallOptions & { recursive?: boolean } = {},
  ): Promise<Schemas["SandboxFileDeleted"]> {
    const { recursive, ...opts } = options;
    return this.client.request("DELETE", "/v1/sandboxes/files", {
      ...opts,
      retry: opts.retry ?? true,
      query: {
        sandbox: this.sandbox,
        path,
        recursive: recursive ? true : undefined,
      },
    });
  }
}

/** The commands of a sandbox. */
export class SandboxCommands {
  constructor(
    private readonly client: LbbClient,
    private readonly sandbox: string,
  ) {}

  /**
   * Start a command (`POST /v1/sandboxes/commands`) and wait up to `waitMs`
   * for it to end. The call carries an `Idempotency-Key` (made when you
   * give none): a retry answers the same command and never runs it twice. A
   * command whose outcome cannot be settled ends `lost` and is not run
   * again.
   */
  create(spec: SandboxCommandSpec): Promise<SandboxCommand> {
    const body: Schemas["SandboxCommandCreateRequest"] = {
      argv: spec.argv,
      run:
        spec.run === undefined
          ? undefined
          : runBody(spec.run, spec.commandTimeoutMs),
      cwd: spec.cwd,
      env: spec.env,
      stdin: spec.stdin,
      timeout_ms: spec.run === undefined ? spec.commandTimeoutMs : undefined,
      wait_ms: spec.waitMs ?? SANDBOX_WAIT_MS_MAX,
    };
    return this.client.request("POST", "/v1/sandboxes/commands", {
      ...callOptions(spec),
      idempotencyKey: keyOf(spec.idempotencyKey, () =>
        this.client.idempotencyKey("sandboxes.commands.create"),
      ),
      query: { sandbox: this.sandbox },
      body,
    });
  }

  /** One page of commands, the newest first. */
  list(
    options: CallOptions & {
      status?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<SandboxCommandList> {
    const { status, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/sandboxes/commands", {
      ...opts,
      query: { sandbox: this.sandbox, status, limit, cursor },
    });
  }

  /** One command: its status and, once it ended, its exit code, output tails and result. */
  retrieve(id: string, options: CallOptions = {}): Promise<SandboxCommand> {
    return this.client.request("GET", "/v1/sandboxes/commands/get", {
      ...options,
      query: { sandbox: this.sandbox, id },
    });
  }

  /**
   * One page of a command's output by byte offset (`GET
   * /v1/sandboxes/commands/logs`). The server keeps the first 256 KiB and the
   * last 768 KiB of each stream; `gap` marks what lies between them.
   */
  logs(
    id: string,
    options: CallOptions & {
      stream?: "stdout" | "stderr";
      offset?: number;
      limit?: number;
    } = {},
  ): Promise<SandboxLog> {
    const { stream, offset, limit, ...opts } = options;
    return this.client.request("GET", "/v1/sandboxes/commands/logs", {
      ...opts,
      query: { sandbox: this.sandbox, id, stream, offset, limit },
    });
  }

  /**
   * End a command: `SIGTERM` to its processes, then `SIGKILL` after `graceMs`
   * (default 5,000). A repeat on an ended command answers its record.
   */
  cancel(
    id: string,
    options: CallOptions & { graceMs?: number } = {},
  ): Promise<SandboxCommand> {
    const { graceMs, ...opts } = options;
    return this.client.request("POST", "/v1/sandboxes/commands/cancel", {
      ...opts,
      retry: opts.retry ?? true,
      query: { sandbox: this.sandbox, id },
      body: graceMs === undefined ? {} : { grace_ms: graceMs },
    });
  }
}

/**
 * A sandbox you hold: its files, its commands and its life. `scoped` and
 * `create` give one.
 */
export class SandboxHandle {
  readonly files: SandboxFiles;
  readonly commands: SandboxCommands;

  constructor(
    private readonly client: LbbClient,
    /** The last record the SDK read. `refresh` reads it again. */
    public record: Sandbox,
  ) {
    this.files = new SandboxFiles(client, record.id);
    this.commands = new SandboxCommands(client, record.id);
  }

  /** The sandbox id (`sbx_`). */
  get id(): string {
    return this.record.id;
  }

  /**
   * Run `run(input, config)` on this sandbox: `commands.create({ run })`.
   * Answers the command record, whose `result` is what `run` returned. The
   * sandbox keeps its files between calls, so a later call sees what an
   * earlier one wrote.
   */
  run(
    spec: SandboxRunInput &
      CallOptions & {
        commandTimeoutMs?: number;
        waitMs?: number;
        cwd?: string;
      },
  ): Promise<SandboxCommand> {
    const { code, input, config, commandTimeoutMs, waitMs, cwd, ...opts } =
      spec;
    return this.commands.create({
      ...opts,
      run: { code, input, config },
      commandTimeoutMs,
      waitMs,
      cwd,
    });
  }

  /** Read the sandbox again. */
  async refresh(options: CallOptions = {}): Promise<Sandbox> {
    this.record = await this.client.request<Sandbox>(
      "GET",
      "/v1/sandboxes/get",
      {
        ...options,
        query: { id: this.record.id },
      },
    );
    return this.record;
  }

  /**
   * Wait until the sandbox runs, reading it every `pollMs`. A GPU sandbox takes minutes to start (it pulls its
   * image, then connects), so `sandboxes.gpu` calls this; call it yourself after `sandboxes.create` with a GPU.
   * `onProgress` hears each change of `status` and `detail`. It throws {@link SandboxStartError} when the start
   * ends in `failed` or another final status, or when `maxWaitMs` pass. A sandbox that is `running` answers at
   * once. The reads carry no idempotency key.
   */
  async waitRunning(options: SandboxWaitRunningOptions = {}): Promise<Sandbox> {
    const {
      maxWaitMs = SANDBOX_GPU_START_WAIT_MS,
      pollMs = 2_000,
      onProgress,
      ...rest
    } = options;
    const reads: CallOptions = {
      ...callOptions(rest),
      idempotencyKey: undefined,
    };
    const began = Date.now();
    let shown = "";
    for (;;) {
      const record = this.record;
      const detail = record.status_detail ?? undefined;
      const mark = `${record.status}/${detail ?? ""}`;
      if (mark !== shown) {
        shown = mark;
        try {
          onProgress?.({
            status: record.status,
            ...(detail !== undefined ? { detail } : {}),
            elapsedMs: Date.now() - began,
            sandbox: record,
          });
        } catch {
          // A progress callback never stops the wait.
        }
      }
      if (record.status === "running") return record;
      if (START_ENDED.has(record.status))
        throw new SandboxStartError(record, "ended", Date.now() - began);
      const waited = Date.now() - began;
      if (waited >= maxWaitMs)
        throw new SandboxStartError(record, "timeout", waited);
      reads.signal?.throwIfAborted();
      await sleep(Math.max(0, Math.min(pollMs, maxWaitMs - waited)));
      reads.signal?.throwIfAborted();
      await this.refresh(reads);
    }
  }

  /**
   * Stop the VM and keep the disk. A repeat answers the sandbox as it is. A GPU sandbox ends instead: its pod
   * and its workspace are destroyed, so keep what you need first (`files.keep`).
   */
  async stop(options: CallOptions = {}): Promise<Sandbox> {
    this.record = await this.client.request<Sandbox>(
      "POST",
      "/v1/sandboxes/stop",
      {
        ...options,
        retry: options.retry ?? true,
        query: { id: this.record.id },
      },
    );
    return this.record;
  }

  /**
   * Start a stopped sandbox from its disk. A GPU sandbox ends when it is stopped: its resume raises
   * {@link SandboxResumeNotSupportedError} (`record.resumable` is `false`).
   */
  async resume(options: CallOptions = {}): Promise<Sandbox> {
    this.record = await holding(() =>
      this.client.request<Sandbox>("POST", "/v1/sandboxes/resume", {
        ...options,
        retry: options.retry ?? true,
        query: { id: this.record.id },
      }),
    );
    return this.record;
  }

  /** Change `autoStopSeconds` or the whole `metadata`. */
  async update(
    patch: { autoStopSeconds?: number; metadata?: Record<string, string> },
    options: CallOptions = {},
  ): Promise<Sandbox> {
    this.record = await this.client.request<Sandbox>(
      "POST",
      "/v1/sandboxes/update",
      {
        ...options,
        query: { id: this.record.id },
        body: {
          auto_stop_seconds: patch.autoStopSeconds,
          metadata: patch.metadata,
        },
      },
    );
    return this.record;
  }

  /** Destroy the VM and its disk. A repeat answers the sandbox as it is. */
  async delete(options: CallOptions = {}): Promise<Sandbox> {
    this.record = await this.client.request<Sandbox>(
      "DELETE",
      "/v1/sandboxes",
      {
        ...options,
        retry: options.retry ?? true,
        query: { id: this.record.id },
      },
    );
    return this.record;
  }
}

/** Saved templates: each save of a name is a new immutable version. */
export class SandboxTemplatesNamespace {
  constructor(private readonly client: LbbClient) {}

  /** Save a new version of a template (`POST /v1/sandboxes/templates`). */
  create(spec: SandboxTemplateSpec): Promise<SandboxTemplate> {
    const body: Schemas["SandboxTemplateCreateRequest"] = {
      name: spec.name,
      base: spec.base,
      files: spec.files,
      code: spec.code,
      limits: limitsBody(spec.limits),
      timeout_ms: spec.commandTimeoutMs,
      config: spec.config,
      network: spec.network,
    };
    return this.client.request("POST", "/v1/sandboxes/templates", {
      ...callOptions(spec),
      idempotencyKey: keyOf(spec.idempotencyKey, () =>
        this.client.idempotencyKey("sandboxes.templates.create"),
      ),
      body,
    });
  }

  /** One page of saved templates, the newest version first. */
  list(
    options: CallOptions & { limit?: number; cursor?: string } = {},
  ): Promise<SandboxTemplateList> {
    const { limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/sandboxes/templates", {
      ...opts,
      query: { limit, cursor },
    });
  }

  /** One version by its `sbt_` id, or a base template (`sbt_lbb_python`). */
  retrieve(id: string, options: CallOptions = {}): Promise<SandboxTemplate> {
    return this.client.request("GET", "/v1/sandboxes/templates/get", {
      ...options,
      query: { id },
    });
  }
}

/** A GPU sandbox: what `sandboxes.gpu` makes. */
export interface SandboxGpuSpec extends CallOptions, SandboxWaitRunningOptions {
  /** A GPU type of `gpuOptions()`, for example `"NVIDIA RTX PRO 4000 Blackwell"`. */
  gpu: string;
  /**
   * The most the sandbox may cost, in the currency of your prepaid balance (the name says EUR), up to 2
   * decimals. Required. Show it to the person before you make the sandbox, with the price of an hour from
   * `gpuOptions()`.
   */
  maxEur: number;
  /** Required: `"supplier_open"` accepts the open network of the GPU supplier. */
  networkMode: SandboxNetworkMode;
  /** An `id` of the regions of `gpuOptions()`. Left out, the server tries the regions that have stock. */
  region?: string;
  /** Workspace disk in MiB. */
  diskMib?: number;
  /** Idle seconds before the sandbox ends. Default 900. */
  autoStopSeconds?: number;
  /** Seconds before the sandbox is destroyed. Default 14,400, at most 28,800. */
  expiresInSeconds?: number;
  metadata?: Record<string, string>;
}

/**
 * Sandboxes of the environment: `run` (one call), `scoped` and `create`
 * (a handle), `gpu` (a GPU sandbox that runs), and the resource calls.
 */
export class SandboxesNamespace {
  readonly templates: SandboxTemplatesNamespace;

  constructor(private readonly client: LbbClient) {
    this.templates = new SandboxTemplatesNamespace(client);
  }

  /**
   * Level 1 and 2: run code once. The call makes a sandbox, runs
   * `run(input, config)` in it, and the sandbox is destroyed when the run
   * ends. `template` names a saved template instead of passing `code`.
   *
   * The call needs no VM of your own and writes the same records as every
   * other level: a sandbox of kind `run` and its command.
   *
   * The call sends an `Idempotency-Key`: the one you give, else one the SDK
   * makes. A retry after a `5xx` answers the same record. A run whose VM the
   * host lost (status `lost`) goes again in a new sandbox under the key
   * `<key>.2`, at most `lostRetries` times (default 2), because a lost VM took
   * its effects with it. A run that failed in your code is not run again.
   *
   * Check `ok` before you use `result`: a run whose code raised is a result
   * with `exitCode` 1, not an error.
   */
  async run(spec: SandboxRunSpec): Promise<SandboxRunResult> {
    if (asksForGpu(spec) || spec.maxEur !== undefined)
      throw new TypeError(
        "run makes a sandbox that is destroyed after one run, and goes again with a new sandbox when the host loses it: a GPU costs money for each one. Make a GPU sandbox with sandboxes.gpu(...) and run commands on it.",
      );
    const waitMs = spec.waitMs ?? SANDBOX_WAIT_MS_MAX;
    const maxWaitMs = spec.maxWaitMs ?? 600_000;
    const baseKey = keyOf(spec.idempotencyKey, () =>
      this.client.idempotencyKey("sandboxes.run"),
    );
    // 0 to 2: a run that the host lost goes again twice at most.
    const lostRetries = Math.min(
      LOST_RETRIES_MAX,
      Math.max(0, Math.trunc(spec.lostRetries ?? LOST_RETRIES_MAX) || 0),
    );
    const maxRuns = 1 + lostRetries;
    const body: Schemas["SandboxCreateRequest"] = {
      ...createBody(spec),
      run: runBody(spec, spec.commandTimeoutMs),
      wait_ms: waitMs,
    };
    for (let attempt = 1; ; attempt += 1) {
      const key = attempt === 1 ? baseKey : `${baseKey}.${attempt}`;
      const fence = spec.workflowFence;
      let sandbox = await holding(() =>
        this.client.request<Sandbox>("POST", "/v1/sandboxes", {
          ...callOptions(spec),
          idempotencyKey: key,
          body:
            fence === undefined
              ? body
              : {
                  ...body,
                  workflow_fence: {
                    ...fence,
                    step:
                      attempt === 1 ? fence.step : `${fence.step}.${attempt}`,
                  },
                },
        }),
      );
      const began = Date.now();
      let pause = 250;
      while (
        sandbox.run !== undefined &&
        sandbox.run !== null &&
        !isFinal(sandbox.run.status)
      ) {
        if (Date.now() - began >= maxWaitMs)
          throw new SandboxWaitError(sandbox, Date.now() - began);
        await sleep(pause);
        pause = Math.min(pause * 2, 2_000);
        sandbox = await this.retrieve(sandbox.id, {
          ...callOptions(spec),
          idempotencyKey: undefined,
        });
      }
      const run = sandbox.run;
      if (run?.status === "lost" && attempt < maxRuns) continue;
      return {
        result: run?.result ?? undefined,
        status: run?.status ?? "failed",
        exitCode: run?.exit_code ?? undefined,
        command: run?.command ?? "",
        ok: run?.status === "exited" && run.exit_code === 0,
        sandbox,
      };
    }
  }

  /**
   * Level 3: make a sandbox, hand its {@link SandboxHandle} to `fn`, and
   * destroy the sandbox when `fn` ends, also after an error. The value of `fn`
   * is the value of the call.
   *
   * The create carries an `Idempotency-Key`, so a retry makes one sandbox. A
   * failure to destroy never hides the error of `fn`; a sandbox that is not
   * destroyed ends at its `expires_at`. A spec with a GPU waits until the
   * sandbox runs before it calls `fn` (`maxWaitMs`, `pollMs` and `onProgress`
   * are as in {@link SandboxHandle.waitRunning}).
   */
  async scoped<T>(
    spec: SandboxSpec &
      Pick<SandboxWaitRunningOptions, "maxWaitMs" | "pollMs" | "onProgress">,
    fn: (sandbox: SandboxHandle) => Promise<T> | T,
  ): Promise<T> {
    const handle = await this.create(spec);
    let value: T;
    try {
      // A GPU sandbox takes minutes to start: the block gets it once it runs.
      if (asksForGpu(spec))
        await handle.waitRunning({
          ...callOptions(spec),
          maxWaitMs: spec.maxWaitMs,
          pollMs: spec.pollMs,
          onProgress: spec.onProgress,
        });
      value = await fn(handle);
    } catch (error) {
      await handle.delete().catch(() => undefined);
      throw error;
    }
    try {
      await handle.delete();
    } catch (error) {
      // The sandbox is gone already, or it expires by itself.
      if (!(error instanceof LbbError && error.status === 404)) throw error;
    }
    return value;
  }

  /**
   * Level 3: make a sandbox that you keep: stop, resume, files and commands
   * are on the handle. It lives until you delete it or it expires
   * (`expiresInSeconds`, one hour by default).
   */
  async create(spec: SandboxSpec = {}): Promise<SandboxHandle> {
    const record = await holding(
      () =>
        this.client.request<Sandbox>("POST", "/v1/sandboxes", {
          ...callOptions(spec),
          idempotencyKey: keyOf(spec.idempotencyKey, () =>
            this.client.idempotencyKey("sandboxes.create"),
          ),
          body: createBody(spec),
        }),
      asksForGpu(spec),
    );
    return new SandboxHandle(this.client, record);
  }

  /**
   * Make a GPU sandbox and wait until it runs. The call sets the template `lbb/python-gpu` and asks for one
   * `gpu`. It needs `maxEur`, the most the sandbox may cost, and `networkMode: "supplier_open"`, which accepts
   * the open network of the GPU supplier. It refuses to send a call that lacks either. Show the price (from
   * {@link gpuOptions}) and the cap to the person before you call it: the create holds the whole cap from the
   * prepaid balance and gives back what the sandbox did not use.
   *
   * The create sends an `Idempotency-Key`, the one you give or one the SDK makes, so a retry makes one sandbox.
   * Pass your own key if you may call again after a lost connection: the same key answers the same sandbox.
   * `onProgress` hears the start (`starting`, `pulling_image`, `connecting`, `running`). The wait throws
   * {@link SandboxStartError} when the start ends badly or takes longer than `maxWaitMs` (20 minutes), and
   * leaves a sandbox that is still starting: read it with `retrieve` or end it with `delete`.
   *
   * A stop ends the pod, and the workspace with it: keep results with `files.keep` first. The refusals are
   * {@link SandboxGpuNotEnabledError}, {@link SandboxGpuBusyError}, {@link SandboxCapacityUnavailableError},
   * {@link SandboxEgressNotAvailableError} and {@link SandboxBalanceError}; each one has a `nextStep`.
   */
  async gpu(spec: SandboxGpuSpec): Promise<SandboxHandle> {
    if (typeof spec.gpu !== "string" || spec.gpu.trim() === "")
      throw new TypeError(
        'gpu is required: a GPU type of sandboxes.gpuOptions(), for example "NVIDIA RTX PRO 4000 Blackwell".',
      );
    if (
      typeof spec.maxEur !== "number" ||
      !Number.isFinite(spec.maxEur) ||
      spec.maxEur <= 0
    )
      throw new TypeError(
        "maxEur is required: the most the sandbox may cost, a number above 0 in the currency of your prepaid balance. Show it to the person first.",
      );
    if (spec.networkMode !== "supplier_open")
      throw new TypeError(
        'networkMode is required: pass "supplier_open" to accept the open network of the GPU supplier. A GPU sandbox cannot have no network.',
      );
    const {
      gpu,
      maxEur,
      networkMode,
      region,
      diskMib,
      autoStopSeconds,
      expiresInSeconds,
      metadata,
      maxWaitMs,
      pollMs,
      onProgress,
    } = spec;
    const handle = await this.create({
      ...callOptions(spec),
      template: SANDBOX_GPU_TEMPLATE,
      limits: { gpu: { type: gpu, count: 1 }, diskMib },
      region,
      maxEur,
      networkMode,
      autoStopSeconds,
      expiresInSeconds,
      metadata,
    });
    await handle.waitRunning({
      ...callOptions(spec),
      maxWaitMs,
      pollMs,
      onProgress,
    });
    return handle;
  }

  /**
   * The GPU types a sandbox can have (`GET /v1/sandboxes/gpu-options`), in Europe: the memory, the live price
   * of an hour in the currency of your prepaid balance (`price.per_hour`) and the stock of each region
   * (`high`, `medium`, `low` or `none`). Read it before `gpu`, and show the price to the person. A server
   * without GPU sandboxes raises {@link SandboxGpuNotEnabledError}.
   */
  async gpuOptions(options: CallOptions = {}): Promise<SandboxGpuOptionList> {
    try {
      const answer = await this.readGpuOptions(options);
      return Array.isArray(answer) ? { object: "list", data: answer } : answer;
    } catch (error) {
      throw refused(error, true);
    }
  }

  private readGpuOptions(
    options: CallOptions,
  ): Promise<SandboxGpuOptionList | SandboxGpuOption[]> {
    return this.client.request("GET", "/v1/sandboxes/gpu-options", options);
  }

  /** The handle of a sandbox that exists, from its record. */
  handle(record: Sandbox): SandboxHandle {
    return new SandboxHandle(this.client, record);
  }

  /** One sandbox. */
  retrieve(id: string, options: CallOptions = {}): Promise<Sandbox> {
    return this.client.request("GET", "/v1/sandboxes/get", {
      ...options,
      query: { id },
    });
  }

  /** One page of sandboxes, the newest first. */
  list(options: SandboxListOptions = {}): Promise<SandboxList> {
    const {
      status,
      template,
      workflow,
      createdBy,
      kind,
      limit,
      cursor,
      ...opts
    } = options;
    return this.client.request("GET", "/v1/sandboxes", {
      ...opts,
      query: {
        status,
        template,
        workflow,
        created_by: createdBy,
        kind,
        limit,
        cursor,
      },
    });
  }

  /** Change `autoStopSeconds` or the whole `metadata` of a sandbox. */
  update(
    id: string,
    patch: { autoStopSeconds?: number; metadata?: Record<string, string> },
    options: CallOptions = {},
  ): Promise<Sandbox> {
    return this.client.request("POST", "/v1/sandboxes/update", {
      ...options,
      query: { id },
      body: {
        auto_stop_seconds: patch.autoStopSeconds,
        metadata: patch.metadata,
      },
    });
  }

  /** Stop a sandbox's VM and keep its disk. A GPU sandbox ends instead: its pod and workspace are destroyed. */
  stop(id: string, options: CallOptions = {}): Promise<Sandbox> {
    return this.client.request("POST", "/v1/sandboxes/stop", {
      ...options,
      retry: options.retry ?? true,
      query: { id },
    });
  }

  /** Start a stopped sandbox from its disk. A GPU sandbox cannot resume: {@link SandboxResumeNotSupportedError}. */
  resume(id: string, options: CallOptions = {}): Promise<Sandbox> {
    return holding(() =>
      this.client.request<Sandbox>("POST", "/v1/sandboxes/resume", {
        ...options,
        retry: options.retry ?? true,
        query: { id },
      }),
    );
  }

  /** Destroy a sandbox's VM and disk. */
  delete(id: string, options: CallOptions = {}): Promise<Sandbox> {
    return this.client.request("DELETE", "/v1/sandboxes", {
      ...options,
      retry: options.retry ?? true,
      query: { id },
    });
  }
}
