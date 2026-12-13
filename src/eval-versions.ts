// Dataset versions and rights of a dataset of kind `examples`
// (`client.evals.versions` and `client.evals.rights`).
//
// A dataset version freezes one dataset at one commit: the items with their
// gold labels and judgments, the splits, the profile revision and the rights
// decisions, as immutable pages and a root. Training, tests and exports name a
// dataset version; it survives later label changes. Rights are ODRL-shaped
// policies on the dataset or on a File, checked over the ancestry of the Files
// an item names. Data trains by default: only a "do not train" mark on the
// dataset, on a File or on a File's ancestor keeps it out of training.
//
// The routes, limits and error codes are in `docs/architecture/examples-api.md`
// (the examples API page) and the wire types in
// `database/crates/lbb-api/src/eval_releases.rs`. **The wire names that shipped
// before the words were set stay as they are:** the routes are
// `/v1/evals/releases*` and `/v1/evals/rights*`, the id of a dataset version is
// `rel_…`, the query field that names one is `release`, and the answer's
// `object` is `release`. The methods here take a `version` and send it as
// `release`.
//
// Needs the server's setting `LBB_EXAMPLES_DATASETS` on for the environment
// (else 409 `examples_not_enabled`) and a server of a version that has the
// routes (an older server answers 404 `not_found`, "no route for …"). The
// server names them in the capabilities of `GET /v1/version`:
// `dataset_versions_v1` (create, list, get, pages), `dataset_versions_pin_v1`
// (a create pinned to the state a preview read) and `dataset_rights_v1`
// (draft and check). A capability says the build has the routes; the setting
// decides for each environment. A dataset version is built by a background job
// that only a process of the model workflows claims: a version stays `queued`
// while none runs. Signing a grant is for an admin in the console, and a hosted
// environment cannot prove an admin yet: this client has no method for it, and a
// request that tries gets 403 `rights_needs_admin`.
import type { LbbClient } from "./client.js";
import type { CallOptions } from "./transport.js";

/** The six uses rights are checked for. */
export type EvalRightsAction =
  | "label"
  | "evaluate"
  | "train"
  | "send_to_processor"
  | "distribute"
  | "distribute_weights";

/**
 * Where and why a use happens: the context that the constraints of a policy
 * test. `label` and `evaluate` happen inside LBB, with no processor.
 */
export interface EvalRightsContext {
  /** A processor id: `gpu-eu-secure`, `model-anthropic`, … */
  processor?: string | null;
  /** `EU`. */
  region?: string | null;
  purpose?: string | null;
  /** `YYYY-MM-DD`. */
  date?: string | null;
}

/**
 * One reason a decision names: the node (`dataset`, `environment` or
 * `file:<sha256>`), the policy and the rule that decided (from 0), and a short
 * fixed sentence.
 */
export interface EvalRightsReason {
  node: string;
  policy?: string | null;
  rule?: number | null;
  why: string;
}

/**
 * How a dataset version splits its items. `hash` assigns by the blake3 of the
 * seed and the independence group, so every item of one group lands in one
 * split. With `sticky_from` (the id of an earlier dataset version), a group
 * that was `test` or `holdout` there stays there.
 */
export interface EvalDatasetVersionSplitRule {
  rule: "hash";
  by: "independence";
  seed: string;
  /** The three fractions add up to 1. */
  train: number;
  val: number;
  test: number;
  sticky_from?: string | null;
}

/** `POST /v1/evals/releases`: freeze the dataset at one commit. */
export interface EvalDatasetVersionCreateRequest {
  /** The dataset's id (`ds_…`). */
  dataset: string;
  /** The name of the dataset version, 1 to 100 characters (`v3`). */
  name: string;
  split_rule?: EvalDatasetVersionSplitRule | null;
  /** The uses the version checks. Default `train` and `evaluate`. */
  actions?: EvalRightsAction[];
  /** The context of the checked uses that leave LBB (`train` on a GPU supplier). */
  context?: EvalRightsContext;
  /** Refuse the version (not only flag it) when near-duplicates cross two splits. */
  refuse_near_duplicates?: boolean;
  /** Image fingerprints this many bits apart or fewer are near-duplicates (0 to 8, default 4). */
  near_duplicate_bits?: number | null;
  /** Texts with this similarity of word triples or more are near-duplicates (0.5 to 1, default 0.8). */
  near_duplicate_text?: number | null;
  /**
   * Answer what the version would hold and write nothing: no job is queued and
   * the answer has `state: "dry_run"`, an empty `id`, and `root` or `refusal`.
   */
  dry_run?: boolean;
}

/** The profile revision a dataset version froze, and the blake3 of its JSON. */
export interface EvalDatasetVersionProfileRef {
  rev: number;
  blake3: string;
}

/** The label codes a dataset version froze, and the blake3 of their names. */
export interface EvalDatasetVersionLabelsRef {
  blake3: string;
  codes: number[];
}

/** What a dataset version holds, by count. */
export interface EvalDatasetVersionCounts {
  /** Items in the version. */
  examples: number;
  done: number;
  /** Items in each split: `train`, `val`, `test`, `holdout`. */
  by_split: Record<string, number>;
  groups: number;
  /** Items a right keeps out of training: held for tests only, in `test`. */
  test_only: number;
  /** Items left out because their rights do not allow a test. */
  excluded: number;
  /** Items read at an earlier commit because a save in parts was open. */
  read_before_open_save: number;
}

/** A pair of near-duplicates across two splits. */
export interface EvalDatasetVersionNearPair {
  a: string;
  b: string;
  /** `image` or `text`. */
  kind: string;
  /** `<n> bits` (image) or the similarity (text), as text. */
  score: string;
}

/**
 * What the near-duplicate checks did. `image` is `checked`, or
 * `no_fingerprints` when an image File has no fingerprint (the check is then
 * incomplete: no job computes fingerprints yet). `text` is `checked` or
 * `not_checked` over 2,000 items.
 */
export interface EvalDatasetVersionNearChecks {
  image: string;
  text: string;
}

/** The leak check of a dataset version. */
export interface EvalDatasetVersionLeak {
  group_conflicts: number;
  asset_overlap: number;
  ancestor_overlap: number;
  near_duplicates: number;
  near_duplicate_pairs: EvalDatasetVersionNearPair[];
  near_duplicate_checks: EvalDatasetVersionNearChecks;
}

/**
 * The rights result of one use for the whole version: `permit` (none denied),
 * `partial` (some items denied) or `deny` (all).
 */
export interface EvalDatasetVersionPolicy {
  action: EvalRightsAction;
  context: EvalRightsContext;
  result: "permit" | "partial" | "deny";
  /** The policies that decided (`pol_…`). */
  policies: string[];
  unknown: number;
  excluded: number;
}

/**
 * An item a right keeps out of training. It is in the version, in `test`,
 * with its whole independence group, and `detail` names the node, policy, rule
 * and sentence that decided.
 */
export interface EvalDatasetVersionTestOnly {
  key: string;
  action: EvalRightsAction;
  detail: EvalRightsReason[];
}

/** An item left out of the version, and why. */
export interface EvalDatasetVersionExcluded {
  key: string;
  /** `rights`. */
  reason: string;
  action: EvalRightsAction;
  detail: EvalRightsReason[];
}

/** A page object of a version: its key under the version's prefix, the items and the bytes. */
export interface EvalDatasetVersionPageRef {
  key: string;
  examples: number;
  bytes: number;
}

/** The root of a dataset version (`lbb-release/1`), as the job wrote it. */
export interface EvalDatasetVersionRoot {
  /** `lbb-release/1`. */
  format: string;
  /** The id of the dataset version (`rel_…`). */
  release: string;
  dataset: string;
  name: string;
  graph?: string | null;
  incarnation?: string | null;
  /** The commit the version froze. */
  as_of_commit_seq: number;
  created: string;
  created_by: string;
  /** The version this one follows (`sticky_from`). */
  previous?: string | null;
  profile: EvalDatasetVersionProfileRef;
  labels: EvalDatasetVersionLabelsRef;
  split_rule?: EvalDatasetVersionSplitRule | null;
  counts: EvalDatasetVersionCounts;
  leak: EvalDatasetVersionLeak;
  /** One result per checked use. */
  policy: EvalDatasetVersionPolicy[];
  test_only: EvalDatasetVersionTestOnly[];
  excluded: EvalDatasetVersionExcluded[];
  pages: EvalDatasetVersionPageRef[];
  /** `blake3:` and the hex of the root without this field. */
  digest: string;
}

/** One conflict of a refused version. */
export interface EvalDatasetVersionConflict {
  /** `group`, `asset` or `ancestor`. */
  kind: string;
  key: string;
  splits: string[];
}

/**
 * Why a version cannot be made: `release_split_conflict` with the first 20
 * conflicts, or another code (`policy_ancestry_too_large`, …). It is not an
 * HTTP error: the build is a job.
 */
export interface EvalDatasetVersionRefusal {
  code: string;
  message: string;
  conflicts: EvalDatasetVersionConflict[];
}

/**
 * A dataset version: its state, and its root once it is visible. `state` is
 * `queued` (the job waits for a worker), `building` (a worker holds it),
 * `visible` (the facts are committed: the version exists; `root` is set),
 * `failed` (`error` says why, and `refusal` carries the conflicts of a refused
 * one) or `dry_run` (the answer to a request with `dry_run`: nothing was
 * written, `id` and `job` are empty, `root` is what the version would hold and
 * `refusal` is why it would be refused).
 */
export interface EvalDatasetVersion {
  /** `release`. */
  object: string;
  /** `rel_` and 24 hex of the dataset and the request's idempotency key. */
  id: string;
  dataset: string;
  name: string;
  state: "queued" | "building" | "visible" | "failed" | "dry_run";
  /** The durable job that builds the version. */
  job?: string | null;
  error?: string | null;
  refusal?: EvalDatasetVersionRefusal | null;
  /**
   * The commit the version freezes: a JSON number, or a canonical decimal string
   * if a server sends one. A number above 2^53 − 1 is not exact in JavaScript, and
   * {@link EvalVersionsNamespace.pinOf} refuses it.
   */
  as_of_commit_seq?: number | string | null;
  /**
   * The graph's incarnation (epoch) the answer is about, a canonical decimal
   * string (the full u64, so no client rounds it). Pass it as `expectedGraphEpoch`,
   * with the preview's `as_of_commit_seq` and `profile_rev`, to create the
   * version that was previewed. Present on every answer of a server that can pin.
   */
  graph_epoch?: number | string | null;
  /** The profile revision the version is made under, a JSON number or a canonical string. */
  profile_rev?: number | string | null;
  root?: EvalDatasetVersionRoot | null;
}

/** A visible dataset version in a list. */
export interface EvalDatasetVersionSummary {
  id: string;
  name: string;
  as_of_commit_seq: number;
  profile_rev: number;
  /** `blake3:…`, the digest of the root. */
  digest: string;
  by_split: Record<string, number>;
  previous?: string | null;
}

/** `GET /v1/evals/releases`: the visible dataset versions, newest commit first. */
export interface EvalDatasetVersionList {
  /** `release_list`. */
  object: string;
  dataset: string;
  data: EvalDatasetVersionSummary[];
}

/**
 * One page of a version's items: up to 500 rows, at most 8 MiB. A row is the
 * evaluator's truth and never goes to a pod: `example`, `key`, `rev`, `split`,
 * `independence`, `group`, `properties?`, `status`, `labelled_for`, `slots`,
 * `annotations`, `judgments`, `assets`.
 */
export interface EvalDatasetVersionPage {
  /** `release_page`. */
  object: string;
  dataset: string;
  /** The id of the dataset version (`rel_…`). */
  release: string;
  /** The index of this page. */
  page: number;
  /** Pages the version holds. */
  pages: number;
  rows: Array<Record<string, unknown>>;
  /** The index of the next page; absent after the last. */
  next_cursor?: string | null;
}

/** The options of {@link EvalVersionsNamespace.list}. */
export interface EvalVersionListOptions extends CallOptions {
  /** Versions to answer, 1 to 200; default 50. The list has no further pages. */
  limit?: number;
}

/** The options of {@link EvalVersionsNamespace.pages}. */
export interface EvalVersionPagesOptions extends CallOptions {
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** How {@link EvalVersionsNamespace.wait} polls. */
export interface EvalVersionWaitOptions extends CallOptions {
  /** Time between two reads. Default 2,000 ms. */
  intervalMs?: number;
  /**
   * Throw an `Error` named `TimeoutError` when the version is still `queued`
   * or `building` after this long. Default 10 minutes. A version stays
   * `queued` while no process of the model workflows claims its job.
   */
  timeoutMs?: number;
}

/**
 * What a create must find to go ahead: the commit, the graph incarnation and the
 * profile revision that a preview (`dry_run`) read. Each value is a canonical
 * decimal string, so a number past JavaScript's safe range never loses digits.
 */
export interface EvalDatasetVersionPin {
  /** The preview's `as_of_commit_seq`. */
  expectedCommitSeq: string;
  /** The preview's `graph_epoch`. */
  expectedGraphEpoch: string;
  /** The preview's `profile_rev`. */
  expectedProfileRev: string;
}

/**
 * The options of {@link EvalVersionsNamespace.create}. The three `expected…`
 * values pin the create to the state a preview read, and the server takes all
 * three or none (a partial pin is 400); leave all three out for the request that
 * has always worked (it freezes the head at the moment of the call). Each is a
 * canonical decimal string or a safe integer; any other number is refused
 * before a request is sent.
 */
export interface EvalVersionCreateOptions extends CallOptions {
  /** The commit the preview froze (its `as_of_commit_seq`). */
  expectedCommitSeq?: string | number;
  /**
   * The graph incarnation the preview read (its `graph_epoch`). A client that is
   * scoped to an epoch (`withScope({ expectedGraphEpoch })`) keeps its own: a
   * different value here is a `RangeError`, never an override.
   */
  expectedGraphEpoch?: string | number;
  /** The profile revision the preview read (its `profile_rev`). The profile is a record beside the graph, so one commit can sit under two revisions. */
  expectedProfileRev?: string | number;
}

/** The capability of a server that makes the dataset version that was previewed. */
const PIN_CAPABILITY = "dataset_versions_pin_v1";

const U64_MAX = 18_446_744_073_709_551_615n;
const U32_MAX = 4_294_967_295n;

/**
 * A pin value as its canonical decimal string: a string of digits with no sign,
 * no space and no leading zero (`"0"` is the only one that starts with 0), or
 * a number that is a safe integer. A number of 2^53 or more is not exact in
 * JavaScript (the digits are gone before this runs), so it is a `RangeError`.
 */
function canonicalCounter(name: string, value: unknown, max: bigint): string {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError(
        `${name} is not a safe non-negative integer: pass the decimal string the server sent`,
      );
    text = String(value);
  } else if (typeof value === "string") {
    if (!/^(?:0|[1-9][0-9]*)$/.test(value))
      throw new RangeError(
        `${name} must be a canonical decimal string (digits only, no leading zero)`,
      );
    text = value;
  } else {
    throw new TypeError(`${name} must be a decimal string or a safe integer`);
  }
  if (BigInt(text) > max)
    throw new RangeError(`${name} is larger than the server accepts`);
  return text;
}

/** Whether a dataset version is still being made (`queued` or `building`). */
export function isEvalVersionOpen(
  version: Pick<EvalDatasetVersion, "state">,
): boolean {
  return version.state === "queued" || version.state === "building";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * `client.evals.versions`: freeze a dataset of kind `examples` as a dataset
 * version, preview one, list and read them, and read their items. While the
 * server's `LBB_EXAMPLES_DATASETS` is off for the environment, every call
 * fails with `409 examples_not_enabled`.
 */
export class EvalVersionsNamespace {
  constructor(
    private readonly client: LbbClient,
    private readonly requireCapability: (capability: string) => Promise<void>,
  ) {}

  /**
   * Create a dataset version, or preview one (`POST /v1/evals/releases`).
   *
   * With `dry_run: true` nothing is written and no job is queued: the answer has
   * `state: "dry_run"` and `root`, what the version would hold (counts by split,
   * items kept for tests only, items left out, the leak check, the rights
   * result of each checked use), or `refusal`, why it would be refused. A
   * dataset of more than 5,000 items is `400 eval_dataset_too_large`.
   *
   * Without it the answer is the version with `state: "queued"`; a background
   * job builds it from the commit it names (`as_of_commit_seq`), so poll
   * {@link get} or call {@link wait}. The id comes from the dataset and the
   * idempotency key (the client sends one, or yours): the same key and body
   * answer the same version, and the same key with another body is `409
   * idempotency_conflict`. Pass your own key to retry across processes.
   *
   * Rights are checked per item as the job runs: an item a "do not train" mark
   * covers is kept for `test` with its whole independence group and listed in
   * `root.test_only`; an item whose test is denied is left out and listed in
   * `root.excluded`. Each is listed with the node, policy, rule and sentence
   * that decided. A version where one group, File or root ancestor lands in
   * two splits is refused (`refusal.code` `release_split_conflict`).
   *
   * **Make the version that was previewed.** Without a pin the server freezes
   * the head it reads at the moment of the call, so an item saved between the
   * preview and the create is in the version. Pass the pin of the preview
   * ({@link pinOf}) as `expectedCommitSeq`, `expectedGraphEpoch` and
   * `expectedProfileRev`: all three or none, in the query of the request (never
   * in the body, so the request the idempotency key binds is the same as without
   * them). If the head is at another commit, or the profile at another revision,
   * the call is `409 release_head_moved`; if the graph was made again `409
   * graph_epoch_changed`; in both nothing was bound, queued or written, so
   * preview again. A retry with the same idempotency key and the same pin after
   * the head moved answers the version the first call froze, never a freeze of
   * later data; the same key with a new pin is `409 release_head_moved`, so use
   * a new key for a new preview. Pass your own key to keep a retry safe across
   * processes. Rights are read when the build job runs, so the built version can
   * differ from the preview in what a later mark keeps out. A pin needs a server with the
   * capability `dataset_versions_pin_v1`: a server without it would ignore the
   * query and freeze the head, so the call throws `LbbCapabilityError` and
   * sends nothing.
   */
  async create(
    request: EvalDatasetVersionCreateRequest,
    options: EvalVersionCreateOptions = {},
  ): Promise<EvalDatasetVersion> {
    const {
      expectedCommitSeq,
      expectedGraphEpoch,
      expectedProfileRev,
      ...opts
    } = options;
    const query = this.pinQuery({
      expectedCommitSeq,
      expectedGraphEpoch,
      expectedProfileRev,
    });
    if (query !== undefined) await this.requireCapability(PIN_CAPABILITY);
    return this.client.request("POST", "/v1/evals/releases", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-versions.create"),
      query,
      body: request,
    });
  }

  /**
   * The pin of a preview: its `as_of_commit_seq`, `graph_epoch` and
   * `profile_rev` as canonical strings, to pass to {@link create} with
   * `{ ...pin, idempotencyKey }`. Throws a `TypeError` when `preview` is not the
   * answer of a request with `dry_run` or when it has no such field (a server
   * that cannot pin does not send them), and a `RangeError` for a number that
   * JavaScript cannot hold exactly. It never fills a value in.
   */
  pinOf(preview: EvalDatasetVersion): EvalDatasetVersionPin {
    if (preview?.state !== "dry_run")
      throw new TypeError(
        "pinOf takes the answer of a preview (a create with dry_run true)",
      );
    for (const field of [
      "as_of_commit_seq",
      "graph_epoch",
      "profile_rev",
    ] as const) {
      if (preview[field] === undefined || preview[field] === null)
        throw new TypeError(
          `the preview has no ${field}: this server cannot pin a create to a preview`,
        );
    }
    return {
      expectedCommitSeq: canonicalCounter(
        "as_of_commit_seq",
        preview.as_of_commit_seq,
        U64_MAX,
      ),
      expectedGraphEpoch: canonicalCounter(
        "graph_epoch",
        preview.graph_epoch,
        U64_MAX,
      ),
      expectedProfileRev: canonicalCounter(
        "profile_rev",
        preview.profile_rev,
        U32_MAX,
      ),
    };
  }

  /** The query of a pin, or `undefined` when no pin is given. */
  private pinQuery(pin: {
    expectedCommitSeq?: string | number;
    expectedGraphEpoch?: string | number;
    expectedProfileRev?: string | number;
  }): Record<string, string> | undefined {
    const { expectedCommitSeq, expectedGraphEpoch, expectedProfileRev } = pin;
    if (
      expectedCommitSeq === undefined &&
      expectedGraphEpoch === undefined &&
      expectedProfileRev === undefined
    )
      return undefined;
    // The epoch is the call's, or the scope's: a client scoped to an epoch adds it to every request
    // and refuses a different one, so it is never replaced.
    const epoch = expectedGraphEpoch ?? this.client.graphEpoch;
    const missing = [
      ["expectedCommitSeq", expectedCommitSeq],
      ["expectedProfileRev", expectedProfileRev],
      ["expectedGraphEpoch", epoch],
    ]
      .filter(([, value]) => value === undefined)
      .map(([name]) => name);
    if (missing.length > 0)
      throw new TypeError(
        `a pinned create takes expectedCommitSeq, expectedProfileRev and expectedGraphEpoch together, all three of the preview (versions.pinOf(preview) reads them): missing ${missing.join(", ")}`,
      );
    const query: Record<string, string> = {
      expected_commit_seq: canonicalCounter(
        "expectedCommitSeq",
        expectedCommitSeq,
        U64_MAX,
      ),
      expected_profile_rev: canonicalCounter(
        "expectedProfileRev",
        expectedProfileRev,
        U32_MAX,
      ),
    };
    if (expectedGraphEpoch !== undefined)
      query.expected_graph_epoch = canonicalCounter(
        "expectedGraphEpoch",
        expectedGraphEpoch,
        U64_MAX,
      );
    return query;
  }
  /**
   * The visible dataset versions of a dataset, newest commit first
   * (`GET /v1/evals/releases`). A version that is queued, building or failed is
   * not in the list: read it with {@link get}. The list has no cursor.
   */
  list(
    dataset: string,
    options: EvalVersionListOptions = {},
  ): Promise<EvalDatasetVersionList> {
    const { limit, ...opts } = options;
    return this.client.request("GET", "/v1/evals/releases", {
      ...opts,
      query: { dataset, limit },
    });
  }

  /**
   * One dataset version by its id, `rel_…` (`GET /v1/evals/releases/get`): its
   * state, and its root once it is visible. A version with no job and no
   * facts is `404`.
   */
  get(
    dataset: string,
    version: string,
    opts: CallOptions = {},
  ): Promise<EvalDatasetVersion> {
    return this.client.request("GET", "/v1/evals/releases/get", {
      ...opts,
      query: { dataset, release: version },
    });
  }

  /**
   * Read the version until it is no longer `queued` or `building`, and return
   * it (`visible` or `failed`). Throws an `Error` named `TimeoutError` when it
   * is still open after `timeoutMs` (default 10 minutes).
   */
  async wait(
    dataset: string,
    version: string,
    options: EvalVersionWaitOptions = {},
  ): Promise<EvalDatasetVersion> {
    const { intervalMs = 2_000, timeoutMs = 600_000, ...opts } = options;
    const until = Date.now() + timeoutMs;
    for (;;) {
      const read = await this.get(dataset, version, opts);
      if (!isEvalVersionOpen(read)) return read;
      if (Date.now() >= until) {
        throw Object.assign(
          new Error(`dataset version ${version} is still ${read.state}`),
          { name: "TimeoutError" },
        );
      }
      await sleep(intervalMs, opts.signal);
    }
  }

  /**
   * One page of a visible version's items (`GET /v1/evals/releases/pages`): at
   * most 500 rows and 8 MiB. Pass `next_cursor` as `cursor` for the next page.
   * `404` until the version is visible.
   */
  pages(
    dataset: string,
    version: string,
    options: EvalVersionPagesOptions = {},
  ): Promise<EvalDatasetVersionPage> {
    const { cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/releases/pages", {
      ...opts,
      query: { dataset, release: version, cursor },
    });
  }

  /** Every row of a visible version, page after page. */
  async *rows(
    dataset: string,
    version: string,
    opts: CallOptions = {},
  ): AsyncGenerator<Record<string, unknown>> {
    let cursor: string | undefined;
    do {
      const page = await this.pages(dataset, version, { ...opts, cursor });
      yield* page.rows;
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }
}

// ---- rights ----------------------------------------------------------------

/** One constraint of a rule: `purpose`, `recipient`, `spatial` or `date_time`, an operator and the right operand(s). */
export interface EvalRightsConstraint {
  left: "purpose" | "recipient" | "spatial" | "date_time";
  op: "eq" | "is_any_of" | "lteq";
  right: string[];
}

/**
 * `POST /v1/evals/rights/draft`: a change of the rights of the dataset or of
 * one File.
 *
 * A prohibition (`effect: "prohibit"`, for example "do not train") narrows the
 * rights: any member with write access may make it, it applies at once to the
 * node and to everything derived from it, and **this API has no route to take
 * it away**. A permission (`effect: "permit"`) widens them: it waits as a draft
 * until an admin signs it in the console, and it changes nothing before then.
 * A hosted environment cannot prove an admin yet, so a draft permission cannot
 * be signed there.
 */
export interface EvalRightsDraftRequest {
  dataset: string;
  /** `dataset` (the default) or `file:<sha256>`. */
  node?: string | null;
  effect: "prohibit" | "permit";
  action: EvalRightsAction;
  constraints?: EvalRightsConstraint[];
  /** The SHA-256 of a File of the graph: the signed OK that backs a grant on customer data. */
  evidence?: string | null;
}

/**
 * A rights draft, or a narrowing in force. `state` is `applied` (the policy is
 * attached and in force) or `draft` (it waits for an admin to sign it in the
 * console, and `nodes` is empty).
 */
export interface EvalRightsDraft {
  /** `rights_draft`. */
  object: string;
  /** `pol_` and 24 hex of the dataset and the idempotency key. */
  id: string;
  dataset: string;
  state: "applied" | "draft";
  /** The nodes the policy is attached to: `dataset`, `file:<sha256>`. Empty for a draft. */
  nodes: string[];
  effect: "prohibit" | "permit";
  action: EvalRightsAction;
  constraints: EvalRightsConstraint[];
  evidence?: string | null;
  /** Who made the policy (`account:<id>`, `key:<id>`). */
  by?: string | null;
  commit_seq?: number | null;
}

/** An item a rights check found denied. */
export interface EvalRightsLeftOut {
  key: string;
  reasons: EvalRightsReason[];
}

/**
 * The decision of {@link EvalRightsNamespace.check}: one use, in a context,
 * for an item, a dataset version or the whole dataset.
 */
export interface EvalRightsCheck {
  /** `rights_check`. */
  object: string;
  dataset: string;
  /** `example` (an item), `release` (a dataset version) or `dataset`. */
  target: "example" | "release" | "dataset";
  /** The item's key, or the id of the dataset version. */
  name?: string | null;
  action: EvalRightsAction;
  context: EvalRightsContext;
  /** `permit`, `deny` or, for a version or a dataset, `partial` (some items are denied). */
  result: "permit" | "deny" | "partial";
  /** The reasons of an item's `deny`, or of the first denied items. */
  reasons: EvalRightsReason[];
  /** Roots (and the dataset) with neither a policy nor an origin. */
  unknown_roots: number;
  /** The policies that decided. */
  policies: string[];
  /** Items checked. */
  examples: number;
  /** Items the use denies. */
  excluded: number;
  /** The first 20 denied items, with their reasons. */
  left_out: EvalRightsLeftOut[];
}

/**
 * The options of {@link EvalRightsNamespace.check}. Name at most one of
 * `item` and `version`; with neither, the check covers the whole dataset.
 */
export interface EvalRightsCheckOptions extends CallOptions {
  /** The use to check. The server's default is `train`. */
  rightsAction?: EvalRightsAction;
  /** Check one item: its key or id (`ex_…`). */
  item?: string;
  /** Check a dataset version (`rel_…`) against the rights as they are now: a recheck. */
  version?: string;
  /** A processor id: `gpu-eu-secure`, … */
  processor?: string;
  /** `EU`. */
  region?: string;
  purpose?: string;
  /** `YYYY-MM-DD`. */
  date?: string;
}

/**
 * `client.evals.rights`: check, and draft a change of, the rights of a
 * dataset of kind `examples`. There is no method to sign a grant: an admin
 * signs it in the console.
 */
export class EvalRightsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Draft a rights change (`POST /v1/evals/rights/draft`). A prohibition
   * (`effect: "prohibit"`) is `state: "applied"` at once. A permission is
   * `state: "draft"` and takes effect only when an admin signs it in the
   * console; this client cannot sign. Any member with write access may draft.
   * The id comes from the dataset and the idempotency key (the client sends
   * one, or yours), so a repeated call with the same key and body answers the
   * same draft.
   */
  draft(
    request: EvalRightsDraftRequest,
    opts: CallOptions = {},
  ): Promise<EvalRightsDraft> {
    return this.client.request("POST", "/v1/evals/rights/draft", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("eval-rights.draft"),
      body: request,
    });
  }

  /** One draft or applied policy by its id, `pol_…` (`GET /v1/evals/rights/draft`). */
  getDraft(
    dataset: string,
    id: string,
    opts: CallOptions = {},
  ): Promise<EvalRightsDraft> {
    return this.client.request("GET", "/v1/evals/rights/draft", {
      ...opts,
      query: { dataset, id },
    });
  }

  /**
   * The decision of one use in a context (`GET /v1/evals/rights/check`), with
   * the policies and rules that decided and the first 20 denied items. No side
   * effects. `version` checks the items of a dataset version against the rights
   * as they are now.
   */
  check(
    dataset: string,
    options: EvalRightsCheckOptions = {},
  ): Promise<EvalRightsCheck> {
    const {
      rightsAction,
      item,
      version,
      processor,
      region,
      purpose,
      date,
      ...opts
    } = options;
    if (item !== undefined && version !== undefined)
      throw new TypeError("rights.check takes an item or a version, not both");
    return this.client.request("GET", "/v1/evals/rights/check", {
      ...opts,
      query: {
        dataset,
        target:
          item !== undefined
            ? "example"
            : version !== undefined
              ? "release"
              : "dataset",
        example: item,
        release: version,
        rights_action: rightsAction,
        processor,
        region,
        purpose,
        date,
      },
    });
  }
}
