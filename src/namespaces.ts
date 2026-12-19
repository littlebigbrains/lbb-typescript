import { baseTerms } from "./bases.js";
import type { StarterTerms } from "./starters.js";
import type { WorkflowNamespace } from "./workflows.js";
import type { LbbClient } from "./client.js";
import type { RecordsNamespace } from "./records.js";
import type { FilesNamespace } from "./files.js";
import { EvalDatasetsNamespace } from "./eval-datasets.js";
import { EvalExamplesNamespace } from "./eval-examples.js";
import { EvalExperimentsNamespace } from "./eval-experiments.js";
import { EvalRightsNamespace, EvalVersionsNamespace } from "./eval-versions.js";
import {
  modelBest,
  modelDiff,
  modelEffects,
  modelProgress,
  modelSeeds,
  modelTable,
  modelTablePages,
  requireModelComparisonDirection,
  supportsModelComparison,
  type EvalModelBest,
  type EvalModelDiff,
  type EvalModelEffects,
  type EvalModelProgressSeries,
  type EvalModelSeeds,
  type EvalModelTable,
  type ModelColumnSelector,
  type ModelEffectsOptions,
  type ModelProgressOptions,
  type ModelRankingOptions,
  type ModelTableOptions,
} from "./model-comparison.js";
import {
  startModelRun,
  type ModelRun,
  type ModelRunOptions,
} from "./model-run.js";
import type { ReviewsNamespace } from "./reviews.js";
import {
  parseLbbError,
  LbbCapabilityError,
  sleep,
  type CallOptions,
  type LbbError,
} from "./transport.js";
import {
  attributeFilter,
  firstPatternVariable,
  type EntityAttributeFilterOptions,
  type ImportLine,
  parseSparqlResults,
  profileBody,
  type ReadConsistencyOptions,
  type RdfImportDocument,
  type RdfImportManyResult,
  type RdfImportOptions,
  type Schemas,
} from "./types.js";

// SPARQL is the query language. Search by meaning is `embeddings.search`
// (`POST /v1/search`); the older search, embedding, decode, groundability,
// and analytics operations were removed with their routes.

/** A5: fold read-consistency options into a request body's `consistency` /
 * `min_indexed_seq` fields; a per-call value wins over the client default. */
function withReadConsistency<B extends object>(
  client: LbbClient,
  body: B,
  opts: ReadConsistencyOptions,
): B {
  const consistency = opts.consistency ?? client.defaultConsistency;
  const merged = { ...body } as Record<string, unknown>;
  if (consistency !== undefined && merged.consistency === undefined) {
    merged.consistency = consistency;
  }
  if (
    opts.minIndexedSeq !== undefined &&
    merged.min_indexed_seq === undefined
  ) {
    merged.min_indexed_seq = opts.minIndexedSeq;
  }
  return merged as B;
}

/** Ask the server to return its measurements for one query. */
export interface ProfileOption {
  /** Same as `profile: true` in the request body. */
  profile?: boolean;
}

function withProfile(
  body: Schemas["SparqlTextRequest"],
  opts: ProfileOption,
): Schemas["SparqlTextRequest"] {
  return profileBody(body, opts.profile);
}

export class GraphNamespace {
  readonly facts: FactsNamespace;
  readonly entities: EntityNamespace;
  readonly records: RecordsNamespace;
  readonly ontology: OntologyNamespace;
  readonly query: QueryNamespace;
  readonly schema: SchemaNamespace;
  readonly search: SearchNamespace;
  readonly evals: EvalsNamespace;
  readonly checks: ChecksNamespace;
  readonly models: ModelsNamespace;
  readonly instructions: InstructionsNamespace;
  readonly embeddings: EmbeddingsNamespace;
  /** Files of this graph and their parsed pages. */
  readonly files: FilesNamespace;
  /** Review items of this graph: questions for a person. */
  readonly reviews: ReviewsNamespace;
  readonly workflows: WorkflowNamespace;

  constructor(private readonly client: LbbClient) {
    this.facts = new FactsNamespace(client);
    this.entities = client.entities;
    this.records = client.records;
    this.ontology = client.ontology;
    this.query = client.query;
    this.schema = client.schema;
    this.search = client.search;
    this.evals = client.evals;
    this.checks = client.checks;
    this.models = client.models;
    this.instructions = client.instructions;
    this.embeddings = client.embeddings;
    this.files = client.files;
    this.reviews = client.reviews;
    this.workflows = client.workflows;
  }

  /** Publication lifecycle for this graph, including pre-first-publish state. */
  publicationStatus(): Promise<Schemas["PublicationStatusResponse"]> {
    return this.client.publicationStatus();
  }

  /** Background work on this graph. See {@link LbbClient.activity}. */
  activity(): Promise<Schemas["GraphActivityResponse"]> {
    return this.client.activity();
  }

  /**
   * The SPARQL planner's statistics for the published generation latest reads
   * use. See {@link LbbClient.plannerStats}.
   */
  plannerStats(
    opts: { cursor?: string; limit?: number } = {},
  ): Promise<Schemas["PlannerStatsResponse"]> {
    return this.client.plannerStats(opts);
  }

  /**
   * The plan of optional index upgrades the graph's published generation can
   * take: per-table state against the server's baked recipe, and the bytes a
   * build would add. `target` pins an older recipe to inspect it.
   */
  indexUpgradePlan(
    opts: { target?: string } & CallOptions = {},
  ): Promise<Schemas["IndexUpgradePlan"]> {
    const { target, ...call } = opts;
    return this.client.request("GET", "/v1/graph/index-upgrade", {
      ...call,
      query: { target },
    });
  }

  /**
   * Plan, or with `dryRun: false` queue, the durable maintenance work that
   * builds the recipe's value-order and other tables. Read the queued job
   * with {@link GraphNamespace.indexUpgradeJob}.
   */
  indexUpgrade(
    opts: {
      dryRun?: boolean;
      target?: string;
      retryId?: string;
    } & CallOptions = {},
  ): Promise<Schemas["IndexUpgradeResponse"]> {
    const { dryRun, target, retryId, ...call } = opts;
    return this.client.request("POST", "/v1/graph/index-upgrade", {
      ...call,
      retry: call.retry ?? true,
      idempotencyKey:
        call.idempotencyKey ??
        this.client.idempotencyKey("graph.index-upgrade"),
      body: { dry_run: dryRun, target, retry_id: retryId },
    });
  }

  /** Poll the continuation of one queued index upgrade by job id. The
   * progress fields are shaped by the version that runs; start from
   * "Upgrade indexes on existing graphs" in the HTTP reference. */
  indexUpgradeJob(
    jobId: string,
    opts: CallOptions = {},
  ): Promise<Record<string, unknown>> {
    return this.client.request("GET", "/v1/graph/index-upgrade/job", {
      ...opts,
      query: { job_id: jobId },
    });
  }

  /** Wait until this graph has an exact generation covering `targetSeq`. */
  waitForPublished(
    targetSeq: number,
    opts: { timeoutMs?: number; pollIntervalMs?: number } = {},
  ): Promise<Schemas["PublicationStatusResponse"]> {
    return this.client.waitForPublished(targetSeq, opts);
  }

  create(opts: CallOptions = {}): Promise<Schemas["CreateGraphResponse"]> {
    return this.client.request("POST", "/v1/graph/create", opts);
  }

  delete(
    opts: { confirm: string } & CallOptions,
  ): Promise<Schemas["GraphDeleteResponse"]> {
    const { confirm, ...request } = opts;
    return this.client.request("POST", "/v1/graph/delete", {
      ...request,
      query: { confirm },
      retry: request.retry ?? true,
    });
  }

  /** Retract edges/entities from the scoped graph. See {@link LbbClient.retract}. */
  retract(
    body: Schemas["GraphRetractRequest"],
    opts: CallOptions & { expectedGraphEpoch?: string } = {},
  ): Promise<Schemas["GraphRetractResponse"]> {
    return this.client.sendRetract(body, opts);
  }
}

export class FactsNamespace {
  constructor(private readonly client: LbbClient) {}

  /** Commit facts. See {@link LbbClient.commit} for a graph that stores RDF. */
  create(
    body: Schemas["TripletCommitFile"],
    opts: CallOptions = {},
  ): Promise<Schemas["GraphCommitResponse"]> {
    return this.client.writeFacts(body, opts);
  }

  /** Bulk-load a dataset as NDJSON. See {@link LbbClient.import}. */
  import(
    lines: ImportLine[] | string,
    opts: CallOptions & {
      batch?: number;
      strict?: boolean;
      observedAt?: string;
      idempotencyKey?: string;
      expectedGraphEpoch?: string;
    } = {},
  ): Promise<Schemas["GraphImportResponse"]> {
    const { batch, strict, observedAt, expectedGraphEpoch, ...request } = opts;
    const ndjson =
      typeof lines === "string"
        ? lines
        : lines.map((line) => JSON.stringify(line)).join("\n");
    return this.client.request("POST", "/v1/graph/import", {
      ...request,
      idempotencyKey:
        request.idempotencyKey ?? this.client.idempotencyKey("import"),
      rawBody: ndjson,
      contentType: "application/x-ndjson",
      query: {
        batch,
        strict,
        observed_at: observedAt,
        expected_graph_epoch: expectedGraphEpoch,
      },
    });
  }

  /**
   * Bulk-load N-Triples, Turtle, N-Quads, or TriG through the native RDF import endpoint.
   *
   * Statements are committed through the fixed RDF_TRIPLE relation; source RDF
   * predicates and literal term details are preserved as edge metadata.
   */
  importRdf(
    rdf: string,
    opts: CallOptions & RdfImportOptions = {},
  ): Promise<Schemas["GraphRdfImportResponse"]> {
    const {
      format = "ntriples",
      baseIri,
      graphUri,
      blankNodeScope,
      batch,
      strict,
      observedAt,
      resourceType,
      edgeIdempotency,
      build,
      ...request
    } = opts;
    return this.client.request("POST", "/v1/graph/import/rdf", {
      ...request,
      idempotencyKey:
        request.idempotencyKey ?? this.client.idempotencyKey("import-rdf"),
      rawBody: rdf,
      contentType: {
        ntriples: "application/n-triples",
        turtle: "text/turtle",
        nquads: "application/n-quads",
        trig: "application/trig",
      }[format],
      query: {
        batch,
        strict,
        observed_at: observedAt,
        format,
        base_iri: baseIri,
        graph_uri: graphUri,
        blank_node_scope: blankNodeScope,
        resource_type: resourceType,
        edge_idempotency: edgeIdempotency,
        build,
      },
    });
  }

  /** Import several RDF documents and enqueue publication only for the final commit. */
  importRdfMany(
    documents: readonly RdfImportDocument[],
    opts: RdfImportOptions = {},
  ): Promise<RdfImportManyResult> {
    return this.client.importRdfMany(documents, opts);
  }
}

/**
 * Relevance-label storage. The query surfaces this namespace once fronted were
 * removed with their routes; search by meaning is `embeddings.search`.
 */
export class SearchNamespace {
  constructor(private readonly client: LbbClient) {}

  feedback(
    body: Schemas["SearchFeedbackRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["SearchFeedbackResponse"]> {
    return this.client.request("POST", "/v1/search/feedback", {
      ...opts,
      body,
    });
  }

  feedbackExport(
    opts: CallOptions = {},
  ): Promise<Schemas["SearchFeedbackExportResponse"]> {
    return this.client.request("GET", "/v1/search/feedback/export", opts);
  }

  feedbackSummary(
    opts: CallOptions = {},
  ): Promise<Schemas["SearchFeedbackSummaryResponse"]> {
    return this.client.request("GET", "/v1/search/feedback/summary", opts);
  }
}

export class EntityNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Retrieve a lossless RDF record through the versioned entity resource.
   * Supply exactly one of `iri`, native `id`, or schema-bound `type` + `key`.
   * Literal values remain strings with their RDF datatype/language. Reads that
   * exceed a section limit fail explicitly; success never silently truncates.
   */
  retrieve(opts: {
    iri?: string;
    id?: string;
    type?: string;
    key?: string;
    schemaRevision?: string;
    consistency?: "strong" | "eventual";
    asOfCommitSeq?: number;
    limits?: Partial<Schemas["RecordReadLimits"]>;
  }): Promise<Schemas["RecordReadResponse"]> {
    return this.client
      .request<Schemas["RecordReadResponse"]>("GET", "/v1/graph/entity", {
        query: {
          version: "records/1",
          iri: opts.iri,
          id: opts.id,
          type: opts.type,
          key: opts.key,
          schema_revision: opts.schemaRevision,
          consistency: opts.consistency ?? this.client.defaultConsistency,
          as_of_commit_seq: opts.asOfCommitSeq,
          max_properties: opts.limits?.properties,
          max_outgoing: opts.limits?.outgoing,
          max_incoming: opts.limits?.incoming,
          max_assertions: opts.limits?.assertions,
          max_assertion_statements: opts.limits?.assertion_statements,
        },
      })
      .then((record) => {
        if (
          record?.object !== "record" ||
          record.version !== "records/1" ||
          record.complete !== true
        ) {
          throw new LbbCapabilityError("records/1 complete reads");
        }
        return record;
      });
  }

  detail(
    opts: Parameters<LbbClient["entityDetail"]>[0],
  ): Promise<Schemas["EntityDetailResponse"]> {
    return this.client.entityDetail(opts);
  }

  /**
   * Filter entities already bound by relation patterns using typed attributes,
   * without writing RDF property IRIs by hand. This is a convenience wrapper over
   * the structured SPARQL route: relation `patterns` bind variables, and `where`
   * compares ontology property fields on those bound variables.
   */
  filterByAttributes(
    opts: EntityAttributeFilterOptions,
  ): Promise<Schemas["SparqlSelectResponse"]> {
    const defaultVar = firstPatternVariable(opts.patterns);
    const where = Array.isArray(opts.where) ? opts.where : [opts.where];
    return this.client.sparql({
      patterns: opts.patterns,
      filters: [
        ...(opts.filters ?? []),
        ...where.map((filter) => attributeFilter(filter, defaultVar)),
      ],
      select: opts.select,
      limit: opts.limit,
      offset: opts.offset,
      order_by: opts.orderBy,
      reason: opts.reason,
      max_solutions: opts.maxSolutions,
      max_object_reads: opts.maxObjectReads,
      max_fetched_bytes: opts.maxFetchedBytes,
    });
  }
}

/**
 * Search: embeddings declared on classes of the graph. The platform keeps the
 * vectors in step with the published graph; a search checks every hit against
 * one graph snapshot.
 */
export class EmbeddingsNamespace {
  /** Sessions that test search settings on the graph's own searches. */
  readonly searchTuning: SearchTuningNamespace;

  constructor(private readonly client: LbbClient) {
    this.searchTuning = new SearchTuningNamespace(client);
  }

  /** Every embedding of the graph with its status. */
  list(opts: CallOptions = {}): Promise<Schemas["EmbeddingListResponse"]> {
    return this.client.request("GET", "/v1/embeddings", opts);
  }

  /** One embedding: serving and building version, backfill, lag, recall. */
  get(
    name: string,
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingStatus"]> {
    return this.client.request("GET", "/v1/embeddings", {
      ...opts,
      query: { name },
    });
  }

  /**
   * Declare or change the embedding of a class. Without `from` the server
   * picks the fields (the label, frequent text, the names of linked
   * entities). A new recipe builds as a new version while the old one serves.
   */
  declare(
    body: Schemas["EmbeddingDeclareRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingStatus"]> {
    return this.client.request("PUT", "/v1/embeddings", { ...opts, body });
  }

  /**
   * What a declaration would embed: the fields, every candidate fact of the
   * class with its coverage and examples, and sample texts. Calls no model.
   */
  preview(
    body: Schemas["EmbeddingPreviewRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingPreviewResponse"]> {
    return this.client.request("POST", "/v1/embeddings/preview", {
      ...opts,
      body,
    });
  }

  /**
   * Move every embedding of the graph to another model (one model per
   * graph). Each builds a new version; the graph switches at once when
   * every embedding has it ready, so a search never mixes two models.
   * `{ provider: "lbb", model: "base:<slug>" }` moves onto an open embedding
   * model of the cell, `{ provider: "lbb", model: "mdl_…" }` onto a trained
   * embedder; `availability` (`cpu_query`, `warm`, `on_demand`) says how a
   * search finds an LBB model while its GPU pod is cold. The answer carries
   * `estimate` (GPU time, shown and never held).
   */
  setModel(
    body: Schemas["EmbeddingModelRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingListResponse"]> {
    return this.client.request("PUT", "/v1/embeddings/model", {
      ...opts,
      body,
    });
  }

  /**
   * Go back to the model the last move left, while its 14-day burn-in
   * holds the previous vectors: only the texts that changed are embedded
   * again. 409 `embedding_revert_unavailable` after the burn-in.
   */
  revert(opts: CallOptions = {}): Promise<Schemas["EmbeddingListResponse"]> {
    return this.client.request("POST", "/v1/embeddings/model/revert", {
      ...opts,
    });
  }

  /**
   * End the burn-in of the last model move now: the previous vectors are
   * reclaimed and no revert is possible after it.
   */
  finalize(opts: CallOptions = {}): Promise<Schemas["EmbeddingListResponse"]> {
    return this.client.request("POST", "/v1/embeddings/model/finalize", {
      ...opts,
    });
  }

  /**
   * The `retrieve` check of the model move now building: the same queries
   * (yours, or the graph's search goldens) searched in the serving space and
   * the shadow space at one snapshot, the pooled top hits graded, and both
   * scored (nDCG@10, recall@10, MRR) with the paired bootstrap 95% interval
   * of the delta. A move onto a trained embedder switches only after a
   * passing check.
   */
  check(
    body: Schemas["EmbeddingCheckRequest"] = {},
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingCheck"]> {
    return this.client.request("POST", "/v1/embeddings/model/check", {
      ...opts,
      body,
    });
  }

  /** Run one bounded step of the embed job now. */
  refresh(
    name: string,
    opts: CallOptions = {},
  ): Promise<Schemas["EmbeddingRefreshResponse"]> {
    return this.client.request("POST", "/v1/embeddings/refresh", {
      ...opts,
      query: { name },
    });
  }

  /** Remove an embedding. */
  delete(name: string, opts: CallOptions = {}): Promise<unknown> {
    return this.client.request("DELETE", "/v1/embeddings", {
      ...opts,
      query: { name, confirm: name },
    });
  }

  /**
   * Search by meaning over every searchable class of the graph (or one
   * `embedding`). `filter` lists the conditions every hit must meet:
   * `{ class: iri }` (or a list; subclasses too) and
   * `{ via: "calls", to: "payment-service", direction?: "in" }` (`to` an IRI
   * or a name). Every hit carries its class and is checked against one
   * graph snapshot; `include: ["text"]` returns the embedded text of each
   * hit; `explain: true` plans without running. `rerank: true` orders the
   * best hits by the managed rerank model (each hit then carries its
   * `relevance`); without it the graph's search setting decides.
   * `min_commit_seq` (the `commit_seq` a write returned) waits a few seconds
   * until every searched embedding covers that commit; past the wait the
   * server answers the retryable 429 `read_your_writes_pending`.
   */
  search(
    body: Schemas["SearchRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["SearchResponse"]> {
    return this.client.request("POST", "/v1/search", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * The graph's search settings: whether every search reranks its best
   * hits, `rerank_depth`, `blend` and `probe_factor` when they are set, and
   * the rerank model the server has (`rerank_available`).
   */
  searchSettings(opts: CallOptions = {}): Promise<Schemas["SearchSettings"]> {
    return this.client.request("GET", "/v1/search/settings", opts);
  }

  /**
   * Change the graph's search settings. `rerank` turns the rerank on or off
   * for every search; `rerank_depth` (20 to 80) is the hits the rerank model
   * reads; `blend` (0 to 1) mixes the rerank order and the similarity order;
   * `probe_factor` (1 to 4) widens the vector search over big runs. A field
   * left out keeps its value, and `null` sets it back to its default
   * (`{ blend: null }`). Returns the settings after the change.
   */
  setSearchSettings(
    body: Schemas["SearchSettingsRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["SearchSettings"]> {
    return this.client.request("PUT", "/v1/search/settings", {
      ...opts,
      body,
    });
  }
}

/**
 * Search tuning: a session runs the graph's own searches with other search
 * settings, grades the hits with the platform's judge, and proposes the
 * settings that rank best. A person applies the proposal; a session never
 * changes a setting by itself.
 */
export class SearchTuningNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Start a session (`queries` 6 to 40, default 40; `rounds` 1 to 3, default
   * 3). Returns the session, `queued`; read it with {@link get} until its
   * `status` is `done` or `failed`. One session per graph runs at a time
   * (`409 tuning_running`).
   *
   * A session spends the platform's judge budget, so a failed call is not
   * retried unless `retry` is set.
   */
  start(
    body: Schemas["SearchTuningStartRequest"] = {},
    opts: CallOptions = {},
  ): Promise<Schemas["SearchTuningSession"]> {
    return this.client.request("POST", "/v1/search/tuning", {
      ...opts,
      retry: opts.retry ?? false,
      body,
    });
  }

  /** The graph's sessions, newest first (`limit` 1 to 50, default 10). */
  list(
    options: { limit?: number } & CallOptions = {},
  ): Promise<Schemas["SearchTuningListResponse"]> {
    const { limit, ...opts } = options;
    return this.client.request("GET", "/v1/search/tuning", {
      ...opts,
      query: { limit },
    });
  }

  /** One session: its step, the baseline, the variants with their scores,
   * the rounds with the judge's notes, and the proposal. */
  get(
    sessionId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["SearchTuningSession"]> {
    return this.client.request("GET", "/v1/search/tuning/get", {
      ...opts,
      query: { id: sessionId },
    });
  }

  /**
   * Set the graph's search settings to the session's proposal: exactly the
   * settings the session tested. A setting the proposal leaves unset goes
   * back to its default. Returns the session with `applied_at_ms` and
   * `applied_by`. `409 tuning_no_proposal` when the session has none. A
   * retry sets the same settings, so it is safe.
   */
  apply(
    sessionId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["SearchTuningSession"]> {
    return this.client.request("POST", "/v1/search/tuning/apply", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id: sessionId },
    });
  }
}

/** Managed evals: traces, labels (thumbs up or down), goldens, runs, datasets and experiments. */
export class EvalsNamespace {
  /** Evals datasets: examples with the outputs a correct run gives. */
  readonly datasets: EvalDatasetsNamespace;
  /** The examples of a dataset of kind `examples`: save, list, get, history, measurements, delete, judge, adjudicate. */
  readonly examples: EvalExamplesNamespace;
  /** The dataset versions of a dataset of kind `examples`: create or preview, list, get, wait, read the items. */
  readonly versions: EvalVersionsNamespace;
  /** The rights of a dataset of kind `examples`: check a use, draft a change. A person signs a grant in the console. */
  readonly rights: EvalRightsNamespace;
  /** Evals experiments: two configurations of a workflow on one dataset. */
  readonly experiments: EvalExperimentsNamespace;

  constructor(
    private readonly client: LbbClient,
    private readonly requireCapability: (capability: string) => Promise<void>,
  ) {
    this.datasets = new EvalDatasetsNamespace(client);
    this.examples = new EvalExamplesNamespace(client, requireCapability);
    this.versions = new EvalVersionsNamespace(client, requireCapability);
    this.rights = new EvalRightsNamespace(client);
    this.experiments = new EvalExperimentsNamespace(client);
  }

  /**
   * The models the operator lets people run on a GPU (`GET
   * /v1/evals/models`): `id`, `name`, `task` (`detect`), the GPU memory it needs
   * and the contract version it speaks.
   */
  runModels(opts: CallOptions = {}): Promise<Schemas["EvalRunModelList"]> {
    return this.client.request("GET", "/v1/evals/models", opts);
  }

  /**
   * A model this graph trained, with the live state of its training run (`GET
   * /v1/evals/models/get`): status and reason, the run (GPU, quote, limits,
   * hold, charge, pods used, progress), the recipe, the datasets it used, the
   * params, the figures and the files it made. `runModels` lists the graph's
   * trained models with the operator's catalog.
   */
  getModel(id: string, opts: CallOptions = {}): Promise<Schemas["EvalModel"]> {
    return this.client.request("GET", "/v1/evals/models/get", {
      ...opts,
      query: { id },
    });
  }

  /**
   * What a training run would take and cost (`POST /v1/evals/models/estimate`):
   * the seconds the GPU is held, a quote that holds its price for 5 minutes and
   * `max_eur`, the most a run with the default limits charges (`max_cost`: the
   * same amount with its currency; `quote.per_hour` is the price an hour in the
   * same way). It writes nothing and reserves nothing, so it carries no
   * idempotency key. The request is `{ recipe, datasets, gpu, region, params? }`:
   * it takes no `evaluate` and no limits, so its figures are those of the
   * defaults (`max_eur` 10, `max_minutes` 120). Show them to the person before
   * `trainModel`, which spends the prepaid balance.
   */
  estimateModel(
    body: Schemas["EvalModelEstimateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModelEstimate"]> {
    return this.client.request("POST", "/v1/evals/models/estimate", {
      ...opts,
      body,
    });
  }

  /**
   * Train a model (`POST /v1/evals/models`): a recipe of `runModels` on `boxes`
   * datasets, on a rented GPU. The body is `{ name, recipe, datasets, params?,
   * evaluate?, run: { gpu, region, max_eur?, max_minutes? } }`: `datasets` are
   * `{ id, role: "train" | "val", weight? }` with at least one `train`,
   * `evaluate` are datasets (`{ dataset, experiment? }`) the final weights
   * predict on in the same pod, each becoming an arm of a box experiment, and
   * `run.max_eur` (more than 0, at most 1,000, default 10) and `run.max_minutes`
   * (1 to 720, default 120) limit what the run can charge and hold. The run
   * holds its most from the prepaid balance for all its pods. A model is its
   * training run: read it with `getModel`, follow it with `modelLogs`. The
   * client sends an idempotency key (or yours, as `idempotencyKey`), and the
   * same request again answers the model as it stands.
   */
  trainModel(
    body: Schemas["EvalModelCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("evals.train-model"),
      body,
    });
  }

  /**
   * The log of a training run, oldest first (`GET /v1/evals/models/logs`).
   * Pass `next_cursor` as `cursor` to read what came after; the last page has
   * one too, so a follower asks again.
   */
  modelLogs(
    id: string,
    options: CallOptions & { cursor?: string } = {},
  ): Promise<Schemas["EvalModelLogs"]> {
    const { cursor, ...opts } = options;
    return this.client.request("GET", "/v1/evals/models/logs", {
      ...opts,
      query: { id, cursor },
    });
  }

  /**
   * Stop a training run (`POST /v1/evals/models/cancel`): the pods are
   * terminated, the money the pods used is charged and the rest of the hold is
   * released. A repeat changes nothing. The client sends an idempotency key (or
   * yours, as `idempotencyKey`).
   */
  cancelModel(
    id: string,
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/cancel", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("evals.cancel-model"),
      query: { id },
    });
  }

  /**
   * A new model that starts from the last resume checkpoint of a model whose
   * run ended without weights (`failed` or `cancelled`; `POST
   * /v1/evals/models/continue`). The body is `{ name, run? }`: it trains on the
   * same datasets, with the same recipe, base and params, so it takes no
   * `datasets`, `params` or `evaluate`. `run` (`{ gpu, region, max_eur?,
   * max_minutes? }`) changes the GPU, region and limits; without it the new run
   * has those of the model it continues. It spends the prepaid balance like
   * `trainModel`. The client sends an idempotency key (or yours, as
   * `idempotencyKey`).
   */
  continueModel(
    id: string,
    body: Schemas["EvalModelContinueRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/continue", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("evals.continue-model"),
      query: { id },
      body,
    });
  }

  /**
   * Start a model that ran outside LBB, or resume it (`POST
   * /v1/evals/models/external`). The body is `{ name, status?, group?, tags?,
   * base?, architecture?, method?, parent?, control?, factor_declared?,
   * hypothesis?, notes?, datasets?, reward?, params?, non_semantic?, seed?,
   * code?, compute? }`. The name is the model: the same name again is the same
   * model (`409 model_source_conflict` when a model LBB trained holds it).
   * `status` is `running` (default) or `planned`. Params are strings, and a
   * param does not change once it is logged (`409 param_conflict`). Returns
   * the model with `source: "external"`. The client sends an idempotency key
   * (or yours, as `idempotencyKey`). For a script that must not lose its
   * numbers when LBB is not there, see `startRun`.
   */
  startExternalModel(
    body: Schemas["EvalExternalModelStartRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/external", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("evals.start-external-model"),
      body,
    });
  }

  /**
   * Add to a running external model (`POST /v1/evals/models/external/update`):
   * `params`, `non_semantic`, `tags`, `notes` (replaces them), `outputs`
   * (Files by SHA-256, or objects outside LBB with a `uri`), `figures` and
   * `step`. Every field is optional: an empty body is a heartbeat, which keeps
   * a `running` model from showing `stopped` after 24 hours of silence. A param
   * logged twice with the same value changes nothing; with another value it is
   * `409 param_conflict`. `409 model_finished` after the model ended. A repeat
   * is safe, so the client retries it.
   */
  updateExternalModel(
    id: string,
    body: Schemas["EvalExternalModelUpdateRequest"] = {},
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/external/update", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id },
      body,
    });
  }

  /**
   * End an external model (`POST /v1/evals/models/external/finish`). `status`
   * is `done`, `failed` or `stopped`; `figures`, `cost` (`{ amount, currency,
   * source? }`, whole units), `outputs`, `params` and `non_semantic` are
   * optional. The server writes the one curve file of the metrics. The same
   * status again answers the model as it stands, so the client retries it.
   */
  finishExternalModel(
    id: string,
    body: Schemas["EvalExternalModelFinishRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/external/finish", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id },
      body,
    });
  }

  /**
   * Log metric points of a model (`POST /v1/evals/models/metrics`): `{ points:
   * [{ step, name, value, at?, context? }] }`, at most 1,000 in a call
   * (`400 metric_points_limit` past the model's limits). A metric name is
   * `[a-z0-9_./-]`, 1 to 100 characters. A point is one per step, name and
   * context: a point sent twice is kept once and counted in `duplicates`, so
   * the client retries the call. `409 model_finished` after the model ended.
   */
  logModelMetrics(
    id: string,
    body: Schemas["EvalModelMetricsRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModelMetricsReceipt"]> {
    return this.client.request("POST", "/v1/evals/models/metrics", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id },
      body,
    });
  }

  /**
   * The intent and the decision about a model (`POST /v1/evals/models/note`):
   * `hypothesis`, `decision` (`keep`, `drop` or `park`), `decision_note`,
   * `tags` to add and `notes`. A field not sent is not changed. A repeat is
   * safe, so the client retries it.
   */
  noteModel(
    id: string,
    body: Schemas["EvalModelNoteRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModel"]> {
    return this.client.request("POST", "/v1/evals/models/note", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id },
      body,
    });
  }

  /**
   * State numbers a model got on a test that ran outside LBB (`POST
   * /v1/evals/models/results`): `{ results: [{ test, scorer, label, value, ci?,
   * n_unit?, vs?, test_settings?, source?, notes? }] }`, at most 200 in a call,
   * and a model holds at most 500. The `test` is named by `name`, `release`
   * (`rel_…`), `dataset` (`ds_…`) or `described` (data outside LBB, found or
   * made by its name and version). A reported result is never a result LBB
   * scored: it has `kind: "reported"` and never joins a scored delta. The same
   * test, reference, scorer, label and settings again is the same result: the
   * same number changes nothing and another number replaces it, so the client
   * retries the call. Works for a model LBB trained and a model that ran
   * outside LBB. The numbers come back as `reported_results` of
   * {@link EvalsNamespace.getModel}.
   */
  reportModelResults(
    id: string,
    body: Schemas["EvalModelResultsRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModelResultsReceipt"]> {
    return this.client.request("POST", "/v1/evals/models/results", {
      ...opts,
      retry: opts.retry ?? true,
      query: { id },
      body,
    });
  }

  /**
   * Import models that ran outside LBB, the datasets they used and the numbers
   * reported of them in one call (`POST /v1/evals/models/import`). `dry_run` is
   * always stated: `true` checks everything and writes nothing, and the answer
   * lists, for each dataset and model, whether it would be created, exists as
   * stated or conflicts, for each field how many models know it or say they do
   * not, and the `issues`. With `dry_run: false` everything is checked first
   * and nothing is written when any item is refused; else the described
   * datasets, the models (a parent or a control first) and the results are
   * written, each idempotently, so the client retries the call. At most 100
   * models, 200 datasets and 2,000 results.
   */
  importModels(
    body: Schemas["EvalModelImportRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalModelImportReport"]> {
    return this.client.request("POST", "/v1/evals/models/import", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * Whether the server has the six comparison reads of models (`modelTable`, `modelDiff`,
   * `modelEffects`, `modelSeeds`, `modelProgress`, `modelBest`): the capability
   * `model_comparison_reads_v1` in `GET /version`. A server without it answers `404` to those
   * routes, and a `404` of `modelDiff` or `modelSeeds` also means a model the graph does not
   * have, so ask here first.
   */
  supportsModelComparison(opts: CallOptions = {}): Promise<boolean> {
    return supportsModelComparison(this.client, opts);
  }

  /** Whether `GET /version` advertises both comparison reads and per-request direction.
   * `modelProgress`, `modelBest` and `modelEffects` check this automatically when `direction`
   * is supplied, then require the server to acknowledge it on every answer. */
  async supportsModelComparisonDirection(): Promise<boolean> {
    try {
      await requireModelComparisonDirection(this.requireCapability);
      return true;
    } catch (error) {
      if (error instanceof LbbCapabilityError) return false;
      throw error;
    }
  }

  /**
   * The models of the graph, one row each, with one column for each test (`GET
   * /v1/evals/models/table`). A column is one exact test with one scoring rule, and a
   * `scored` column (Test results LBB computed from the predictions a model made) and a
   * `reported` column (numbers the caller stated) are separate columns. A cell is a model's
   * result on a column: `value`, the `evidence` it comes from, `runs`, and `warnings`. A
   * model with no cell on a column is `not_tested` unless its `gaps` give a reason. With
   * `baseline` (a model, by id or name) every cell also has `vs_baseline`, its difference to
   * the baseline's cell on the same column. Filters: `source`, `status`, `method`,
   * `baseFamily`, `tag`, `decision` (`keep`, `drop`, `park` or `none`), `group`, `used` (a
   * dataset `ds_…` or dataset version `rel_…` the model trained on), `createdFrom`,
   * `createdTo` and `param` (`key=value`). `column` (keys, at most 50) or `columns` (how many,
   * 1 to 50, default 20) and `kind` choose the columns; `groupBy` and `sort` order the rows;
   * `limit` (1 to 100, default 50) and `cursor` page them (newest first). Read `scan` before
   * you read the figures as whole: with `scan.complete: false` a bound was reached or a
   * record was skipped, and the answer holds the part that was read. Needs the capability
   * `model_comparison_reads_v1` (see `supportsModelComparison`).
   */
  modelTable(
    options: ModelTableOptions & CallOptions = {},
  ): Promise<EvalModelTable> {
    return modelTable(this.client, options);
  }

  /**
   * Every page of `modelTable`, page after page, from the page `cursor` names. A page is
   * yielded whole, with its own `columns` and `scan`.
   */
  modelTablePages(
    options: ModelTableOptions & CallOptions = {},
  ): AsyncGenerator<EvalModelTable> {
    return modelTablePages(this.client, options);
  }

  /**
   * The difference of two models (`GET /v1/evals/models/diff`), by id or name; `a` minus `b`,
   * and `b` is the baseline. It lists every factor family (data, base, method, parameters,
   * seed, code, compute and the parent) with what differs, the warnings of the pair
   * (`several_factors`, `compute_differs`), and each column both models have a result on
   * with its difference (`results`). A result whose warning withholds the difference has no
   * `delta`; results that cannot share a difference are in `not_comparable`, and the columns
   * of one model only in `only_a` and `only_b`. A difference has an interval only when LBB
   * computed one over the same test images or the caller stated one; else `interval_missing`
   * says why and the verdict is `no_paired_interval`. `404` for a model the graph does not
   * have.
   */
  modelDiff(
    a: string,
    b: string,
    opts: CallOptions = {},
  ): Promise<EvalModelDiff> {
    return modelDiff(this.client, a, b, opts);
  }

  /**
   * Pairs of models that differ in one factor, with the effect on one measure (`GET
   * /v1/evals/models/effects`). Choose the measure with `column`, or with `metric`, `label`,
   * `test` and `kind`. A pair is two models that differ in exactly one of data, base, method,
   * parameters or seed with everything else equal and known, or a model and its declared
   * control. `groups` holds the pairs of each family, largest signed difference first
   * (smallest for `direction: "lower"` on one exact reported `column`)
   * (`limit` pairs, 1 to 200, default 50; `pairs_total` counts all). The verdict of each
   * difference follows the noise rule: a `finding` needs an interval that excludes 0 and a
   * difference larger than the seed or re-run spread of the control. The read never fits a
   * model across runs.
   */
  modelEffects(
    options: ModelEffectsOptions & CallOptions = {},
  ): Promise<EvalModelEffects> {
    return modelEffects(this.client, this.requireCapability, options);
  }

  /**
   * The seed group of a model, by id or name (`GET /v1/evals/models/seeds`): the models with
   * the same data, base, method, reward and parameters, and another seed. For each column the
   * group has results on, `bands` holds the spread over seeds (`seeds`) and over re-runs
   * (`reruns`). `status` is `group`, `single_seed` (no other model shares the factors: no
   * band) or `unknown_factors` (a factor of the model is unknown: no group). Narrow the
   * columns with `column`, or `metric`, `label`, `test` and `kind`. `404` for a model the
   * graph does not have.
   */
  modelSeeds(
    id: string,
    options: ModelColumnSelector & CallOptions = {},
  ): Promise<EvalModelSeeds> {
    return modelSeeds(this.client, id, options);
  }

  /**
   * One column over time (`GET /v1/evals/models/progress`): a point for each model at its
   * creation time, oldest first, with `best_so_far` on the points that set a new best, the
   * model's `decision`, and a colour key by `method` (default) or `baseFamily`. The selector
   * must name exactly one column (`column`, or `metric`, `label`, `test` and `kind`): `400`
   * otherwise, with the candidate column keys in the message. With `direction`, name one
   * reported `column` by key; `lower` marks strictly lower records instead of higher ones.
   */
  modelProgress(
    options: ModelProgressOptions & CallOptions = {},
  ): Promise<EvalModelProgressSeries> {
    return modelProgress(this.client, this.requireCapability, options);
  }

  /**
   * The best model of each column and the models that tie with it (`GET
   * /v1/evals/models/best`). A model is `tied` when its difference to the best has an
   * interval that includes 0, paired by LBB or stated by the caller. A model with no
   * interval to the best is `unresolved`: LBB cannot say it is behind. A model whose
   * interval excludes 0 is in neither list. Narrow the columns with `column`, or `metric`,
   * `label`, `test` and `kind`. With `direction`, name one reported `column` by key;
   * `lower` selects the lowest value. A rank alone is not evidence of superiority.
   */
  modelBest(
    options: ModelRankingOptions & CallOptions = {},
  ): Promise<EvalModelBest> {
    return modelBest(this.client, this.requireCapability, options);
  }

  /**
   * Start a model that ran outside LBB and log it through a journal that loses
   * nothing when LBB is not there. Returns a {@link ModelRun} with `log`,
   * `logParams`, `logTags`, `logOutput`, `note`, `reportResults`, `heartbeat`
   * and `finish`. Every call is appended to `<journalDir>/<name>.jsonl`
   * (default `.lbb/models`) before it is sent. A call that gets no answer, or
   * a 5xx, does not throw: the run goes offline and keeps journaling, and
   * `run.sync()` or {@link syncModelJournal} sends the rest later. A 4xx
   * answer (`param_conflict`) is thrown. Not for a browser: it writes files.
   */
  startRun(
    body: Schemas["EvalExternalModelStartRequest"],
    options: ModelRunOptions = {},
  ): Promise<ModelRun> {
    return startModelRun(this.client, body, options);
  }

  /** Settings, golden counts, unlabeled traces, the latest run, and the score by commit. */
  summary(opts: CallOptions = {}): Promise<Schemas["EvalSummaryResponse"]> {
    return this.client.request("GET", "/v1/evals", opts);
  }

  /** Recent traces, newest first. */
  traces(
    options: { limit?: number; unlabeled?: boolean } & CallOptions = {},
  ): Promise<Schemas["EvalTraceListResponse"]> {
    const { limit, unlabeled, ...opts } = options;
    return this.client.request("GET", "/v1/evals/traces", {
      ...opts,
      query: { limit, unlabeled: unlabeled ? "true" : undefined },
    });
  }

  /** One trace: the request, its query, its results (one item per hit or
   * row), and their labels. */
  trace(id: string, opts: CallOptions = {}): Promise<Schemas["EvalTrace"]> {
    return this.client.request("GET", "/v1/evals/trace", {
      ...opts,
      query: { id },
    });
  }

  /** Thumbs up or down on a trace. One result as `item` + `valid`, or
   * several in `items`: each label judges one result, a citation of the
   * answer. On a question's trace, `valid` alone judges the whole answer:
   * `true` makes the trace's query the golden query of the question;
   * `false` with `sparql` gives the right query, which becomes the golden
   * query; `false` alone marks the answer wrong. `route` with an answer
   * label that names the query sets the route the question expects;
   * `true` alone takes the trace's route. */
  label(
    traceId: string,
    body: Schemas["EvalLabelRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalLabelResponse"]> {
    return this.client.request("POST", "/v1/evals/label", {
      ...opts,
      query: { trace: traceId },
      body,
    });
  }

  /** Let the managed judge label the results of one trace, or of a batch of
   * traces with unlabeled results. */
  judge(
    options: { traceId?: string; limit?: number } & CallOptions = {},
  ): Promise<Schemas["EvalJudgeResponse"]> {
    const { traceId, limit, ...opts } = options;
    return this.client.request("POST", "/v1/evals/judge", {
      ...opts,
      query: { trace: traceId, limit },
    });
  }

  goldens(opts: CallOptions = {}): Promise<Schemas["GoldenSuite"]> {
    return this.client.request("GET", "/v1/evals/goldens", opts);
  }

  /** Freeze a query: every result it returns now is relevant. */
  createGolden(
    body: Schemas["GoldenCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["GoldenResponse"]> {
    return this.client.request("POST", "/v1/evals/goldens", { ...opts, body });
  }

  /** Accept the results a golden returns now as its reference. */
  acceptGolden(
    id: string,
    opts: CallOptions & Pick<ReadConsistencyOptions, "consistency"> = {},
  ): Promise<Schemas["GoldenResponse"]> {
    return this.client.request("POST", "/v1/evals/goldens/accept", {
      ...opts,
      query: { id, consistency: opts.consistency },
    });
  }

  deleteGolden(
    id: string,
    opts: CallOptions = {},
  ): Promise<Schemas["GoldenDeleteResponse"]> {
    return this.client.request("DELETE", "/v1/evals/goldens", {
      ...opts,
      query: { id },
    });
  }

  /** Check every golden at the current commit. A question is asked again
   * through the query rewriter: the run compares the type of the query it
   * wrote with the expected type, its rows with the rows of the golden query
   * at the same commit (`query_check`), and its results with the judged
   * results. A search is done again; a stored query is replayed. */
  run(
    opts: CallOptions & Pick<ReadConsistencyOptions, "consistency"> = {},
  ): Promise<Schemas["EvalRunResponse"]> {
    return this.client.request("POST", "/v1/evals/run", {
      ...opts,
      query: { consistency: opts.consistency },
    });
  }

  /** Check your app's own answers to the question goldens. Ask each
   * golden's `request` with your own loop, then send one answer per golden:
   * the query whose rows hold the answer, and the `route` you got from
   * `query.ask({ question, mode: "route" })`. The server runs each query and
   * checks it as it checks Ask's answer (type, rows, judged results, and the
   * router's route). `runner` names your app (default `app`); its runs are
   * a series of their own: `results({ runner })`. */
  runAnswers(
    body: Schemas["EvalRunAnswersRequest"],
    opts: CallOptions & Pick<ReadConsistencyOptions, "consistency"> = {},
  ): Promise<Schemas["EvalRunResponse"]> {
    return this.client.request("POST", "/v1/evals/run/answers", {
      ...opts,
      query: { consistency: opts.consistency },
      body,
    });
  }

  /** The runs, newest first: the server's runs, or one app's runs
   * (`runner`). */
  results(
    options: { limit?: number; runner?: string } & CallOptions = {},
  ): Promise<Schemas["EvalResultsListResponse"]> {
    const { limit, runner, ...opts } = options;
    return this.client.request("GET", "/v1/evals/results", {
      ...opts,
      query: { limit, runner },
    });
  }

  settings(opts: CallOptions = {}): Promise<Schemas["EvalSettings"]> {
    return this.client.request("GET", "/v1/evals/settings", opts);
  }

  setSettings(
    body: Schemas["EvalSettings"],
    opts: CallOptions = {},
  ): Promise<Schemas["EvalSettings"]> {
    return this.client.request("PUT", "/v1/evals/settings", { ...opts, body });
  }
}

/** Options of {@link ChecksNamespace.calls}. */
export interface ModelCallListOptions extends CallOptions {
  /** Only the calls of one job. */
  job?: Schemas["ModelJob"];
  /** `failed` keeps the calls with `ok: false`, `ok` the others. */
  outcome?: "failed" | "ok";
  /** Only the calls that count under one workflow. `@activities`: the
   * activity calls of no named workflow. */
  workflow?: string;
  /** The newest day of the page, `yyyy-mm-dd` (UTC). Default: today, or the
   * day of `after`. A page reads back at most 31 days. */
  day?: string;
  /** `true` keeps the calls that have a check, `false` those without one. */
  checked?: boolean;
  /** The `next_after` of the previous page. */
  after?: string;
  /** Rows per page: 1 to 100, default 50. */
  limit?: number;
}

/** Options of {@link ChecksNamespace.list}. */
export interface ModelCheckListOptions extends CallOptions {
  /** Only the checks of one job. */
  job?: Schemas["ModelJob"];
  /** `yyyy-mm` (UTC). Default: the current month. */
  month?: string;
  /** Only the checks whose ground truth has this verdict. */
  verdict?: Schemas["CheckVerdict"];
  /** `true` keeps the checks a person reviewed, `false` the others. */
  reviewed?: boolean;
  /** The `next_after` of the previous page. */
  after?: string;
  /** Rows per page: 1 to 100, default 50. */
  limit?: number;
}

/** One line of {@link ChecksNamespace.export}. */
export interface ModelCheckExportLine {
  /** The call, or `null` when the log no longer holds it. Its groundings
   * stay named by their hash. */
  call: Schemas["ModelCall"] | null;
  check: Schemas["ModelCheck"];
}

/**
 * Model checks: the log of the model calls LBB makes for its own work on the
 * graph (rerank, route, rewrite, fit, propose, label, embed, answer, ask),
 * the checks a judge model makes of a sample of them, and the reviews people
 * make of the checks. A review is the call's ground truth.
 *
 * Reading calls and checks and reviewing a check use no model. `checkCall`
 * spends the platform's judge budget.
 */
export class ChecksNamespace {
  /** Test a change for a diagnosed `ask` call before you apply it. */
  readonly answerTests: AnswerTestsNamespace;

  constructor(private readonly client: LbbClient) {
    this.answerTests = new AnswerTestsNamespace(client);
  }

  /**
   * One month of checks (`yyyy-mm`, UTC; the current month by default): per
   * job and model the checks, the mean score, right, partly and wrong, the
   * reviews and corrections; the judge's agreement with people; today's
   * budget; whether the server has a checker; the month's model calls.
   */
  summary(
    options: { month?: string } & CallOptions = {},
  ): Promise<Schemas["ModelChecksSummary"]> {
    const { month, ...opts } = options;
    return this.client.request("GET", "/v1/models/checks/summary", {
      ...opts,
      query: { month },
    });
  }

  /** The checks of a month, newest first. Each carries the judge's verdict,
   * the review when there is one, and the ground truth (`truth`). */
  list(
    options: ModelCheckListOptions = {},
  ): Promise<Schemas["ModelCheckListResponse"]> {
    const { job, month, verdict, reviewed, after, limit, ...opts } = options;
    return this.client.request("GET", "/v1/models/checks", {
      ...opts,
      query: { job, month, verdict, reviewed, after, limit },
    });
  }

  /**
   * Agree with the judge (`{ agree: true }`, with an optional `note`), or
   * correct it (`{ agree: false, verdict, score?, reference?, note? }`). The
   * review becomes the call's ground truth and replaces an earlier review,
   * which moves to `history`. A rerank or label correction may grade the
   * hits: `reference: { grades: { "<hit id>": 0..3 } }`. Returns the check.
   */
  review(
    callId: string,
    body: Schemas["ModelCheckReviewRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCheck"]> {
    return this.client.request("POST", "/v1/models/checks/review", {
      ...opts,
      query: { id: callId },
      body,
    });
  }

  /**
   * Find why one `ask` answer was weak, and what to do about it. At the
   * commit the call read, the judge grades the entities the answer reached,
   * the names the server linked and the hits of one search of the question
   * over the graph. Read `outcome` (`missed`, `broader_only`,
   * `answered_badly`, `not_in_graph`), `summary` and `next_steps` first;
   * `best` and `used` are the entities that explain it. Calls the checker
   * model and counts on the check budget.
   */
  diagnose(
    callId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCheckDiagnosis"]> {
    return this.client.request("POST", "/v1/models/checks/diagnose", {
      ...opts,
      query: { call: callId },
    });
  }

  /** The stored diagnosis of one `ask` call; 404 when it has none. */
  diagnosis(
    callId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCheckDiagnosis"]> {
    return this.client.request("GET", "/v1/models/checks/diagnosis", {
      ...opts,
      query: { call: callId },
    });
  }

  /** The checks of a month as parsed JSON lines, oldest first: the call and
   * its check, at most 10,000 lines. */
  async export(
    options: { job?: Schemas["ModelJob"]; month?: string } & CallOptions = {},
  ): Promise<ModelCheckExportLine[]> {
    const { job, month, ...opts } = options;
    const lines = await this.client.request<ModelCheckExportLine[] | undefined>(
      "GET",
      "/v1/models/checks/export",
      { ...opts, query: { job, month } },
    );
    return lines ?? [];
  }

  /** The call log, newest first. Each row names the job and the model, a
   * short summary, and the check's verdict when there is one. */
  calls(
    options: ModelCallListOptions = {},
  ): Promise<Schemas["ModelCallListResponse"]> {
    const { job, outcome, workflow, day, checked, after, limit, ...opts } =
      options;
    return this.client.request("GET", "/v1/models/calls", {
      ...opts,
      query: { job, outcome, workflow, day, checked, after, limit },
    });
  }

  /** One call: its input and output, its groundings as text, and its check. */
  call(
    callId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCallDetailResponse"]> {
    return this.client.request("GET", "/v1/models/calls/get", {
      ...opts,
      query: { id: callId },
    });
  }

  /**
   * Ask the judge to check one call now. The call goes to the graph's checks
   * workflow; a call that has a check is checked again, and its review stays.
   * Returns `{ queued: true }`. `400 model_call_not_checkable` for an `embed`
   * call or a failed call; `503` without a checker.
   *
   * A check spends the platform's judge budget, so a failed call is not
   * retried unless `retry` is set.
   */
  checkCall(
    callId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCallCheckResponse"]> {
    return this.client.request("POST", "/v1/models/calls/check", {
      ...opts,
      retry: opts.retry ?? false,
      query: { id: callId },
    });
  }
}

/** The options of {@link ModelTrialsNamespace.list}. */
export interface ModelTrialListOptions extends CallOptions {
  /** Only the trials of this use: `ask`, `route`, `rerank`, `fit` or `label`. */
  job?: Schemas["ModelJob"];
  /** Trials to return, newest first: 1 to 50, default 20. */
  limit?: number;
}

/** The options of {@link ModelTrialsNamespace.wait}. */
export interface ModelTrialWaitOptions extends CallOptions {
  /**
   * `"compared"` (the default) returns when the trial no longer runs: it
   * compared every checked call it can now (`collecting`), or it ended
   * (`done`, `stopped`, `failed`). `"ended"` waits until it ended; a
   * collecting trial takes each new check of its use for up to its `days`.
   */
  until?: "compared" | "ended";
  /** Time between two reads of the trial. Default 5,000 ms. */
  pollIntervalMs?: number;
  /** Throw after this long. 0 (the default) waits without a limit. */
  timeoutMs?: number;
  /** Called with the trial after each read, e.g. to show `report.calls`. */
  onUpdate?: (trial: Schemas["ModelTrial"]) => void;
}

const TRIAL_ENDED: ReadonlySet<Schemas["ModelTrialStatus"]> = new Set([
  "done",
  "stopped",
  "failed",
]);

/**
 * Model trials: test another model on one use of a model on the graph
 * (question answers `ask`, query routing `route`, search rerank `rerank`,
 * ontology fit `fit`, eval labels `label`). The candidate answers the use's
 * checked calls again, and both models are scored against the same ground
 * truth (a person's review, else the judge's verdict). The model the use
 * runs now is the one compared; when another model made a call (before a
 * switch), the model in use answers it again too.
 *
 * A trial runs by itself on the server: the checked calls newest first, then
 * each new check of the use, until its target, its `days` or its budget.
 * It changes no model. When `report.qualifies` (it meets the bar), switch
 * with {@link ModelSwitchesNamespace.create}.
 *
 * ```ts
 * const { trials: [trial] } = await lbb.models.trials.create({
 *   candidate: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
 *   jobs: ["ask"],
 * });
 * const result = await lbb.models.trials.wait(trial.id, {
 *   onUpdate: (t) => console.log(`${t.report.calls} calls compared`),
 * });
 * if (result.report.qualifies) {
 *   await lbb.models.switches.create({ trial: result.id });
 * }
 * ```
 */
export class ModelTrialsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * What you can test, per use: the model it runs now (`current`), the
   * catalog's model (`default`), a switch (`switched`), its checked calls,
   * and the candidates with their efforts, prices and whether this server
   * holds their key. `available: false` with a `reason` when trials cannot
   * run here (they need the model workflows and a checker).
   */
  options(
    opts: CallOptions = {},
  ): Promise<Schemas["ModelTrialOptionsResponse"]> {
    return this.client.request("GET", "/v1/models/trials/options", opts);
  }

  /**
   * Start a trial of `candidate` on each use in `jobs` (without `jobs`, on
   * every use it can do that has checked calls). An open trial of the same
   * use and candidate comes back as it is, so this is safe to call again.
   * A use the candidate cannot do, or that runs it now, is in `skipped` with
   * the reason. `target` is the calls to compare (default 40, at most 100);
   * `days` how long the trial takes new checks (default 14, at most 30).
   *
   * Errors: `503 trials_unavailable` without workflows or a checker;
   * `409 trial_candidate_unavailable` when the server has no key for the
   * candidate's provider.
   */
  create(
    params: Schemas["ModelTrialStartRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelTrialStartResponse"]> {
    return this.client.request("POST", "/v1/models/trials", {
      ...opts,
      body: params,
    });
  }

  /** The graph's trials, newest first, with their reports and without
   * their calls. */
  list(
    options: ModelTrialListOptions = {},
  ): Promise<Schemas["ModelTrialListResponse"]> {
    const { job, limit, ...opts } = options;
    return this.client.request("GET", "/v1/models/trials", {
      ...opts,
      query: { job, limit },
    });
  }

  /** One trial with its report and every compared call (both models'
   * verdicts, scores, costs and times). */
  get(trialId: string, opts: CallOptions = {}): Promise<Schemas["ModelTrial"]> {
    return this.client.request("GET", "/v1/models/trials/get", {
      ...opts,
      query: { id: trialId },
    });
  }

  /** One compared call: the logged call, its check (the ground truth) and
   * the candidate's answer. `answer.current` is the answer of the model in
   * use when it answered the call again. */
  call(
    trialId: string,
    callId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelTrialCallResponse"]> {
    return this.client.request("GET", "/v1/models/trials/call", {
      ...opts,
      query: { id: trialId, call: callId },
    });
  }

  /** Stop a running or collecting trial. It keeps what it compared. */
  stop(
    trialId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelTrial"]> {
    return this.client.request("POST", "/v1/models/trials/stop", {
      ...opts,
      query: { id: trialId },
    });
  }

  /** Change the cost limit of a trial, in US dollars. A trial that ended
   * at its limit, before its target and its days, opens again. */
  limit(
    trialId: string,
    maxCostUsd: number,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelTrial"]> {
    return this.client.request("POST", "/v1/models/trials/limit", {
      ...opts,
      query: { id: trialId },
      body: { max_cost_usd: maxCostUsd },
    });
  }

  /**
   * Read the trial until it compared what it can (`until: "compared"`, the
   * default) or until it ended (`until: "ended"`), and return it. A trial
   * of question answers takes about 10 to 30 s per call; one of a decision
   * or an order, about 1 s.
   */
  async wait(
    trialId: string,
    options: ModelTrialWaitOptions = {},
  ): Promise<Schemas["ModelTrial"]> {
    const {
      until = "compared",
      pollIntervalMs = 5_000,
      timeoutMs = 0,
      onUpdate,
      ...opts
    } = options;
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 0) {
      throw new RangeError("pollIntervalMs must be a non-negative number");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new RangeError("timeoutMs must be a non-negative number");
    }
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
    for (;;) {
      if (opts.signal?.aborted) {
        throw opts.signal.reason ?? new Error("request aborted");
      }
      const trial = await this.get(trialId, opts);
      onUpdate?.(trial);
      const ended = TRIAL_ENDED.has(trial.status);
      if (ended || (until === "compared" && trial.status !== "running")) {
        return trial;
      }
      if (deadline !== undefined && Date.now() >= deadline) {
        throw new Error(
          `timed out waiting for model trial ${trialId} (${trial.status}, ${trial.report.calls} calls compared)`,
        );
      }
      await sleep(pollIntervalMs);
    }
  }
}

const ANSWER_TEST_ENDED = new Set(["done", "failed", "cancelled"]);

/** Options of `checks.answerTests.wait`. */
export type AnswerTestWaitOptions = CallOptions & {
  /** Milliseconds between reads (default 5,000). */
  pollIntervalMs?: number;
  /** Milliseconds before it gives up; 0 waits without a limit (default). */
  timeoutMs?: number;
  /** Called with the test after each read. */
  onUpdate?: (test: Schemas["AnswerTest"]) => void;
};

/**
 * Answer tests: one change tested on a diagnosed `ask` call before anyone
 * applies it. Arm A is Ask as it is, arm B is Ask with the change; both
 * answer the question, the checker's rewordings of it and a guard set of
 * questions answered right, at one pinned commit, and the checker grades
 * each answer. The test runs as a workflow turn; `verdict` says whether the
 * change worked (`worked`, `no_change`, `worse`, `too_few`).
 */
export class AnswerTestsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Start a test: name a next step of the diagnosis (`{ step: <index> }`)
   * or a change (`{ change: { kind: "ask_rerank" } }`, or `{ change: {
   * kind: "instructions", instructions: { id, version } } }`). Call
   * `estimate` first and show its cost. A step with no test yet answers 400
   * `diagnosis_step_untestable`.
   */
  create(
    callId: string,
    body: Schemas["AnswerTestCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["AnswerTest"]> {
    return this.client.request("POST", "/v1/models/checks/answer-tests", {
      ...opts,
      query: { call: callId },
      body,
    });
  }

  /** What `create` with the same body would cost. Writes nothing. */
  estimate(
    callId: string,
    body: Schemas["AnswerTestCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["AnswerTestEstimate"]> {
    return this.client.request(
      "POST",
      "/v1/models/checks/answer-tests/estimate",
      { ...opts, query: { call: callId }, body },
    );
  }

  /** The graph's tests, newest first; with `call`, that call's. */
  list(
    options: { call?: string } & CallOptions = {},
  ): Promise<Schemas["AnswerTestList"]> {
    const { call, ...opts } = options;
    return this.client.request("GET", "/v1/models/checks/answer-tests", {
      ...opts,
      query: { call },
    });
  }

  /** One test with each arm's answers, the reports and the verdict. */
  get(id: string, opts: CallOptions = {}): Promise<Schemas["AnswerTest"]> {
    return this.client.request("GET", "/v1/models/checks/answer-tests/get", {
      ...opts,
      query: { id },
    });
  }

  /** Cancel a test; it keeps the verdict of what it compared. */
  cancel(id: string, opts: CallOptions = {}): Promise<Schemas["AnswerTest"]> {
    return this.client.request(
      "POST",
      "/v1/models/checks/answer-tests/cancel",
      { ...opts, query: { id } },
    );
  }

  /** Read the test until it is done, failed or cancelled. */
  async wait(
    id: string,
    options: AnswerTestWaitOptions = {},
  ): Promise<Schemas["AnswerTest"]> {
    const {
      pollIntervalMs = 5_000,
      timeoutMs = 0,
      onUpdate,
      ...opts
    } = options;
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 0) {
      throw new RangeError("pollIntervalMs must be a non-negative number");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new RangeError("timeoutMs must be a non-negative number");
    }
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
    for (;;) {
      if (opts.signal?.aborted) {
        throw opts.signal.reason ?? new Error("request aborted");
      }
      const test = await this.get(id, opts);
      onUpdate?.(test);
      if (ANSWER_TEST_ENDED.has(test.status)) {
        return test;
      }
      if (deadline !== undefined && Date.now() >= deadline) {
        throw new Error(
          `timed out waiting for answer test ${id} (${test.status})`,
        );
      }
      await sleep(pollIntervalMs);
    }
  }
}

/**
 * Switches: the use of a model on the graph runs a trial's candidate from
 * the next call on. Only a trial that meets the bar and compared its
 * candidate with the model the use runs now switches; `revert` goes back to
 * the catalog's model. Question answers (`ask`) switch to a Claude model
 * with its effort, query routing (`route`) to a Jev model.
 */
export class ModelSwitchesNamespace {
  constructor(private readonly client: LbbClient) {}

  /** The graph's switched uses: the model, the one before, the trial and
   * its report at the switch, who switched and when. */
  list(opts: CallOptions = {}): Promise<Schemas["ModelSwitchListResponse"]> {
    return this.client.request("GET", "/v1/models/switches", opts);
  }

  /**
   * Switch the trial's use to its candidate. The same switch again returns
   * the existing one.
   *
   * Errors (`409`): `trial_not_qualified` when the trial does not meet the
   * bar; `trial_outdated` when it compared the candidate with another model
   * than the one the use runs now (start a new trial); `switch_unsupported`
   * when the use cannot run on the candidate's provider;
   * `trial_candidate_unavailable` without the provider's key.
   */
  create(
    params: Schemas["ModelSwitchRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelSwitch"]> {
    return this.client.request("POST", "/v1/models/switches", {
      ...opts,
      body: params,
    });
  }

  /** Put the use back on the catalog's model. Returns the switches left. */
  revert(
    job: Schemas["ModelJob"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelSwitchListResponse"]> {
    return this.client.request("POST", "/v1/models/switches/revert", {
      ...opts,
      query: { job },
    });
  }
}

/** Options of {@link ModelChoicesNamespace.list}. */
export interface ModelChoiceListOptions extends CallOptions {
  /** A named workflow of the graph: the row in force for each of its uses. */
  workflow?: string;
  /** One use: `extract`, `decide` or `embed`. */
  use?: Schemas["ModelUse"];
  /** Rows per page, 1 to 200 (default 50). */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/**
 * Model choices: which model each use of a workflow runs, for the
 * environment or for one workflow of the graph. `extract` is the reasoning
 * model of an AI step (`values.extract`'s values, the `reason` activity),
 * `decide` its decision model (the support of a value, the `decide`
 * activity); `embed` is listed with its model and takes no choice. A call
 * runs a test's model, else its workflow's choice, else the environment's,
 * else the use's default, and names the choice in the call log (`choice`).
 *
 * ```ts
 * const [extract] = (await lbb.models.choices.list({ use: "extract" })).data;
 * await lbb.models.choices.put({
 *   use: "extract",
 *   model: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
 *   workflow: "products",
 * });
 * ```
 */
export class ModelChoicesNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * One page of rows. Without `workflow`: the environment's row of each
   * use, then each workflow's own choice on the graph. With `workflow`: the
   * row in force for each of its uses (its own, else the environment's,
   * else the default, `source: "default"`). Each row lists the models its
   * use can run (`options`, with efforts, list prices and `available`).
   * `404 named_workflow_not_found` for a workflow the graph does not have.
   */
  list(
    options: ModelChoiceListOptions = {},
  ): Promise<Schemas["ModelChoiceList"]> {
    const { workflow, use, limit, cursor, ...opts } = options;
    return this.client.request("GET", "/v1/models/choices", {
      ...opts,
      query: { workflow, use, limit, cursor },
    });
  }

  /** Every row: `list` page by page, with the same filters. */
  all(
    options: Omit<ModelChoiceListOptions, "cursor"> = {},
  ): AsyncGenerator<Schemas["ModelChoice"], void, unknown> {
    return this.client.listAll((cursor) => this.list({ ...options, cursor }));
  }

  /**
   * Choose the model of a use, for the environment or for one `workflow`:
   * the next calls run it (a step of LBB's workflows from its next step;
   * other nodes within 30 s). The model is one of the row's `options`, with
   * an effort it takes. The client sends an idempotency key (or yours), so
   * a retry answers the saved row; the same key with another body fails
   * with `409 idempotency_conflict`.
   *
   * Errors: `400 model_choice_unsupported` for `embed` or a model the use
   * cannot run; `409 model_choice_unavailable` when the server holds no key
   * for the provider or cannot price the model; `404
   * named_workflow_not_found`.
   *
   * With `experiment` (an `exp_…` id) and `workflow`, the choice applies
   * that experiment's B: `use` and `model` are B's change. The workflow
   * must still run the experiment's A, else `409 experiment_outdated`; when
   * it runs B already, nothing changes. The row then names the experiment.
   */
  put(
    body: Schemas["ModelChoicePutRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelChoice"]> {
    return this.client.request("PUT", "/v1/models/choices", {
      ...opts,
      retry: opts.retry ?? true,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("models.choices.put"),
      body,
    });
  }

  /**
   * Remove a choice: the use runs the next level (a workflow's use the
   * environment's choice, the environment's use its default). Returns
   * `{ id, object: "model_choice", deleted: true }`, also for a choice that
   * was not there. The client sends an idempotency key (or yours).
   */
  delete(
    params: { use: Schemas["ModelUse"]; workflow?: string },
    opts: CallOptions = {},
  ): Promise<Schemas["ModelChoiceDeleted"]> {
    return this.client.request("DELETE", "/v1/models/choices", {
      ...opts,
      retry: opts.retry ?? true,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("models.choices.delete"),
      query: { use: params.use, workflow: params.workflow },
    });
  }
}

/** Options of {@link ModelSharesNamespace.list}. */
export interface ModelShareListOptions extends CallOptions {
  /** The graph whose models are listed, when it is not the client's graph. */
  graph?: string;
}

/** The body of {@link ModelSharesNamespace.set}. */
export interface ModelShareSetParams {
  /** The model id of a finished trained model of the graph (`mdl_…`). */
  model: string;
  /** `graph` (only this graph) or `environment` (every graph of the environment). */
  scope: Schemas["ModelShareScope"];
  /** The graph the model was trained in, when it is not the client's graph. */
  graph?: string;
}

/**
 * Shared trained models: who can use a model trained in one graph. A model is
 * used by its own graph (`graph` scope) until you share it with the
 * environment (`environment` scope): then every graph of the environment can
 * use it, as the environment's model for a use (`models.choices.put` without
 * `workflow`), in any workflow, and in model trials and switches. It runs on
 * the environment's own GPU serving pod: no weights are copied, and the calls
 * are logged in the graph that makes them.
 *
 * ```ts
 * const { data } = await lbb.models.shares.list();
 * await lbb.models.shares.set({ model: data[0].model, scope: "environment" });
 * const shared = await lbb.models.shared();
 * ```
 */
export class ModelSharesNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * The finished trained models of the graph (at most 50, newest first) and
   * how widely each is shared (`scope`), whether it can be shared
   * (`shareable`) and, if not, why (`not_shareable_because`: `full_weights`,
   * `base_not_servable`, `not_finished`, `no_config`). `scopes_available`
   * lists the scopes `set` takes.
   */
  list(
    options: ModelShareListOptions = {},
  ): Promise<Schemas["ModelShareListResponse"]> {
    const { graph, ...opts } = options;
    return this.scoped(graph).request("GET", "/v1/models/shares", opts);
  }

  /**
   * Set how widely a trained model of the graph is shared. The same scope
   * again changes nothing and returns the row. Narrowing is live at once on
   * the node that took the request and within five seconds on every other: a
   * call that used the model in another graph runs the next model.
   *
   * Errors: `400 model_share_invalid` (an unknown field, scope or model id),
   * `400 model_share_unsupported` (not a finished LoRA model of this graph
   * with a readable config and a servable base), `409
   * model_share_scope_unavailable` (`workspace` is not offered yet), `409
   * model_share_limit_reached` (64 shared models), `409
   * model_share_record_unsupported`, `409 model_share_contended` (send it
   * again).
   */
  set(
    params: ModelShareSetParams,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelShare"]> {
    const { graph, ...body } = params;
    return this.scoped(graph).request("PUT", "/v1/models/shares", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  private scoped(graph: string | undefined): LbbClient {
    return graph === undefined ? this.client : this.client.withScope({ graph });
  }
}

/**
 * Instructions: your notes and worked examples for a use of a model (`ask`:
 * the answer loop of `query.ask`), kept as content-addressed versions. A
 * version is a draft until you publish it; a binding names the published
 * version that applies to the environment or to one graph. A call of `ask`
 * reads, in order: the request's `instructions` (a draft too), the graph's
 * binding, the graph's rewrite profile, the environment's binding.
 *
 * ```ts
 * const made = await lbb.instructions.create({
 *   use: "ask",
 *   name: "topics",
 *   text: "Topic questions: search the topic class by meaning.",
 * });
 * // Try the draft on one question before you publish it.
 * await lbb.query.ask({
 *   question: "Which groups work on lattice-assisted fusion?",
 *   instructions: { id: made.id, version: made.version },
 * });
 * await lbb.instructions.publish({ id: made.id, version: made.version });
 * await lbb.instructions.bind({
 *   use: "ask",
 *   scope: "environment",
 *   id: made.id,
 *   version: made.version,
 *   expected_version: "",
 * });
 * ```
 */
export class InstructionsNamespace {
  constructor(private readonly client: LbbClient) {}

  /** The environment's instructions, newest first, and the bindings of the environment and the graph. */
  list(
    options: CallOptions & { use?: Schemas["InstructionsUse"] } = {},
  ): Promise<Schemas["InstructionsList"]> {
    const { use, ...opts } = options;
    return this.client.request("GET", "/v1/instructions", {
      ...opts,
      query: { use },
    });
  }

  /** One object with one version's content (default: the newest published, else the newest). */
  get(
    id: string,
    options: CallOptions & { version?: string } = {},
  ): Promise<Schemas["Instructions"]> {
    const { version, ...opts } = options;
    return this.client.request("GET", "/v1/instructions/get", {
      ...opts,
      query: { id, version },
    });
  }

  /**
   * Make instructions and their first version (a draft unless `publish`).
   * `from_profile` copies the graph's rewrite profile. The client sends an
   * idempotency key (or yours).
   */
  create(
    body: Schemas["InstructionsCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["Instructions"]> {
    return this.client.request("POST", "/v1/instructions", {
      ...opts,
      retry: opts.retry ?? true,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("instructions.create"),
      body,
    });
  }

  /** Add a version. The same content answers the version the object has. */
  addVersion(
    body: Schemas["InstructionsVersionRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["Instructions"]> {
    return this.client.request("POST", "/v1/instructions/versions", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /** Publish a version, so a binding may name it. */
  publish(
    body: Schemas["InstructionsPublishRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["Instructions"]> {
    return this.client.request("POST", "/v1/instructions/publish", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * Bind a published version for a use in the environment or the graph.
   * `expected_version` (the version bound now, `""` for none) makes the
   * write conditional: another binding fails with `409 conflict`.
   */
  bind(
    body: Schemas["InstructionsBindRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["InstructionsBinding"]> {
    return this.client.request("PUT", "/v1/instructions/bindings", {
      ...opts,
      retry: opts.retry ?? body.expected_version !== undefined,
      body,
    });
  }

  /** Remove a binding: the use reads the next level. */
  unbind(
    params: {
      use: Schemas["InstructionsUse"];
      scope?: Schemas["InstructionsScope"];
      expected_version?: string;
    },
    opts: CallOptions = {},
  ): Promise<Schemas["InstructionsUnbound"]> {
    return this.client.request("DELETE", "/v1/instructions/bindings", {
      ...opts,
      query: {
        use: params.use,
        scope: params.scope,
        expected_version: params.expected_version,
      },
    });
  }

  /** What a call of the use on the graph reads now, and from where. */
  resolve(
    use: Schemas["InstructionsUse"] = "ask",
    opts: CallOptions = {},
  ): Promise<Schemas["InstructionsResolved"]> {
    return this.client.request("GET", "/v1/instructions/resolve", {
      ...opts,
      query: { use },
    });
  }
}

/**
 * Calibration sessions: the server measures a threshold for one job (or a
 * workflow's gate) against the graph's call log. Reading sessions and the
 * thresholds in force works with an API key. Apply a session through
 * `POST /v1/models/calibration/apply` with the same key. The separate
 * inbox-gate proposal route, `POST /v1/workflows/triggered/calibration/apply`,
 * requires a console session in SaaS mode.
 */
export class ModelCalibrationNamespace {
  constructor(private readonly client: LbbClient) {}

  /** The graph's calibration sessions, newest first; `limit` caps the page. */
  list(
    opts: { limit?: number } & CallOptions = {},
  ): Promise<Schemas["ModelCalibrationListResponse"]> {
    const { limit, ...call } = opts;
    return this.client.request("GET", "/v1/models/calibration", {
      ...call,
      query: { limit },
    });
  }

  /** One calibration session: options, judge calls, questions, report. */
  get(
    id: string,
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCalibrationSession"]> {
    return this.client.request("GET", "/v1/models/calibration/get", {
      ...opts,
      query: { id },
    });
  }

  /**
   * Start a session for one `job`. A `route` session is general; a session
   * with `workflow` measures that workflow's gate (`resolve`, `infer` or
   * `map`). The session spends the judge budget as it goes. By default only
   * rate-limit responses are retried: a lost response may have started it.
   */
  start(
    body: Schemas["ModelCalibrationStartRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["ModelCalibrationSession"]> {
    return this.client.request("POST", "/v1/models/calibration", {
      ...opts,
      retry: opts.retry ?? "rate_limited",
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("models.calibration.start"),
      body,
    });
  }
}

/**
 * The models of the graph's uses: trials of other models, switches, and
 * the model choices of the workflow uses.
 */
export class ModelsNamespace {
  readonly trials: ModelTrialsNamespace;
  readonly switches: ModelSwitchesNamespace;
  readonly choices: ModelChoicesNamespace;
  /** The sharing of the graph's trained models with the environment. */
  readonly shares: ModelSharesNamespace;
  /** Calibration sessions and the thresholds currently in force. */
  readonly calibration: ModelCalibrationNamespace;

  constructor(private readonly client: LbbClient) {
    this.trials = new ModelTrialsNamespace(client);
    this.switches = new ModelSwitchesNamespace(client);
    this.choices = new ModelChoicesNamespace(client);
    this.shares = new ModelSharesNamespace(client);
    this.calibration = new ModelCalibrationNamespace(client);
  }

  /**
   * The trained models other graphs shared with this environment: per model
   * its name, base and task, the tasks it serves, the source (environment and
   * graph), whether a GPU serving pod of this environment can serve it now
   * (`served_here`) and, if not, why (`not_served_because`:
   * `gpu_serving_off`, `no_base`, `not_pro`). Use one with
   * `models.choices.put`.
   */
  shared(opts: CallOptions = {}): Promise<Schemas["SharedModelListResponse"]> {
    return this.client.request("GET", "/v1/models/shared", opts);
  }

  /** The applied thresholds of `route` and `fit`, and a workflow's applied gate. */
  thresholds(
    opts: CallOptions = {},
  ): Promise<Schemas["ModelThresholdsResponse"]> {
    return this.client.request("GET", "/v1/models/thresholds", opts);
  }
}

/** Active ontology/SHACL bundle metadata and atomic publication. */
export class SchemaNamespace {
  constructor(private readonly client: LbbClient) {}

  /** Read active metadata without running request-time validation. */
  view(opts: CallOptions = {}): Promise<Schemas["SchemaBundleView"]> {
    return this.client.request("GET", "/v1/schema", opts);
  }

  /** Atomically publish a bundle; conformance is produced asynchronously. */
  publish(
    body: Schemas["SchemaPublishRequest"],
    opts: CallOptions & { dryRun?: boolean } = {},
  ): Promise<Schemas["SchemaPublishResponse"]> {
    return this.client.request("POST", "/v1/schema/publish", {
      ...opts,
      query: { dry_run: opts.dryRun },
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("schema-publish"),
      body,
    });
  }
}

/** Filters for {@link OntologySuggestionsNamespace.list}. */
export interface OntologySuggestionListOptions extends CallOptions {
  status?: Schemas["OntologyChangeSuggestionStatus"];
  originKind?: Schemas["SuggestionOriginKind"];
  /** Producer id, for example an integration connection id. */
  originId?: string;
  /** Class, property or relation name. */
  anchor?: string;
  key?: string;
  /** Default 100, maximum 500. */
  limit?: number;
}

export interface OntologySuggestionPatternOptions extends CallOptions {
  status?: Schemas["OntologyChangeSuggestionStatus"];
  /** Producer id, for example `starter:documents-link`. */
  originId?: string;
  /** What the suggestions ask: `facts`, `links`, `ontology` or `other`. */
  type?: Schemas["SuggestionKind"];
}

/**
 * Fit from text: a fit source is declared on a class, like an embedding,
 * and names the properties that hold the text (transcripts, documents). A
 * job reads the text of every instance, proposes ontology changes with
 * verified quotes, and files them as suggestions (origin id
 * `fit:<name>`). Nothing changes the ontology until one is accepted.
 */
export class FitSourcesNamespace {
  constructor(private readonly client: LbbClient) {}

  /** Every fit source of the graph with its status, and the stack's budget. */
  list(opts: CallOptions = {}): Promise<Schemas["FitSourceListResponse"]> {
    return this.client.request("GET", "/v1/ontology/fit-sources", opts);
  }

  /** One fit source: progress, lag, counters, spend, suggestions, last error. */
  get(
    name: string,
    opts: CallOptions = {},
  ): Promise<Schemas["FitSourceStatus"]> {
    return this.client.request("GET", "/v1/ontology/fit-sources", {
      ...opts,
      query: { name },
    });
  }

  /**
   * Declare or change the fit source of a class. `from` takes the paths of
   * an embedding (`transcript`, `label`, `about/label`); without it the
   * server picks the long text facts. `context` is one sentence about the
   * text. The same declaration again is a no-op.
   */
  declare(
    body: Schemas["FitSourceDeclareRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["FitSourceStatus"]> {
    return this.client.request("PUT", "/v1/ontology/fit-sources", {
      ...opts,
      body,
    });
  }

  /**
   * The text the fit would read for a few instances. With `propose: true`
   * the models run on up to 3 instances and the proposals come back with
   * their checks; nothing is filed.
   */
  preview(
    body: Schemas["FitSourcePreviewRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["FitSourcePreviewResponse"]> {
    return this.client.request("POST", "/v1/ontology/fit-sources/preview", {
      ...opts,
      body,
    });
  }

  /** Ask the fit job to run now; returns the status at once (`queued`). */
  refresh(
    name: string,
    opts: CallOptions = {},
  ): Promise<Schemas["FitSourceRefreshResponse"]> {
    return this.client.request("POST", "/v1/ontology/fit-sources/refresh", {
      ...opts,
      query: { name },
    });
  }

  /** Remove a fit source. Its suggestions stay in the inbox. */
  delete(name: string, opts: CallOptions = {}): Promise<unknown> {
    return this.client.request("DELETE", "/v1/ontology/fit-sources", {
      ...opts,
      query: { name, confirm: name },
    });
  }
}

/**
 * Ontology change suggestions: durable proposals from integrations,
 * agents and people. People accept or dismiss them; accepting
 * applies the change to the current ontology.
 */
export class OntologySuggestionsNamespace {
  constructor(private readonly client: LbbClient) {}

  /** Newest update first, with counts per status over the whole graph. */
  list(
    options: OntologySuggestionListOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestionList"]> {
    const { status, originKind, originId, anchor, key, limit, ...opts } =
      options;
    return this.client.request("GET", "/v1/ontology/suggestions", {
      ...opts,
      query: {
        status,
        origin_kind: originKind,
        origin_id: originId,
        anchor,
        key,
        limit,
      },
    });
  }

  /**
   * The suggestions grouped by pattern (the suggestions that ask one
   * decision), the largest first: per pattern the count, the confidence
   * range, three samples and every id. One read of the suggestion objects.
   */
  patterns(
    options: OntologySuggestionPatternOptions = {},
  ): Promise<Schemas["OntologySuggestionPatternList"]> {
    const { status, originId, type, ...opts } = options;
    return this.client.request("GET", "/v1/ontology/suggestions/patterns", {
      ...opts,
      query: { status, origin_id: originId, type },
    });
  }

  /**
   * Accept up to 500 suggestions, each as `accept` does with every proposed
   * fact, identity and operation. A superseded one is skipped (with the
   * suggestion named in its place); an accepted one stays accepted. Name the
   * samples a person saw in `shown`.
   */
  acceptBatch(
    body: Schemas["OntologySuggestionBatchRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologySuggestionBatchResponse"]> {
    return this.client.request(
      "POST",
      "/v1/ontology/suggestions/accept-batch",
      {
        ...opts,
        retry: opts.retry ?? true,
        body,
      },
    );
  }

  /**
   * Dismiss up to 500 suggestions, each as `dismiss` does. An accepted or
   * superseded one is skipped; a dismissed one stays dismissed.
   */
  dismissBatch(
    body: Schemas["OntologySuggestionBatchRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologySuggestionBatchResponse"]> {
    return this.client.request(
      "POST",
      "/v1/ontology/suggestions/dismiss-batch",
      {
        ...opts,
        retry: opts.retry ?? true,
        body,
      },
    );
  }

  /** One suggestion with its evidence, impact and discussion. */
  get(
    suggestionId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("GET", "/v1/ontology/suggestions/detail", {
      ...opts,
      query: { suggestion_id: suggestionId },
    });
  }

  /**
   * File a suggestion, or update the one with the same `key`. The server
   * dry-runs the change and never changes the ontology here, so a retry is
   * safe.
   */
  create(
    body: Schemas["OntologyChangeSuggestionCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /** Dry-run the change against the current ontology and store the impact. */
  validate(
    suggestionId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions/validate", {
      ...opts,
      retry: opts.retry ?? true,
      query: { suggestion_id: suggestionId },
    });
  }

  /**
   * Apply the change to the current ontology. Pass `change` to accept an
   * edited change. Accepting twice returns the accepted suggestion.
   */
  accept(
    suggestionId: string,
    body: Schemas["OntologyChangeSuggestionAcceptRequest"] = {},
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions/accept", {
      ...opts,
      retry: opts.retry ?? true,
      query: { suggestion_id: suggestionId },
      body,
    });
  }

  /** Decline with a reason. The ontology does not change. */
  dismiss(
    suggestionId: string,
    body: Schemas["OntologyChangeSuggestionDecisionRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions/dismiss", {
      ...opts,
      retry: opts.retry ?? true,
      query: { suggestion_id: suggestionId },
      body,
    });
  }

  /** Withdraw as the producer, for example when the source field is gone. */
  supersede(
    suggestionId: string,
    body: Schemas["OntologyChangeSuggestionDecisionRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions/supersede", {
      ...opts,
      retry: opts.retry ?? true,
      query: { suggestion_id: suggestionId },
      body,
    });
  }

  /** Add a comment to the discussion. */
  comment(
    suggestionId: string,
    body: Schemas["OntologyChangeSuggestionCommentRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyChangeSuggestion"]> {
    return this.client.request("POST", "/v1/ontology/suggestions/comment", {
      ...opts,
      query: { suggestion_id: suggestionId },
      body,
    });
  }
}

/** Options for {@link OntologyStartersNamespace.get} and `update`. */
export interface OntologyStarterVersionOptions extends CallOptions {
  /**
   * A version of a base ontology. Omitted, the highest. A built-in starter
   * has one version; another answers `404 starter_version_not_found`.
   */
  version?: string;
}

/** Options for {@link OntologyStartersNamespace.apply}. */
export interface OntologyStarterApplyOptions extends OntologyStarterVersionOptions {
  /** Answer what applying would do without writing anything. */
  dryRun?: boolean;
  /** Refuse with `409 conflict` when the graph's ontology version differs. */
  expectedOntologyVersion?: number;
}

/**
 * Ontology starters: versioned base ontologies for a domain (`crm`,
 * `documents`, `work`) that a graph starts from. The status compares a
 * starter's terms with the graph's ontology; the graph does not need to exist
 * for `list` and `get`.
 */
export class OntologyStartersNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Every starter and, when the server has bases enabled, every base ontology
   * of the environment, with its status on the graph. A row says whether it is
   * `built_in` or an `environment` base, and which version the graph holds.
   */
  list(opts: CallOptions = {}): Promise<Schemas["OntologyStarterList"]> {
    return this.client.request("GET", "/v1/ontology/starters", opts);
  }

  /**
   * One starter's document, its status on the graph and `missing_ops`, the
   * evolve operations applying it would run now.
   */
  get(
    starter: string,
    options: OntologyStarterVersionOptions = {},
  ): Promise<Schemas["OntologyStarterDetail"]> {
    const { version, ...opts } = options;
    return this.client.request("GET", "/v1/ontology/starters/detail", {
      ...opts,
      query: { starter, ...(version !== undefined ? { version } : {}) },
    });
  }

  /**
   * Add what the graph lacks of a starter in one ontology version. A
   * relation the graph has is widened. Applying again answers
   * `no_op: true`, so a retry is safe. A term the graph holds differently
   * fails with `409 starter_conflict` and writes nothing.
   */
  apply(
    starter: string,
    options: OntologyStarterApplyOptions = {},
  ): Promise<Schemas["OntologyStarterApplyResponse"]> {
    const { dryRun, expectedOntologyVersion, version, ...opts } = options;
    return this.client.request("POST", "/v1/ontology/starters/apply", {
      ...opts,
      retry: opts.retry ?? true,
      body: {
        starter,
        ...(version !== undefined ? { version } : {}),
        ...(dryRun !== undefined ? { dry_run: dryRun } : {}),
        ...(expectedOntologyVersion !== undefined
          ? { expected_ontology_version: expectedOntologyVersion }
          : {}),
      },
    });
  }

  /**
   * File what a graph holding part of a starter lacks as one ontology change
   * suggestion, keyed `starter:<id>/<version>`. Asking again returns the same
   * suggestion, so a retry is safe.
   */
  update(
    starter: string,
    options: OntologyStarterVersionOptions = {},
  ): Promise<Schemas["OntologyStarterUpdateResponse"]> {
    const { version, ...opts } = options;
    return this.client.request("POST", "/v1/ontology/starters/update", {
      ...opts,
      retry: opts.retry ?? true,
      body: { starter, ...(version !== undefined ? { version } : {}) },
    });
  }
}

/** Options for {@link OntologyBasesNamespace.get} and `terms`. */
export interface OntologyBaseVersionOptions extends CallOptions {
  /** The version to read. Omitted, the highest stored one. */
  version?: string;
}

/**
 * The base ontologies a developer stores in the environment, behind the
 * server's `LBB_ONTOLOGY_BASES` flag (a server with the flag off answers
 * `404`). A base uses the starter document form; its `id` is the prefix of
 * its terms (`acme.Agreement`), and a stored version never changes. A graph
 * applies a base through {@link OntologyStartersNamespace}.
 */
export class OntologyBasesNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Store one version of a base. The version must be higher than every stored
   * one and a superset of the highest (`409 base_not_superset`). Storing the
   * same document again answers `created: false`, so a retry is safe. A
   * different document under a stored version fails with
   * `409 base_version_exists`.
   */
  store(
    document: Schemas["OntologyStarterDocument"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyBaseStoreResponse"]> {
    return this.client.request("POST", "/v1/ontology/bases", {
      ...opts,
      retry: opts.retry ?? true,
      body: { document },
    });
  }

  /** The bases of the environment with their stored versions. */
  list(opts: CallOptions = {}): Promise<Schemas["OntologyBaseList"]> {
    return this.client.request("GET", "/v1/ontology/bases", opts);
  }

  /** One stored version: the document with its local term names. */
  get(
    base: string,
    options: OntologyBaseVersionOptions = {},
  ): Promise<Schemas["OntologyBaseDetail"]> {
    const { version, ...opts } = options;
    return this.client.request("GET", "/v1/ontology/bases/detail", {
      ...opts,
      query: { base, ...(version !== undefined ? { version } : {}) },
    });
  }

  /**
   * The terms of a stored version, with the IRIs SPARQL uses: the shape of a
   * built-in starter (`starters.crm`), keyed by local name, with qualified
   * names in `name` and the references. For literal keys that the compiler
   * checks, generate a file from the document with
   * `database/scripts/gen-starter-terms.mjs --base`.
   */
  async terms(
    base: string,
    options: OntologyBaseVersionOptions = {},
  ): Promise<StarterTerms> {
    return baseTerms((await this.get(base, options)).document);
  }
}

/**
 * Ontology drafts: a proposed ontology built from 1 to 100 sample records at
 * one commit. The samples are not written to the graph. Validate a draft,
 * then promote it (the ontology changes) or reject it.
 */
export class OntologyDraftsNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Build a draft from `samples`: the proposed operations, an analysis per
   * competency question, coverage, structural pitfalls and confidence. The
   * samples are evidence only; no fact is written.
   */
  create(
    body: Schemas["OntologyDraftCreateRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDraft"]> {
    return this.client.request("POST", "/v1/ontology/drafts", {
      ...opts,
      body,
    });
  }

  /** One draft with its status: `draft`, `validated`, `promoted` or `rejected`. */
  get(
    draftId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDraft"]> {
    return this.client.request("GET", "/v1/ontology/drafts", {
      ...opts,
      query: { draft_id: draftId },
    });
  }

  /**
   * Check the proposed operations again at the draft's commit and ontology
   * version. A draft whose ontology has moved on fails; it is not rebased.
   */
  validate(
    draftId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDraft"]> {
    return this.client.request("POST", "/v1/ontology/drafts/validate", {
      ...opts,
      retry: opts.retry ?? true,
      query: { draft_id: draftId },
    });
  }

  /**
   * Apply a validated draft to the ontology in one version. The route needs
   * an idempotency key; the client makes one per call unless you pass
   * `idempotencyKey`. A retry returns the promoted draft.
   */
  promote(
    draftId: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDraft"]> {
    return this.client.request("POST", "/v1/ontology/drafts/promote", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ??
        this.client.idempotencyKey("ontology-draft-promote"),
      query: { draft_id: draftId },
    });
  }

  /** Record why the draft is rejected. The ontology does not change. */
  reject(
    draftId: string,
    reason: string,
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDraft"]> {
    return this.client.request("POST", "/v1/ontology/drafts/reject", {
      ...opts,
      query: { draft_id: draftId, reason },
    });
  }
}

/** Ontology discovery and lifecycle operations. */
export class OntologyNamespace {
  /** Reviewable change suggestions from every producer. */
  readonly suggestions: OntologySuggestionsNamespace;
  /** Base ontologies a graph starts from. */
  readonly starters: OntologyStartersNamespace;
  /** Base ontologies a developer stores in the environment. */
  readonly bases: OntologyBasesNamespace;
  /** Proposed ontologies built from sample records. */
  readonly drafts: OntologyDraftsNamespace;
  /** Fit from text: suggestions made from the text of a class's instances. */
  readonly fitSources: FitSourcesNamespace;

  constructor(private readonly client: LbbClient) {
    this.suggestions = new OntologySuggestionsNamespace(client);
    this.starters = new OntologyStartersNamespace(client);
    this.bases = new OntologyBasesNamespace(client);
    this.drafts = new OntologyDraftsNamespace(client);
    this.fitSources = new FitSourcesNamespace(client);
  }

  view(
    options: { counts?: boolean } & CallOptions = {},
  ): Promise<Schemas["OntologyView"]> {
    const { counts, ...request } = options;
    return this.client.request("GET", "/v1/ontology", {
      ...request,
      query: counts ? { counts: true } : undefined,
    });
  }

  /**
   * Read the published SHACL conformance report. `limit` bounds the returned
   * `results` (server default 200, maximum 2,000); `result_count` and
   * `conforms` stay exact, and `truncated` says the window is partial.
   */
  conformance(
    opts: CallOptions &
      Pick<ReadConsistencyOptions, "consistency"> & { limit?: number } = {},
  ): Promise<Schemas["SchemaAuditReport"]> {
    const { limit, ...rest } = opts;
    return this.client.request("GET", "/v1/ontology/conformance", {
      ...rest,
      query: {
        consistency: opts.consistency ?? this.client.defaultConsistency,
        ...(limit !== undefined ? { limit } : {}),
      },
    });
  }

  /**
   * Fit one text once: reads the pasted `text`, or the parsed pages of an
   * uploaded `document` (its SHA-256), runs the fit models and checks, and
   * files what it finds as ontology suggestions (nothing with `dry_run`).
   * Ongoing sources read files wholesale with `client.ontology.fitSources`.
   * By default only rate-limit responses are retried: a lost response may
   * have already spent the model budget.
   */
  fitText(
    body: Schemas["FitTextRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["FitTextResponse"]> {
    return this.client.request("POST", "/v1/ontology/fit-text", {
      ...opts,
      retry: opts.retry ?? "rate_limited",
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("ontology.fit-text"),
      body,
    });
  }

  search(
    body: Schemas["OntologySearchRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologySearchResponse"]> {
    return this.client.request("POST", "/v1/ontology/search", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  resolve(
    body: Schemas["OntologyResolveRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyResolveResponse"]> {
    return this.client.request("POST", "/v1/ontology/resolve", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * Put the scoped graph on an imported ontology, creating the graph when it
   * does not exist yet. Safe to repeat. See {@link LbbClient.ontologyDefine}.
   */
  define(
    body: Schemas["OntologyDefineRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["OntologyDefineResponse"]> {
    return this.client.request("POST", "/v1/ontology/define", {
      ...opts,
      body,
    });
  }

  evolve(
    body: Schemas["OntologyEvolveRequest"],
    opts: CallOptions & { dryRun?: boolean } = {},
  ): Promise<Schemas["OntologyEvolveResponse"]> {
    return this.client.request("POST", "/v1/ontology/evolve", {
      ...opts,
      query: { dry_run: opts.dryRun },
      body,
    });
  }
}

/** Options of {@link QueryNamespace.ask} and {@link QueryNamespace.askStream}. */
export interface QueryAskOptions
  extends CallOptions, Pick<ReadConsistencyOptions, "consistency"> {
  /**
   * The app's notes for the model: what the data means, units, names to
   * prefer. At most 8,000 characters. Keep it the same across questions, so
   * the model provider's prompt cache reads it.
   */
  context?: string;
  /** Fix the kind of question. Without it, the router model picks it. */
  route?: Schemas["QueryRoute"];
  /** Rows each query of the loop returns: 1 to 1,000, default 100. */
  limit?: number;
  /** Read the graph at this commit. */
  asOfCommitSeq?: number;
  /** Today's date for relative questions, `YYYY-MM-DD`. Default: the server's UTC date. */
  today?: string;
  /**
   * Entity IRIs the user picked in your app, at most 10. The server reads
   * each one, and the model uses the IRIs directly instead of matching
   * their names.
   */
  anchor?: string[];
  /**
   * Dated points that stand for the graph's commits, at most 200: a question
   * about a date reads the commit of the latest point on or before it. For
   * graphs whose commits stand for other dates than the days they were
   * written (a demo's milestones, an import of old records). Without it, the
   * server maps a date to the last commit written by the end of that day.
   */
  timeline?: Schemas["QueryRewriteTimelinePoint"][];
  /** Return the graph description the models read, in `grounding.text`. */
  includeGrounding?: boolean;
  /**
   * `"answer"` (default): the model runs queries in a bounded loop, reads
   * their rows, and answers in plain words. `"route"`: only the kind of
   * question, from the router model (about 0.25 s). No query runs.
   */
  mode?: "answer" | "route";
}

/** What {@link QueryNamespace.ask} returns. */
export interface QueryAskResult {
  /** The kind of question, who chose it, and how sure the choice is. */
  route: Schemas["QueryRouteDecision"];
  /**
   * The query whose rows hold the answer, or `null` when no query ran. For
   * a comparison, the compared query; its `as_of_commit_seq` is the later
   * point.
   */
  query: Schemas["RewrittenQuery"] | null;
  /** One sentence: which rows answer the question, or why the loop stopped. */
  rationale: string;
  /**
   * The rows of `query` as `{ variable: lexicalValue }`. Empty for a
   * comparison and in route mode.
   */
  rows: Record<string, string>[];
  /** The projected variables. */
  vars: string[];
  /** The answer of an `ASK` query, `null` for a `SELECT`. */
  boolean: boolean | null;
  /** The snapshot the rows were read from, when the server names it. */
  snapshot: Schemas["SnapshotView"] | null;
  /**
   * Why the loop stopped before it answered. `rows` then hold the best rows
   * it read.
   */
  error: string | null;
  /** The eval trace of the rows. Label them with `evals.label`. */
  traceId: string | null;
  /**
   * The names of the question the server linked to entities, for a "Did you
   * mean …?"; empty when nothing linked.
   */
  linked: Schemas["QueryRewriteLink"][];
  /** What the server read about each anchored IRI, with a note when it was not found. */
  anchors: Schemas["QueryRewriteAnchor"][];
  /**
   * For a history question: the date, the commit it resolved to, and how.
   * For a comparison, also the rows `added`, `removed` and `changed`
   * between the two points. `null` for other questions.
   */
  history: Schemas["QueryRewriteHistory"] | null;
  /**
   * The answer in plain words. `null` when the loop stopped before it
   * answered (`error` says why), and in route mode.
   */
  answer: string | null;
  /** The IRIs the answer names. Each one appeared in the rows the loop read. */
  citations: string[];
  /**
   * How to draw `rows`: `kind` (`bar`, `line`, `scatter` or `table`) and the
   * columns `x`, `y` and `series`. The server checked the hint against the
   * rows: the columns exist, and `y` holds numbers for `bar` and `line` (`x`
   * and `y` for `scatter`). `null` when the rows make no chart.
   */
  chart: Schemas["QueryAnswerChart"] | null;
  /** The tool calls of the loop, in order. Empty in route mode. */
  steps: Schemas["QueryAnswerStep"][];
  /** The whole response of `POST /v1/query/ask`. */
  response: Schemas["QueryRewriteResponse"];
}

/**
 * One event of {@link QueryNamespace.askStream}: `grounding`, `route`, a
 * `step` per tool call, `answer`, and last `done` with the whole response.
 * A second `route` comes before `answer` when the loop chose another route.
 * Route mode sends `grounding`, `route` and `done`. The stream throws an
 * `error` event as {@link LbbError}; it never yields one.
 */
export type QueryAskStreamEvent = Exclude<
  Schemas["QueryRewriteEvent"],
  { event: "error" }
>;

/** The event names of a streamed question. A client skips any other name. */
const ASK_STREAM_EVENTS: ReadonlySet<string> = new Set([
  "grounding",
  "route",
  "step",
  "answer",
  "done",
  "error",
]);

/** The `type` the server's JSON error carries for a status. */
function errorTypeForStatus(status: number): string {
  if (status === 400) return "invalid_request_error";
  if (status === 401 || status === 403) return "auth_error";
  if (status === 404) return "not_found_error";
  if (status === 409) return "conflict_error";
  if (status === 429) return "rate_limit_error";
  return "api_error";
}

/** The {@link LbbError} of an `error` event: the status, code and message of
 * the JSON error the same request without a stream gets. */
function streamError(data: unknown, requestId?: string): LbbError {
  const event = (data ?? {}) as Partial<Schemas["StreamErrorEvent"]>;
  const status = typeof event.status === "number" ? event.status : 500;
  const error = {
    type: errorTypeForStatus(status),
    code: event.code,
    message: event.message,
  };
  return parseLbbError(status, JSON.stringify({ error }), requestId);
}

/** The body of `POST /v1/query/ask`, and the call options left over. */
function askRequest(
  question: string,
  options: QueryAskOptions,
): {
  body: Schemas["QueryRewriteRequest"];
  opts: CallOptions & Pick<ReadConsistencyOptions, "consistency">;
} {
  const {
    context,
    route,
    limit,
    asOfCommitSeq,
    today,
    anchor,
    timeline,
    includeGrounding,
    mode,
    ...opts
  } = options;
  return {
    body: {
      question,
      mode,
      context,
      route,
      limit,
      as_of_commit_seq: asOfCommitSeq,
      today,
      anchor: anchor?.length ? anchor : undefined,
      timeline: timeline?.length ? timeline : undefined,
      include_grounding: includeGrounding ? true : undefined,
    },
    opts,
  };
}

/** Questions in plain words, and structured and SPARQL-text queries. */
export class QueryNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Answer a question about the graph in plain words (`POST /v1/query/ask`).
   * A router model picks the kind of question. A reasoning model then runs
   * queries in a bounded loop, reads their rows, and answers with
   * citations. The result also holds the query whose rows hold the answer,
   * with its rows parsed as {@link sparql} parses them.
   *
   * `mode: "route"` returns only the kind of question. Each call uses model
   * tokens, so a failed call is not retried unless `retry` is set. A
   * `429 rewrite_limit` means the stack used its questions of the day.
   *
   * ```ts
   * const { answer, citations } = await lbb.query.ask(question);
   * ```
   */
  async ask(
    question: string,
    options: QueryAskOptions = {},
  ): Promise<QueryAskResult> {
    const { body, opts } = askRequest(question, options);
    const response = await this.askResponse(body, opts);
    const parsed = response.result
      ? parseSparqlResults(response.result)
      : undefined;
    return {
      route: response.route,
      query: response.query ?? null,
      rationale: response.rationale,
      rows: parsed?.rows ?? [],
      vars: parsed?.vars ?? [],
      boolean: parsed?.boolean ?? null,
      snapshot: parsed?.snapshot ?? null,
      error: response.error ?? null,
      traceId: response.result?.trace_id ?? null,
      linked: response.linked ?? [],
      anchors: response.anchors ?? [],
      history: response.history ?? null,
      answer: response.answer?.text ?? null,
      citations: response.answer?.citations ?? [],
      chart: response.answer?.chart ?? null,
      steps: response.steps ?? [],
      response,
    };
  }

  /** One `POST /v1/query/ask` call, not retried unless `retry` is set. */
  private askResponse(
    body: Schemas["QueryRewriteRequest"],
    opts: CallOptions & Pick<ReadConsistencyOptions, "consistency">,
  ): Promise<Schemas["QueryRewriteResponse"]> {
    return this.client.request("POST", "/v1/query/ask", {
      ...opts,
      retry: opts.retry ?? false,
      body,
      query: {
        consistency: opts.consistency ?? this.client.defaultConsistency,
      },
    });
  }

  /**
   * {@link ask} with progress. It takes the same options and yields one
   * event per stage: `grounding`, `route`, a `step` per tool call of the
   * loop, `answer`, then `done`. `done` holds the same response as `ask`
   * gets from the server. A second `route` comes before `answer` when the
   * loop chose another route.
   *
   * An `error` event throws {@link LbbError} with the status, code and
   * message that `ask` throws. An error before the stream starts (a 400, a
   * `429 rewrite_limit`) throws as `ask` does. The call is never retried.
   * Abort `signal` to stop the server's work; leaving the loop early closes
   * the stream too. `timeoutMs` bounds the whole stream.
   *
   * ```ts
   * for await (const event of lbb.query.askStream(question)) {
   *   if (event.event === "step") console.log(event.data.tool);
   *   if (event.event === "done") console.log(event.data.answer?.text);
   * }
   * ```
   */
  async *askStream(
    question: string,
    options: QueryAskOptions = {},
  ): AsyncGenerator<QueryAskStreamEvent, void, undefined> {
    const { body, opts } = askRequest(question, options);
    let requestId: string | undefined;
    const events = this.client.requestEventStream("POST", "/v1/query/ask", {
      ...opts,
      body,
      query: {
        consistency: opts.consistency ?? this.client.defaultConsistency,
      },
      // A server without streams answers with the response itself.
      jsonEvent: "done",
      onOpen: (response) => {
        requestId = response.requestId;
      },
    });
    for await (const { event, data } of events) {
      if (!ASK_STREAM_EVENTS.has(event)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch (error) {
        throw new SyntaxError(
          `Little Big Brain sent invalid JSON in a "${event}" event`,
          { cause: error },
        );
      }
      if (event === "error") throw streamError(parsed, requestId);
      yield { event, data: parsed } as QueryAskStreamEvent;
      if (event === "done") return;
    }
    throw new Error(
      "Little Big Brain answer stream ended before its done or error event",
    );
  }

  /**
   * The entities a question or a list of names names
   * (`POST /v1/query/names`): per name up to `limit` candidates (default 5)
   * with their class, label, score and how they matched, the one to prefer
   * first. Use it in your own agent before you write a query: put the IRI
   * in the query instead of matching the name with `CONTAINS`.
   * `index_ready: false` means the name index is still building; ask again
   * in a few seconds. `commit_seq` is the newest commit the index holds.
   * Right after a write, send its `commit_seq` as `min_commit_seq`: the
   * server waits a few seconds for the index to hold it, then answers the
   * retryable `429 read_your_writes_pending`, which this call retries. No
   * model call.
   */
  names(
    body: Schemas["QueryNamesRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["QueryNamesResponse"]> {
    return this.client.request("POST", "/v1/query/names", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * The classes and properties a question needs, or the ones you name by
   * IRI (`POST /v1/query/describe`): how many sampled instances hold each
   * property, the instances and values of small classes (stages, statuses),
   * examples, and the OWL and RDFS statements about them. `text` holds the
   * same description for a model's prompt. `partial: true` means the
   * server is still sampling. No model call.
   */
  describe(
    body: Schemas["QueryDescribeRequest"] = {},
    opts: CallOptions = {},
  ): Promise<Schemas["QueryDescribeResponse"]> {
    return this.client.request("POST", "/v1/query/describe", {
      ...opts,
      retry: opts.retry ?? true,
      body,
    });
  }

  /**
   * The commit of a date or a moment (`GET /v1/graph/commit-at`): the last
   * commit written by the end of `date` (UTC), or at or before `moment`
   * (RFC 3339). Pass the commit as `asOfCommitSeq` to read the graph as it
   * was. `as_of_commit_seq` is absent, with a `note`, when the moment is
   * before the first commit or the commits record no time.
   */
  commitAt(
    at: { date: string; moment?: never } | { moment: string; date?: never },
    opts: CallOptions = {},
  ): Promise<Schemas["GraphCommitAtResponse"]> {
    return this.client.request("GET", "/v1/graph/commit-at", {
      ...opts,
      retry: opts.retry ?? true,
      query: { date: at.date, moment: at.moment },
    });
  }

  /**
   * Run one `SELECT` at two points and pair the rows
   * (`POST /v1/query/compare`). `before` and `after` are each a commit, a
   * date or a moment; `after` defaults to the latest commit. With `key`
   * (for example `["contact"]`) the rows are paired by those variables into
   * `added`, `removed` and `changed`; without it whole rows are compared.
   * The server reads up to `max_rows` per point (default 20,000) and pages
   * the lists: pass `next_cursor` back as `cursor` with the same request.
   * `truncated` means a point was not read whole.
   */
  compare(
    body: Schemas["QueryCompareRequest"],
    opts: CallOptions & Pick<ReadConsistencyOptions, "consistency"> = {},
  ): Promise<Schemas["QueryCompareResponse"]> {
    return this.client.request("POST", "/v1/query/compare", {
      ...opts,
      retry: opts.retry ?? true,
      body,
      query: {
        consistency: opts.consistency ?? this.client.defaultConsistency,
      },
    });
  }

  /**
   * The graph's rewrite profile (`GET /v1/query/rewrite/profile`): the notes
   * and worked examples the model of {@link ask} reads for every question.
   * `version` is 0 when the graph has none.
   */
  rewriteProfile(
    opts: CallOptions = {},
  ): Promise<Schemas["QueryRewriteProfile"]> {
    return this.client.request("GET", "/v1/query/rewrite/profile", opts);
  }

  /**
   * Store the graph's rewrite profile (`PUT /v1/query/rewrite/profile`):
   * `notes` (at most 8,000 characters) and up to 20 `examples`, each a
   * question and the `SELECT` or `ASK` query that answers it. The server
   * parses each query. Pass the `version` you read as `expected_version`:
   * when another write came first, the call throws `409 conflict` and
   * stores nothing. `dryRun` checks the profile and stores nothing. Empty
   * notes and no examples clear it. The model of {@link ask} reads the
   * profile for every question; a call's `context` still adds notes.
   */
  setRewriteProfile(
    body: Schemas["QueryRewriteProfileRequest"],
    opts: CallOptions & { dryRun?: boolean } = {},
  ): Promise<Schemas["QueryRewriteProfile"]> {
    return this.client.request("PUT", "/v1/query/rewrite/profile", {
      ...opts,
      query: { dry_run: opts.dryRun },
      body,
    });
  }

  structured(
    body: Schemas["SparqlSelectRequest"],
    opts: CallOptions & ReadConsistencyOptions = {},
  ): Promise<Schemas["SparqlSelectResponse"]> {
    return this.client.request("POST", "/v1/query/sparql", {
      ...opts,
      retry: opts.retry ?? true,
      body: profileBody(withReadConsistency(this.client, body, opts)),
    });
  }

  /**
   * Run a SPARQL text query and parse its rows. `profile: true` (in `opts` or
   * the body) returns the server's measurements in `profile`; a profiled
   * request never uses the result cache.
   */
  async sparql(
    body: Schemas["SparqlTextRequest"],
    opts: CallOptions & ReadConsistencyOptions & ProfileOption = {},
  ) {
    // The text dialect carries consistency/floor on the URL, not the body.
    const response = await this.client.request<Schemas["SparqlTextResponse"]>(
      "POST",
      "/v1/query/sparql-text",
      {
        ...opts,
        retry: opts.retry ?? true,
        body: withProfile(body, opts),
        query: {
          consistency: opts.consistency ?? this.client.defaultConsistency,
          min_indexed_seq: opts.minIndexedSeq,
        },
      },
    );
    return parseSparqlResults(response);
  }

  /** As {@link sparql}, returning the raw response with its `results` string. */
  sparqlRaw(
    body: Schemas["SparqlTextRequest"],
    opts: CallOptions & ReadConsistencyOptions & ProfileOption = {},
  ): Promise<Schemas["SparqlTextResponse"]> {
    return this.client.request("POST", "/v1/query/sparql-text", {
      ...opts,
      retry: opts.retry ?? true,
      body: withProfile(body, opts),
      query: {
        consistency: opts.consistency ?? this.client.defaultConsistency,
        min_indexed_seq: opts.minIndexedSeq,
      },
    });
  }

  /**
   * Run a SPARQL 1.1 Update on the native `/update` endpoint. The server
   * accepts `INSERT DATA` and answers every other form with 400; one request
   * is one commit. A graph whose first write comes through this route is
   * RDF-native, and an RDF-native graph refuses the JSON write routes with
   * `400 rdf_native_graph`. Under `reject`-mode SHACL shapes, a write that
   * breaks them fails with 400 and writes nothing.
   *
   * The client sends an idempotency key (a new one per call unless you pass
   * `idempotencyKey`), so a retry replays the write. The answer has no body:
   * read the write back with a `strong` read.
   */
  async update(update: string, opts: CallOptions = {}): Promise<void> {
    await this.client.request<void>("POST", "/update", {
      ...opts,
      idempotencyKey:
        opts.idempotencyKey ?? this.client.idempotencyKey("sparql-update"),
      rawBody: update,
      contentType: "application/sparql-update",
    });
  }
}
