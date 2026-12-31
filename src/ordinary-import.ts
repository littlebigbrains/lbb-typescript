// Only reviewed ordinary imports use a nested guard, not synthetic routes or legacy imports.
import type { LbbClient } from "./client.js";
import type {
  EvalExamplesImported,
  EvalExamplesImportMapping,
  EvalExamplesImportSource,
} from "./eval-intake.js";
import { LbbCapabilityError, type CallOptions } from "./transport.js";

export interface EvalOrdinaryImportRequest {
  dataset: string;
  source:
    | { kind: "files"; files: string[]; limit?: never; offset?: never }
    | ({ offset?: number; limit?: number } & (
        | { kind: "archive" | "jsonl"; file: string }
        | { kind: "coco"; file: string; files?: string[] }
        | { kind: "dataset"; dataset: string }
      ));
  mapping?: EvalExamplesImportMapping;
  via?: "mcp";
}

export interface EvalOrdinaryImportOptions extends Pick<
  CallOptions,
  "idempotencyKey" | "signal"
> {
  /** When resuming manually, use the first preview's source_digest and the same key. */
  expectedSourceDigest?: string;
}

export interface EvalOrdinaryImportGuard {
  mode: "confirm";
  source_digest: string;
  expected_preview_digest: string;
  revisions: (string | null)[];
}

export interface EvalOrdinaryImportPreview {
  readonly preview: EvalExamplesImported & { guard: EvalOrdinaryImportGuard };
  readonly idempotencyKey: string;
  /** Explicit approval of this window. A lost response can be retried unchanged. */
  confirm(): Promise<EvalExamplesImported>;
  /** Only reads. Returns null at the end; otherwise the next window needs its own approval. */
  previewNext(): Promise<EvalOrdinaryImportPreview | null>;
}

function isDigest(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 64 &&
    /^[0-9a-f]{64}$/.test(value)
  );
}

function sameSource(
  sent: EvalExamplesImportSource,
  echo: EvalExamplesImportSource,
): boolean {
  return (
    echo?.kind === sent.kind &&
    (echo.dataset ?? null) === (sent.dataset ?? null) &&
    (echo.file ?? null) === (sent.file ?? null) &&
    (echo.offset ?? null) === (sent.offset ?? null) &&
    (echo.limit ?? null) === (sent.limit ?? null) &&
    JSON.stringify(echo.files ?? []) === JSON.stringify(sent.files ?? [])
  );
}

export async function previewOrdinaryImport(
  client: LbbClient,
  requireCapability: ((capability: string) => Promise<void>) | undefined,
  request: EvalOrdinaryImportRequest,
  { idempotencyKey, signal, expectedSourceDigest }: EvalOrdinaryImportOptions,
): Promise<EvalOrdinaryImportPreview> {
  // Capture before the first await, including the capability lookup. Only the
  // captured request (never the server's default-filled mapping) may be written.
  const { dataset, source, mapping, via } = structuredClone(request);
  if (
    Object.keys(request).some(
      (k) => !["dataset", "source", "mapping", "via"].includes(k),
    )
  )
    throw new TypeError("unexpected reviewed ordinary import field");
  if (source.kind === "files") {
    if ("offset" in source || "limit" in source)
      throw new TypeError("a files source takes no offset or limit");
    if (
      !Array.isArray(source.files) ||
      source.files.length < 1 ||
      source.files.length > 50
    )
      throw new RangeError(
        "a reviewed files import needs 1–50 Files; split larger lists explicitly",
      );
  } else {
    if (!["archive", "dataset", "coco", "jsonl"].includes(source.kind))
      throw new TypeError(
        "reviewed ordinary imports take files, archive, dataset, coco or jsonl",
      );
    if (source.limit === undefined) source.limit = 50;
    if (
      !Number.isInteger(source.limit) ||
      source.limit < 1 ||
      source.limit > 50
    )
      throw new RangeError("source.limit must be 1–50");
    const offset = source.offset === undefined ? 0 : source.offset;
    if (!Number.isInteger(offset) || offset < 0 || offset > 0xffffffff)
      throw new RangeError("source.offset must be an unsigned 32-bit integer");
    if (
      offset &&
      (expectedSourceDigest === undefined || idempotencyKey === undefined)
    )
      throw new TypeError(
        "a nonzero offset needs expectedSourceDigest and idempotencyKey",
      );
  }
  if (expectedSourceDigest !== undefined && !isDigest(expectedSourceDigest))
    throw new TypeError(
      "expectedSourceDigest must be 64 lowercase hex characters",
    );
  const key =
    idempotencyKey === undefined
      ? client.idempotencyKey("eval-examples.import")
      : idempotencyKey;
  if (!key?.trim()) throw new TypeError("idempotencyKey must not be blank");
  const capability = "examples_import_guard_v1";
  if (!requireCapability) throw new LbbCapabilityError(capability);
  await requireCapability(capability);

  type Response = EvalExamplesImported & { guard?: EvalOrdinaryImportGuard };
  async function page(
    window: EvalOrdinaryImportRequest["source"],
    expected?: string,
  ): Promise<EvalOrdinaryImportPreview> {
    const send = async (
      guard:
        | EvalOrdinaryImportGuard
        | { mode: "preview"; expected_source_digest?: string },
    ): Promise<Response> => {
      const dry = guard.mode === "preview";
      const answer = await client.request<Response>(
        "POST",
        "/v1/evals/examples/import",
        {
          idempotencyKey: key,
          signal,
          body: { dataset, source: window, mapping, via, dry_run: dry, guard },
        },
      );
      if (
        answer?.object !== "example_import" ||
        answer.dataset !== dataset ||
        !sameSource(window, answer.source) ||
        answer.dry_run !== dry ||
        answer.state !== (dry ? "dry_run" : "done")
      )
        throw new TypeError("unexpected ordinary import response");
      return answer;
    };
    const answer = await send({
      mode: "preview",
      expected_source_digest: expected,
    });
    const guard = answer.guard;
    const limit =
      window.kind === "files" ? window.files.length : (window.limit ?? 50);
    if (
      guard?.mode !== "confirm" ||
      !isDigest(guard.source_digest) ||
      !isDigest(guard.expected_preview_digest) ||
      (expected !== undefined && guard.source_digest !== expected) ||
      !Array.isArray(guard.revisions) ||
      guard.revisions.length > limit ||
      guard.revisions.length !== answer.counts?.read ||
      !guard.revisions.every((rev) => rev === null || typeof rev === "string")
    )
      throw new TypeError("unexpected ordinary import confirmation guard");
    const next = answer.next_offset;
    if (
      next != null &&
      (window.kind === "files" ||
        !Number.isInteger(next) ||
        next <= (window.offset ?? 0) ||
        next > 0xffffffff)
    )
      throw new TypeError("unexpected ordinary import next_offset");
    const pin = structuredClone(guard);
    return {
      preview: { ...answer, guard },
      idempotencyKey: key,
      confirm: () => send(pin),
      previewNext: async () =>
        next == null || window.kind === "files"
          ? null
          : page({ ...window, offset: next }, pin.source_digest),
    };
  }
  return page(source, expectedSourceDigest);
}
