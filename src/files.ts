// Files of a records graph (`/v1/files*`). A file is a document the graph
// holds: its bytes, stored once under their SHA-256, and a `Document` entity
// the graph's facts can point at. The document workflows read files:
// `documents.parse` reads the text layer of each PDF into pages, with every
// line and word and its box on the page, and `documents.link` links the codes
// the documents mention to the entries that define them.
import type { LbbClient } from "./client.js";
import {
  requestUploadUrl,
  type FileUploadUrl,
  type FileUploadUrlRequest,
} from "./eval-intake.js";
import type { CallOptions } from "./transport.js";
import type { Schemas } from "./types.js";

/** One file of a graph: its SHA-256, name, type, size, `Document` IRI and parse. */
export type FileRecord = Schemas["FileRecord"];
/** The parsed pages of a file, with every line and word box. */
export type FilePages = Schemas["FilePages"];
/** One page of the graph's files and the cursor of the next. */
export type FileList = Schemas["FileList"];
/** The graph's files by parse status, as of a published commit. */
export type FileCounts = Schemas["FileCounts"];
/** A fact whose evidence names a deleted file: its statement node and edge. */
export type FileCitation = Schemas["FileCitation"];
/** A file's place in a `boxes` dataset: the item's name, status and box count. */
export type FileDatasetEntry = Schemas["FileDatasetEntry"];
/** The datasets that hold one file (`files.datasets`). */
export type FileDatasetList = Schemas["FileDatasetList"];

/** The options of `files.get`. */
export interface FileGetOptions extends CallOptions {
  /**
   * Also answer a deleted file whose content is not reclaimed yet (with
   * `deleted_at`), and name the facts whose evidence cites the file
   * (`cited_by`, at most 20): what `delete(sha256, { purge: true })`
   * retracts.
   */
  deleted?: boolean;
}

/** The options of `files.delete`. */
export interface FileDeleteOptions extends CallOptions {
  /**
   * Also retract the edges whose evidence names the file
   * (`purged_edges`), so the reclaim frees the bytes after the grace. A
   * deleted file can be purged. Without it those facts stay, and keep the
   * bytes.
   */
  purge?: boolean;
}

/** The most files one `files.list` page holds, and the default. */
export const FILE_LIST_LIMIT_MAX = 1000;

/** One page of `files.list`. */
export interface FileListOptions extends CallOptions {
  /** Files per page, 1 to 1,000. Default 1,000. */
  limit?: number;
  /** The `next` cursor of the page before, of a list with the same filters. */
  after?: string;
  /**
   * Only the files of this parse status: `parsed`, `unsupported`, `failed`,
   * or `waiting` for a file without one.
   */
  parseStatus?: string;
  /** Only the files whose name contains this text, in any case. */
  name?: string;
  /**
   * Only the files of this `boxes` dataset (`ds_…`), in the order of its
   * items. The answer's `datasets` holds each file's place in the dataset
   * (the item's name, status and box count), in the same order as `files`.
   * It takes no other filter.
   */
  dataset?: string;
}

/**
 * A `Blob` or `File` (browsers, Node 18+), by its shape, so the SDK needs
 * neither the DOM types nor a runtime's own.
 */
export interface BlobLike {
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The bytes `files.upload` sends. */
export type FileBody = BlobLike | ArrayBuffer | Uint8Array;

export interface FileUploadOptions extends CallOptions {
  /** The file's name, as the graph lists it (required). */
  name: string;
  /**
   * The file's content type. Default: a `Blob`'s own type, else
   * `application/octet-stream`; the server recognizes a PDF by its bytes.
   */
  contentType?: string;
  /**
   * The natural language of the content, a BCP 47 tag such as `en` or
   * `de-CH`, at most 64 characters. The
   * `Document` stores it when given, and keeps the earlier upload's when a
   * later one gives none.
   */
  language?: string;
  /**
   * The schema the content follows (a name or a URL), at most 256
   * characters. Stored like `language`.
   */
  schema?: string;
}

/**
 * One byte range of a file: bytes `start` to `end`, both included and
 * 0-based (`end` absent reads to the end of the file), or the last `suffix`
 * bytes.
 */
export type FileByteRange =
  { start: number; end?: number } | { suffix: number };

export interface FileContentOptions extends CallOptions {
  /**
   * One byte range: the answer holds those bytes. A range past the end ends
   * at the end; a range with no byte of the file throws `LbbError` 416
   * `range_not_satisfiable`.
   */
  range?: FileByteRange;
}

/** What `files.head` answers: a file's length, type and digest, without its bytes. */
export interface FileHead {
  /** The number of bytes. */
  bytes: number;
  contentType: string;
  /** The SHA-256 of the bytes (the `ETag`). */
  sha256: string;
}

/** The page range of `files.pages`: 0-based, `to` is the first page not returned. */
export interface FilePagesOptions extends CallOptions {
  /** The first page index. Default 0. */
  from?: number;
  /** The page index after the last one. Default `from + 10`; one call returns at most 50 pages. */
  to?: number;
}

/** The row range of `files.sheets`: A1 rows, from 1, both ends included. */
export interface FileSheetsOptions extends CallOptions {
  /** The sheet's name. Without it, the outline of the workbook (every sheet, no rows). */
  sheet?: string;
  /** The first row. Default 1. */
  from?: number;
  /** The last row. Default `from + 99`; one call returns at most 1,000 rows and 20,000 cells. */
  to?: number;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** A file's SHA-256 as the routes take it: 64 hexadecimal characters, lower case. */
function sha256Of(sha256: string): string {
  const value = sha256.trim().toLowerCase();
  if (!SHA256.test(value))
    throw new RangeError(
      `sha256 must be 64 hexadecimal characters, got ${JSON.stringify(sha256)}`,
    );
  return value;
}

/** The `Range` header of a byte range: `bytes=a-b`, `bytes=a-` or `bytes=-n`. */
function rangeHeader(range: FileByteRange): string {
  const index = (value: number, name: string) => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError(`${name} must be a byte index (0 or more)`);
  };
  if ("suffix" in range) {
    index(range.suffix, "suffix");
    if (range.suffix === 0) throw new RangeError("suffix must be 1 or more");
    return `bytes=-${range.suffix}`;
  }
  index(range.start, "start");
  if (range.end === undefined) return `bytes=${range.start}-`;
  index(range.end, "end");
  if (range.end < range.start)
    throw new RangeError("end must not be below start");
  return `bytes=${range.start}-${range.end}`;
}

/** The headers of a content read: the caller's, and its range. */
function contentHeaders(
  range: FileByteRange | undefined,
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (range === undefined) return headers;
  return { ...headers, range: rangeHeader(range) };
}

function rowNumber(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
    throw new RangeError(`${name} must be a row number (1 or more)`);
}

function pageIndex(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    throw new RangeError(`${name} must be a page index (0 or more)`);
}

/** The content type of an upload: the caller's, a `Blob`'s own, or bytes. */
function uploadContentType(data: FileBody, contentType?: string): string {
  const named = contentType?.trim();
  if (named) return named;
  const own =
    data instanceof ArrayBuffer || ArrayBuffer.isView(data)
      ? ""
      : (data as BlobLike).type;
  return own || "application/octet-stream";
}

/**
 * Files of the graph in scope: upload, list, read the bytes, read the parsed
 * pages, and delete. Also on `graph(name).files`.
 */
export class FilesNamespace {
  constructor(private readonly client: LbbClient) {}

  /**
   * Upload a file (`POST /v1/files?name=`, at most 1 GiB by default; a
   * larger file throws `LbbError` 413 `file_too_large`). An empty file is a
   * file. The server stores the bytes once and commits a `Document` entity
   * for them, with a `Content` entity for the bytes; a parse starter then
   * reads them. The same bytes under the same name again change
   * nothing (`created: false`), so a failed call is retried. The same bytes
   * under another name rename the file.
   */
  async upload(
    data: FileBody,
    options: FileUploadOptions,
  ): Promise<Schemas["FileUploadResponse"]> {
    const { name, contentType, language, schema, ...opts } = options;
    if (!name?.trim())
      throw new TypeError("files.upload needs the file's name");
    return this.client.request("POST", "/v1/files", {
      ...opts,
      retry: opts.retry ?? true,
      query: { name, language, schema },
      rawBody: data,
      contentType: uploadContentType(data, contentType),
    });
  }

  /**
   * A signed URL to upload one File without the client's own credential
   * (`POST /v1/files/upload-url`), for a caller that cannot stream the bytes
   * itself, such as an agent on a hosted endpoint: send the bytes in the body
   * of a `PUT` to the URL. The URL takes exactly the bytes named here (their
   * size and SHA-256), for 15 minutes, and stores the File as `upload` does. It
   * needs the server's setting `LBB_EXAMPLES_DATASETS` on for the environment
   * (else `409 examples_not_enabled`). **The URL is a credential: do not log
   * it** (see `redactUploadUrl`). With `batch: true` it takes an archive, which
   * is stored as one File; an import turns its entries into items.
   */
  uploadUrl(
    request: FileUploadUrlRequest,
    opts: CallOptions = {},
  ): Promise<FileUploadUrl> {
    return requestUploadUrl(this.client, request, opts);
  }

  /**
   * One page of the graph's files, the newest upload first, with what the
   * parse made of each (`GET /v1/files`). Without `limit`, the newest 1,000.
   * Pass the answer's `next` as `after` for the next page; a page can hold
   * fewer than `limit` files while `next` is set, and the list ends when no
   * `next` comes back.
   *
   * With `parseStatus` or `name`, the server reads the `Document` facts of
   * the published generation for the page, and `as_of_commit_seq` names
   * the commit it read: a file uploaded, renamed or parsed since matches
   * once a generation holds the change.
   *
   * With `dataset`, the files of a `boxes` dataset in the order of its
   * items, each with its place in the dataset (`datasets`).
   */
  list(options: FileListOptions = {}): Promise<Schemas["FileList"]> {
    const { limit, after, parseStatus, name, dataset, ...opts } = options;
    if (
      limit !== undefined &&
      (!Number.isSafeInteger(limit) || limit < 1 || limit > FILE_LIST_LIMIT_MAX)
    )
      throw new RangeError(`limit must be 1 to ${FILE_LIST_LIMIT_MAX}`);
    return this.client.request("GET", "/v1/files", {
      ...opts,
      query: {
        limit,
        after: after || undefined,
        parse_status: parseStatus || undefined,
        name: name || undefined,
        dataset: dataset || undefined,
      },
    });
  }

  /**
   * The `boxes` datasets that hold one file (`GET /v1/files/datasets`),
   * newest dataset first, at most 100: for each, the item's name, its
   * status and how many boxes and ignore regions it has. A dataset made
   * before graph storage and not written since is not searched.
   */
  datasets(sha256: string, opts: CallOptions = {}): Promise<FileDatasetList> {
    return this.client.request("GET", "/v1/files/datasets", {
      ...opts,
      query: { sha256: sha256Of(sha256) },
    });
  }

  /**
   * One file's record (`GET /v1/files/record`), read from one object: its
   * name, type, size, upload time, `Document` IRI and parse. A SHA-256 the
   * graph has no file for, or a deleted file, answers `404 file_not_found`;
   * with `{ deleted: true }` a deleted file answers until its content is
   * reclaimed (`deleted_at`), and every answer names the facts that cite
   * the file (`cited_by`).
   */
  get(
    sha256: string,
    options: FileGetOptions = {},
  ): Promise<Schemas["FileRecord"]> {
    const { deleted, ...opts } = options;
    return this.client.request("GET", "/v1/files/record", {
      ...opts,
      query: { sha256: sha256Of(sha256), deleted: deleted ? true : undefined },
    });
  }

  /**
   * The graph's files by parse status (`GET /v1/files/counts`): a count over
   * the `Document` entities of the published generation, with the commit it
   * holds (`as_of_commit_seq`). A file with no parse yet counts as
   * `waiting`.
   */
  counts(opts: CallOptions = {}): Promise<Schemas["FileCounts"]> {
    return this.client.request("GET", "/v1/files/counts", opts);
  }

  /**
   * A file's bytes (`GET /v1/files/content`), or the bytes of one `range`.
   * The answer is held whole: read a large file with
   * {@link FilesNamespace.contentStream}.
   */
  async content(
    sha256: string,
    options: FileContentOptions = {},
  ): Promise<Uint8Array> {
    const { range, ...opts } = options;
    const headers = contentHeaders(range, opts.headers);
    return this.client.request("GET", "/v1/files/content", {
      ...opts,
      headers,
      query: { sha256: sha256Of(sha256) },
      responseType: "bytes",
    });
  }

  /**
   * A file's bytes (or one `range` of them) as they arrive, in chunks:
   * `for await (const chunk of lbb.files.contentStream(sha256))`. A large
   * file is never held whole. `timeoutMs` bounds the wait for the answer,
   * not the transfer. Leaving the loop early closes the response.
   */
  contentStream(
    sha256: string,
    options: FileContentOptions = {},
  ): AsyncGenerator<Uint8Array, void, undefined> {
    const { range, ...opts } = options;
    const headers = contentHeaders(range, opts.headers);
    return this.client.requestByteStream("GET", "/v1/files/content", {
      ...opts,
      headers,
      query: { sha256: sha256Of(sha256) },
    });
  }

  /**
   * A file's length, content type and SHA-256 without its bytes
   * (`HEAD /v1/files/content`). A missing file throws `LbbError` 404.
   */
  async head(sha256: string, opts: CallOptions = {}): Promise<FileHead> {
    const sha = sha256Of(sha256);
    const response = await this.client.rawRequest<Uint8Array>(
      "HEAD",
      "/v1/files/content",
      {
        ...opts,
        query: { sha256: sha },
        responseType: "bytes",
      },
    );
    const header = (name: string) => response.headers?.get(name) ?? null;
    const length = Number(header("content-length"));
    return {
      bytes: Number.isSafeInteger(length) && length >= 0 ? length : 0,
      contentType: header("content-type") ?? "application/octet-stream",
      sha256: header("etag")?.replace(/^(W\/)?"|"$/g, "") || sha,
    };
  }

  /**
   * The sheets of an XLSX workbook, or the rows of one sheet
   * (`GET /v1/files/sheets`). Without `sheet`: every sheet with its name,
   * state and size, and no rows. With `sheet`: that sheet's rows `from` to
   * `to` (A1 rows, both included; `next` names the row to go on from). A
   * cell has the `value` its file stores, as text, and its `formula` apart:
   * LBB never calculates a formula. The first read of a workbook parses it
   * in a bounded child process; a workbook past a limit answers `400
   * xlsx_refused`, a file that is no workbook `400 file_not_spreadsheet`.
   * The places in the answer are named in evidence by
   * {@link spreadsheetFragment}.
   */
  async sheets(
    sha256: string,
    options: FileSheetsOptions = {},
  ): Promise<Schemas["FileSheets"]> {
    const { sheet, from, to, ...opts } = options;
    rowNumber(from, "from");
    rowNumber(to, "to");
    if (from !== undefined && to !== undefined && to < from)
      throw new RangeError("to must not be below from");
    if (sheet === undefined && (from !== undefined || to !== undefined))
      throw new RangeError("from and to need a sheet");
    return this.client.request("GET", "/v1/files/sheets", {
      ...opts,
      query: { sha256: sha256Of(sha256), sheet, from, to },
    });
  }

  /**
   * The parsed pages `from` to `to` of a file (`GET /v1/files/pages`): each
   * page's size in PDF points and its lines, each line with its id
   * (`p1-l114`), text, box and words. A box is `[x0, y0, x1, y1]` normalized
   * to the page (0 to 1, origin top left). A file the parse starter has not
   * read answers `404 file_not_parsed`.
   */
  async pages(
    sha256: string,
    options: FilePagesOptions = {},
  ): Promise<Schemas["FilePages"]> {
    const { from, to, ...opts } = options;
    pageIndex(from, "from");
    pageIndex(to, "to");
    if (from !== undefined && to !== undefined && to < from)
      throw new RangeError("to must not be below from");
    return this.client.request("GET", "/v1/files/pages", {
      ...opts,
      query: { sha256: sha256Of(sha256), from, to },
    });
  }

  /**
   * Store what a parser outside the server made of one upload of a file
   * (`PUT /v1/files/pages`): `status` `parsed` with every page, in the
   * shape {@link pages} serves, or `failed` or `unsupported` with its
   * `error`, and `uploaded_at`, the upload the parser read (the record's
   * `uploaded_at`, {@link get}). The pages are stored once under `parser`
   * (a parser id such as `poppler-26.03.0`): the same pages again store
   * nothing (`stored: false`), other pages under the same id answer `409
   * file_pages_conflict`. A file deleted and uploaded again since answers
   * `409 file_upload_changed`, and a deleted file `404 file_not_found`:
   * nothing is stored. LBB's hosted `documents.parse` stores its pages
   * this way. Safe to retry.
   */
  async putPages(
    sha256: string,
    parser: string,
    upload: Schemas["FilePagesPutRequest"],
    opts: CallOptions = {},
  ): Promise<Schemas["FilePagesPutResponse"]> {
    return this.client.request("PUT", "/v1/files/pages", {
      ...opts,
      query: { sha256: sha256Of(sha256), parser },
      body: upload,
      retry: true,
    });
  }

  /**
   * Remove a file from the list and retract its `Document` entity; the
   * client repeats the SHA-256 as `confirm`. An installed `documents.link`
   * retracts the entries and mentions it wrote for the document. The bytes
   * and what the workflows stored stay for the grace (30 days by default),
   * then the reclaim frees them, unless a fact's evidence still names the
   * file. `{ purge: true }` also retracts those facts (`purged_edges`).
   */
  async delete(
    sha256: string,
    options: FileDeleteOptions = {},
  ): Promise<Schemas["FileDeleteResponse"]> {
    const { purge, ...opts } = options;
    const sha = sha256Of(sha256);
    return this.client.request("DELETE", "/v1/files", {
      ...opts,
      query: { sha256: sha, confirm: sha, purge: purge ? true : undefined },
    });
  }

  /**
   * Keep a generated file (one a workflow run wrote, with an `origin`):
   * remove its `expires_at`, so it stays until a person deletes it and shows
   * in `list` from now on. Answers the record. A repeat answers the same
   * record, and a file without an expiry answers as it is. `404
   * file_not_found` for no file, a deleted one and a reclaimed one.
   */
  async deleteExpiry(
    sha256: string,
    options: CallOptions = {},
  ): Promise<FileRecord> {
    return this.client.request("DELETE", "/v1/files/expiry", {
      ...options,
      query: { sha256: sha256Of(sha256) },
      retry: true,
    });
  }
}
