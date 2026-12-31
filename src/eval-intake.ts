// Bringing data into a dataset of kind `examples`: a signed upload URL for one
// File (`client.files.uploadUrl`) and the import of items from Files, an
// archive, another dataset, a COCO file or a JSON Lines file
// (`client.evals.examples.importExamples`).
//
// The routes, limits and error codes are in `docs/architecture/examples-api.md`
// and the wire types in `database/crates/lbb-api/src/eval_examples_import.rs`.
// Both need the server's setting `LBB_EXAMPLES_DATASETS` on for the environment
// (else 409 `examples_not_enabled`); a server of an older version answers 404
// `not_found`, "no route for …". The server names them in the capabilities of
// `GET /v1/version`: `file_upload_url_v1` (the upload URL) and
// `examples_import_v1` (the import with its windows and `via`). A capability
// says the build has the routes; the setting decides for each environment.
import type { LbbClient } from "./client.js";
import type { EvalExampleWrite } from "./eval-examples.js";
import type { CallOptions } from "./transport.js";

// ---- upload URL ------------------------------------------------------------

/** `POST /v1/files/upload-url`: a signed URL to upload one File, or an archive of many (`batch`). */
export interface FileUploadUrlRequest {
  /** The File's name, 1 to 255 characters; for an archive its name (`images.tar`, `images.tar.zst`). */
  name: string;
  /** The size in bytes, at most the server's file limit (1 GiB by default). */
  bytes: number;
  /** The SHA-256 of the bytes, 64 lower-case hex characters. The File is content-addressed by it. */
  sha256: string;
  /** The media type of the bytes (`image/png`). */
  media: string;
  /**
   * An archive (`.tar`, or `.tar.zst`) that is stored as one File; an import
   * with `source.kind: "archive"` then turns its entries into Files and items.
   */
  batch?: boolean;
}

/**
 * A signed upload URL. **The URL is a credential:** whoever holds it can store
 * these exact bytes in this graph for 15 minutes, with no other sign-in. Do not
 * log it, paste it into a chat or keep it; {@link redactUploadUrl} makes a
 * form that is safe to print.
 */
export interface FileUploadUrl {
  /** `file_upload_url`. */
  object: string;
  /** Send the bytes in the body of a `PUT` (or `POST`) to it, with no other credential. */
  url: string;
  /** `PUT`. */
  method: string;
  /** When the URL stops working, RFC 3339. */
  expires_at: string;
  /** Seconds the URL is valid (900). */
  expires_in: number;
  name: string;
  bytes: number;
  sha256: string;
  media: string;
  batch: boolean;
}

/**
 * The URL with the value of its `token` parameter removed, safe to print or
 * log. A text that is not a URL is returned with any `token=` value removed.
 */
export function redactUploadUrl(url: string): string {
  return url.replace(/([?&]token=)[^&#\s]*/g, "$1…");
}

/** The request of `client.files.uploadUrl`; the route's literal lives here, in the module of the intake routes. */
export function requestUploadUrl(
  client: LbbClient,
  request: FileUploadUrlRequest,
  opts: CallOptions = {},
): Promise<FileUploadUrl> {
  return client.request("POST", "/v1/files/upload-url", {
    ...opts,
    body: request,
  });
}

// ---- import ----------------------------------------------------------------

const ordinaryImportKinds = [
  "files",
  "archive",
  "dataset",
  "coco",
  "jsonl",
  "query",
  "workflow_runs",
  "reviews",
] as const;

/** Where the items of an import come from. */
export type EvalExamplesImportKind = (typeof ordinaryImportKinds)[number];

/**
 * The source of an import. `files`: the SHA-256 of each File (at most 500), one
 * item for each. `archive`: `file`, the SHA-256 of a batch upload (`.tar` or
 * `.tar.zst`); each regular file is stored as a File (a dry run stores
 * nothing), then as `files`. `dataset`: `dataset`, a `boxes` or `values`
 * dataset, copied with stable ids (the original stays). `coco`: `file`, a COCO
 * object detection File; its images are Files of the graph by name (`files`
 * may list them). `jsonl`: `file`, a JSON Lines File, one item a line.
 * `query`, `workflow_runs` and `reviews` are not served yet: 400
 * `import_source_unsupported`. A source holds at most 5,000 items; `offset`
 * and `limit` take a window of at most 500 of them.
 */
export interface EvalExamplesImportSource {
  kind: EvalExamplesImportKind;
  files?: string[];
  file?: string | null;
  dataset?: string | null;
  /**
   * The window of the source this call takes: the items from this position
   * (default 0), in the source's own order. A source of more than 500 items is
   * imported by calls with a growing `offset` until the answer has no
   * `next_offset`. Kind `files` takes no window (400): it names at most 500
   * Files.
   */
  offset?: number | null;
  /** The most items this call takes, 1 to 500 (default 500). */
  limit?: number | null;
}

/** How a source becomes items: one object, answered by the dry run with its defaults filled in. */
export interface EvalExamplesImportMapping {
  /**
   * How an item's key is made: the name of a source field, or
   * `{ from: "file_name", strip_ext: true }`. Default: the file's name
   * without its extension (`files`, `archive`, `coco`), the dataset item's name
   * (`dataset`), the field `key` (`jsonl`).
   */
  key?: string | { from: string; strip_ext?: boolean } | null;
  /** Slot name to the source field that fills it, or `"file"` for the source's own File. */
  slots?: Record<string, string>;
  /**
   * Source label to the profile's label name. A label the mapping does not
   * name keeps its name when the profile has it; else it is listed as unmapped
   * and the import is refused unless `drop_unmapped` is set.
   */
  labels?: Record<string, string>;
  /** Drop the annotations of labels that map to nothing, instead of refusing. */
  drop_unmapped?: boolean;
  /** The source field for an item's report group. */
  group?: string | null;
  /** The source field for an item's independence group (when the profile says `explicit`). */
  independence?: string | null;
  /** `gold`. The other value, `proposals`, is refused until a later version. */
  as?: "gold" | null;
}

/**
 * `POST /v1/evals/examples/import`. At most 500 items an import: a larger
 * source is imported in pieces. With `dry_run` nothing is written.
 */
export interface EvalExamplesImportRequest {
  /** The examples dataset the items go into. */
  dataset: string;
  source: EvalExamplesImportSource;
  mapping?: EvalExamplesImportMapping;
  dry_run?: boolean;
  /**
   * `mcp` when the MCP tools import for an agent: the server records `via:
   * mcp` on every annotation and refuses an agent's gold on an item that holds
   * a `test` or `holdout` split, as a save does.
   */
  via?: "mcp" | null;
}

/** What an import read and did. */
export interface EvalExamplesImportCounts {
  /** Items the source holds in all; `read` is the window of this call. */
  total: number;
  /** Items this call took from the source: the window. */
  read: number;
  /** New items. */
  created: number;
  /** Items that changed. */
  updated: number;
  /** Items already as the import would write them. */
  unchanged: number;
  /** Annotations dropped (`drop_unmapped`). */
  dropped_annotations: number;
  /** Files an archive made. */
  files_stored: number;
  /**
   * Source entries of the window that the import could not take (an image the
   * graph has no File for, an archive entry that leaves the archive);
   * `problems` names the first few.
   */
  skipped: number;
}

/** The rights the imported items start with. */
export interface EvalExamplesImportRights {
  /** The dataset's origin kind. */
  origin: string;
  /** The window's default policy decision; not training readiness or a processor grant. */
  trainable_by_default: boolean;
}

/**
 * The answer to an import: the id, the counts, a sample of three items as they
 * would be saved, the rights the items get and the mapping that was used.
 * `state` is `dry_run` (nothing written) or `done`.
 */
export interface EvalExamplesImported {
  /** `example_import`. */
  object: string;
  /** `imp_` and 24 hex of the dataset and the idempotency key (the request's digest without one). */
  id: string;
  dataset: string;
  dry_run: boolean;
  state: "dry_run" | "done";
  source: EvalExamplesImportSource;
  /** The mapping the import used, defaults filled in. */
  mapping: EvalExamplesImportMapping;
  counts: EvalExamplesImportCounts;
  /** Source labels no label of the profile takes, and the mapping does not name. */
  unmapped_labels?: string[];
  /** Up to three items as they would be saved. */
  sample?: EvalExampleWrite[];
  rights?: EvalExamplesImportRights | null;
  /**
   * The `source.offset` of the next call, when the source holds more than this
   * call took. Absent when the window reached the end of the source.
   */
  next_offset?: number | null;
  /** The first entries the import skipped, each with the reason. */
  problems?: string[];
}

/** The request of `client.evals.examples.importExamples`; the route's literal lives here, in the module of the intake routes. */
export async function requestImport(
  client: LbbClient,
  request: EvalExamplesImportRequest,
  opts: CallOptions = {},
): Promise<EvalExamplesImported> {
  // The type alone cannot keep an unknown source off the ordinary write path in JS.
  if (!ordinaryImportKinds.includes(request.source.kind)) {
    throw new TypeError(
      "unsupported ordinary import source; use previewSyntheticRoutes for synthetic routes",
    );
  }
  return client.request("POST", "/v1/evals/examples/import", {
    ...opts,
    idempotencyKey:
      opts.idempotencyKey ?? client.idempotencyKey("eval-examples.import"),
    body: request,
  });
}

/** A successful dry run. Only calling confirm() writes, on this client with the same key. */
export interface EvalImportPreview<T> {
  readonly preview: T;
  confirm(): Promise<T>;
}

export interface EvalSyntheticRoutesRequest {
  dataset: string;
  seed: number;
  per_route: number;
  via?: "mcp";
}

export interface EvalSyntheticRoutesImported {
  object: "example_import";
  id: string;
  dataset: string;
  dry_run: boolean;
  state: "dry_run" | "done";
  counts: {
    total: number;
    read: number;
    created: number;
    updated: 0;
    unchanged: number;
  };
  rights: EvalExamplesImportRights;
  source: { kind: "synthetic_routes"; seed: number; per_route: number };
  mapping: Record<string, never>;
  /** Up to six todo examples for review, not labels. */
  sample: EvalExampleWrite[];
  generation: { recipe: "route/1"; model_calls: 0; review_required: true };
}

export async function previewSyntheticRoutes(
  client: LbbClient,
  request: EvalSyntheticRoutesRequest,
  opts: Pick<CallOptions, "idempotencyKey" | "signal">,
): Promise<EvalImportPreview<EvalSyntheticRoutesImported>> {
  if (
    Object.keys(request).some(
      (k) => !["dataset", "seed", "per_route", "via"].includes(k),
    )
  ) {
    throw new TypeError(
      "synthetic routes accept only dataset, seed, per_route and via",
    );
  }
  const { dataset, seed, per_route, via } = request;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff)
    throw new RangeError("seed must be uint32");
  if (!Number.isInteger(per_route) || per_route < 1 || per_route > 8)
    throw new RangeError("per_route must be 1–8");
  const source = { kind: "synthetic_routes" as const, seed, per_route };
  const {
    idempotencyKey = client.idempotencyKey("eval-examples.import"),
    signal,
  } = opts;
  if (!idempotencyKey.trim())
    throw new TypeError("idempotencyKey must not be blank");

  const send = async (dry: boolean): Promise<EvalSyntheticRoutesImported> => {
    const answer = await client.request<EvalSyntheticRoutesImported>(
      "POST",
      "/v1/evals/examples/import",
      { body: { dataset, source, via, dry_run: dry }, idempotencyKey, signal },
    );
    if (
      answer.object !== "example_import" ||
      answer.dataset !== dataset ||
      answer.source?.kind !== source.kind ||
      answer.source.seed !== seed ||
      answer.source.per_route !== per_route ||
      answer.dry_run !== dry ||
      answer.state !== (dry ? "dry_run" : "done")
    ) {
      throw new TypeError("unexpected examples import response");
    }
    return answer;
  };
  return { preview: await send(true), confirm: () => send(false) };
}
