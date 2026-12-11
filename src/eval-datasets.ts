// Evals datasets (`client.evals.datasets`): named sets of examples with the
// outputs a correct run gives, which workflow tests, experiments and
// template evals share. The first kind is `values`: each item holds an input
// text, the property values a correct run reads from it, and the values it
// must leave out. A dataset exports in the files of a template's samples
// (`records.json` and `expected.json`), and an answer key loads back as the
// same items. A workflow test has one dataset: saving the test again brings
// that dataset up to date. Reference: `docs/reference/server.md` ("Evals
// datasets").
import type { LbbClient, Schemas } from "./client.js";
import type {
  EvalExamplesDataset,
  EvalExamplesDatasetCreateRequest,
  EvalExamplesReport,
} from "./eval-examples.js";
import type { CallOptions } from "./transport.js";

/** A dataset: its name, kind, grading settings and, from `get`, its items. */
export type EvalDataset = Schemas["EvalDataset"];
/** One example: a name, the input text, `values` and `leave_out`. */
export type EvalDatasetItem = Schemas["EvalDatasetItem"];
/** One label of an item: a value in `values`, or in `leave_out` one a correct run must not write. */
export type EvalExpectedValue = Schemas["EvalExpectedValue"];
/** Who gave a label: a person's answer on a test or a review item, `{ kind, id, at }`. */
export type EvalGradeSource = Schemas["EvalGradeSource"];
/** A dataset to create: items, or a `source` (a workflow test). */
export type EvalDatasetCreateRequest = Schemas["EvalDatasetCreateRequest"];
/** A dataset as a template's samples: `records` and `expected`. */
export type EvalDatasetExport = Schemas["EvalDatasetExport"];
export type EvalCocoExport = Schemas["EvalCocoExport"];
/** One page of datasets. */
export type EvalDatasetList = Schemas["EvalDatasetList"];
/** One item with its boxes, from `item`: `{ object: "dataset_item", dataset, item, commit_seq }`. */
export type EvalDatasetItemRead = Schemas["EvalDatasetItemRead"];
/** A deleted dataset: `{ id, object: "eval_dataset", deleted: true }`. */
export type EvalDatasetDeleted = Schemas["EvalDatasetDeleted"];
/**
 * A dataset's counts from `summary`: `{ object: "eval_dataset_summary", id, kind,
 * item_count, commit_seq?, status?, boxes?, labels? }`. A `boxes` dataset in the graph
 * also answers its items by `status`, its `boxes` and the boxes of each label.
 */
export type EvalDatasetSummary = Schemas["EvalDatasetSummary"];
/** `summary`'s `status`: a `boxes` dataset's items that are `todo`, `done` and `skipped`. */
export type EvalDatasetSummaryStatus = Schemas["EvalDatasetSummaryStatus"];
/** One entry of `summary`'s `labels`: a label's name and its boxes. */
export type EvalDatasetSummaryLabel = Schemas["EvalDatasetSummaryLabel"];

/** The page of {@link EvalDatasetsNamespace.list}. */
export interface EvalDatasetListOptions extends CallOptions {
  /** Datasets per page, 1 to 50; default 20. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** The page of {@link EvalDatasetsNamespace.get}. */
export interface EvalDatasetGetOptions extends CallOptions {
  /** Items of a page of a `boxes` dataset, 1 to 500; default 100. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** How {@link EvalDatasetsNamespace.item} names an item: by its name or by its file's SHA-256. */
export type EvalDatasetItemSelector = { name: string } | { file: string };

/** `item` options: `asOfCommitSeq` reads a `boxes` dataset's item as an earlier save left it. */
export interface EvalDatasetItemOptions extends CallOptions {
  /** The graph commit to read at: the `commit_seq` of a save. */
  asOfCommitSeq?: number;
}

/** `client.evals.datasets`: create, list, all, get, summary, allItems, item, addItems, setLabels, updateProfile, report, export, coco and delete. */
export class EvalDatasetsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Create a dataset with its first `items`, or save a workflow test's
   * answers (`source: { kind: "test", id }`). A test has one dataset, which
   * the test names (`test.dataset`): saving the test again brings that
   * dataset up to date and returns it with the same id. At most 500 items of
   * a `values` dataset; a `boxes` dataset keeps its items as graph facts on
   * their files, with no limit on their number and at most 4,000 boxes on an
   * image. The client sends an
   * idempotency key (or yours), so a retry answers the same dataset; the
   * same key with another body fails with `409 idempotency_conflict`.
   * `kind: "examples"` makes a dataset of examples from a `template`
   * (`vision.measure`, `pref.pairs`) or a `profile`, with an `origin`; a
   * server whose `LBB_EXAMPLES_DATASETS` is off answers `409
   * examples_not_enabled`.
   */
  create(
    request: EvalExamplesDatasetCreateRequest,
    opts?: CallOptions,
  ): Promise<EvalExamplesDataset>;
  create(
    request: EvalDatasetCreateRequest,
    opts?: CallOptions,
  ): Promise<EvalDataset>;
  create(
    request: EvalDatasetCreateRequest | EvalExamplesDatasetCreateRequest,
    opts: CallOptions = {},
  ): Promise<EvalDataset | EvalExamplesDataset> {
    return this.client.request("POST", "/v1/evals/datasets", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-datasets.create"),
      body: request,
    });
  }

  /** One page of the graph's datasets, newest first, without their items. */
  list(options: EvalDatasetListOptions = {}): Promise<EvalDatasetList> {
    const { limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/datasets", {
      ...opts,
      query: { limit, cursor },
    });
  }

  /** Every dataset, page after page. */
  async *all(
    options: Omit<EvalDatasetListOptions, "cursor"> = {},
  ): AsyncGenerator<EvalDataset> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
  }

  /**
   * One dataset with its items. A `boxes` dataset keeps its items in the
   * graph (`storage: "graph"`): the answer is one page of them (`limit`,
   * `cursor`) with `next_cursor`, the cursor of the next page. A `values`
   * dataset answers every item.
   */
  get(id: string, options: EvalDatasetGetOptions = {}): Promise<EvalDataset> {
    const { limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/datasets/get", {
      ...opts,
      query: { id, limit, cursor },
    });
  }

  /**
   * A dataset's counts without its items (`GET /v1/evals/datasets/summary`),
   * read from the graph at once however many items it has. A `boxes` dataset
   * in the graph answers `item_count`, `status` (`{ todo, done, skipped }`; an
   * item with no status is `done`), `boxes` (the boxes over all items, without
   * ignore regions) and `labels` (`{ label, boxes }` for each label that has
   * boxes, the most boxes first and by name among equals, at most 200). Any
   * other dataset answers `id`, `kind` and `item_count` only. A dataset that
   * does not exist fails with `404`. The route needs a server that has it: an
   * older server answers `404`.
   */
  summary(id: string, opts: CallOptions = {}): Promise<EvalDatasetSummary> {
    return this.client.request("GET", "/v1/evals/datasets/summary", {
      ...opts,
      query: { id },
    });
  }

  /** Every item of a dataset, page after page. */
  async *allItems(
    id: string,
    options: Omit<EvalDatasetGetOptions, "cursor"> = {},
  ): AsyncGenerator<EvalDatasetItem> {
    let cursor: string | undefined;
    do {
      const page = await this.get(id, { ...options, cursor });
      yield* page.items ?? [];
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }

  /**
   * One item with its boxes, by `name` or by `file` (the SHA-256 of its
   * image). With `asOfCommitSeq`, a `boxes` dataset in the graph answers the
   * item as the save at that graph commit left it: the history of an image.
   */
  item(
    id: string,
    selector: EvalDatasetItemSelector,
    options: EvalDatasetItemOptions = {},
  ): Promise<EvalDatasetItemRead> {
    const { asOfCommitSeq, ...opts } = options;
    return this.client.request("GET", "/v1/evals/datasets/item", {
      ...opts,
      query: {
        id,
        name: "name" in selector ? selector.name : undefined,
        file: "file" in selector ? selector.file : undefined,
        as_of_commit_seq: asOfCommitSeq,
      },
    });
  }

  /**
   * Add items (`POST /v1/evals/datasets/items`). An item with the name of
   * an item the dataset has replaces it in its place. A `boxes` dataset
   * saves each item as graph facts (saving one image is one commit that
   * replaces that item's boxes and status), and the answer holds the items
   * as sent and the graph commit (`commit_seq`). A dataset made before graph
   * storage moves into the graph with its first write. The client sends an
   * idempotency key (or yours), so a retry is safe.
   */
  addItems(
    id: string,
    items: EvalDatasetItem[],
    opts: CallOptions = {},
  ): Promise<EvalDataset> {
    return this.client.request("POST", "/v1/evals/datasets/items", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-datasets.items"),
      body: { id, items },
    });
  }

  /**
   * Set the labels of a `boxes` dataset (`POST /v1/evals/datasets/labels`):
   * `labels` is the full new ordered list (the order is what the number keys
   * pick; 1 to 64 distinct labels of 1 to 64 characters) and `rename` maps an
   * old label to its new name. A label has an id that does not change
   * (`install.label_ids`, in the order of `install.labels`): a rename, a
   * reorder or a new label is one graph commit that rewrites no box, and the
   * history keeps the old names. Each new name is in `labels` and no label
   * has it yet, each old name is a label and is not in `labels`. A label of
   * the dataset that is in neither is removed: that fails with
   * `409 eval_dataset_label_in_use` (the message counts the boxes and images)
   * while a box or an item uses it, and nothing is written. Box experiment
   * arms keep what their files' labels meant when they were added, so no
   * change of the labels changes a score. Change the labels of one dataset
   * one request at a time. Answers the dataset's record, without its items.
   * The client sends an idempotency key (or yours).
   */
  setLabels(
    id: string,
    labels: string[],
    rename?: Record<string, string>,
    opts: CallOptions = {},
  ): Promise<EvalDataset> {
    return this.client.request("POST", "/v1/evals/datasets/labels", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-datasets.labels"),
      query: { id },
      body:
        rename && Object.keys(rename).length ? { labels, rename } : { labels },
    });
  }

  /**
   * Replace the profile of an examples dataset
   * (`POST /v1/evals/datasets/profile`). `expectedRev` is the `profile_rev`
   * the caller read; another value is `409 example_rev_mismatch`. A label
   * keeps its code by name, a new label takes the next code, and a code is
   * never reused. A change that would invalidate saved annotations is `409
   * profile_in_use` with the counts in `details`. Answers the dataset.
   */
  updateProfile(
    id: string,
    profile: Record<string, unknown>,
    expectedRev: number,
    opts: CallOptions = {},
  ): Promise<EvalExamplesDataset> {
    return this.client.request("POST", "/v1/evals/datasets/profile", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-datasets.profile"),
      body: { id, profile, expected_rev: expectedRev },
    });
  }

  /**
   * The state of an examples dataset (`GET /v1/evals/datasets/report`):
   * counts, the label-page queues, the raters' agreement per judged item and
   * the whole label list. It reads every example (at most 5,000), so it is
   * for a dataset page, not for a loop.
   */
  report(id: string, opts: CallOptions = {}): Promise<EvalExamplesReport> {
    return this.client.request("GET", "/v1/evals/datasets/report", {
      ...opts,
      query: { id },
    });
  }

  /**
   * The dataset as a template's samples: `records` (records.json) and
   * `expected` (expected.json).
   */
  export(id: string, opts: CallOptions = {}): Promise<EvalDatasetExport> {
    return this.client.request("GET", "/v1/evals/datasets/export", {
      ...opts,
      query: { id },
    });
  }

  /**
   * A `boxes` dataset in the COCO object detection format
   * (`GET /v1/evals/datasets/coco`): one image per item (`file_name` is the
   * item's name, `lbb_file` the SHA-256 of its file, `lbb_status` where
   * labelling stands), one annotation per box and per ignore region
   * (`iscrowd: 1`), one category per label. Read each image's bytes with
   * `files.content(image.lbb_file)`. A `values` dataset fails with `400`.
   */
  coco(id: string, opts: CallOptions = {}): Promise<EvalCocoExport> {
    return this.client.request("GET", "/v1/evals/datasets/coco", {
      ...opts,
      query: { id },
    });
  }

  /**
   * Delete a dataset and its items. A get or an export of it then fails
   * with `404`, and the next save of its test makes a new dataset. A
   * repeated delete returns the same answer. The client sends an
   * idempotency key (or yours), so a retry is safe.
   */
  delete(id: string, opts: CallOptions = {}): Promise<EvalDatasetDeleted> {
    return this.client.request("DELETE", "/v1/evals/datasets", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-datasets.delete"),
      query: { id },
    });
  }
}
