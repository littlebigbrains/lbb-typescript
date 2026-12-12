// Evals experiments (`client.evals.experiments`): two configurations of a
// workflow, A and B, on the items of one dataset, and the difference of B
// against A with a 95% interval. A is the workflow as it runs now; B changes
// one part of it, the model of one use or the settings revision. Each arm
// runs as a workflow test that writes nothing to the graph; each item is
// graded against the dataset's labels. An experiment goes `queued` →
// `running` → `done`, `failed` or `cancelled`; poll `get`, or `wait`. To use
// B, make the same change yourself with the `experiment` id: `models.choices
// .put({ ..., experiment })` or `workflows.named.activateRevision(name, id,
// { experiment })`. Reference: `docs/reference/server.md` ("Evals
// experiments"). `client.evals.experiments.boxes` holds box experiments:
// arms of uploaded predictions on a `boxes` dataset, scored on the server
// ("Box experiments").
import type { LbbClient, Schemas } from "./client.js";
import type { CallOptions } from "./transport.js";

/**
 * An experiment: its two arms, its status, one row per item with both arms'
 * grades (from `get`), and the report.
 */
export type EvalExperiment = Schemas["EvalExperiment"];
/** What to run: a workflow, a dataset, and what B changes (`b`). */
export type EvalExperimentCreateRequest =
  Schemas["EvalExperimentCreateRequest"];
/** What a start would estimate, with the cost limit and the budget left. */
export type EvalExperimentEstimate = Schemas["EvalExperimentEstimate"];
/** One page of experiments. */
export type EvalExperimentList = Schemas["EvalExperimentList"];
/** A model the operator lets people run on a GPU. */
export type EvalRunModel = Schemas["EvalRunModel"];
/** The models a run can use. */
export type EvalRunModelList = Schemas["EvalRunModelList"];
/** A model this graph trained: its training run, as the API shows it. */
export type EvalModel = Schemas["EvalModel"];
/** What a run of a model on a dataset would take and cost. */
export type EvalBoxRunEstimate = Schemas["EvalBoxRunEstimate"];
/** The dataset, model, GPU and region of an estimate. */
export type EvalBoxRunEstimateRequest = Schemas["EvalBoxRunEstimateRequest"];
/** The model, GPU, region and limits of a run. */
export type EvalBoxRunRequest = Schemas["EvalBoxRunRequest"];
/** The log of an arm that runs a model. */
export type EvalBoxArmLogs = Schemas["EvalBoxArmLogs"];

/**
 * A box experiment: a `boxes` dataset and one to 20 arms of uploaded
 * predictions. `get` returns it with its `report`.
 */
export type EvalBoxExperiment = Schemas["EvalBoxExperiment"];
/** What to create: a dataset, optional `name` and `matching`, and the arms. */
export type EvalBoxExperimentCreateRequest =
  Schemas["EvalBoxExperimentCreateRequest"];
/** One arm of a request: a model's predictions file and its settings. */
export type EvalBoxArmRequest = Schemas["EvalBoxArmRequest"];
/** The report of a box experiment: every arm scored, with figures per label. */
export type EvalBoxReport = Schemas["EvalBoxReport"];
/** One page of box experiments, without their reports. */
export type EvalBoxExperimentList = Schemas["EvalBoxExperimentList"];
/** The answer to a delete. */
export type EvalBoxExperimentDeleted = Schemas["EvalBoxExperimentDeleted"];
/** What a person says of one prediction of an arm: `{ arm, item, n, verdict, fix? }`. */
export type EvalBoxVerdictRequest = Schemas["EvalBoxVerdictRequest"];
/** A stored verdict, with the prediction's label, box and confidence, who gave it and when. */
export type EvalBoxVerdict = Schemas["EvalBoxVerdict"];
/** One page of an experiment's verdicts. */
export type EvalBoxVerdictList = Schemas["EvalBoxVerdictList"];
/** An arm's predictions on one image, each with its place `n` and its verdict. */
export type EvalBoxPredictionList = Schemas["EvalBoxPredictionList"];

/** The filters and the page of {@link EvalExperimentsNamespace.list}. */
export interface EvalExperimentListOptions extends CallOptions {
  /** The experiments of the workflow of this name. */
  workflow?: string;
  /** The experiments on this dataset. */
  dataset?: string;
  /** `queued`, `running`, `done`, `failed` or `cancelled`. */
  status?: EvalExperiment["status"];
  /** Experiments per page, 1 to 50; default 20. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** How {@link EvalExperimentsNamespace.wait} polls. */
export interface EvalExperimentWaitOptions extends CallOptions {
  /** Time between two reads. Default 2,000 ms. */
  intervalMs?: number;
  /**
   * Throw a `TimeoutError` when the experiment is still open after this
   * long. Default 30 minutes.
   */
  timeoutMs?: number;
}

/** Whether an experiment still runs (`queued` or `running`). */
export function isEvalExperimentOpen(
  experiment: Pick<EvalExperiment, "status">,
): boolean {
  return experiment.status === "queued" || experiment.status === "running";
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

/** The filters and the page of {@link EvalBoxExperimentsNamespace.list}. */
export interface EvalBoxExperimentListOptions extends CallOptions {
  /** The box experiments on this dataset. */
  dataset?: string;
  /** Experiments per page, 1 to 50; default 20. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** What {@link EvalBoxExperimentsNamespace.get} may name. */
export interface EvalBoxExperimentGetOptions extends CallOptions {
  /**
   * The name of the arm the others are compared with. Default: the first
   * arm.
   */
  baseline?: string;
}

/**
 * `client.evals.experiments.boxes`: create, addArm, get, list, all and
 * delete. A box experiment scores models' uploaded predictions against a
 * `boxes` dataset's labels: per arm and label the precision, recall and F1,
 * the error types, a sweep over the confidence threshold, and each arm's F1
 * difference against a baseline arm with a paired bootstrap interval. LBB
 * runs no model: upload each predictions file with `client.files.upload`
 * first and pass its `sha256`.
 */
export class EvalBoxExperimentsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Create a box experiment on a dataset of kind `boxes` with one to 20
   * arms: `{ dataset, arms: [{ name, predictions, format, model?, params? }],
   * name?, matching? }`. `predictions` is the SHA-256 of a file of the graph;
   * `format` is `coco_results` (a JSON array of `{ image_id, category_id,
   * bbox: [x, y, width, height], score }` with the ids of the dataset's COCO
   * export) or `jsonl` (one `{ image, boxes: [{ label, box: [x0, y0, x1,
   * y1], conf }] }` per line, `image` the item's name). `matching` sets
   * `iou` (0.3), `centre_scale` (1.5) and `confidence` (0.5). It refuses
   * with `400 invalid_request` and the `param` a file the graph does not
   * have, a file that is not in its format or names no item, a dataset of
   * another kind and more than 20 arms. The answer has no report: read it
   * with `get`. The client sends an idempotency key (or yours), so a retry
   * answers the same experiment; the same key with another body fails with
   * `409 idempotency_conflict`.
   */
  create(
    request: EvalBoxExperimentCreateRequest,
    opts: CallOptions = {},
  ): Promise<EvalBoxExperiment> {
    return this.client.request("POST", "/v1/evals/experiments/boxes", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-box-experiments.create"),
      body: request,
    });
  }

  /**
   * Add an arm to the experiment `id`, checked as a create checks it. An
   * experiment holds at most 20 arms. An arm added again with the same name
   * and content answers the experiment as it stands; the same name with
   * other content fails with `400 invalid_request` (`param: "name"`). The
   * client sends an idempotency key (or yours).
   */
  addArm(
    id: string,
    arm: EvalBoxArmRequest,
    opts: CallOptions = {},
  ): Promise<EvalBoxExperiment> {
    return this.client.request("POST", "/v1/evals/experiments/boxes/arms", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-box-experiments.add-arm"),
      query: { id },
      body: arm,
    });
  }

  /**
   * What a run of a model on a dataset would take and cost
   * (`POST …/boxes/estimate`): `seconds` (start-up is billed), a `quote` that
   * locks the price for 5 minutes (a run created in that time with the same GPU
   * and region is billed at it), and `max_eur`, the most a run with the default
   * limits charges (`max_cost`: the same amount with its currency, as the
   * `quote.per_hour` is the price). It writes no run and holds nothing. `403
   * run_plan_unavailable` without the Pro plan, `409 run_gpu_unavailable` when
   * the region has no stock. Any `boxes` dataset can run.
   */
  estimate(
    request: EvalBoxRunEstimateRequest,
    opts: CallOptions = {},
  ): Promise<EvalBoxRunEstimate> {
    return this.client.request("POST", "/v1/evals/experiments/boxes/estimate", {
      ...opts,
      body: request,
    });
  }

  /**
   * Add an arm that runs a model on a rented GPU (`POST …/boxes/arms` with
   * `run`). The run uploads its own predictions, and the arm is scored when
   * its `status` is `done`. `run.model` is a model of
   * `client.evals.runModels()`; `run.gpu` and `run.region` come from
   * `client.compute.gpus()`. `max_eur` (default 10, more than 0, two decimals,
   * in the currency of the account's prepaid balance) and `max_minutes`
   * (default 120, at most 720) limit it: the run holds what
   * it can charge from the prepaid balance and stops at either. The name of
   * the arm uses letters, digits and `. _ : @ -`. One run at a time per
   * environment: `402 balance_insufficient`, `403 run_plan_unavailable`,
   * `409 run_in_progress`, `409 run_gpu_unavailable`. The client sends an idempotency key (or yours), so a
   * retry answers the same arm and holds nothing twice.
   */
  addRun(
    id: string,
    arm: {
      name: string;
      run: EvalBoxRunRequest;
      model?: string;
      params?: Record<string, string>;
    },
    opts: CallOptions = {},
  ): Promise<EvalBoxExperiment> {
    return this.client.request("POST", "/v1/evals/experiments/boxes/arms", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-box-experiments.add-run"),
      query: { id },
      body: arm,
    });
  }

  /**
   * The log of an arm that runs a model, oldest first (`GET
   * …/boxes/arms/logs`): the lines the model posted and the lines the service
   * wrote. Pass `next_cursor` as `cursor` to read what came after; the last
   * page has one too, so a follower asks again.
   */
  logs(
    id: string,
    arm: string,
    options: CallOptions & { cursor?: string } = {},
  ): Promise<EvalBoxArmLogs> {
    const { cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/experiments/boxes/arms/logs", {
      ...opts,
      query: { id, arm, cursor },
    });
  }

  /**
   * Stop an arm that runs a model (`POST …/boxes/arms/cancel`). The GPU is
   * released at once and the run is charged for the time it held it (nothing
   * when it never started). A run that ended stays as it is. The client sends
   * an idempotency key (or yours).
   */
  cancelArm(
    id: string,
    arm: string,
    opts: CallOptions = {},
  ): Promise<EvalBoxExperiment> {
    return this.client.request(
      "POST",
      "/v1/evals/experiments/boxes/arms/cancel",
      {
        ...opts,
        idempotencyKey:
          opts.idempotencyKey ??
          this.client.idempotencyKey("eval-box-experiments.cancel-arm"),
        query: { id, arm },
      },
    );
  }

  /**
   * One box experiment with its `report`, scored against the dataset's
   * current labels (a label change changes the report). Only items with
   * status `done` count. `baseline` names the arm the others are compared
   * with. The first read after a node restarts can take seconds on a large
   * experiment, and a read past its deadline fails with a retryable `503`
   * that keeps the arms it finished.
   */
  get(
    id: string,
    options: EvalBoxExperimentGetOptions = {},
  ): Promise<EvalBoxExperiment> {
    const { baseline, ...opts } = options;
    return this.client.request("GET", "/v1/evals/experiments/boxes/get", {
      ...opts,
      query: { id, baseline },
    });
  }

  /** One page of the graph's box experiments, newest first, without reports. */
  list(
    options: EvalBoxExperimentListOptions = {},
  ): Promise<EvalBoxExperimentList> {
    const { dataset, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/experiments/boxes", {
      ...opts,
      query: { dataset, limit, cursor },
    });
  }

  /** Every box experiment the filters match, page after page. */
  async *all(
    options: Omit<EvalBoxExperimentListOptions, "cursor"> = {},
  ): AsyncGenerator<EvalBoxExperiment> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
  }

  /**
   * Give a verdict to one prediction of an arm (`POST …/boxes/verdicts`):
   * `{ arm, item, n, verdict, fix? }`. `item` is the item's name or the
   * SHA-256 of its file. `n` is the prediction's place among the arm's
   * predictions for that image, from 0, in file order, after the ones the
   * scorer drops: `predictions` lists them with their `n`. It is one graph
   * commit. `right` on a prediction that matches no label box also adds its
   * box to the item's labels in the same commit (`label_change: "added"`),
   * so the next `get` counts it. `fix: "box"` moves the label box the
   * prediction overlaps best to the prediction's coordinates, and `fix:
   * "label"` gives that box the prediction's label (`"moved"`,
   * `"relabelled"`). A prediction below `matching.confidence` changes no
   * label and takes no fix; the report counts a `right` on one as
   * `right_below_threshold`. `wrong` stores only the verdict. A later verdict
   * on the same prediction replaces the earlier; the same verdict again
   * changes nothing (no `commit_seq`). The client sends an idempotency key
   * (or yours).
   */
  verdict(
    id: string,
    request: EvalBoxVerdictRequest,
    opts: CallOptions = {},
  ): Promise<EvalBoxVerdict> {
    return this.client.request("POST", "/v1/evals/experiments/boxes/verdicts", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-box-experiments.verdict"),
      query: { id },
      body: request,
    });
  }

  /**
   * One page of the experiment's verdicts (`GET …/boxes/verdicts`), filtered
   * by arm, item and value. `asOfCommitSeq` reads them as they were at that
   * graph commit, which shows who gave an earlier verdict and when.
   */
  verdicts(
    id: string,
    options: EvalBoxVerdictListOptions = {},
  ): Promise<EvalBoxVerdictList> {
    const { arm, item, verdict, limit, cursor, asOfCommitSeq, ...opts } =
      options;
    return this.client.request("GET", "/v1/evals/experiments/boxes/verdicts", {
      ...opts,
      query: {
        id,
        arm,
        item,
        verdict,
        limit,
        cursor,
        as_of_commit_seq: asOfCommitSeq,
      },
    });
  }

  /** Every verdict the filters match, page after page. */
  async *allVerdicts(
    id: string,
    options: Omit<EvalBoxVerdictListOptions, "cursor"> = {},
  ): AsyncGenerator<EvalBoxVerdict> {
    let cursor: string | undefined;
    do {
      const page = await this.verdicts(id, { ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
  }

  /**
   * An arm's predictions on one image (`GET …/boxes/predictions`), in file
   * order: each has its place `n` (what a verdict names), label, `box`,
   * confidence and the verdict stored for it.
   */
  predictions(
    id: string,
    arm: string,
    item: string,
    opts: CallOptions = {},
  ): Promise<EvalBoxPredictionList> {
    return this.client.request(
      "GET",
      "/v1/evals/experiments/boxes/predictions",
      { ...opts, query: { id, arm, item } },
    );
  }

  /**
   * Delete a box experiment. Its predictions files stay in the graph's
   * files. A get then fails with `404`. A repeated delete returns the same
   * answer. The client sends an idempotency key (or yours).
   */
  delete(
    id: string,
    opts: CallOptions = {},
  ): Promise<EvalBoxExperimentDeleted> {
    return this.client.request("DELETE", "/v1/evals/experiments/boxes", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-box-experiments.delete"),
      query: { id },
    });
  }
}

/** The filters and page of {@link EvalBoxExperimentsNamespace.verdicts}. */
export interface EvalBoxVerdictListOptions extends CallOptions {
  /** Only the verdicts on this arm's predictions. */
  arm?: string;
  /** Only the verdicts on this item: its name, or the SHA-256 of its file. */
  item?: string;
  /** Only `right`, or only `wrong`. */
  verdict?: "right" | "wrong";
  /** Verdicts per page, 1 to 500; default 100. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
  /** The graph commit to read at: the history of a verdict. */
  asOfCommitSeq?: number;
}

/** `client.evals.experiments`: create, estimate, list, all, get, cancel and wait. */
export class EvalExperimentsNamespace {
  /** Box experiments: arms of uploaded predictions on a `boxes` dataset. */
  readonly boxes: EvalBoxExperimentsNamespace;

  constructor(private readonly client: LbbClient) {
    this.boxes = new EvalBoxExperimentsNamespace(client);
  }

  /**
   * Start an experiment. A is the workflow's configuration in use; `b`
   * changes one part of it: `{ model: { use: "extract", model: { provider,
   * model, effort? } } }` (a model of the use's `options` in
   * `client.models.choices.list()`) or `{ revision: "wrev_…" }` (a kept
   * revision of the workflow's settings), not both (`400
   * experiment_arms_mixed`). The first `max_items` items of the dataset run
   * (at most 200, default 200). The estimate must fit `max_cost_usd`
   * (default 5, at most 100) and the environment's monthly workflow budget
   * (`429 workflow_budget_exceeded`); `estimate` shows it first. The
   * experiment starts `queued`; the experiments of a graph run one at a
   * time. The client sends an idempotency key (or yours), so a retry
   * answers the same experiment; the same key with another body fails with
   * `409 idempotency_conflict`.
   */
  create(
    request: EvalExperimentCreateRequest,
    opts: CallOptions = {},
  ): Promise<EvalExperiment> {
    return this.client.request("POST", "/v1/evals/experiments", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-experiments.create"),
      body: request,
    });
  }

  /**
   * What a start with the same body would estimate for both arms, with the
   * cost limit and what is left of the monthly budget. It runs no model and
   * writes nothing, so a retry is safe.
   */
  estimate(
    request: EvalExperimentCreateRequest,
    opts: CallOptions = {},
  ): Promise<EvalExperimentEstimate> {
    return this.client.request("POST", "/v1/evals/experiments/estimate", {
      ...opts,
      retry: opts.retry ?? true,
      body: request,
    });
  }

  /**
   * One experiment with its items. A final experiment whose dataset changed
   * since it was scored says `report.stale`; a turn then scores it again.
   */
  get(id: string, opts: CallOptions = {}): Promise<EvalExperiment> {
    return this.client.request("GET", "/v1/evals/experiments/get", {
      ...opts,
      query: { id },
    });
  }

  /** One page of the graph's experiments, newest first, without items. */
  list(options: EvalExperimentListOptions = {}): Promise<EvalExperimentList> {
    const { workflow, dataset, status, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/experiments", {
      ...opts,
      query: { workflow, dataset, status, limit, cursor },
    });
  }

  /** Every experiment the filters match, page after page. */
  async *all(
    options: Omit<EvalExperimentListOptions, "cursor"> = {},
  ): AsyncGenerator<EvalExperiment> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
  }

  /**
   * Stop an experiment that has not ended. It keeps the items it compared;
   * a batch in flight finishes and counts its cost. An experiment that
   * ended stays as it is, so a retry is safe. The client sends an
   * idempotency key (or yours).
   */
  cancel(id: string, opts: CallOptions = {}): Promise<EvalExperiment> {
    return this.client.request("POST", "/v1/evals/experiments/cancel", {
      ...opts,
      retry: opts.retry ?? true,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("eval-experiments.cancel"),
      query: { id },
    });
  }

  /**
   * Read the experiment until it ends (`done`, `failed` or `cancelled`),
   * and return it. Throws an `Error` named `TimeoutError` when it is still
   * open after `timeoutMs` (default 30 minutes).
   */
  async wait(
    id: string,
    options: EvalExperimentWaitOptions = {},
  ): Promise<EvalExperiment> {
    const { intervalMs = 2_000, timeoutMs = 1_800_000, ...opts } = options;
    const until = Date.now() + timeoutMs;
    for (;;) {
      const experiment = await this.get(id, opts);
      if (!isEvalExperimentOpen(experiment)) return experiment;
      if (Date.now() >= until) {
        throw Object.assign(
          new Error(`experiment ${id} is still ${experiment.status}`),
          { name: "TimeoutError" },
        );
      }
      await sleep(intervalMs, opts.signal);
    }
  }
}
