// Compute (`client.compute`): the GPU types a run of a model can use. A run
// is an arm of a box experiment that runs a model on a rented GPU
// (`client.evals.experiments.boxes.addRun`). Reference:
// `docs/reference/server.md` ("GPU runs").
import type { LbbClient, Schemas } from "./client.js";
import type { CallOptions } from "./transport.js";

/** One GPU type: its price, its memory and the stock of each region. */
export type ComputeGpu = Schemas["ComputeGpu"];
/** The GPU types a run can use. */
export type ComputeGpuList = Schemas["ComputeGpuList"];

/** `client.compute`: gpus. */
export class ComputeNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * The GPU types a run can use (`GET /v1/compute/gpus`), in Europe: the id
   * to pass as `gpu`, the memory, the price in EUR an hour with VAT, and per
   * region its id and the stock (`high`, `medium`, `low` or `none`). The price
   * follows the supplier's live price; an estimate
   * (`client.evals.experiments.boxes.estimate`) holds it for 5 minutes.
   */
  gpus(opts: CallOptions = {}): Promise<ComputeGpuList> {
    return this.client.request("GET", "/v1/compute/gpus", opts);
  }
}
