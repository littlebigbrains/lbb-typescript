// Comparison reads of models (`client.evals.modelTable`, `modelDiff`, `modelEffects`,
// `modelSeeds`, `modelProgress` and `modelBest`): six read-only `GET` routes that answer
// "what moves the needle" for the models of a graph, both the trained models and the
// models that ran outside LBB. They write nothing, hold no balance and need no GPU.
//
//   GET /v1/evals/models/table      one row per model, one column per test
//   GET /v1/evals/models/diff       two models: what differs, and the results with their differences
//   GET /v1/evals/models/effects    pairs of models that differ in one factor, and the effect on one measure
//   GET /v1/evals/models/seeds      the seed group of one model and its noise bands
//   GET /v1/evals/models/progress   one column over time
//   GET /v1/evals/models/best       the best model of each column and what ties with it
//
// The wire types are in `database/crates/lbb-api/src/eval_model_compare.rs`. The contract
// (`contracts/openapi.json`) holds the same types and `Schemas` (`schema.ts`) has each of
// them under the same name once the contract lists the routes. The types below are the
// reading the client returns: an enum is a union of its values and a field the server
// leaves out is optional.
//
// What a reader keeps in mind:
//
// - Two kinds of results. A `scored` result is a number LBB computed from the predictions
//   of a model (Test results). A `reported` result is a number the caller stated. They sit
//   on separate columns and a difference never joins the two kinds.
// - A column is one exact test with one scoring rule. Two results share a column, and so a
//   difference, only when the test, its labels, the scorer, the label and the settings are
//   all equal. A field a reported result does not state equals no other field.
// - A scored result belongs to a trained model through the model's own training run. An arm
//   that only names a model in its text is not joined (`scan.arms_not_joined`).
// - An interval is LBB's paired interval over the same test images
//   (`interval.method: "paired_bootstrap"`), or the interval the caller stated
//   (`interval.method: "stated"`). With no interval, `interval_missing` says why and the
//   verdict is `no_paired_interval`. The client computes no difference, no interval and no
//   verdict.
// - `scan` says what the read looked at. With `scan.complete: false` a bound was reached or a
//   record was skipped: the figures are those of the part that was read.
import type { LbbClient, Schemas } from "./client.js";
import type { CallOptions } from "./transport.js";

/**
 * The entry of `GET /version`'s `capabilities` that says a server has all six comparison
 * reads. A server without it answers `404` to the six routes, and a `404` of `diff` or
 * `seeds` also means a model the graph does not have, so check the capability first with
 * {@link EvalsNamespace.supportsModelComparison}.
 */
export const MODEL_COMPARISON_CAPABILITY = "model_comparison_reads_v1";
export const MODEL_COMPARISON_DIRECTION_CAPABILITY =
  "model_comparison_direction_v1";

/** A caller's ranking for this read, not a stored property of the scorer. */
export type EvalCompareDirection = "higher" | "lower";

/** Columns a read of the table names or shows at most. */
export const MODEL_TABLE_COLUMNS_MAX = 50;

// ---- vocabulary -----------------------------------------------------------------

/** `scored`: LBB computed it from predictions the model made. `reported`: the caller stated it. */
export type EvalResultKind = "scored" | "reported";

/** The fixed list of warnings of a comparison. */
export type EvalCompareWarningCode =
  | "different_test"
  | "different_scorer"
  | "reference_changed"
  | "within_seed_noise"
  | "single_seed"
  | "several_factors"
  | "small_test"
  | "incomplete"
  | "train_test_overlap"
  | "reported_only"
  | "test_settings_differ"
  | "compute_differs";

/** One warning: a code of the fixed list and a short sentence that names what differs. */
export interface EvalCompareWarning {
  code: EvalCompareWarningCode;
  detail: string;
}

/**
 * What a difference can be called. `finding`: the paired interval excludes 0, the difference
 * is larger than the seed or re-run spread of the control (a band is known), and the pair
 * differs in exactly one counted factor family with every counted family known.
 * `within_seed_noise`: the interval excludes 0 and the difference is not larger than the
 * band. `not_distinguishable`: the paired interval includes 0. `unconfirmed`: the paired
 * interval excludes 0 and LBB does not call it a finding: no seed or re-run spread is known
 * for the control (a single seed), or the models differ in several factor families or in an
 * unknown one, so no single cause is named. `no_paired_interval`: LBB has no paired interval
 * of its own, so the difference is no finding; a stated interval is shown and never used for
 * a verdict.
 */
export type EvalCompareVerdict =
  | "finding"
  | "within_seed_noise"
  | "not_distinguishable"
  | "unconfirmed"
  | "no_paired_interval";

/** `paired_bootstrap`: LBB's paired interval over the test images. `stated`: the caller's own interval. */
export type EvalIntervalMethod = "paired_bootstrap" | "stated";

/**
 * Why a difference has no interval: `reported` (no interval stated against this model),
 * `not_paired` (the two scores could not be paired), `too_few_units` (fewer than 10 images) or
 * `not_computed` (the read computed its most intervals already, see `scan.limits`).
 */
export type EvalIntervalMissing =
  "reported" | "not_paired" | "too_few_units" | "not_computed";

/**
 * Where a cell's number comes from. `same_pod_evaluation`: the predictions of the model's own
 * training run, in the experiment the run recorded. `gpu_run_arm`: a GPU run of the trained
 * model. `reported`: the caller stated it.
 */
export type EvalCompareEvidenceBasis =
  "same_pod_evaluation" | "gpu_run_arm" | "reported";

/** Why a model has no cell on a column, when it is more than `not_tested`. */
export type EvalCompareGapReason =
  | "not_tested"
  | "predictions_deleted"
  | "predictions_unreadable"
  | "run_not_finished"
  | "run_failed"
  | "reported_only";

// ---- columns and cells ----------------------------------------------------------

/** The test of a column. */
export interface EvalCompareTest {
  /** What a person calls the test: a dataset's name, or the name a caller reported. */
  name?: string | null;
  /** The dataset of this graph (`ds_…`). */
  dataset?: string | null;
  /** A frozen dataset version (`rel_…`) a reported result names. */
  release?: string | null;
  /**
   * Scored: the stamp of the labels the arm was scored against. Reported: the reference
   * version as the caller states it; absent when it is not stated.
   */
  reference?: string | null;
  /** Scored: the images that count. Reported: the examples the caller states. */
  examples?: number | null;
  /** What `examples` counts (reported only). */
  n_unit?: string | null;
  /** The gold items of this column's label, when the source states them. */
  gold?: number | null;
}

/** The scorer of a column. */
export interface EvalCompareScorer {
  /** `box_f1` for a box experiment's arm; the caller's name for a reported result. */
  name: string;
  /** `b1` for a box experiment; reported: absent when the caller did not state it. */
  version?: string | null;
  /** A box experiment's matching rule (`iou`, `centre_scale`, `confidence`), as text. */
  params?: Record<string, string>;
}

/**
 * One column: an exact test with one scoring rule. Two results are on one column only when
 * every field here is equal.
 */
export interface EvalCompareColumn {
  /** `col_` and 24 hex characters. Stable while the column's fields are. */
  key: string;
  kind: EvalResultKind;
  /** What is measured: `f1` for a scored column, the scorer's name for a reported one. */
  metric: string;
  /** A label of the test, or `all`. */
  label: string;
  /** `detect` for a scored column. */
  task?: string | null;
  test: EvalCompareTest;
  scorer: EvalCompareScorer;
  /** How the test was run: the arm's params (scored) or the result's `test_settings` (reported). */
  settings?: Record<string, string>;
  /** How many models have a result on this column. */
  models: number;
}

/** The evidence behind a cell: where the number comes from. */
export interface EvalCompareEvidence {
  basis: EvalCompareEvidenceBasis;
  /** Scored: the box experiment and the arm. */
  experiment?: string | null;
  arm?: string | null;
  /** Scored: the SHA-256 of the predictions file that was scored. */
  predictions?: string | null;
  /** Scored: when the arm was added. Reported: when it was reported (RFC 3339). */
  at?: string | null;
  /** Reported: who reported it. */
  by?: string | null;
  /** Reported: the File (SHA-256) and the place in it the number was read from. */
  file?: string | null;
  location?: string | null;
}

/** The counts behind a scored value, at the experiment's confidence threshold. */
export interface EvalCompareFigures {
  precision: number;
  recall: number;
  tp: number;
  fp: number;
  fn: number;
}

/**
 * The spread of a metric over runs that should give one number. `source`: `seeds` (the
 * models of a seed group), `reruns` (one model tested again on the same column with other
 * predictions) or `borrowed` (reserved: a hint from a sibling group).
 */
export interface EvalCompareBand {
  source: string;
  n: number;
  min: number;
  max: number;
  /** `max - min`. */
  spread: number;
  /** With three or more values. */
  mean?: number | null;
  sd?: number | null;
}

/** The interval of a difference. */
export interface EvalCompareInterval {
  low: number;
  high: number;
  method: EvalIntervalMethod;
  /** A paired interval: its draws and the images it resampled. */
  draws?: number | null;
  units?: number | null;
}

/**
 * The difference of two models on one column: `value` is `a` minus `b`, and `b` is the
 * baseline.
 */
export interface EvalCompareDelta {
  column: string;
  a: string;
  b: string;
  a_value: number;
  b_value: number;
  value: number;
  interval?: EvalCompareInterval | null;
  interval_missing?: EvalIntervalMissing | null;
  verdict: EvalCompareVerdict;
  /** The noise band the rule used: the larger of the control's seed spread and re-run spread. */
  band?: EvalCompareBand | null;
  warnings?: EvalCompareWarning[];
}

/**
 * One model's result on one column. A model tested more than once on a column shows its
 * latest run. The others are counted in `runs` and their spread is `rerun_band`.
 */
export interface EvalCompareCell {
  column: string;
  model: string;
  value: number;
  /** Scored: the counts behind `value`. */
  figures?: EvalCompareFigures | null;
  /** Reported: the interval the caller stated of `value`, `[low, high]`. It is no paired interval. */
  stated_ci?: number[] | null;
  /** Scored: how many of the scored images were in the model's training data. */
  overlap?: number | null;
  evidence: EvalCompareEvidence;
  /** Distinct runs of this model on this column (distinct predictions files). */
  runs: number;
  rerun_band?: EvalCompareBand | null;
  warnings?: EvalCompareWarning[];
  /**
   * A table read with `baseline`: the difference to the baseline model's cell on this
   * column. Absent for the baseline row, and when the baseline has no cell there.
   */
  vs_baseline?: EvalCompareDelta | null;
}

/** A model with no cell on a column, when the reason is more than plain `not_tested`. */
export interface EvalCompareGap {
  column: string;
  reason: EvalCompareGapReason;
}

// ---- models ---------------------------------------------------------------------

/** The base of a model. */
export interface EvalCompareBase {
  name?: string | null;
  revision?: string | null;
  family?: string | null;
  params?: number | null;
}

/** The seed group a model is in: the models with the same factors but the seed. */
export interface EvalCompareSeedGroupRef {
  key: string;
  /** Models in the group, in the part of the graph this read took. */
  size: number;
}

/** A model as the comparison reads name it. */
export interface EvalCompareModel {
  id: string;
  name: string;
  /** `trained` or `external`. */
  source: string;
  status: Schemas["EvalModelStatus"];
  /** RFC 3339. For an imported model, when it ran. */
  created: string;
  record_source?: string | null;
  group?: string | null;
  tags?: string[];
  decision?: Schemas["EvalModelDecision"] | null;
  method?: string | null;
  base: EvalCompareBase;
  seed?: number | null;
  seed_group?: EvalCompareSeedGroupRef | null;
  /** The model this one started from or resumed (`mdl_…`). */
  parent?: string | null;
  /** The model this one is meant to differ from in one family (`mdl_…`). */
  control?: string | null;
  factor_declared?: string[];
  /** Fields of the record that are not known: a factor listed here never equals the same factor of another model. */
  unknown?: string[];
  gpu?: string | null;
  gpu_seconds?: number | null;
  cost?: Schemas["EvalModelCost"] | null;
  /** The rows the model trained on in all, when the data states them. */
  rows?: number | null;
}

// ---- the scan -------------------------------------------------------------------

/** A count of what a read looked at: what the graph holds, what the read took, what it could not use. */
export interface EvalCompareScanCount {
  total: number;
  read: number;
  skipped: number;
}

/** A bound a read reached. */
export interface EvalCompareLimit {
  /** `models`, `experiments`, `reports`, `arms`, `columns`, `intervals`, `pairs`, `points` or `time`. */
  what: string;
  limit: number;
  /** What there was beyond the limit, when it is known. */
  total?: number | null;
}

/**
 * What a read looked at, and what it left. `complete: false` means a bound was reached or a
 * record was skipped: the figures of the answer are then those of the part that was read.
 */
export interface EvalCompareScan {
  complete: boolean;
  models: EvalCompareScanCount;
  experiments: EvalCompareScanCount;
  reports: EvalCompareScanCount;
  arms: EvalCompareScanCount;
  /** Why arms did not join a model, by reason: `no_model`, `unknown_model`, `external_model`, `no_evidence`, `conflicting_model`, `no_predictions`, `dataset_gone`. */
  arms_not_joined?: Record<string, number>;
  limits?: EvalCompareLimit[];
}

// ---- the table ------------------------------------------------------------------

/** A row of the table: a model, its factors and its results. */
export interface EvalModelTableRow {
  model: EvalCompareModel;
  /** The datasets the model used, with weights and rows. */
  data?: Schemas["EvalModelDataset"][];
  /** Only the keys of `param_columns`. */
  params?: Record<string, string>;
  reward?: string[];
  /** The value the row is grouped under, in a read with `groupBy`. */
  group_key?: string | null;
  /** One cell for each of the answer's columns that the model has a result on. */
  cells: EvalCompareCell[];
  /** Columns the model has no cell on, with a reason that is more than `not_tested`. A column in neither `cells` nor `gaps` is `not_tested`. */
  gaps?: EvalCompareGap[];
}

/** `GET /v1/evals/models/table` */
export interface EvalModelTable {
  /** `eval_model_table`. */
  object: string;
  /** The columns shown, the ones with the most models first. */
  columns: EvalCompareColumn[];
  /** Columns that exist for the models of the filter. */
  columns_total: number;
  /** The parameter keys whose value differs between the rows of the page. */
  param_columns: string[];
  group_by?: string | null;
  /** The baseline model of the read, when `baseline` was given. */
  baseline?: EvalCompareModel | null;
  rows: EvalModelTableRow[];
  /** Models that match the filter, in all. */
  total: number;
  has_more: boolean;
  next_cursor?: string | null;
  scan: EvalCompareScan;
}

// ---- the diff -------------------------------------------------------------------

/** What one model has of an item of a family. */
export interface EvalCompareChange {
  /** A parameter key, a dataset, `base`, `method`, a reward ref, `seed`. */
  item: string;
  /** The value for `a` and for `b`; absent or null when the model has no such item. */
  a?: string | null;
  b?: string | null;
}

/** One factor family of the diff of two models. */
export interface EvalCompareFamily {
  /** `data`, `base`, `method`, `params`, `seed`, `code`, `compute` or `parent`. */
  family: string;
  /** `true` for the five families the factor digest holds. `code`, `compute` and `parent` are shown and not counted in `several_factors`. */
  counted: boolean;
  /** Absent when a model does not know its value (see `unknown_for`). */
  differs?: boolean | null;
  /** Models whose record lists this family as unknown. */
  unknown_for?: string[];
  /** The items that differ. */
  changes?: EvalCompareChange[];
  /** A short list of what is the same (at most 20 items). */
  same?: string[];
}

/** The two results of a model pair on one shared column, and their difference. */
export interface EvalCompareResultLine {
  column: string;
  a: EvalCompareCell;
  b: EvalCompareCell;
  /** Absent when a warning withholds it (`warnings` says which). */
  delta?: EvalCompareDelta | null;
  warnings?: EvalCompareWarning[];
}

/** Results of the two models that cannot share a difference, with why, or a column of one side only. */
export interface EvalCompareNotComparable {
  /** The column of `a` and the column of `b`; one is absent when the model has no result on a near column. */
  a?: string | null;
  b?: string | null;
  warnings?: EvalCompareWarning[];
}

/** `GET /v1/evals/models/diff` */
export interface EvalModelDiff {
  /** `eval_model_diff`. */
  object: string;
  a: EvalCompareModel;
  b: EvalCompareModel;
  /** Every factor family: the five of the digest, then `code`, `compute` and `parent`. */
  families: EvalCompareFamily[];
  /** The counted families that differ. */
  families_differing: string[];
  /** `true` when `a` is the control of `b`, or `b` of `a`, as the author declared. */
  declared_control: boolean;
  /** The warnings of the pair: `several_factors`, `compute_differs`. */
  warnings?: EvalCompareWarning[];
  /** Every column both models have a result on, scored columns first. */
  columns: EvalCompareColumn[];
  results: EvalCompareResultLine[];
  not_comparable?: EvalCompareNotComparable[];
  /** The columns only `a` has a result on, and those only `b` has. */
  only_a?: string[];
  only_b?: string[];
  scan: EvalCompareScan;
}

// ---- effects --------------------------------------------------------------------

/** `one_factor`: the two models differ in exactly one counted family. `declared_control`: `a` names `b` as its control. */
export type EvalEffectBasis = "one_factor" | "declared_control";

/** One pair of models and the effect of the factor that differs. */
export interface EvalEffectPair {
  basis: EvalEffectBasis;
  /** The counted families that differ (one for `one_factor`). */
  families: string[];
  /** The newer model of a `one_factor` pair; of a `declared_control` pair, the model that names the control. */
  a: string;
  b: string;
  delta: EvalCompareDelta;
  /** The warnings of the pair itself (`several_factors`, `compute_differs`). The warnings of the difference are in `delta`. */
  warnings?: EvalCompareWarning[];
}

/** The pairs of one family in server order (smallest signed delta first for `lower`). */
export interface EvalEffectGroup {
  /** `data`, `base`, `method`, `params` or `seed`; a `declared_control` pair that differs in several families is in `several`, and one that differs in none is in `none`. */
  family: string;
  pairs: EvalEffectPair[];
}

/** `GET /v1/evals/models/effects` */
export interface EvalModelEffects {
  direction?: EvalCompareDirection | null;
  /** `eval_model_effects`. */
  object: string;
  columns: EvalCompareColumn[];
  /** The models the pairs name. */
  models: EvalCompareModel[];
  groups: EvalEffectGroup[];
  /** Pairs that matched, in all, before the bound on listed pairs. */
  pairs_total: number;
  scan: EvalCompareScan;
}

// ---- seeds ----------------------------------------------------------------------

/** The noise band of a seed group on one column. */
export interface EvalSeedBand {
  column: string;
  /** The band over the group's models, when two or more have a cell on the column. */
  seeds?: EvalCompareBand | null;
  /** The widest re-run band of a model of the group on this column. */
  reruns?: EvalCompareBand | null;
  /** The value of each model of the group that has a cell, in the order of `members`. */
  values: EvalSeedValue[];
}

/** One model's value in a band. */
export interface EvalSeedValue {
  model: string;
  value: number;
}

/**
 * `group`: two or more models share the factors and differ in the seed. `single_seed`: the
 * model is the only one with its factors, so there is no seed band. `unknown_factors`: a
 * factor of the model is unknown, so no group can be formed.
 */
export type EvalSeedStatus = "group" | "single_seed" | "unknown_factors";

/** `GET /v1/evals/models/seeds` */
export interface EvalModelSeeds {
  /** `eval_model_seeds`. */
  object: string;
  status: EvalSeedStatus;
  /** The model that was asked for. */
  model: EvalCompareModel;
  /** The group's models, the model that was asked for included, oldest first. */
  members: EvalCompareModel[];
  columns: EvalCompareColumn[];
  bands: EvalSeedBand[];
  warnings?: EvalCompareWarning[];
  scan: EvalCompareScan;
}

// ---- progress -------------------------------------------------------------------

/** One model on the progress of a column. */
export interface EvalProgressPoint {
  model: string;
  name: string;
  /** The model's creation time, RFC 3339. */
  at: string;
  value: number;
  /** The colour key of the point: its method or base family, or `other`. */
  color: string;
  decision?: Schemas["EvalModelDecision"] | null;
  /** The point sets a new best. */
  best_so_far: boolean;
  kind: EvalResultKind;
  warnings?: EvalCompareWarning[];
}

/** `GET /v1/evals/models/progress` */
export interface EvalModelProgressSeries {
  direction?: EvalCompareDirection | null;
  /** `eval_model_progress`. */
  object: string;
  column: EvalCompareColumn;
  /** `method` or `base_family`. */
  color_by: string;
  /** The colour keys that points use: at most five, then `other`. */
  colors: string[];
  /** Oldest first. A model with more than one run on the column shows its latest. */
  points: EvalProgressPoint[];
  scan: EvalCompareScan;
}

// ---- best -----------------------------------------------------------------------

/** A model that ties with the best one on a column, or has no interval to it. */
export interface EvalBestTie {
  model: string;
  value: number;
  /** `best` minus this model's value. */
  delta: EvalCompareDelta;
}

/** The best model of one column. */
export interface EvalBestEntry {
  column: string;
  best: EvalCompareCell;
  /** Models with a result on the column, the best one included. */
  candidates: number;
  /** Models whose difference to the best has an interval that includes 0 (paired, or one the caller stated). */
  tied?: EvalBestTie[];
  /** Models with no difference interval to the best one: LBB cannot say they are behind it. */
  unresolved?: EvalBestTie[];
}

/** `GET /v1/evals/models/best` */
export interface EvalModelBest {
  direction?: EvalCompareDirection | null;
  /** `eval_model_best`. */
  object: string;
  columns: EvalCompareColumn[];
  models: EvalCompareModel[];
  best: EvalBestEntry[];
  scan: EvalCompareScan;
}

// ---- what a call takes ----------------------------------------------------------

/**
 * Which column or columns a read looks at. Name one column with `column`, or narrow by
 * `metric`, `label`, `test` and `kind` (all exact). With no field every column is meant.
 */
export interface ModelColumnSelector {
  /** One column, by its key (`col_…`). */
  column?: string;
  /** `f1` for a scored column, or the scorer's name for a reported one. */
  metric?: string;
  /** A label of the test, or `all`. */
  label?: string;
  /** The test's name or its dataset id. */
  test?: string;
  /** `scored` or `reported`. */
  kind?: EvalResultKind;
}

/** `modelTable`: the filters, the columns, the grouping and the page. */
export interface ModelTableOptions {
  /** `trained` or `external`. */
  source?: "trained" | "external";
  /** A status of a model, such as `done`. */
  status?: Schemas["EvalModelStatus"];
  /** The method, such as `lora` or `grpo`. */
  method?: string;
  /** The family of the base, such as `qwen3-vl`. */
  baseFamily?: string;
  /** A tag the model has. */
  tag?: string;
  /** `none` is a model with no decision yet. */
  decision?: Schemas["EvalModelDecision"] | "none";
  /** The series the model belongs to. */
  group?: string;
  /** A dataset (`ds_…`) or a dataset version (`rel_…`) the model trained on. */
  used?: string;
  /** The earliest creation time, RFC 3339 or `YYYY-MM-DD`. */
  createdFrom?: string;
  /** The latest creation time, RFC 3339 or `YYYY-MM-DD`. */
  createdTo?: string;
  /** A parameter and its value, `key=value`. */
  param?: string;
  /** A model, by id or name: every cell shows its difference to this model's cell on the same column. */
  baseline?: string;
  /** The columns to show, by key, at most 50. Default: the columns with the most models. */
  column?: string | readonly string[];
  /** How many columns to show, 1 to 50 (default 20). */
  columns?: number;
  /** Only columns of this kind. */
  kind?: EvalResultKind;
  /** Rows are ordered by this value and carry it as `group_key`. */
  groupBy?: "group" | "base_family" | "method" | `param:${string}`;
  /** `created_desc` (default), `created_asc` or `name`. */
  sort?: "created_desc" | "created_asc" | "name";
  /** Rows a page holds, 1 to 100 (default 50). */
  limit?: number;
  /** The `next_cursor` of the page before. */
  cursor?: string;
}

/** `modelBest`, `modelProgress` and `modelEffects` alone support ranking. */
export interface ModelRankingOptions extends ModelColumnSelector {
  /** Choose a ranking for one exact reported `column` from the table. Other filters must match.
   * Omit for the original highest-first reads. Never changes the sign of a delta or interval. */
  direction?: EvalCompareDirection;
}

/** `modelEffects`: the column selector, the family and the number of pairs. */
export interface ModelEffectsOptions extends ModelRankingOptions {
  /** Only pairs that differ in this family. */
  family?: "data" | "base" | "method" | "params" | "seed";
  /** Pairs to list, 1 to 200 (default 50). */
  limit?: number;
}

/** `modelProgress`: the column selector (it must name exactly one column) and the colouring. */
export interface ModelProgressOptions extends ModelRankingOptions {
  /** `method` (default) or `base_family`. */
  colorBy?: "method" | "base_family";
}

// ---- the calls ------------------------------------------------------------------

function required(value: string, name: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new TypeError(`${name} is required: a model, by id (mdl_…) or name`);
  return value;
}

// Structural typing (and plain JS) can pass a ranking to a read that cannot apply it.
function rejectDirection(options: object) {
  if ("direction" in options && options.direction !== undefined)
    throw new TypeError(
      "direction applies only to modelProgress, modelBest and modelEffects",
    );
}

type RequireCapability = (capability: string) => Promise<void>;

export async function requireModelComparisonDirection(
  requireCapability: RequireCapability,
): Promise<void> {
  // Both checks use the client's one cached GET /version.
  await requireCapability(MODEL_COMPARISON_CAPABILITY);
  await requireCapability(MODEL_COMPARISON_DIRECTION_CAPABILITY);
}

// Plain JS or structural typing can supply the table-only `columns` option.
// Capture it alongside the wire fields, without forwarding it to the request.
type RankingCallOptions = CallOptions & { columns?: unknown };

async function rankedRead<
  T extends EvalModelProgressSeries | EvalModelBest | EvalModelEffects,
>(
  requireCapability: RequireCapability,
  query: ModelRankingOptions,
  columnCount: unknown,
  read: () => Promise<T>,
): Promise<T> {
  // Validate exactly what will be sent, even when the caller uses getters.
  const { direction, column, kind } = query;
  if (direction === undefined) return read();
  if (direction !== "higher" && direction !== "lower")
    throw new TypeError("direction must be higher or lower");
  if (
    typeof column !== "string" ||
    !/^col_[0-9a-fA-F]{24}$/.test(column) ||
    columnCount !== undefined ||
    (kind !== undefined && kind !== "reported")
  )
    throw new TypeError("direction requires one exact reported column key");
  await requireModelComparisonDirection(requireCapability);
  const answer = await read();
  // Older servers can ignore query parameters. Check even an empty or partial read.
  if (answer?.direction !== direction)
    throw new Error(`Server did not acknowledge direction=${direction}`);
  const columns = "column" in answer ? [answer.column] : answer.columns;
  if (
    columns.length > 1 ||
    columns.some((c) => c.key !== column || c.kind !== "reported")
  )
    throw new Error("Server ranked a different or non-reported column");
  return answer;
}

/** `GET /v1/evals/models/table` */
export function modelTable(
  client: LbbClient,
  options: ModelTableOptions & CallOptions = {},
): Promise<EvalModelTable> {
  rejectDirection(options);
  const {
    source,
    status,
    method,
    baseFamily,
    tag,
    decision,
    group,
    used,
    createdFrom,
    createdTo,
    param,
    baseline,
    column,
    columns,
    kind,
    groupBy,
    sort,
    limit,
    cursor,
    ...opts
  } = options;
  const keys = column === undefined ? undefined : [column].flat();
  if (keys && keys.length > MODEL_TABLE_COLUMNS_MAX)
    throw new RangeError(
      `column names at most ${MODEL_TABLE_COLUMNS_MAX} columns, not ${keys.length}`,
    );
  return client.request("GET", "/v1/evals/models/table", {
    ...opts,
    query: {
      source,
      status,
      method,
      base_family: baseFamily,
      tag,
      decision,
      group,
      used,
      created_from: createdFrom,
      created_to: createdTo,
      param,
      baseline,
      column: keys?.length ? keys.join(",") : undefined,
      columns,
      kind,
      group_by: groupBy,
      sort,
      limit,
      cursor,
    },
  });
}

/**
 * Every page of {@link modelTable}, one page after the other, from the page the options name
 * (`cursor`). A page is yielded whole, with its own `columns` and `scan`: a reader checks
 * `scan.complete` of each page before it reads the figures as whole.
 */
export async function* modelTablePages(
  client: LbbClient,
  options: ModelTableOptions & CallOptions = {},
): AsyncGenerator<EvalModelTable> {
  let cursor = options.cursor;
  for (;;) {
    const page = await modelTable(client, { ...options, cursor });
    yield page;
    if (!page.has_more || !page.next_cursor) return;
    cursor = page.next_cursor;
  }
}

/** `GET /v1/evals/models/diff` */
export function modelDiff(
  client: LbbClient,
  a: string,
  b: string,
  opts: CallOptions = {},
): Promise<EvalModelDiff> {
  rejectDirection(opts);
  return client.request("GET", "/v1/evals/models/diff", {
    ...opts,
    query: { a: required(a, "a"), b: required(b, "b") },
  });
}

/** `GET /v1/evals/models/effects` */
export function modelEffects(
  client: LbbClient,
  requireCapability: RequireCapability,
  options: ModelEffectsOptions & RankingCallOptions = {},
): Promise<EvalModelEffects> {
  const {
    column,
    columns,
    metric,
    label,
    test,
    kind,
    direction,
    family,
    limit,
    ...opts
  } = options;
  const query = { column, metric, label, test, kind, direction, family, limit };
  return rankedRead(requireCapability, query, columns, () =>
    client.request<EvalModelEffects>("GET", "/v1/evals/models/effects", {
      ...opts,
      query,
    }),
  );
}

/** `GET /v1/evals/models/seeds` */
export function modelSeeds(
  client: LbbClient,
  id: string,
  options: ModelColumnSelector & CallOptions = {},
): Promise<EvalModelSeeds> {
  rejectDirection(options);
  const { column, metric, label, test, kind, ...opts } = options;
  return client.request("GET", "/v1/evals/models/seeds", {
    ...opts,
    query: { id: required(id, "id"), column, metric, label, test, kind },
  });
}

/** `GET /v1/evals/models/progress` */
export function modelProgress(
  client: LbbClient,
  requireCapability: RequireCapability,
  options: ModelProgressOptions & RankingCallOptions = {},
): Promise<EvalModelProgressSeries> {
  const {
    column,
    columns,
    metric,
    label,
    test,
    kind,
    direction,
    colorBy,
    ...opts
  } = options;
  const query = {
    column,
    metric,
    label,
    test,
    kind,
    direction,
    color_by: colorBy,
  };
  return rankedRead(requireCapability, query, columns, () =>
    client.request<EvalModelProgressSeries>(
      "GET",
      "/v1/evals/models/progress",
      { ...opts, query },
    ),
  );
}

/** `GET /v1/evals/models/best` */
export function modelBest(
  client: LbbClient,
  requireCapability: RequireCapability,
  options: ModelRankingOptions & RankingCallOptions = {},
): Promise<EvalModelBest> {
  const { column, columns, metric, label, test, kind, direction, ...opts } =
    options;
  const query = { column, metric, label, test, kind, direction };
  return rankedRead(requireCapability, query, columns, () =>
    client.request<EvalModelBest>("GET", "/v1/evals/models/best", {
      ...opts,
      query,
    }),
  );
}

/**
 * Whether the server advertises the six comparison reads
 * ({@link MODEL_COMPARISON_CAPABILITY} in the `capabilities` of `GET /version`).
 */
export async function supportsModelComparison(
  client: LbbClient,
  opts: CallOptions = {},
): Promise<boolean> {
  const version = await client.request<Schemas["VersionResponse"]>(
    "GET",
    "/version",
    opts,
  );
  const capabilities: unknown = version?.capabilities;
  return (
    Array.isArray(capabilities) &&
    capabilities.includes(MODEL_COMPARISON_CAPABILITY)
  );
}
