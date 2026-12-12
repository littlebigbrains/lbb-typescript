// Compute (`client.compute`): the GPU types a run of a model can use, and the GPU
// runs of the environment. A run is an arm of a box experiment that runs a model
// on a rented GPU (`client.evals.experiments.boxes.addRun`), or a model's
// training run (`client.evals.trainModel`). Reference:
// `docs/reference/server.md` ("GPU runs"), `docs/architecture/environment-gpu-runs.md`.
import type { LbbClient, Schemas } from "./client.js";
import type { CallOptions } from "./transport.js";

/**
 * An amount of money with its currency: the same number as a `*_eur` field of a
 * GPU run (`max_eur`, `reserved_eur`, `charged_eur`, `eur_per_hour`), with the
 * currency of the account's prepaid balance, `eur` (VAT included) or `usd` (tax
 * not included). Those `*_eur` names keep their numbers; on a USD account they
 * are dollar amounts, and `max_cost`, `reserved`, `charged` and `per_hour` say so.
 */
export type Money = Schemas["Money"];
/** The currency of a `Money`: `eur` or `usd`. */
export type MoneyCurrency = Schemas["MoneyCurrency"];

/** One GPU type: its price, its memory and the stock of each region. */
export type ComputeGpu = Schemas["ComputeGpu"];
/** The GPU types a run can use. */
export type ComputeGpuList = Schemas["ComputeGpuList"];

/** One GPU run of the environment: an arm that runs a model, or a model's training run. */
export type ComputeRun = Schemas["ComputeRun"];
/** One page of the GPU runs of the environment. */
export type ComputeRunList = Schemas["ComputeRunList"];

/** What `client.compute.runs` filters by. */
export interface ComputeRunsQuery {
  /** `detect` (an arm that runs a model) or `train` (a training run). Absent: both. */
  task?: "detect" | "train";
  /** One status, or `live`: every status that has not ended. */
  status?: Schemas["EvalModelStatus"] | "live";
  /** Only the runs of this graph. The graph the client selects is not a filter of this route. */
  graphId?: string;
  /** RFC 3339: runs created at or after it. */
  since?: string;
  /** RFC 3339: runs created before it. */
  until?: string;
  /** Rows of a page, 1 to 200. Default 50. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** `client.compute`: gpus, runs. */
export class ComputeNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * The GPU types a run can use (`GET /v1/compute/gpus`), in Europe: the id
   * to pass as `gpu`, the memory, the price an hour in the currency of the
   * account's prepaid balance (`price.eur_per_hour`, and `price.per_hour`: the
   * same number with its currency), and per
   * region its id and the stock (`high`, `medium`, `low` or `none`). The price
   * follows the supplier's live price; an estimate
   * (`client.evals.experiments.boxes.estimate`) holds it for 5 minutes.
   */
  gpus(opts: CallOptions = {}): Promise<ComputeGpuList> {
    return this.client.request("GET", "/v1/compute/gpus", opts);
  }

  /**
   * Every GPU run of the environment, of both tasks (`GET /v1/compute/runs`),
   * one page over many graphs. A row says its `task` (`detect` or `train`),
   * graph, status, GPU, region, time, hold and charge, and for a failed run its
   * `reason` and the last error line of its log (`error`). The pages follow
   * the graphs in the order of their ids, and a graph's runs come newest first.
   * Pass `next_cursor` as `cursor` while `has_more`; a page can be empty and
   * still have more. A graph whose runs may be missing is in `incomplete`.
   * `status: "live"` answers at once with the run that goes now, if any. An
   * environment read: the credential must be the environment's own.
   */
  runs(options: ComputeRunsQuery & CallOptions = {}): Promise<ComputeRunList> {
    const { task, status, graphId, since, until, limit, cursor, ...opts } =
      options;
    return this.client.request("GET", "/v1/compute/runs", {
      ...opts,
      query: { task, status, graph_id: graphId, since, until, limit, cursor },
    });
  }

  /** Every GPU run of the environment that `runs` finds, page after page. */
  async *eachRun(
    options: Omit<ComputeRunsQuery, "cursor"> & CallOptions = {},
  ): AsyncGenerator<ComputeRun> {
    let cursor: string | undefined;
    do {
      const page = await this.runs({ ...options, cursor });
      yield* page.data;
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
  }
}
