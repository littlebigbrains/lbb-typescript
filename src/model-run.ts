// A run of a model that trains outside LBB, logged through an offline journal.
//
// `client.evals.startRun(body)` starts the model and returns a `ModelRun`. Each
// call of the run (`start`, `update`, `metrics`, `note`, `results`, `finish`) is
// appended to a journal file before it is sent, so a script that loses LBB (no network, a
// 5xx) loses nothing: the run goes offline, keeps journaling, and `sync()` sends
// the rest. `syncModelJournal(client, path)` replays any journal file, also one
// that another SDK wrote: the format is the same in every SDK.
//
// The journal is `<journalDir>/<safeName>.jsonl`, JSON lines (design TF15):
//
//   {"format":"lbb-model-journal/1","name":"<model name>","created":"<RFC 3339>"}
//   {"seq":1,"at":<ms since epoch>,"call":"start","body":{…}}
//   {"seq":2,"at":<ms since epoch>,"call":"metrics","body":{"points":[…]}}
//
// `safeName` is the model name with each character outside `[A-Za-z0-9._@-]`
// replaced by `_`. `call` is `start`, `update`, `finish`, `metrics`, `note` or
// `results`, and `body` is the exact request body of the route. Next to it,
// `<safeName>.cursor` holds the last `seq` that was sent, as a decimal number.
//
// The format string stays `lbb-model-journal/1`: `results` is a call name added
// to the format, and a journal without it reads as before. A reader that is
// older than the call refuses a journal that holds a `results` line.
import type { LbbClient, Schemas } from "./client.js";
import { isTransportFailure, LbbError } from "./transport.js";

/** The `format` of the first line of a journal. */
export const MODEL_JOURNAL_FORMAT = "lbb-model-journal/1";
/** Where a run keeps its journal when `journalDir` is not set, from the working directory. */
export const MODEL_JOURNAL_DEFAULT_DIR = ".lbb/models";
/** The most points a `metrics` call holds, and so a journal line. */
export const MODEL_METRICS_BATCH_MAX = 1_000;
/** The most results a `results` call holds, and so a journal line. */
export const MODEL_RESULTS_BATCH_MAX = 200;

const METRIC_NAME = /^[a-z0-9_./-]{1,100}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTEXT_PAIRS_MAX = 8;
const CONTEXT_KEY_MAX_CHARS = 40;
const CONTEXT_VALUE_MAX_CHARS = 200;

/**
 * The six calls a journal line can hold. `results` was added to the journal
 * format `lbb-model-journal/1`, which did not change.
 */
export type ModelJournalCall =
  "start" | "update" | "finish" | "metrics" | "note" | "results";

/** The first line of a journal. */
export interface ModelJournalHeader {
  format: typeof MODEL_JOURNAL_FORMAT;
  name: string;
  /** RFC 3339. */
  created: string;
}

/** Every later line of a journal: one call, in the order it was made. */
export interface ModelJournalLine {
  /** 1 for the first call, then up by one. */
  seq: number;
  /** When the call was made, in milliseconds since the Unix epoch. */
  at: number;
  call: ModelJournalCall;
  /** The exact request body. */
  body: Record<string, unknown>;
}

/** What {@link syncModelJournal} did. */
export interface ModelJournalSyncResult {
  /** Lines this call sent. */
  sent: number;
  /** Lines the cursor says were sent before. */
  skipped: number;
  /** At most one: the sync stops at the first line that fails. */
  failed: { seq: number; error: Error }[];
}

/** What a run takes besides the model. */
export interface ModelRunOptions {
  /** The folder of the journal. Default `.lbb/models` in the working directory. */
  journalDir?: string;
}

/** The step of a `log` call, and what its points are about. */
export interface ModelRunLogOptions {
  /** The step of the training the values are from: 0 or more. */
  step: number;
  /** What the points are about (`{ split: "val" }`): at most 8 pairs. */
  context?: Record<string, string>;
}

/** The params a run adds. */
export interface ModelRunParamsOptions {
  /** The keys of the params that do not change what the model is. */
  nonSemantic?: string[];
}

/** How a run ends. */
export type ModelRunStatus = "done" | "failed" | "stopped";

/** What `finish` adds. */
export interface ModelRunFinishOptions {
  figures?: Schemas["EvalExternalFigures"];
  cost?: Schemas["EvalExternalCost"];
  outputs?: Schemas["EvalModelOutputFile"][];
}

type MetricPoint = Schemas["EvalMetricPoint"];
type Result = Schemas["EvalReportedResultInput"];

// ---- files --------------------------------------------------------------------------------------
//
// The SDK also runs in a browser, so the Node modules load only when a run
// touches a file. The names sit in variables so a bundler does not follow them.

type NodeFs = typeof import("node:fs/promises");
type NodePath = typeof import("node:path");

interface NodeFiles {
  fs: NodeFs;
  path: NodePath;
}

const NODE_FS = "node:fs/promises";
const NODE_PATH = "node:path";

let nodeFiles: Promise<NodeFiles> | undefined;

function files(): Promise<NodeFiles> {
  nodeFiles ??= Promise.all([
    import(
      /* @vite-ignore */ /* webpackIgnore: true */ NODE_FS
    ) as Promise<NodeFs>,
    import(
      /* @vite-ignore */ /* webpackIgnore: true */ NODE_PATH
    ) as Promise<NodePath>,
  ]).then(
    ([fs, path]) => ({ fs, path }),
    (cause: unknown) => {
      nodeFiles = undefined;
      throw new Error("a model run keeps a journal file and needs Node.js", {
        cause,
      });
    },
  );
  return nodeFiles;
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._@-]/gu, "_");
}

function cursorPathOf(journalPath: string): string {
  return journalPath.endsWith(".jsonl")
    ? `${journalPath.slice(0, -".jsonl".length)}.cursor`
    : `${journalPath}.cursor`;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const CALLS: ReadonlySet<string> = new Set([
  "start",
  "update",
  "finish",
  "metrics",
  "note",
  "results",
]);

/** The journal read back: the header and the lines, in order. */
interface ParsedJournal {
  header: ModelJournalHeader;
  lines: ModelJournalLine[];
}

/**
 * Parse a journal. A last line that is not JSON is a write that a crash cut
 * short: it was never sent, so it is dropped. Any other fault is an error.
 */
function parseJournal(text: string, path: string): ParsedJournal {
  const rows = text.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  const fail = (index: number, why: string): never => {
    throw new Error(`${path}: line ${index + 1} ${why}`);
  };
  const parsed: unknown[] = [];
  rows.forEach((row, index) => {
    try {
      parsed.push(JSON.parse(row));
    } catch {
      if (index !== rows.length - 1) fail(index, "is not JSON");
    }
  });
  const header = parsed[0];
  if (
    !plainObject(header) ||
    header.format !== MODEL_JOURNAL_FORMAT ||
    typeof header.name !== "string" ||
    typeof header.created !== "string"
  ) {
    throw new Error(`${path} is not a ${MODEL_JOURNAL_FORMAT} journal`);
  }
  const lines: ModelJournalLine[] = [];
  let last = 0;
  parsed.slice(1).forEach((line, offset) => {
    const index = offset + 1;
    if (
      !plainObject(line) ||
      typeof line.seq !== "number" ||
      !Number.isSafeInteger(line.seq) ||
      line.seq <= last ||
      typeof line.at !== "number" ||
      typeof line.call !== "string" ||
      !CALLS.has(line.call) ||
      !plainObject(line.body)
    ) {
      fail(index, "is not a journal line, or its seq does not go up");
    }
    last = (line as { seq: number }).seq;
    lines.push(line as unknown as ModelJournalLine);
  });
  return {
    header: header as unknown as ModelJournalHeader,
    lines,
  };
}

async function readJournal(path: string): Promise<ParsedJournal> {
  const { fs } = await files();
  return parseJournal(await fs.readFile(path, "utf8"), path);
}

async function readCursor(path: string): Promise<number> {
  const { fs } = await files();
  let text: string;
  try {
    text = await fs.readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
  const seq = Number(text.trim());
  if (!Number.isSafeInteger(seq) || seq < 0 || text.trim() === "") {
    throw new Error(
      `${path} does not hold a sequence number: fix it or delete it`,
    );
  }
  return seq;
}

async function writeCursor(path: string, seq: number): Promise<void> {
  const { fs } = await files();
  const temporary = `${path}.tmp`;
  await fs.writeFile(temporary, `${seq}\n`);
  await fs.rename(temporary, path);
}

/** The cursor of a journal: it cannot be ahead of the lines the journal holds. */
async function cursorOf(journalPath: string, lastSeq: number): Promise<number> {
  const cursorPath = cursorPathOf(journalPath);
  const cursor = await readCursor(cursorPath);
  if (cursor > lastSeq) {
    throw new Error(
      `${cursorPath} says line ${cursor} was sent, but the journal ends at line ${lastSeq}: fix it or delete it`,
    );
  }
  return cursor;
}

/** The open journal file of a run: it appends one line per call. */
class Journal {
  private constructor(
    readonly path: string,
    /** The `seq` of the last line. */
    private lastLine: number,
  ) {}

  get lastSeq(): number {
    return this.lastLine;
  }

  /**
   * Open the journal of `name` in `dir`, and make it if it is not there. A
   * journal of another name under the same file name is refused.
   */
  static async open(name: string, dir: string): Promise<Journal> {
    const { fs, path: nodePath } = await files();
    const path = nodePath.join(dir, `${safeName(name)}.jsonl`);
    await fs.mkdir(dir, { recursive: true });
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(path);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      bytes = Buffer.alloc(0);
    }
    // A last line with no end of line is a write that a crash cut short. A
    // whole line gets its end; a part of one is dropped, as it was never sent.
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) {
      const start = bytes.lastIndexOf(0x0a) + 1;
      let whole = true;
      try {
        JSON.parse(bytes.subarray(start).toString("utf8"));
      } catch {
        whole = false;
      }
      if (whole) {
        await fs.appendFile(path, "\n");
        bytes = Buffer.concat([bytes, Buffer.from("\n")]);
      } else {
        bytes = bytes.subarray(0, start);
        await fs.truncate(path, start);
      }
    }
    if (bytes.length === 0) {
      // A cursor of a journal that is gone says nothing about this one.
      await fs.rm(cursorPathOf(path), { force: true });
      const header: ModelJournalHeader = {
        format: MODEL_JOURNAL_FORMAT,
        name,
        created: new Date().toISOString(),
      };
      await fs.appendFile(path, `${JSON.stringify(header)}\n`);
      return new Journal(path, 0);
    }
    const parsed = parseJournal(bytes.toString("utf8"), path);
    if (parsed.header.name !== name) {
      throw new Error(
        `${path} is the journal of the model "${parsed.header.name}", not "${name}": use another journalDir`,
      );
    }
    return new Journal(path, parsed.lines.at(-1)?.seq ?? 0);
  }

  /** Append one call and flush it to the disk. Returns its `seq`. */
  async append(
    call: ModelJournalCall,
    body: Record<string, unknown>,
  ): Promise<number> {
    const { fs } = await files();
    const seq = this.lastLine + 1;
    const line: ModelJournalLine = { seq, at: Date.now(), call, body };
    const handle = await fs.open(this.path, "a");
    try {
      await handle.write(`${JSON.stringify(line)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    this.lastLine = seq;
    return seq;
  }
}

// ---- sending ------------------------------------------------------------------------------------

/**
 * Whether an error means LBB could not be reached or could not answer now: no
 * answer, a timeout, a 5xx, 408 or 429 after the client's own retries. Such a
 * call stays in the journal and goes later. Any other answer is the caller's.
 */
function isUnavailable(error: unknown): boolean {
  if (error instanceof LbbError) {
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  return isTransportFailure(error);
}

/** The model a line names: its id, from the answer of `start`. */
async function sendLine(
  client: LbbClient,
  line: ModelJournalLine,
  modelId: string | undefined,
): Promise<string | undefined> {
  const evals = client.evals;
  if (line.call === "start") {
    const model = await evals.startExternalModel(
      line.body as Schemas["EvalExternalModelStartRequest"],
    );
    return model.id;
  }
  if (modelId === undefined) {
    throw new Error(`line ${line.seq} comes before any start of the model`);
  }
  switch (line.call) {
    case "update":
      await evals.updateExternalModel(
        modelId,
        line.body as Schemas["EvalExternalModelUpdateRequest"],
      );
      break;
    case "metrics":
      await evals.logModelMetrics(
        modelId,
        line.body as unknown as Schemas["EvalModelMetricsRequest"],
      );
      break;
    case "note":
      await evals.noteModel(
        modelId,
        line.body as Schemas["EvalModelNoteRequest"],
      );
      break;
    case "results":
      await evals.reportModelResults(
        modelId,
        line.body as unknown as Schemas["EvalModelResultsRequest"],
      );
      break;
    case "finish":
      await evals.finishExternalModel(
        modelId,
        line.body as unknown as Schemas["EvalExternalModelFinishRequest"],
      );
      break;
  }
  return modelId;
}

interface Replay extends ModelJournalSyncResult {
  /** The model's id, when the replay learned it. */
  modelId?: string;
}

/**
 * Send the lines after the cursor, in order, and move the cursor after each.
 * It stops at the first line that fails. `resolveId` asks for the model's id
 * even when no line needs it: the last `start` is sent again (it is idempotent
 * by name).
 */
async function replay(
  client: LbbClient,
  path: string,
  resolveId: boolean,
): Promise<Replay> {
  const { lines } = await readJournal(path);
  const lastSeq = lines.at(-1)?.seq ?? 0;
  const cursor = await cursorOf(path, lastSeq);
  const cursorPath = cursorPathOf(path);
  const todo = lines.filter((line) => line.seq > cursor);
  const skipped = lines.length - todo.length;
  const result: Replay = { sent: 0, skipped, failed: [] };
  let modelId: string | undefined;
  const needsId = todo.length > 0 ? todo[0]?.call !== "start" : resolveId;
  if (needsId) {
    // The id is in no file: ask for it again with the last `start` that was sent.
    const start = [...lines]
      .reverse()
      .find((line) => line.call === "start" && line.seq <= cursor);
    if (start === undefined) {
      if (todo.length > 0) {
        result.failed.push({
          seq: todo[0]?.seq ?? 0,
          error: new Error("the journal holds no start before this line"),
        });
      }
      return result;
    }
    try {
      modelId = await sendLine(client, start, undefined);
    } catch (error) {
      result.failed.push({ seq: start.seq, error: asError(error) });
      return result;
    }
  }
  for (const line of todo) {
    try {
      modelId = await sendLine(client, line, modelId);
    } catch (error) {
      result.failed.push({ seq: line.seq, error: asError(error) });
      break;
    }
    await writeCursor(cursorPath, line.seq);
    result.sent += 1;
  }
  result.modelId = modelId;
  return result;
}

/**
 * Send what a journal file holds and LBB has not got. It reads the journal in
 * order: `start` first (LBB knows a model by its name, so the same `start`
 * again is the same model, and the id comes from its answer), then `update`,
 * `metrics`, `note`, `results` and `finish` of that model. A cursor file next
 * to the journal (`<name>.cursor`) holds the last `seq` sent, so a later sync
 * sends only what came after. A replay is safe: LBB keeps a metric point once,
 * takes a param again with the same value as no change, and a result again as
 * the same result.
 *
 * It stops at the first line that fails and reports it in `failed`; the lines
 * before it stay sent. It throws only when the journal cannot be read.
 */
export async function syncModelJournal(
  client: LbbClient,
  path: string,
): Promise<ModelJournalSyncResult> {
  const { sent, skipped, failed } = await replay(client, path, false);
  return { sent, skipped, failed };
}

// ---- the run ------------------------------------------------------------------------------------

function checkPoint(
  name: string,
  value: number,
  options: ModelRunLogOptions,
): void {
  if (!Number.isSafeInteger(options.step) || options.step < 0) {
    throw new TypeError("step must be an integer of 0 or more");
  }
  if (!METRIC_NAME.test(name)) {
    throw new TypeError(
      `metric name "${name}" must be 1 to 100 characters of a-z, 0-9, _ . / -`,
    );
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`the value of "${name}" must be a finite number`);
  }
  const pairs = Object.entries(options.context ?? {});
  if (
    pairs.length > CONTEXT_PAIRS_MAX ||
    pairs.some(
      ([key, text]) =>
        key.length === 0 ||
        key.length > CONTEXT_KEY_MAX_CHARS ||
        typeof text !== "string" ||
        text.length > CONTEXT_VALUE_MAX_CHARS,
    )
  ) {
    throw new TypeError(
      "context takes at most 8 pairs of strings, with keys of 1 to 40 characters and values of up to 200",
    );
  }
}

/** The numbers of a result must be finite: `JSON.stringify` writes any other as `null`. */
function checkResult(result: Result, index: number): void {
  const numbers: unknown[] = [
    result.value,
    ...(result.ci ?? []),
    ...(result.vs?.ci ?? []),
    result.vs?.delta ?? 0,
  ];
  if (
    numbers.some(
      (value) => typeof value !== "number" || !Number.isFinite(value),
    )
  ) {
    throw new TypeError(
      `result ${index + 1}: value, ci and vs.delta must be finite numbers`,
    );
  }
}

/**
 * A model that trains outside LBB, logged through a journal. Make one with
 * `client.evals.startRun(body)`. Await every call: they run one after the
 * other, in the order you made them, and each writes its journal line before it
 * sends.
 *
 * When LBB cannot be reached (no answer, a timeout, a 5xx), a call does not
 * throw: the run goes `offline`, and from then on its calls are only journaled.
 * {@link ModelRun.sync} sends them. A 4xx answer (`409 param_conflict`) throws
 * the SDK's error; the line stays in the journal, and a sync meets the same
 * answer and reports it.
 */
export class ModelRun {
  /** The model's name. */
  readonly name: string;
  /** The journal file of the run. */
  readonly journalPath: string;
  private modelId: string | undefined;
  private lastModel: Schemas["EvalModel"] | undefined;
  private unavailable = false;
  // A line that LBB has not got sits before the next one: the cursor stays.
  private gap: boolean;
  private finished = false;
  private pending: MetricPoint[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly client: LbbClient,
    private readonly journal: Journal,
    private readonly startBody: Schemas["EvalExternalModelStartRequest"],
    unsentLines: boolean,
  ) {
    this.name = startBody.name;
    this.journalPath = journal.path;
    this.gap = unsentLines;
  }

  /** The model's id (`mdl_…`), once LBB has answered the start. */
  get id(): string | undefined {
    return this.modelId;
  }

  /** The model as LBB last answered it. */
  get model(): Schemas["EvalModel"] | undefined {
    return this.lastModel;
  }

  /** Whether LBB could not be reached: calls are only journaled until `sync()`. */
  get offline(): boolean {
    return this.unavailable;
  }

  /** The points that wait for `flush()` and are in no journal line yet. */
  get bufferedPoints(): number {
    return this.pending.length;
  }

  /** @internal Use `client.evals.startRun`. */
  static async start(
    client: LbbClient,
    body: Schemas["EvalExternalModelStartRequest"],
    options: ModelRunOptions = {},
  ): Promise<ModelRun> {
    if (typeof body.name !== "string" || body.name === "") {
      throw new TypeError("a model run needs a name");
    }
    const journal = await Journal.open(
      body.name,
      options.journalDir ?? MODEL_JOURNAL_DEFAULT_DIR,
    );
    const cursor = await cursorOf(journal.path, journal.lastSeq);
    const run = new ModelRun(client, journal, body, cursor < journal.lastSeq);
    await run.begin();
    return run;
  }

  private begin(): Promise<void> {
    return this.serial(async () => {
      const seq = await this.journal.append("start", { ...this.startBody });
      await this.deliver(seq, false, async () => {
        const model = await this.client.evals.startExternalModel(
          this.startBody,
        );
        this.modelId = model.id;
        this.lastModel = model;
      });
    });
  }

  /**
   * Log values of one step: `{ "train/loss": 0.4 }`. The points wait in memory
   * and go in a call of at most 1,000 points, or when you call `flush()` or
   * `finish()`: a crash loses the points that wait. A name is 1 to 100 characters
   * of `a-z`, `0-9`, `_`, `.`, `/` and `-`. A point is one per step, name and
   * context; the same point again is kept once.
   */
  log(
    values: Record<string, number>,
    options: ModelRunLogOptions,
  ): Promise<void> {
    return this.serial(async () => {
      this.open();
      const entries = Object.entries(values);
      for (const [name, value] of entries) checkPoint(name, value, options);
      const context =
        options.context && Object.keys(options.context).length > 0
          ? { context: { ...options.context } }
          : {};
      const at = Date.now();
      for (const [name, value] of entries) {
        this.pending.push({ step: options.step, name, value, at, ...context });
      }
      await this.sendBatches(false);
    });
  }

  /** Send the points that wait, in calls of at most 1,000. */
  flush(): Promise<void> {
    return this.serial(() => this.sendBatches(true));
  }

  /**
   * Log params. A param does not change once it is logged: the same value
   * again is no change, another value is `409 param_conflict`. Values become
   * strings (`true` is `"true"`).
   */
  logParams(
    params: Record<string, string | number | boolean>,
    options: ModelRunParamsOptions = {},
  ): Promise<void> {
    const body: Schemas["EvalExternalModelUpdateRequest"] = {};
    const entries = Object.entries(params);
    if (entries.length > 0) {
      body.params = Object.fromEntries(
        entries.map(([key, value]) => [key, String(value)]),
      );
    }
    if (options.nonSemantic !== undefined && options.nonSemantic.length > 0) {
      body.non_semantic = [...options.nonSemantic];
    }
    return this.update(body);
  }

  /** Add tags. */
  logTags(tags: string[]): Promise<void> {
    return this.update(tags.length > 0 ? { tags: [...tags] } : {});
  }

  /**
   * Name an output: a file of the graph by its SHA-256, or an object outside
   * LBB (`uri`) with the SHA-256 of its bytes. `kind` is `weights`, `adapter`,
   * `config`, `metrics`, `log`, `samples`, `rewards`, `code` or `other`.
   */
  logOutput(output: Schemas["EvalModelOutputFile"]): Promise<void> {
    if (!SHA256.test(output.sha256)) {
      return Promise.reject(
        new TypeError("sha256 must be 64 lower-case hex characters"),
      );
    }
    return this.update({ outputs: [{ ...output }] });
  }

  /**
   * Any `update` of the model: params, tags, notes, outputs, figures and the
   * step the script has reached. An empty body does nothing: for a heartbeat,
   * use `heartbeat`.
   */
  update(body: Schemas["EvalExternalModelUpdateRequest"]): Promise<void> {
    return this.serial(async () => {
      this.open();
      if (Object.keys(body).length === 0) return;
      const seq = await this.journal.append("update", { ...body });
      await this.deliver(seq, true, async (id) => {
        this.lastModel = await this.client.evals.updateExternalModel(id, body);
      });
    });
  }

  /** The hypothesis, the decision (`keep`, `drop`, `park`), its note, tags and notes. */
  note(body: Schemas["EvalModelNoteRequest"]): Promise<void> {
    return this.serial(async () => {
      this.open();
      const seq = await this.journal.append("note", { ...body });
      await this.deliver(seq, true, async (id) => {
        this.lastModel = await this.client.evals.noteModel(id, body);
      });
    });
  }

  /**
   * State numbers the model got on a test that ran outside LBB
   * (`client.evals.reportModelResults`): 1 or more results, each
   * `{ test, scorer, label, value, ci?, n_unit?, vs?, test_settings?, source?,
   * notes? }`. A reported result is never one LBB scored. The same result again
   * changes nothing and another number replaces it, so a replay is safe. A list
   * of more than 200 goes in calls of 200, in order, each a `results` line of
   * the journal (a call name added to `lbb-model-journal/1`, which did not
   * change). The numbers must be finite: `NaN` is a `TypeError`.
   */
  reportResults(results: Result[]): Promise<void> {
    return this.serial(async () => {
      this.open();
      if (!Array.isArray(results) || results.length === 0) {
        throw new TypeError("reportResults takes 1 or more results");
      }
      results.forEach(checkResult);
      for (
        let start = 0;
        start < results.length;
        start += MODEL_RESULTS_BATCH_MAX
      ) {
        const batch = results.slice(start, start + MODEL_RESULTS_BATCH_MAX);
        const seq = await this.journal.append("results", { results: batch });
        await this.deliver(seq, true, async (id) => {
          await this.client.evals.reportModelResults(id, { results: batch });
        });
      }
    });
  }

  /**
   * Tell LBB the script is alive: a `running` model with no sign for 24 hours
   * shows `stopped`. It is not journaled, and offline it does nothing.
   */
  heartbeat(): Promise<void> {
    return this.serial(async () => {
      this.open();
      await this.deliver(undefined, true, async (id) => {
        this.lastModel = await this.client.evals.updateExternalModel(id, {});
      });
    });
  }

  /**
   * End the run: the points that wait go first, then `finish` with `status`.
   * Nothing can be logged after it. `cost` is `{ amount, currency, source? }`.
   */
  finish(
    status: ModelRunStatus,
    options: ModelRunFinishOptions = {},
  ): Promise<void> {
    return this.serial(async () => {
      this.open();
      await this.sendBatches(true);
      const body: Schemas["EvalExternalModelFinishRequest"] = { status };
      if (options.figures !== undefined) body.figures = options.figures;
      if (options.cost !== undefined) body.cost = options.cost;
      if (options.outputs !== undefined && options.outputs.length > 0) {
        body.outputs = options.outputs;
      }
      const seq = await this.journal.append("finish", { ...body });
      this.finished = true;
      await this.deliver(seq, true, async (id) => {
        this.lastModel = await this.client.evals.finishExternalModel(id, body);
      });
    });
  }

  /**
   * Send what LBB has not got: the points that wait go into the journal, then
   * the journal is replayed from its cursor ({@link syncModelJournal}). When
   * everything was sent the run is online again. Returns what was sent.
   */
  sync(): Promise<ModelJournalSyncResult> {
    return this.serial(async () => {
      await this.sendBatches(true);
      const { modelId, sent, skipped, failed } = await replay(
        this.client,
        this.journalPath,
        this.modelId === undefined,
      );
      if (modelId !== undefined) this.modelId = modelId;
      if (failed.length === 0 && this.modelId !== undefined) {
        this.unavailable = false;
        this.gap = false;
      }
      return { sent, skipped, failed };
    });
  }

  private open(): void {
    if (this.finished) throw new Error(`the run ${this.name} has finished`);
  }

  /** Run `work` after the calls before it. A failed call does not stop the ones after it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Journal the points that wait and send them: whole batches, and with `all` the rest. */
  private async sendBatches(all: boolean): Promise<void> {
    while (
      this.pending.length >= MODEL_METRICS_BATCH_MAX ||
      (all && this.pending.length > 0)
    ) {
      const points = this.pending.splice(0, MODEL_METRICS_BATCH_MAX);
      let seq: number;
      try {
        seq = await this.journal.append("metrics", { points });
      } catch (error) {
        this.pending.unshift(...points);
        throw error;
      }
      await this.deliver(seq, true, async (id) => {
        await this.client.evals.logModelMetrics(id, { points });
      });
    }
  }

  /**
   * Send a call that is in the journal (`seq`), unless the run is offline. A
   * call that LBB did not get leaves the cursor where it is; the ones after it
   * must not move it past.
   */
  private async deliver(
    seq: number | undefined,
    needsId: boolean,
    send: (id: string) => Promise<void>,
  ): Promise<void> {
    if (this.unavailable || (needsId && this.modelId === undefined)) {
      if (seq !== undefined) this.gap = true;
      return;
    }
    try {
      await send(this.modelId ?? "");
    } catch (error) {
      if (seq !== undefined) this.gap = true;
      if (isUnavailable(error)) {
        this.unavailable = true;
        return;
      }
      throw error;
    }
    if (seq !== undefined && !this.gap) {
      await writeCursor(cursorPathOf(this.journalPath), seq);
    }
  }
}

/**
 * Start a model that trains outside LBB and open its journal
 * (`client.evals.startRun`). The journal is the file of the model's name in
 * `journalDir`; a journal of an earlier run of the same name goes on, and a
 * line of it that LBB has not got waits for `sync()`.
 */
export function startModelRun(
  client: LbbClient,
  body: Schemas["EvalExternalModelStartRequest"],
  options: ModelRunOptions = {},
): Promise<ModelRun> {
  return ModelRun.start(client, body, options);
}
