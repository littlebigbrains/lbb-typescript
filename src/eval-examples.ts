// Examples datasets (`client.evals.examples`, and the profile and report
// routes of `client.evals.datasets`): a dataset of kind `examples` keeps small
// sets of named slots (an image, a page, a text, a pair of answers) with
// annotations on them, under a task profile, as facts in the dataset's graph.
// The routes, limits and error codes are in `docs/architecture/examples-api.md`
// (the examples API page) and the wire types in
// `database/crates/lbb-api/src/eval_examples.rs`.
//
// The contract (`contracts/openapi.json`) holds the same types, and `Schemas`
// (`schema.ts`) has each of them under the same name. The types below are the
// reading the client returns: an enum is a union of its values, and a field the
// server leaves out is optional.
import type { LbbClient, Schemas } from "./client.js";
import {
  previewSyntheticRoutes,
  requestImport,
  type EvalSyntheticRoutesRequest,
  type EvalExamplesImported,
  type EvalExamplesImportRequest,
} from "./eval-intake.js";
import {
  previewOrdinaryImport,
  type EvalOrdinaryImportRequest,
  type EvalOrdinaryImportOptions,
} from "./ordinary-import.js";
import type { CallOptions } from "./transport.js";

/** `ds_…`-scoped examples, by the status a person gave them. */
export type EvalExampleStatus = "todo" | "in_progress" | "done" | "skipped";
/** The split of an example; an example without one is unassigned. */
export type EvalExampleSplit = "train" | "val" | "test" | "holdout";
/** What an annotation is for. `judgment` is one rater's answer. */
export type EvalExampleStance = "gold" | "exclude" | "context" | "judgment";
/** The outcome of a preference. */
export type EvalExampleOutcome = "a" | "b" | "tie" | "abstain";
/** Where the data of an examples dataset came from. */
export type EvalExampleOriginKind =
  | "synthetic"
  | "public_permissive"
  | "public_non_commercial"
  | "public_unknown"
  | "upload"
  | "restricted";
/** `{ kind }`: set when the dataset is created. */
export interface EvalDatasetOrigin {
  kind: EvalExampleOriginKind;
}

/** A named input of an example. Exactly one of `file`, `text` or `entity` is set. */
export interface EvalExampleSlot {
  name: string;
  /** The SHA-256 of a File of the graph. */
  file?: string | null;
  text?: string | null;
  /** The IRI of a graph entity, read as of `as_of`. */
  entity?: string | null;
  as_of?: number | null;
  /** The element of a list slot. */
  index?: number | null;
  /** `system`, `user`, `assistant` or `tool` for a chat turn. */
  role?: string | null;
  /** A candidate's id, for example `a7`. */
  candidate_id?: string | null;
  /** Pixels, for an image slot. */
  width?: number | null;
  height?: number | null;
  media?: string | null;
}

/** What an annotation points at: a slot, another annotation, or (nothing set) the example. */
export interface EvalExampleTarget {
  slot?: string | null;
  index?: number | null;
  annotation?: string | null;
}

/** What an annotation says, by `kind`. */
export type EvalExampleBody =
  | { kind: "label"; label: string }
  | { kind: "scale"; per_px: number; unit: string }
  | { kind: "exemplar"; label: string }
  | {
      kind: "value";
      property: string;
      value: unknown;
      unit?: string | null;
      accept?: string[];
    }
  | {
      kind: "preference";
      a: string;
      b: string;
      outcome: EvalExampleOutcome;
      margin?: number | null;
    }
  | { kind: "abstain" };

/** A link to another annotation of the same example. */
export interface EvalExampleLink {
  name: string;
  to: string;
}

/**
 * A typed selector: `{ t: "polyline", v: [...] }`. The types are `box`,
 * `point`, `polyline`, `polygon`, `keypoints`, `mask`, `span`, `turn`, `time`
 * and `cell`; the server checks the grammar.
 */
export type EvalExampleSelector = { t: string } & Record<string, unknown>;

/** An annotation as the server answers it. */
export interface EvalExampleAnnotation {
  /** Stable: it survives a reorder and the delete of other annotations. */
  id: string;
  target?: EvalExampleTarget;
  body: EvalExampleBody;
  selector?: EvalExampleSelector | null;
  stance: EvalExampleStance;
  /** Who made it: `account:<id>`, `key:<id>`, `model:…`, `judge:…`, `import:…`. */
  agent: string;
  proposed_by?: string | null;
  /** The judgments a gold was adjudicated from. */
  derived_from?: string[];
  /** `majority` or `owner` on an adjudicated gold. */
  adjudication?: string | null;
  properties?: Record<string, unknown>;
  links?: EvalExampleLink[];
  uncertain?: boolean;
  confidence?: number | null;
  /** `mcp` when an agent wrote it through the MCP tools. */
  via?: string | null;
}

/** An example as the server answers it. */
export interface EvalExample {
  key: string;
  name?: string | null;
  status: EvalExampleStatus;
  split?: EvalExampleSplit | null;
  independence?: string | null;
  group?: string | null;
  labelled_for?: string[];
  position?: number;
  slots?: EvalExampleSlot[];
  /** Gold, context and exclude annotations. */
  annotations?: EvalExampleAnnotation[];
  /** Each rater's own annotations (stance `judgment`). */
  judgments?: EvalExampleAnnotation[];
  /** Properties of the example itself (`"on": "example"` in the profile). */
  properties?: Record<string, unknown>;
}

/**
 * An annotation in a write. The server sets `agent`, `via`, `proposed_by`,
 * `derived_from` and `adjudication`: a request that sends one is refused. A
 * missing `id` is minted (`an_` and 16 hex); a client id is
 * `[A-Za-z0-9_-]{1,40}`, unique in the example.
 */
export interface EvalExampleAnnotationWrite {
  id?: string | null;
  target?: EvalExampleTarget;
  body: EvalExampleBody;
  selector?: EvalExampleSelector | null;
  /** `gold`, `exclude` or `context` in a save; `judgment` in a judgment. */
  stance?: EvalExampleStance | null;
  properties?: Record<string, unknown>;
  links?: EvalExampleLink[];
  uncertain?: boolean;
  confidence?: number | null;
}

/** An example in a save: its facts in full. The save replaces the example's scope. */
export interface EvalExampleWrite {
  /** 1 to 200 characters, no control character. The id (`ex_…`) comes from it. */
  key: string;
  name?: string | null;
  status: EvalExampleStatus;
  split?: EvalExampleSplit | null;
  independence?: string | null;
  group?: string | null;
  labelled_for?: string[];
  /** The place in the queue; absent keeps the example's place, or 0. */
  position?: number | null;
  slots?: EvalExampleSlot[];
  annotations?: EvalExampleAnnotationWrite[];
  /** Properties of the example itself (`"on": "example"` in the profile), at most 16. */
  properties?: Record<string, unknown>;
  /** The `rev` the caller read; another current `rev` is 409 `example_rev_mismatch`. */
  expected_rev?: string | null;
}

/** `POST /v1/evals/examples`: up to 50 examples in one commit. */
export interface EvalExamplesSaveRequest {
  /** The dataset's id (`ds_…`). */
  dataset: string;
  examples: EvalExampleWrite[];
  /** `mcp` when the MCP tools save for an agent. */
  via?: "mcp" | null;
}

/** What a save did to one example. */
export type EvalExampleSaveOutcome = "created" | "updated" | "unchanged";

/** The answer for one example of a save. */
export interface EvalExampleSaved {
  key: string;
  /** `ex_` and 24 hex of the dataset and the key. */
  id: string;
  outcome: EvalExampleSaveOutcome;
  /** The example's revision now: pass it as `expected_rev` of the next save. */
  rev: string;
  /** The annotation ids in the order of the request's annotations. */
  annotation_ids: string[];
}

/** `POST /v1/evals/examples`: the examples saved. */
export interface EvalExamplesSaved {
  /** `example_save`. */
  object: string;
  dataset: string;
  /** The graph commit of the save; absent when nothing changed. */
  commit_seq?: number;
  results: EvalExampleSaved[];
}

/** A File an example's slot names. */
export interface EvalExampleFile {
  sha256: string;
  name?: string;
  bytes?: number;
}

/** One judged item: a pair, or a run. */
export type EvalExampleItemResult =
  "decisive" | "tie" | "undecided" | "all_abstained";

export interface EvalExampleJudgedItem {
  result: EvalExampleItemResult;
  /** The label of a run, absent for a preference. */
  label?: string;
  /** The judgments that agreed, or, for an undecided item, the candidates to pick from. */
  judgments: string[];
  /** The id of the gold written for the item, when there is one. */
  gold?: string;
}

/** Where the adjudication of an example stands. */
export interface EvalExampleAdjudication {
  /** `none`, `majority` or `owner`, from the profile. */
  mode: string;
  /** Raters who judged, abstainers included. */
  raters: number;
  items: EvalExampleJudgedItem[];
  /** Every item that had no majority is settled by an owner gold. */
  resolved: boolean;
}

/** `GET /v1/evals/examples/get`: one example. */
export interface EvalExampleRead {
  /** `example`. */
  object: string;
  dataset: string;
  /** `ex_…`. */
  id: string;
  /** The revision of the example's own facts (not its judgments). */
  rev: string;
  /** The graph commit the example was read at. */
  commit_seq?: number;
  example: EvalExample;
  files?: EvalExampleFile[];
  adjudication?: EvalExampleAdjudication;
  /** The caller's agent key (`account:<id>`, `key:<id>`, `token`). */
  me?: string;
  /** A save in parts that is open; absent on an ordinary example. */
  saving?: EvalExampleSaving;
}

/** A save of an example in parts that is open. */
export interface EvalExampleSaving {
  /** `sv_…`. */
  save: string;
  /** Commits done. */
  done: number;
  /** Commits planned. */
  parts: number;
}

/** One example in a list. */
export interface EvalExampleSummary {
  id: string;
  key: string;
  name?: string;
  status: EvalExampleStatus;
  split?: EvalExampleSplit;
  group?: string;
  position: number;
  /** Annotations in the example scope. */
  annotations: number;
  /** Judgments of every rater. */
  judgments: number;
  uncertain: boolean;
  /** In queue `disagree`: `true` when an owner gold settles every item. */
  resolved?: boolean;
}

/** `GET /v1/evals/examples`: a page of examples, ordered by position and key. */
export interface EvalExampleList {
  /** `example_list`. */
  object: string;
  dataset: string;
  data: EvalExampleSummary[];
  has_more: boolean;
  next_cursor?: string;
}

/** One commit that changed an example. */
export interface EvalExampleCommit {
  seq: number;
  /** RFC 3339. */
  at?: string;
  /** Statements added. */
  added: number;
  /** Statements removed. */
  removed: number;
}

/** `GET /v1/evals/examples/history`: the commits that changed the example, newest first. */
export interface EvalExampleHistory {
  /** `example_history`. */
  object: string;
  dataset: string;
  id: string;
  commits: EvalExampleCommit[];
  has_more: boolean;
  next_cursor?: string;
}

/** `DELETE /v1/evals/examples`. */
export interface EvalExampleDeleted {
  id: string;
  /** `example`. */
  object: string;
  deleted: boolean;
  commit_seq?: number;
}

/** `POST /v1/evals/examples/judgments`: a rater's judgments of one example. */
export interface EvalExampleJudgmentRequest {
  dataset: string;
  /** The example's key or its id (`ex_…`). */
  example: string;
  /** Each is a `judgment`. An abstention is one annotation with the body `abstain`. */
  annotations: EvalExampleAnnotationWrite[];
  /** A name for the rater (1 to 40 characters of `A-Za-z0-9_-`); absent: the caller. */
  rater?: string | null;
  /** `mcp` when the MCP tools save for an agent. */
  via?: "mcp" | null;
}

/** `POST /v1/evals/examples/adjudicate`. */
export interface EvalExampleAdjudicateRequest {
  dataset: string;
  /** The example's key or its id. */
  example: string;
  /** Judgment ids; the copy of each becomes gold with `adjudication: owner`. */
  pick?: string[];
}

/** `…/judgments` and `…/adjudicate`: what was saved and where the adjudication stands. */
export interface EvalExampleJudged {
  /** `example`. */
  object: string;
  dataset: string;
  id: string;
  /** The rater whose judgments were saved (`account:42`). */
  rater?: string;
  annotation_ids?: string[];
  commit_seq?: number;
  adjudication: EvalExampleAdjudication;
}

/** Examples by status and split, of one examples dataset. */
export interface EvalExamplesCounts {
  examples: number;
  /** `todo`, `in_progress`, `done`, `skipped`: a key for each. */
  by_status: Record<string, number>;
  /** `train`, `val`, `test`, `holdout`, `unassigned`: a key for each. */
  by_split: Record<string, number>;
}

/** Counts of the label-page queues. */
export interface EvalExamplesQueues {
  todo: number;
  disagree: number;
  uncertain: number;
  audit: number;
  /** Always 0 until the experiments leg. */
  proposals: number;
}

/** Agreement of the raters, per judged item. */
export interface EvalExamplesAgreement {
  examples_judged: number;
  items: number;
  with_majority: number;
  share_with_majority?: number;
  examples_all_items_with_majority: number;
  /** Cohen's kappa for two raters on categorical items. */
  kappa?: number;
  judgments: number;
  abstain: number;
  tie: number;
}

/** One label of the profile with its code and its use. */
export interface EvalExamplesLabel {
  code: number;
  name: string;
  selectors: string[];
}

/** `GET /v1/evals/datasets/report`: counts, queues, agreement and the whole label list. */
export interface EvalExamplesReport {
  /** `examples_report`. */
  object: string;
  dataset: string;
  profile_rev: number;
  counts: EvalExamplesCounts;
  queues: EvalExamplesQueues;
  agreement: EvalExamplesAgreement;
  labels: EvalExamplesLabel[];
}

/** One group of a measurement. */
export interface EvalMeasurementGroup {
  /** The value of each `group_by` key. A key with no value is `-`. */
  key: Record<string, string>;
  /** The total in the unit of the measurement, rounded to six decimals. */
  value: number;
  /** The examples that add to the group. */
  examples: number;
  /** The gold annotations that make the value; 0 for a sum of a property of the example itself. */
  annotations: number;
}

/** An example that did not add to the groups, and why. */
export interface EvalMeasurementLeftOut {
  example: string;
  /** `saving`, `uncalibrated`, `unreadable`, or the code of the rule that failed (`scale_ambiguous`, `scale_invalid`). */
  reason: string;
}

/** What a measurement read held and what it left out. */
export interface EvalMeasurementsAccount {
  /** The examples of the dataset at the commit. */
  examples: number;
  /** The `done` examples that make the groups. */
  measured: number;
  /** The examples that are not `done`, by status: `todo`, `in_progress` and `skipped`. */
  not_done: Record<string, number>;
  /** `done` examples left out because a save in parts of them is open. */
  saving: number;
  /** `done` examples left out because their scale is ambiguous or cannot convert, or their facts could not be read. */
  invalid: number;
  /** Gold lengths and areas left out of the sums because no calibration holds for the shape. */
  uncalibrated: number;
  /** The examples that have such a shape. */
  uncalibrated_examples: number;
  /** At most 20 of the examples left out, with the reason. */
  left_out: EvalMeasurementLeftOut[];
}

/**
 * `GET /v1/evals/measurements`: one measurement of the profile over the
 * completed gold of the dataset, read at one commit. Examples that are not
 * `done`, and gold shapes with no calibration, are never added: `account`
 * counts them, and `complete` is false when any `done` example or shape was
 * left out.
 */
export interface EvalMeasurements {
  /** `measurements`. */
  object: string;
  dataset: string;
  profile_rev: number;
  /** The measurement's id in the profile. */
  measurement: string;
  /** `count`, `length`, `area` or `sum`. */
  quantity: string;
  group_by: string[];
  labels: string[];
  /** The unit of `value`; absent for a count. `px` and `px2` when the profile has no calibration unit. */
  unit?: string | null;
  /** Whether a length or an area is in a calibrated unit. */
  scaled: boolean;
  /** The graph commit every page of this measurement is read at. */
  commit_seq: number;
  complete: boolean;
  account: EvalMeasurementsAccount;
  /** The groups of the whole measurement, not of this page. */
  total_groups: number;
  /** A page of the groups, ordered by key. */
  groups: EvalMeasurementGroup[];
  has_more: boolean;
  next_cursor?: string | null;
  /** With `format=measurements_csv`: every group as CSV text. */
  csv?: string | null;
}

export type EvalClassificationArm = Schemas["EvalClassificationArm"];
export type EvalClassificationReport = Schemas["EvalClassificationReport"];
export interface EvalClassificationOptions extends CallOptions {
  release: string;
  rootDigest: string;
  graphEpoch: string;
  task: string;
  baselineSha256: string;
  candidateSha256: string;
}

export type EvalExamplesRouteComparisonCandidatePins =
  Schemas["EvalExamplesRouteComparisonCandidatePins"];
export type EvalExamplesRouteComparisonEstimateRequest =
  Schemas["EvalExamplesRouteComparisonEstimateRequest"];
export type EvalExamplesRouteComparisonEstimateSpend =
  Schemas["EvalExamplesRouteComparisonEstimateSpend"];
export type EvalExamplesRouteComparisonEstimate =
  Schemas["EvalExamplesRouteComparisonEstimate"];
export type EvalExamplesRouteComparisonRequest =
  Schemas["EvalExamplesRouteComparisonRequest"];
export type EvalExamplesRouteComparisonSpend =
  Schemas["EvalExamplesRouteComparisonSpend"];
export type EvalExamplesRouteComparison =
  Schemas["EvalExamplesRouteComparison"];

export type EvalRouteComparisonEstimateOptions = Omit<
  CallOptions,
  "idempotencyKey"
> & { expectedGraphEpoch?: string };
export type EvalRouteComparisonOptions = Omit<
  EvalRouteComparisonEstimateOptions,
  "retry" | "maxRetries"
>;

function routeComparisonCallOptions(
  graphEpoch: string,
  { expectedGraphEpoch, headers, ...opts }: EvalRouteComparisonEstimateOptions,
) {
  if (expectedGraphEpoch !== undefined && expectedGraphEpoch !== graphEpoch) {
    throw new TypeError("expectedGraphEpoch must match request.graph_epoch");
  }
  return {
    ...opts,
    // A key does not make a comparison replay-safe, even as a custom header.
    headers:
      headers &&
      Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => name.toLowerCase() !== "idempotency-key",
        ),
      ),
    query:
      expectedGraphEpoch !== undefined
        ? { expected_graph_epoch: expectedGraphEpoch }
        : undefined,
  };
}

/** The options of {@link EvalExamplesNamespace.measurements}. */
export interface EvalMeasurementsOptions extends CallOptions {
  /** The id of a measurement of the profile; optional when the profile declares one. */
  measurement?: string;
  /** Groups per page, 1 to 2,000; default 500. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** The options of {@link EvalExamplesNamespace.measurementsAll}: `limit` is the size of a page. */
export type EvalMeasurementsAllOptions = Omit<
  EvalMeasurementsOptions,
  "cursor"
>;

/** The options of {@link EvalExamplesNamespace.measurementsCsv}: an export holds every group, so it has no page. */
export type EvalMeasurementsCsvOptions = Omit<
  EvalMeasurementsOptions,
  "cursor" | "limit"
>;

/** The server capability (`GET /version`) that says the build has the measurements route. */
const EVAL_MEASUREMENTS_CAPABILITY = "evals_measurements_v1";

/** The fields an examples dataset adds to a dataset record. */
export interface EvalExamplesDatasetFields {
  /** The task profile of the current revision. */
  profile?: Record<string, unknown>;
  profile_rev?: number;
  origin?: EvalDatasetOrigin;
  /** In a get: examples by status and split. `item_count` is 0: read this. */
  counts?: EvalExamplesCounts;
}

/** An examples dataset: the dataset record with the examples fields. */
export type EvalExamplesDataset = Omit<Schemas["EvalDataset"], "kind"> &
  EvalExamplesDatasetFields & {
    kind: Schemas["EvalDataset"]["kind"] | "examples";
  };

/** A page of datasets of any kind, examples included. */
export interface EvalAnyDatasetList {
  object: string;
  data: EvalExamplesDataset[];
  has_more: boolean;
  next_cursor?: string | null;
}

/** `POST /v1/evals/datasets` for `kind: "examples"`. Give `template` or `profile`, not both. */
export interface EvalExamplesDatasetCreateRequest {
  name: string;
  kind: "examples";
  /** A template name, for example `vision.measure` or `pref.pairs`. */
  template?: string;
  /** The task profile, at most 64 labels. */
  profile?: Record<string, unknown>;
  /** Default `upload`. */
  origin?: EvalDatasetOrigin;
}

/** The filters of {@link EvalExamplesNamespace.list}. */
export interface EvalExampleListOptions extends CallOptions {
  status?: EvalExampleStatus;
  /** `train`, `val`, `test`, `holdout` or `unassigned`. */
  split?: EvalExampleSplit | "unassigned";
  /** Keep examples with a gold annotation of this label name. */
  label?: string;
  /** `todo`, `disagree`, `uncertain`, `audit` or `proposals`. */
  queue?: "todo" | "disagree" | "uncertain" | "audit" | "proposals";
  /** With `queue: "disagree"`: `true` lists the settled examples. */
  resolved?: boolean;
  /** Examples per page, 1 to 500; default 100. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** The options of {@link EvalExamplesNamespace.get}. */
export interface EvalExampleGetOptions extends CallOptions {
  /** Read the example as that graph commit left it. */
  asOfCommitSeq?: number;
}

/** The options of {@link EvalExamplesNamespace.history}. */
export interface EvalExampleHistoryOptions extends CallOptions {
  /** Commits per page, 1 to 20; default 20. */
  limit?: number;
  cursor?: string;
}

/**
 * `client.evals.examples`: save, list, all, get, history, measurements, delete, judge and
 * adjudicate the examples of a dataset of kind `examples`. While the server's
 * `LBB_EXAMPLES_DATASETS` is off, every call fails with
 * `409 examples_not_enabled`.
 */
export class EvalExamplesNamespace {
  constructor(
    private readonly client: LbbClient,
    private readonly requireCapability?: (capability: string) => Promise<void>,
  ) {}

  /** Compare uploaded predictions. This does not verify model identity or authorize promotion. */
  async classificationReport(
    dataset: string,
    options: EvalClassificationOptions,
  ): Promise<EvalClassificationReport> {
    await this.requireCapability?.("examples_classification_report_v1");
    const {
      release,
      rootDigest,
      graphEpoch,
      task,
      baselineSha256,
      candidateSha256,
      ...opts
    } = options;
    return this.client.request(
      "GET",
      "/v1/evals/examples/classification-report",
      {
        ...opts,
        query: {
          dataset,
          release,
          root_digest: rootDigest,
          graph_epoch: graphEpoch,
          task,
          baseline_sha256: baselineSha256,
          candidate_sha256: candidateSha256,
        },
      },
    );
  }

  /** Estimate the frozen test split without calling a model or reserving spend. */
  async routeComparisonEstimate(
    request: EvalExamplesRouteComparisonEstimateRequest,
    options: EvalRouteComparisonEstimateOptions = {},
  ): Promise<EvalExamplesRouteComparisonEstimate> {
    const opts = routeComparisonCallOptions(request.graph_epoch, options);
    await this.requireCapability?.("examples_route_comparison_v1");
    return this.client.request(
      "POST",
      "/v1/evals/examples/route-comparison/estimate",
      {
        ...opts,
        body: request,
        idempotencyKey: undefined,
      },
    );
  }

  /**
   * Run the paid comparison with the estimate's digest and model pins. The SDK
   * never retries: repeating the request can spend again. `stop_micro_usd`
   * stops further dispatch; it is not a guaranteed ceiling on the final bill.
   */
  async routeComparison(
    request: EvalExamplesRouteComparisonRequest,
    options: EvalRouteComparisonOptions = {},
  ): Promise<EvalExamplesRouteComparison> {
    const opts = routeComparisonCallOptions(request.graph_epoch, options);
    await this.requireCapability?.("examples_route_comparison_v1");
    return this.client.request("POST", "/v1/evals/examples/route-comparison", {
      ...opts,
      body: request,
      retry: false,
      maxRetries: 0,
      idempotencyKey: undefined,
    });
  }

  /**
   * Save up to 50 examples in one commit (`POST /v1/evals/examples`). A save
   * is the example's whole state: an annotation it leaves out is removed, one
   * it keeps by `id` keeps its facts. A save does not touch the example's
   * judgments. One refused example refuses the request: `400 example_invalid`
   * lists every reason in `details`; a stale `expected_rev` is `409
   * example_rev_mismatch`. The client sends an idempotency key (or yours), so
   * a retry answers the first answer.
   */
  save(
    request: EvalExamplesSaveRequest,
    opts: CallOptions = {},
  ): Promise<EvalExamplesSaved> {
    return this.client.request("POST", "/v1/evals/examples", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("eval-examples.save"),
      body: request,
    });
  }

  /**
   * One page of the examples of a dataset, by position and key
   * (`GET /v1/evals/examples`). `queue` picks a label-page queue; `split` is
   * the split set on the live example.
   */
  list(
    dataset: string,
    options: EvalExampleListOptions = {},
  ): Promise<EvalExampleList> {
    const { status, split, label, queue, resolved, limit, cursor, ...opts } =
      options;
    return this.client.request("GET", "/v1/evals/examples", {
      ...opts,
      query: { dataset, status, split, label, queue, resolved, limit, cursor },
    });
  }

  /** Every example the filters match, page after page. */
  async *all(
    dataset: string,
    options: Omit<EvalExampleListOptions, "cursor"> = {},
  ): AsyncGenerator<EvalExampleSummary> {
    let cursor: string | undefined;
    do {
      const page = await this.list(dataset, { ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
  }

  /**
   * One example in full, by key or id (`GET /v1/evals/examples/get`): slots,
   * annotations, judgments, its `rev`, the Files it names, and the state of
   * the adjudication. A dataset with blind raters answers only the caller's
   * own judgments. `asOfCommitSeq` reads the example as that commit left it.
   */
  get(
    dataset: string,
    example: string,
    options: EvalExampleGetOptions = {},
  ): Promise<EvalExampleRead> {
    const { asOfCommitSeq, ...opts } = options;
    return this.client.request("GET", "/v1/evals/examples/get", {
      ...opts,
      query: { dataset, example, as_of_commit_seq: asOfCommitSeq },
    });
  }

  /**
   * The commits that changed an example, newest first
   * (`GET /v1/evals/examples/history`). A commit older than the graph's
   * retention is not listed.
   */
  history(
    dataset: string,
    example: string,
    options: EvalExampleHistoryOptions = {},
  ): Promise<EvalExampleHistory> {
    const { limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/examples/history", {
      ...opts,
      query: { dataset, example, limit, cursor },
    });
  }

  /**
   * One page of one measurement of the profile over the completed gold of a
   * dataset (`GET /v1/evals/measurements`): the groups with their `value`,
   * the examples that add to each and the annotations that make it, and the
   * `account` of every example and shape that was left out. Every page of one
   * measurement is read at the commit of the first (`commit_seq`).
   *
   * The client checks the capability `evals_measurements_v1` first and fails
   * with `LbbCapabilityError` on a server without the route, so a 404 is never
   * read as "no data". A server where `LBB_EXAMPLES_DATASETS` is off for the
   * environment answers `409 examples_not_enabled`. A `sum` over values in two
   * units is `400 measurement_units_mixed`.
   */
  async measurements(
    dataset: string,
    options: EvalMeasurementsOptions = {},
  ): Promise<EvalMeasurements> {
    await this.requireCapability?.(EVAL_MEASUREMENTS_CAPABILITY);
    const { measurement, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/measurements", {
      ...opts,
      query: { dataset, measurement, limit, cursor },
    });
  }

  /**
   * Every group of a measurement, page after page at one commit, as one
   * answer: the first page's fields with all the groups and `has_more: false`.
   */
  async measurementsAll(
    dataset: string,
    options: EvalMeasurementsAllOptions = {},
  ): Promise<EvalMeasurements> {
    const first = await this.measurements(dataset, options);
    const groups = [...first.groups];
    let page = first;
    while (page.has_more && page.next_cursor) {
      page = await this.measurements(dataset, {
        ...options,
        cursor: page.next_cursor,
      });
      groups.push(...page.groups);
    }
    const all: EvalMeasurements = { ...first, groups, has_more: false };
    delete all.next_cursor;
    return all;
  }

  /**
   * A measurement as CSV text (`format=measurements_csv`): a header, then a
   * row for each group, with CRLF line ends. Every text cell is guarded against
   * a spreadsheet formula (a cell that begins with `=`, `+`, `-` or `@` gets a
   * leading `'`), and the last column, `complete`, says whether any done
   * example or shape was left out. The answer holds `csv` and the account.
   */
  async measurementsCsv(
    dataset: string,
    options: EvalMeasurementsCsvOptions = {},
  ): Promise<EvalMeasurements & { csv: string }> {
    await this.requireCapability?.(EVAL_MEASUREMENTS_CAPABILITY);
    const { measurement, ...opts } = options;
    const answer = await this.client.request<EvalMeasurements>(
      "GET",
      "/v1/evals/measurements",
      {
        ...opts,
        query: { dataset, measurement, format: "measurements_csv" },
      },
    );
    if (typeof answer.csv !== "string") {
      throw new TypeError("the server answered no csv for measurements_csv");
    }
    return { ...answer, csv: answer.csv };
  }

  /**
   * Delete an example (`DELETE /v1/evals/examples`): a save to the empty
   * state, its raters' judgments included. A repeat answers the same.
   */
  delete(
    dataset: string,
    example: string,
    opts: CallOptions = {},
  ): Promise<EvalExampleDeleted> {
    return this.client.request("DELETE", "/v1/evals/examples", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-examples.delete"),
      query: { dataset, example },
    });
  }

  /**
   * Save one rater's judgments of an example
   * (`POST /v1/evals/examples/judgments`). Only on a dataset whose profile has
   * two raters or more. A rater judges an example once: another judgment by
   * the same rater is `409 rater_twice`. With `raters.adjudication:
   * "majority"` the save that completes the raters adjudicates by itself.
   */
  judge(
    request: EvalExampleJudgmentRequest,
    opts: CallOptions = {},
  ): Promise<EvalExampleJudged> {
    return this.client.request("POST", "/v1/evals/examples/judgments", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-examples.judge"),
      body: request,
    });
  }

  /**
   * Adjudicate the judgments of an example now
   * (`POST /v1/evals/examples/adjudicate`). With `pick` (judgment ids) the
   * owner settles the items; without it the dataset's rule runs.
   */
  adjudicate(
    request: EvalExampleAdjudicateRequest,
    opts: CallOptions = {},
  ): Promise<EvalExampleJudged> {
    return this.client.request("POST", "/v1/evals/examples/adjudicate", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-examples.adjudicate"),
      body: request,
    });
  }

  /** Review one ordinary window (examples_import_guard_v1). Only plan.confirm() writes. */
  previewOrdinaryImport(
    request: EvalOrdinaryImportRequest,
    opts: EvalOrdinaryImportOptions = {},
  ) {
    return previewOrdinaryImport(
      this.client,
      this.requireCapability,
      request,
      opts,
    );
  }

  /** Preview fictional review items for a synthetic-origin text.route dataset. No model is called. */
  previewSyntheticRoutes(
    request: EvalSyntheticRoutesRequest,
    opts: Pick<CallOptions, "idempotencyKey" | "signal"> = {},
  ) {
    return previewSyntheticRoutes(this.client, request, opts);
  }

  /**
   * Bring items into a dataset from Files, an archive, another dataset, a
   * COCO file or a JSON Lines file (`POST /v1/evals/examples/import`), at most
   * 500 items an import. **Preview first:** with `dry_run: true` nothing is
   * written and the answer has the counts (`read`, `created`, `updated`,
   * `unchanged`), a sample of three items as they would be saved, the rights
   * the items get (data trains by default) and the mapping with its defaults
   * filled in. A label no profile label takes is in `unmapped_labels` and the
   * import is refused unless `mapping.drop_unmapped`. Without `dry_run` the
   * items are saved in batches of 50 by the same rules as {@link save}, and an
   * existing item with the same key is replaced by its new state. The client
   * sends an idempotency key (or yours): the same import with the same key
   * writes nothing twice. Needs the server's `LBB_EXAMPLES_DATASETS` setting
   * on for the environment.
   */
  importExamples(
    request: EvalExamplesImportRequest,
    opts: CallOptions = {},
  ): Promise<EvalExamplesImported> {
    return requestImport(this.client, request, opts);
  }
}
