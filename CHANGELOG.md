# Changelog

All notable changes to the `@littlebigbrain/client` package are documented here.

## Unreleased

- Move a graph onto an LBB embedding model and back. `client.embeddings.setModel({ provider: "lbb", model, availability? })` takes an open base (`base:<slug>`) or a trained embedder (`mdl_…`) and answers with `estimate` (GPU time, shown and never held); `client.embeddings.check(...)` runs the `retrieve` check of the move now building, `revert()` goes back within the 14-day burn-in (only changed texts are embedded again) and `finalize()` ends it. `client.embeddings.list()` shows `previous_model_id`, `previous_dim`, `moved_at`, `burn_in_until`, `next_dim` and `check`, and a search takes `space: "next"`. The generated types add `EmbeddingCheck`, `EmbeddingCheckRequest`, `EmbeddingMoveEstimate`, `EmbeddingAvailability` and `SearchSpace`. Every existing field and call is unchanged. The routes need a server with `LBB_EMBED_SERVING` on.

## 0.44.0 (2026-12-19)

- Read the review list by update time. `client.reviews.list({ updatedSince, updatedUntil })` (RFC 3339 or a `Date`) keeps the items updated at or after `updatedSince` and before
  `updatedUntil`, so a large inbox can be read in parallel ranges. The list is now one order over the whole inbox (newest
  update first, then by id), and the generated `ReviewItemList` adds the optional `total_count`: the items that match
  the filters on all pages. The cursor stays opaque. Every existing field and call is unchanged.
- Share a trained model with the whole workspace. `shares.set` takes `scope` `workspace` (the other environments of the
  account in this cell use the model, each on its own GPU and paid by that environment). Only an account session can set it:
  an environment API key gets `403 model_share_needs_session`. `shares.list` names `workspace` in `scopes_available` on a
  server with accounts, `shared()` also lists the models of other environments of the workspace (`source.environment` has the
  name and slug, `source.graph` is `null`) with `has_more`, and `not_served_because` can be `flag_off`. The generated types add
  `has_more` to `SharedModelListResponse`.
- Share a trained model with the environment. `client.models.shares.list()` lists the finished trained models of the
  graph with their scope (`graph` or `environment`), and `client.models.shares.set({ model, scope })` sets it (pass
  `graph` to name another graph than the client's). `client.models.shared()` lists the models other graphs shared with
  the environment, with the source and whether a GPU pod of the environment serves each one. The generated types add
  `ModelShare`, `ModelShareListResponse`, `ModelShareRequest`, `ModelShareScope`, `ModelShareSource`,
  `ModelShareEnvironment`, `SharedModel`, `SharedModelListResponse` and the optional `ModelTrialCandidate.shared`.
  A shared model can be the environment's model of a use (`models.choices.put` without `workflow`) and a candidate of
  each job its config serves. New error codes: `model_share_invalid`, `model_share_unsupported`,
  `model_share_scope_unavailable`, `model_share_limit_reached`, `model_share_record_unsupported` and
  `model_share_contended`. Every existing field and call is unchanged.
- One environment read lists every kind of workflow. `client.workflows.environmentTriggered({ include: ["message_workflows",
  "activity_graph_runs"] })` adds the message workflows and the activity graph runs of the same graphs to the page.
  The generated types add `WorkflowEnvironmentList.message_workflows` (`WorkflowEnvironmentInstance`: the `graph_id`
  and the `instance` as `GET /v1/workflows/instances` shows it) and `activity_graph_runs` (`WorkflowEnvironmentGraphRun`:
  the `graph_id` and the `run`). `limit` counts the rows of every kind together, and a server that does not know
  `include` leaves both arrays out. `WorkflowEnvironmentRun.cost_micro_usd` (the `last_run` of a row) is the run's model
  cost in millionths of a US dollar, absent when its summary recorded no model usage. Every new field is optional;
  every existing field and call is unchanged.
- Files, model checks and box experiments gain optional fields. The generated types add `FileArtifact` and
  `FileRecord.artifact` (the `artifact_role` and the `model_id`, `model_name`, `gpu_run_id` and `experiment_id` of a
  file LBB made for a trained model, a GPU run or an experiment; `derived` is `true` on one that the server told from the
  name of a file stored before the object existed), `FileCounts.by_state` and `by_category`,
  `ModelCheck.workflow` and `run_id`, `ModelThreshold.open_items`, `EvalBoxExperiment.status` (`empty`, `running`,
  `failed` or `done`) with `active_runs`, `EvalBoxRun.run_id`, `EvalRunModel.dataset_use` and
  `ModelTrialListResponse.next_after`. `ModelCallCheckSampleRequest` and `ModelCallCheckSampleResponse` type
  `POST /v1/models/calls/check-sample`, which queues judge checks for a sample of recent calls. The new list filters
  (`category`, `state`, `model`, `dataset`) are query parameters of the HTTP routes. Every new field is optional and
  absent on a record from before; every existing field and call is unchanged.
- Run results say why an input has no value or failed. `WorkflowRunInput` and the results of `runResults` carry an optional
  `reason` (`{code, label, detail?, source?}`, the type `WorkflowRunReason`); `run_counts` carries `cause_groups`
  (`WorkflowRunCauseGroup`, the reasons of every input grouped by code, the largest first). A run summary and the
  `last_run` of the environment list carry `result_counts` (`WorkflowRunResultTotals`) and `top_cause` when the run
  recorded results. A run's detail carries `prev_run_id` and `next_run_id`, and a call row `input_label`. Every new
  field is optional and absent on a record from before; every existing field and call is unchanged.

## 0.43.0 (2026-12-15)

- GPU sandboxes. `sandboxes.gpu({ gpu, maxEur, networkMode: "supplier_open" })` makes a sandbox with the template
  `lbb/python-gpu`, requires the cap and the consent before it sends anything, sends an idempotency key and waits
  until the sandbox runs (`onProgress`, `maxWaitMs`, `pollMs`). `sandboxes.gpuOptions()` reads
  `GET /v1/sandboxes/gpu-options`. `create` and `scoped` take `limits.gpu`, `region`, `maxEur` and `networkMode`,
  and `handle.waitRunning()` waits for a start. The `Sandbox` type adds `backend`, `gpu`, `region`, `price`,
  `network_mode`, `resumable`, `status_detail` and `cost.so_far`/`cost.max`. Every existing field and call is unchanged.
- New errors, each an `LbbError` with a `nextStep`: `SandboxGpuNotEnabledError` (`sandbox_gpu_not_enabled`),
  `SandboxGpuBusyError` (`sandbox_gpu_busy`), `SandboxCapacityUnavailableError` and `SandboxEgressNotAvailableError`
  (for a create with a GPU), `SandboxResumeNotSupportedError` (`sandbox_resume_not_supported`) and `SandboxStartError`
  (a start that ends badly or takes too long). `SandboxBalanceError.scope` is `"cap"` for a GPU create.
  `sandboxes.run` throws `TypeError` for a GPU.

## 0.42.0 (2026-12-13)

- Compare models in one graph with six read-only methods on `client.evals`: `modelTable` (iterate
  with `modelTablePages`), `modelDiff`, `modelSeeds`, `modelProgress`, `modelBest` and `modelEffects`.
  `supportsModelComparison()` checks for `model_comparison_reads_v1`. Typed results keep `scored`
  and `reported` columns separate and include the server's intervals, verdicts, warnings and `scan`.
  `scan.complete: false` flags a partial result.
- `modelProgress`, `modelBest` and `modelEffects` accept `direction: "lower"` or `"higher"` for one
  exact `reported` column key from the table. Omitting it still favors higher values.
  `supportsModelComparisonDirection()` checks for comparison reads and `model_comparison_direction_v1`.
  Explicit calls require both capabilities, validate and send one snapshot of the query options,
  and reject an unconfirmed direction or a different column, even on empty or partial results.
- `client.evals.examples.measurements` reads grouped measurements over completed examples in
  a live dataset. `measurementsAll` collects all pages at one commit; `measurementsCsv` returns CSV
  in `csv`. All three require `evals_measurements_v1` and report omissions in `account` and `complete`.
- `client.evals.versions.create` previews an examples dataset version with `dry_run: true` (splits,
  leak checks, rights and exclusions) or queues an idempotent build. Use `list`, `get`, `wait`,
  `pages` and `rows` to follow the build and read the frozen data.
- Pass `versions.pinOf(preview)` to `create` to pin `expectedCommitSeq`, `expectedGraphEpoch` and
  `expectedProfileRev` together. Pinned calls require `dataset_versions_pin_v1` and reject unsafe
  integers. A stale pin on a new build returns 409. Retry with the same idempotency key and pin to
  recover the original version. Rights are checked again at build time.
- `client.evals.rights` adds `draft`, `getDraft` and `check` for dataset, item and version rights.
  Prohibitions such as “do not train” apply immediately to a dataset or File and its derivatives;
  permissions remain drafts. The generated schema also covers `assets` on example saves and the
  `saving` state of a save in parts.
- `client.files.uploadUrl` requests a signed PUT URL. Use `redactUploadUrl` to hide its token.
  `client.evals.examples.importExamples` previews or imports up to 500 items per call from Files,
  archives, datasets, COCO or JSON Lines. Follow `next_offset` for larger sources except `files`.
- `client.endpointUrl` exposes the endpoint without credentials, query or fragment, and
  `client.environmentSlug` identifies the scoped environment. A failed capability request is no
  longer cached: the next call that needs capabilities retries `GET /version`.

## 0.41.0 (2026-12-12)

- Models that ran outside LBB. `client.evals` has five methods for an external model (`source:
  "external"`): `startExternalModel(body)` (`POST /v1/evals/models/external`: idempotent by `name`,
  `status` `running` or `planned`, sends an idempotency key), `updateExternalModel(id, body = {})`
  (params, tags, notes, outputs, figures, step; an empty body is a heartbeat),
  `finishExternalModel(id, { status, figures?, cost?, outputs? })` (`done`, `failed` or `stopped`),
  `logModelMetrics(id, { points })` (at most 1,000 points a call, each kept once; answers an
  `EvalModelMetricsReceipt`) and `noteModel(id, { hypothesis?, decision?, decision_note?, tags?,
  notes? })`. The last four are safe to repeat, so the client retries them. `getModel` and
  `runModels` read external models too. A refusal is `409 model_source_conflict`,
  `409 param_conflict`, `409 model_finished` or `400 metric_points_limit`.

- `client.evals.startRun(body, { journalDir? })` starts an external model and returns a `ModelRun`
  with `log(values, { step, context? })`, `flush()`, `logParams`, `logTags`, `logOutput`, `update`,
  `note`, `heartbeat`, `finish(status, { figures?, cost?, outputs? })` and `sync()`. Points wait in
  memory and go in calls of at most 1,000. Each call is appended to a journal file
  (`<journalDir>/<name>.jsonl`, default `.lbb/models`, format `lbb-model-journal/1`) before it is
  sent. When LBB cannot be reached (no answer, a timeout, a 5xx or a 429) nothing is lost and
  nothing throws: the run goes `offline`, keeps journaling, and `run.sync()` sends the rest. A
  4xx answer such as `param_conflict` is thrown, and the line stays in the journal.
  `syncModelJournal(client, path)` replays any journal file in order from its cursor file
  (`<name>.cursor`, the last `seq` sent) and returns `{ sent, skipped, failed }`; it stops at the
  first line that fails. The Python SDK writes and reads the same format. The run writes files, so
  it needs Node.js.

- Numbers stated of a model, and models imported in one call. `client.evals.reportModelResults(id,
  { results })` (`POST /v1/evals/models/results`) states numbers a model got on a test that ran
  outside LBB: 1 to 200 results a call, each `{ test, scorer, label, value, ci?, n_unit?, vs?,
  test_settings?, source?, notes? }`, at most 500 on a model. A reported result is never one LBB
  scored: a model shows it as `reported_results`, each with `kind: "reported"`. The same result
  again changes nothing and another number replaces it, so the client retries the call. It answers
  an `EvalModelResultsReceipt` (`accepted`, `updated`, `unchanged`, `total`).
  `client.evals.importModels({ dry_run, datasets?, models?, results? })`
  (`POST /v1/evals/models/import`, at most 100 models, 200 datasets and 2,000 results a call;
  `dry_run` is always stated) writes nothing with `dry_run: true` and answers an
  `EvalModelImportReport`; with `dry_run: false` it checks everything first and writes nothing
  when any item is refused. It is safe to repeat, so the client retries it.
  `ModelRun.reportResults(results)` journals a `results` line, then sends it, like `note`; more
  than 200 results go in calls of 200, in order, and `sync()` replays a `results` line. `results`
  is a new call name of the journal; its format stays `lbb-model-journal/1`.

- A model start takes data that is not in LBB. In `datasets[]` of `startExternalModel` and
  `startRun`, an entry names either `dataset` (a `ds_…` id, now optional) or the new `described`
  (`EvalDescribedDataset`: `name`, `version`, `url?`, `rows?`, `digest?`, `notes?`): exactly one of
  the two. LBB finds or makes the described dataset by name and version, and never trains on it
  (`400 described_dataset_not_trainable`); another value of a field that both state is
  `409 described_dataset_conflict`. A reported result names such a test in `test.described`.

- The comments of `client.evals.estimateModel`, `trainModel`, `cancelModel` and `continueModel` name what the routes
  take. `trainModel` takes `evaluate` (`{ dataset, experiment? }`), `params`, and the limits of its `run`
  (`max_eur` and `max_minutes`), and a key of yours as `idempotencyKey` (the client makes one when you give none).
  `estimateModel` takes `{ recipe, datasets, gpu, region, params? }`, no `evaluate` and no limits, and sends no key.
  `continueModel` takes `{ name, run? }`: it keeps the datasets, recipe, base and params of the model it continues.
  Tests pin each body, the keys, the `Money` twins of an estimate and of a run, and the cursor of `modelLogs`.

- The money of a GPU run names its currency. `eur_per_hour`, `max_eur`, `reserved_eur` and
  `charged_eur` hold an amount of the currency of the account's prepaid balance (`eur` with
  VAT, `usd` before tax), so on a USD account they are dollars. Each has a twin of the new type
  `Money` (`{ amount, currency }`, `MoneyCurrency` is `"eur" | "usd"`): `price.per_hour` of a GPU,
  `quote.per_hour`, `max_cost` of an estimate, of a run (`EvalBoxRun`, `EvalModelRun`) and of a row
  of `client.compute.runs`, and `reserved` and `charged` of a run. The old fields keep their numbers.
  The twins are optional: an older server, or a reply that could not read the currency in time,
  leaves them out. `details.currency` of a GPU `402 balance_insufficient` names the currency too.

- `client.evals.datasets.summary(id)` reads a dataset's counts without its items
  (`GET /v1/evals/datasets/summary`, `EvalDatasetSummary`). A `boxes` dataset in the graph
  answers `item_count`, `status` (`{ todo, done, skipped }`), `boxes` and `labels`
  (`{ label, boxes }`, the most boxes first, at most 200) from two aggregate reads, so a page
  can show a large dataset at once. Any other dataset answers `id`, `kind` and `item_count`.
  The route needs a server that has it: an older server answers 404.

- Examples datasets. `client.evals.examples` has `save` (up to 50 examples in one commit), `list`,
  `all`, `get` (with `asOfCommitSeq`), `history`, `delete`, `judge` and `adjudicate`.
  `client.evals.datasets.create` takes `kind: "examples"` with a `template` (`vision.measure`,
  `pref.pairs`) or a `profile`, and an `origin`. New `datasets.updateProfile(id, profile, expectedRev)`
  and `datasets.report(id)`. A server that has examples off answers `409 examples_not_enabled`. A
  refused save answers `400 example_invalid`; `LbbError.details` lists each reason.

## 0.40.0 (2026-12-09)

- Any `boxes` dataset can run a model on a GPU and train one. A dataset no longer needs
  `public: true`, and `estimate()` and `addRun()` no longer answer `403 run_data_not_allowed`
  for a dataset that was not created `public`. The `public` field stays on a dataset as a
  note and changes no rule. No code needs a change.

- `WorkflowWorker.run()` no longer stops when a claim gets an answer that LBB is
  unavailable or busy: status 429, 502, 503 or 504, also a gateway's HTML page. It waits
  (5 s, doubling to 5 minutes, or the server's `Retry-After`) and claims again. A claim
  that got no answer, and every other refusal, still end `run()`. `runOnce()` is
  unchanged. No code needs a change.

- The hosted client of a turn (`WorkflowTurnReader.agentClient()`) sends
  `sandbox.files.importFile(path, graph, sha256)` and `sandbox.files.keep(path, graph)`
  under the turn's `sandbox_write` grant. `graph` is the graph of the turn: another graph
  is refused by the client, and by the server (`404 file_not_found` for an import). Give
  both calls an `idempotencyKey` that is an effect id of the step: a keep needs it, and
  its step is the step in the File's `origin` (`{sandbox, workflow, run, step}`). A retry
  with the same key returns the same File. A test turn can import and cannot keep. A keep
  needs a server of this change, a hosted agent or Script turn and the file reclaim job in `apply`
  mode. Any other `POST /v1/files` through this client is still refused.

- `client.compute.runs({ task, status, graphId, since, until, limit, cursor })` reads every GPU
  run of the environment (`GET /v1/compute/runs`, `ComputeRunList`): arms that run a model and
  training runs, with their graph, status, GPU, times, hold, charge and, for a failed run, the
  last error line of its log. `client.compute.eachRun(...)` follows `next_cursor`. `status: "live"`
  answers at once with the run that goes now. The route needs a server that has it: an older server
  answers 404.

## 0.39.0 (2026-12-07)

- The agent step reads a page of any file that holds a parsed result, such as an
  image an OCR worker read: `files.read` with `page=N` reads its stored pages, as
  `ground` does. Before, an image answered `unsupported_media_type`. Text and
  tables keep their `line=` and `row=` places.

- The legacy BM25 engine is removed. `suggestDataset` and its route
  `GET /v1/models/suggest-dataset` are gone. The types `FullText*`,
  `SearchSuggest*`, `SearchSuggestion`, `SuggestContext`, `SuggestedQuery`,
  `SuggestReason`, `SuggestDatasetResponse`, `VocabExportResponse`, `SearchOrder`
  and `SearchOrderBy` are removed, with the `bm25` fields of legacy search
  options, weights, explain, coverage and index lineage, `tokenizer`,
  `suggested_queries`, `GraphWarmCache*.full_text*` and the `bm25` read family.
  The trainer kinds `suggest_ranker` and `calibration` are retired: a new tick,
  job or configuration that names them answers 400. Recorded runs and serving
  defaults stay readable.

- `lbbActivities(client).reason` takes `images`: files of the graph that the model
  reads before the prompt, as SHA-256 strings or `{ file_sha256 }` objects (1 to 20
  PNG, JPEG, WebP or GIF files, at most 5 MiB each and 24 MiB together). An empty
  list sends nothing. The model that runs the call (`model` in the options, else its
  workflow's) must take images, as the Claude models do: `LbbError`
  `400 model_no_image_input` otherwise. Other refusals: `404 file_not_found` (the
  graph does not hold the file), `400 image_unsupported`, `400 image_too_large`.
  The images are part of the effect's request: the same `effectId` with other
  images fails with `409 activity_effect_conflict`. New type `ReasonImage`. An
  older server refuses the field, so send it only when a call has images.
- `lbbActivities(client).reason` takes `model` in its options: that one call runs the
  model in place of the model choice of its workflow. It is a model id of the `extract`
  use's options (`GET /v1/models/choices?use=extract`). The call is metered, budgeted
  and logged as any other call. The model is part of the request an `effectId` keeps, so
  give a second call on another model its own `effectId`. A model the use cannot run
  answers `400 model_choice_unsupported`; one the server has no key or price for,
  `409 model_choice_unavailable`. Needs a server with the field; an older one answers
  `400`. A call without `model` is sent as before.

- A workflow delete asks about open review items. `workflows.named.delete` and
  `workflows.triggered.delete` take `openReviewItems`: `"withdraw"` (a background
  job withdraws them; the answer has `open_review_items.job_id`) or `"keep"`. A
  workflow with open live review items refuses a delete without it: `LbbError`
  `409 workflow_has_open_review_items`, `details.open` or `details.open_at_least`.
  A kept `value` item commits as the one workflow that owns its property then.
  `ReviewItem.accept_blocked` (`{reason: "no_owner" | "two_owners", property}`)
  says when an accept would answer `409 review_property_not_owned`.

- A commit that the server still runs after about 25 seconds answers `429
  commit_in_progress`, and the client waits for it. It sends the same request with the
  same `Idempotency-Key` after `Retry-After` plus a little jitter, until the commit
  answers (a replay, with `replayed: true`). These waits spend neither `maxRetries` nor
  `retryBudgetMs`. The new option `commitWaitMs` (client option and per call, default
  600000) bounds them: at the bound the call throws the `LbbError` with `code`
  `commit_in_progress` and `retryable: true`. `client.commit(body, { commitWaitMs })`
  takes it too. `onRetry` reports each wait with `errorCode: "commit_in_progress"`.
  `attempts` now counts every request the client sent. No code needs a change.

- **Removed: PostgreSQL CDC** (breaking). Little Big Brain no longer offers change data
  capture. Gone are `client.cdc`, the `CdcNamespace` type, the `cdc*` methods of
  `client.integrations` (`cdcOverview`, `cdcDiscovery`, `cdcDiscover`,
  `cdcReviewDiscovery`, `cdcApproveDiscovery`, `cdcCancelDiscovery`, `cdcStatus`,
  `cdcMuteAlerts`, `cdcControl`), the `IntegrationCdc*` types and the `Cdc*` schema
  types. The server routes are gone. Remove the calls; there is no replacement method.
  The feature value `cdc_plan` stays in `ModelActivityFeature` for stored rows.
  Nothing records it now.

- `modelBudget()` answers `money`: how to show the model amounts in the currency of the
  account (`currency`, `micros_per_usd`, `markup_percent`, `basis`: `contract`, `offer` or
  `usd`). For display only: the budget and the spend stay in millionths of a US dollar of
  base cost. It is absent when the account cannot be read: show US dollars. No code needs a
  change.
- `client.workflows.named.list({ observedWrites: true })` and
  `client.workflows.environmentTriggered({ observedWrites: true })` add
  `observed_writes` to your worker's workflows (`WorkflowObservedWrites`): the
  classes their commits added instances of, tied by the step effect id that
  `writeOwned` sends. A workflow without it is unknown, not one that wrote
  nothing.
- `client.workflows.environmentTriggered({ cursor, limit })` reads every workflow
  with a trigger of the environment's graphs, one page over many graphs
  (`WorkflowEnvironmentList`): each row has its graph, triggers, owned outputs,
  status and newest run, and `unread` names the graphs that could not be read.
- `client.checks.calls` takes `outcome` (`failed` or `ok`) and `workflow`.
- A workflow run that ended `failed`, `retried` or `budget` has `recovery` once a
  later run completed the same work (`WorkflowRunRecovery`: `run`, `ended_at_ms`,
  `coverage` of `proven`, `caught_up` or `unknown`). A run read on its own has
  `writes` (`WorkflowRunWrites`: `commits`, `review_items`, `proposals_written`).
  An absent count is not known.
- A triggered or named workflow's `status` has `blocked`: what stops it now
  (`TriggeredWorkflowBlock`, with `reason`, `message` and, for a spent budget,
  `budget`), or `null` while nothing stops it.
- A workflow worker records a failed turn's `LbbError` with its code and request
  id, `LbbError: <message> (code <code>, request <id>)`, as the Python SDK does.
  Before, the code was lost, and a run that a spent budget stopped could be
  recorded as `retried`.
- Sandboxes have a network switch, on or off. `sandboxes.create`, `run`, `scoped` and
  `templates.create` take `network` (boolean). `true`: HTTPS (port 443) to any public
  host name through the proxy of the host, for programs that honor `HTTPS_PROXY`;
  private, loopback, link-local and internal addresses stay blocked. `false`: no
  network. Left out, the template decides, and a template that does not say gets the
  default of the server (on where the server gives network by default, off otherwise). `Sandbox.network` and `SandboxTemplate.network`
  (absent for a template that never set it) show the choice, and a sandbox keeps what
  it got. An owner or an admin can switch network off for the environment: every create
  that does not pass `network: false` itself then answers `409 sandbox_network_disabled`.
  Pass `network: false` or ask an owner. A template that was saved with a retired
  network policy answers `409 sandbox_template_network_unset` to a create that does not
  pass `network`: pass it, or save the template again with `network`. A create can also answer
  `409 sandbox_egress_not_available` (the server cannot give network at all) and the
  retryable `503 sandbox_capacity_unavailable`. Nothing is made then. The allow-list
  of hosts is gone as a customer concept: `SandboxTemplateEgress`, the template
  `egress` field and the codes `sandbox_egress_invalid` and
  `sandbox_egress_policy_not_found` are removed (the field was in the API of the server, and no
  route let a customer write a policy for it, so no customer holds a list).
  `Sandbox.egress` stays for a sandbox that already holds an old list. The agent tool
  `run_code` asks for `network: false`, as its text says. `ctx.sandboxes.run` of a
  workflow takes `network` too. A code that does not need network changes nothing. A sandbox of a
  template with no `network` has network only where the server gives network by default.

## 0.38.0 (2026-12-02)

- A workflow step's value has its object keys in sorted order on the live run, as on a
  replay: `ctx.step` returns what the turn record saves. Code that serializes a step's value,
  such as a prompt built from it, now builds the same text in the run and in each replay.
  Before, an agent `decide` that repeated after a storage failure could get a permanent
  `409 activity_effect_conflict`. No code needs a change.

- The agent keeps the title of each Review item it files within the server's 200 characters
  and the rationale within 4,000. A long title keeps the local name of the property and cuts
  the subject name with `…`. Before, a long subject name failed the turn with `400`. No code
  needs a change.

- Sandboxes are paid from the prepaid balance, separate from the plan. A `create`, `run`,
  `scoped` or `resume` that the balance cannot cover now throws `SandboxBalanceError`
  (`402 balance_insufficient`, still an `LbbError`) with `balance`, `required`, `shortfall`,
  `currency` (`eur` or `usd`) and `topUpUrl`, the console page to top up. A retrieve of a
  sandbox has `cost.customer` (`currency`, `settled_nano`, `open_nano`): the price in the
  currency of the balance, in nano-units. The other `cost` amounts are the operator's cost
  in US dollars, not the price.

- GPU runs: an arm of a box experiment may run a model on a rented GPU.
  `client.compute.gpus()` lists the GPU types with the live price and the stock;
  `client.evals.runModels()` lists the models an operator allows;
  `client.evals.experiments.boxes.estimate(request)` gives the seconds, a quote that
  holds its price for 5 minutes and `max_eur`; `addRun(id, {name, run})` adds the arm
  (`402 balance_insufficient`, `403 run_plan_unavailable`, `403 run_data_not_allowed`,
  `409 run_in_progress`, `409 run_gpu_unavailable`); `logs(id, arm, {cursor})` reads
  its log; `cancelArm(id, arm)` stops it. An arm has `status`, `reason` and `run`, and
  its `predictions` is absent until the run is `done`. A dataset takes `public: true`
  at the create: only a public dataset runs.

## 0.37.0 (2026-11-29)


- `client.evals.datasets.setLabels(id, labels, rename?)` sets a `boxes` dataset's
  labels: the full new ordered list, and `rename` (old to new). A label has an id that
  does not change (`install.label_ids`), so a rename, a reorder or a new label is one
  graph commit that rewrites no box, and no box experiment arm changes its scores. A
  label in use cannot be removed (`409 eval_dataset_label_in_use`). The COCO export
  numbers its categories by these ids, and an arm has `categories`.

- `client.evals.experiments.boxes.verdict(id, {arm, item, n, verdict, fix})` gives
  a verdict to one prediction of an arm; `verdicts(id, {arm, item, verdict, ...})`
  and `allVerdicts(id)` read them, as of an earlier commit with `asOfCommitSeq`;
  `predictions(id, arm, item)` lists an arm's predictions on one image with
  their place `n`. A report's scores carry `right_below_threshold`.

- A `boxes` dataset keeps its items in the graph. `client.evals.datasets.get(id,
  {limit, cursor})` reads one page and `next_cursor`; `allItems(id)` reads every
  item; `item(id, {name} | {file}, {asOfCommitSeq})` reads one item, as an
  earlier save left it. `addItems` answers the items as sent and `commit_seq`.
  `files.list({dataset})` lists a dataset's images with their item's status and
  box count, and `files.datasets(sha256)` lists the datasets that hold a file.

## 0.36.0 (2026-11-29)

- `client.evals.datasets.coco(id)` reads a `boxes` dataset in the COCO object
  detection format (`GET /v1/evals/datasets/coco`). Read each image with
  `files.content(image.lbb_file)`.

- `WorkflowWorker.run` requests a 60-second claim wait. `runOnce` still
  defaults to an immediate claim and accepts `waitMs` for a shorter wait.
  An old server's specific wait-limit refusal triggers one 10-second claim,
  adding a rejected request per old-node cycle; deploy servers first to
  avoid those rejections. A claim with a wait carries its own request
  deadline, the wait plus 15 seconds, so a client `timeoutMs` shorter than
  the wait no longer ends an idle claim early.

- `claimEnvironmentTurn` accepts `wait_ms` up to 60000 (a server without the
  60-second environment claim accepts 10000 and answers 400 above it). A claim
  with a wait carries its own request deadline, the wait plus 15 seconds, as the
  worker's claim does; pass `timeoutMs` to choose another. The server ends
  the wait when the client disconnects.

- `Sandbox` has the optional `machine` (`SandboxMachine`), and only a retrieve shows it, once
  the latest run has ended. It says how the run ended (`end_reason`, a `SandboxRunEnd`: `stop`,
  `deadline`, `exit`, `killed`, `oom`, `crashed`, `host_restart`, `destroy`, `cell_silent` or
  `unknown`), the billed time of the run (`billed_ms`), and what the host measured of the VM
  from its cgroup, never from the guest: `cpu_time_ms`, `peak_memory_bytes` and
  `memory_limit_bytes` (bytes), `oom_kills`, `exit_code` and `exit_signal`. `oom` is a run that
  the kernel of the host killed because the VM met its memory limit. A figure that the host did
  not measure is absent, so read a figure only when it is there. No code needs a change.

## 0.35.0 (2026-11-24)

- `client.erasures`: `preview`, `erase`, `get` and `list` for `/v1/erasures`, the subject erasure of a graph (GDPR). `erase` sends an `Idempotency-Key`; pass `idempotencyKey` to make a rerun answer the first erasure. Schema types: `Erasure`, `ErasurePreview`, `ErasureList`, `ErasureCreateRequest`, `ErasureFollowRule`, `ErasureStatus`.

- Every `client.sandboxes` call uses the environment, including templates, lifecycle, commands and workspace files. A graph or epoch configured on the client still scopes graph APIs. File imports and template entries select a source graph. Workspace keeps select a destination graph.

- `Sandbox.usage` is measured on a retrieve, from the receipts of the sandbox, in the same
  billed seconds as its `cost`. `SandboxUsage` has the optional `state` (`measured`,
  `not_read` or `unknown`) and the exact figures `intervals`, `billed_ms`, `elapsed_ms`,
  `memory_mib_seconds` and `disk_mib_seconds`. A create, a list and every other answer have
  `state: "not_read"`, and a retrieve that cannot measure has `unknown`: in both the counters
  are 0 and say nothing, so read them only when `state` is `measured`. The GiB figures are the
  MiB-seconds divided by 1,024 and rounded up once. `Sandbox` has the optional times in
  milliseconds `created_ms`, `expires_at_ms` and `auto_stop_at_ms`, and a retrieve adds the
  times of the latest run (`started_ms`, `ready_ms`, `ended_ms`) and `create_to_ready_ms`.
  `SandboxCommand` has the optional `created_ms`, `started_ms`, `ended_ms` and `duration_ms`.
  No code needs a change.

- `SandboxTemplate` and `SandboxTemplateCreateRequest` have the optional `egress`
  (`SandboxTemplateEgress`, one field, `policy`): the name of a network policy of the
  environment. `Sandbox` has the optional `egress` (`SandboxEgress`: `policy`, `hosts`
  and `limits`), the rules the sandbox was made with. Both are absent when no policy
  is named. No server enforces a network policy yet, so a create from a template that
  names one answers `409 sandbox_egress_not_available` and makes nothing. A template
  save or a create can also answer `404 sandbox_egress_policy_not_found` and
  `400 sandbox_egress_invalid`. The client has no option for `egress` yet. No code
  needs a change.

- `Sandbox` has the optional `cost` (`settled_micro_usd`, `estimate_micro_usd`,
  `open_micro_usd`), and only a retrieve shows it. `SandboxStatusReason` has a new
  value, `budget`: the server stopped the sandbox because its environment spent its
  monthly sandbox budget. The types of `GET /v1/sandboxes/budget`
  (`SandboxBudgetResponse`) are in the schema, with no client method yet. A create, a
  resume and a command create can answer `429 sandbox_budget_exceeded`, which is not
  retryable (`retryable: false`); the error has `limit_source`, `retry_at` and
  `retry_at_ms`. Handle a reason you do not know. No code needs a change.

- `ModelActivityFeature` (`GET /v1/models/activity`) has a new value, `cdc_plan`:
  the model calls of a CDC source's setup plan (the SaaS API reports them once its
  release reports the label). Handle a feature you do not know.

- `client.workflows.claimEnvironmentTurn(request)` claims one turn from any graph
  of the environment (`POST /v1/workflows/environment/turns/claim`), through the
  environment's ready index, and `client.workflows.environmentSummary()` reads
  what the environment's graphs have waiting (`GET
  /v1/workflows/environment/summary`). The claim answers `{ claim: null }` or the
  graph (`graph_id`, `branch_id`, `graph_epoch`) with the `task`; the turn calls go
  to that graph's routes. A 404 means the server or the environment does not offer
  it: use the per-graph claim. It is not retried. Needs the environment key or a
  console session. The server offers it from a later release, behind a flag.

- `Sandbox` has the optional `status_message`. A sandbox whose start failed
  because a file of its template could not be copied in (`start_error`) names
  the file by its SHA-256 and the path it was to go to. It is absent otherwise.
  No code needs a change.
- `FileOrigin` has the optional `sandbox` (`sbx_`). `workflow`, `run` and `step`
  stay required strings. A file kept from a sandbox workspace
  (`POST /v1/files?source_sandbox=&source_path=`, from a later release of the
  server with the sandbox feature on) has empty `workflow`, `run` and `step`
  and a `sandbox`. A file a workflow run wrote has the three and no `sandbox`,
  as before. No code needs a change: a client that requires the three fields
  reads every record.
- A step that meets `429 model_budget_exceeded` waits for the reset the same way
  as one that meets `429 workflow_budget_exceeded`. The server produces the new
  code for the environment's model budget from a later release. Handle both.
- `dailyActivity({ month, onlyGraph, onlyNamespace })` reads the queries and the
  facts written of the environment per day and per graph
  (`GET /v1/activity/daily`). The answer says `recording` (`false` when the
  server does not record daily counts, so empty rows are not a quiet month). It
  is absent in the answer of an older server: not known.
- `endpointHint` is set for the codes `environment_endpoint_required` and
  `environment_endpoint_mismatch`, as it is for `stack_endpoint_required` and
  `stack_endpoint_mismatch`. A server may send either code.
- Retry waits treat `Retry-After` (and the body `retry_after_seconds` hint) as a
  floor and add bounded jitter above it, `uniform(ra, 2 * ra)` up to 60 s. Clients
  no longer retry in lockstep after a constant `Retry-After: 1`. Attempt limits
  are unchanged.
- `WorkflowWorker` waits when LBB itself is unavailable or busy, and counts
  no attempt. An LBB outage no longer uses up a turn's attempts and blocks
  its instance. A handler error that is, or has as its `cause`, an
  `LbbError` of status 429, 502, 503 or 504 (or code `server_busy`,
  `storage_degraded`) fails the turn with `retry_at_ms`. So does a request
  to LBB that timed out or got no connection: the client now marks such an
  error after its retries. The waits start at 5 s and double to 5 min, with
  jitter, and honor `Retry-After`. After `lbbWaitBudgetMs` of waits for a
  turn (default one day; `0` turns them off), its failures count attempts
  again. A `WorkflowError` never waits.
- `client.sandboxes` runs code in an isolated sandbox with no network (the
  server feature `LBB_SANDBOX_BACKEND`, off by default). `run({ code, input })`
  makes a sandbox, runs `run(input, config)` and destroys the sandbox, and
  answers `{ result, ok, status, exitCode, command, sandbox }`.
  `run({ template, input })` uses a saved template
  (`sandboxes.templates.create`). `scoped(spec, fn)` and `create(spec)` give a
  handle with `files`, `commands`, `run`, `stop`, `resume`, `update` and
  `delete`. Every call that runs code sends an `Idempotency-Key` (yours, or one
  the SDK makes), so a retry never runs the code twice. A one-call run whose VM
  the host lost goes again under the next key, at most `lostRetries` times (0 to
  2; 2 by default and the most). `maxWaitMs` is per attempt. An empty
  `idempotencyKey` is no key. `commandTimeoutMs` is the command's own timeout, because
  `timeoutMs` is the request timeout. Level 4 (`ctx.sandboxes`) and the keep as a
  File come later.
- `modelBudget({ month })` reads the environment's monthly model budget: the
  limit, what the month spent and what is left, the state against the warning
  line, and the spend by feature, model and day (`GET /v1/models/budget`).
- `dailyActivity` rows carry `workflow_runs`: new units of workflow work that day (a
  run started, or a turn accepted for an instance). A retry counts nothing, and
  an instance start is not counted. An answer of an older server has no field.
- `modelBudget` says who pays for the environment's model usage
  (`budget.plan`: `we_pay`, `customer_pays` or `unknown`) and the plan
  allowance (`budget.plan_allowance_micro_usd`). `budget.limit_source` can be
  `plan`: where LBB pays, the allowance is the limit. Handle a value you do not
  know.
- `catalog.search(q, { namespaceId, limit })` searches the graphs and namespaces of the
  environment by name (`GET /v1/catalog/search`). Rows are ordered exact, prefix, substring,
  and each was checked against its head. `more_graphs` and `more_namespaces` say that more
  rows may exist. The server answers `403 graph_catalog_disabled` until its operator turns
  the graph catalog reader on, and `503 graph_catalog_unavailable` (retry) for an
  environment whose catalog is not yet verified.
- An embedding of `embeddings.list()` and `embeddings.get()` can have `paused`
  (`reason`, `resumes_at`, `resumes_at_ms`): it builds no new vectors because the
  environment's monthly model budget is spent, and it goes on by itself. A search
  with a text that must be embedded can answer `429 model_budget_exceeded`.
- `EvalResults` has the optional `ran`, `partial` and `skipped_by`, and
  `EvalVerdictDetail` the optional `skip_reason` (`model_budget`, `run_time`,
  `daily_eval_budget`, `no_rewriter`, `not_asked`). `EvalScorePoint` has the
  optional `partial`, `ran` and `total`. A run that skipped goldens is partial,
  and on a partial run `regression` speaks only for the goldens that ran: read
  `regression: false` with `partial: true` as "no regression among the goldens
  that ran", never as a pass. A result stored before these fields has no `ran`;
  the server serves it with `ran` as `total - skipped`. The server produces the
  fields from a later release. Show `ran` of `total` for a partial run.

## 0.34.0 (2026-11-07)

- `sparqlNamespace({ namespace_id, query })` runs SELECT or ASK across the
  namespace's ready project graphs, including descendants by default, with an
  RDF set-union default graph and deterministic `urn:lbb:graph:<graph_id>` names.
  The deployment must support `namespace_dataset_reads_v1` and enable the
  catalog and reference gates. This method requires environment credentials;
  delegated read tokens do not authorize it. A source failure or a work limit
  refuses the whole query; coverage, selection identity and independently
  pinned source versions accompany each successful result. The client's graph
  and graph epoch do not scope this environment operation. Automatic retries
  are limited to pre-execution rate-limit refusals.

## 0.33.1 (2026-11-03)

- `commit`, `commitDryRun` and `graph(name).facts.create` work on a graph that
  stores RDF statements, as every new graph does. The server refuses a commit
  without `replace_owned` there (`400 rdf_native_graph`). The client sends the
  same facts again, under the same key, with a `replace_owned` that has one
  subject and no relations or properties. That commit owns nothing, so it
  removes no link or field that it does not name. It replaces what a commit on
  a graph of records replaces: the other values of a field it sets (whoever
  wrote them), the label of a record it names, the target of a relation that
  keeps one target and, with `property_merge: "replace"`, the other fields of
  the records it names. A record left with no field and no link by such a
  replacement loses its type and label. History stays readable. The client
  remembers the graph (also for the clients made with `withScope` and
  `graph(name)`) and sends that form first from then on. A link written twice
  is one statement on such a graph. A body that carries `replace_owned` is sent
  as given, and a graph of records gets the same single request as before.

- Confidence and valid time are stored on a link's evidence only on a graph
  that stores RDF. A link with `confidence` (other than 1) or `valid_time` and
  no evidence, or any link without evidence when `observed_at` is set, throws
  `rdf_native_graph` before anything is sent, with the way out in the message.
  Writing the same evidence again with another confidence adds a second
  `lbb:confidence` value to the evidence node.

- `entity_embeddings` and `preconditions` in a commit throw `rdf_native_graph`
  on a graph that stores RDF, with the reason and what to do instead in the
  message: the platform embeds text with a managed model, so declare an
  embedding on a class and search. A graph the client remembers is asked once
  more before such a commit is refused.

- `retract` (and `graph(name).retract`) take `entities` on a graph that stores
  RDF only with `purge_entity_properties: true`, because a record there has no
  state of links only. The call removes each record whole (links, field values,
  type and label; the history stays readable) through
  `replace_owned.retract_entities`, and answers with a `GraphRetractResponse`.
  A record that was linked to a removed one and is left with no link and no
  field loses its type and label too. Exact `edges` retract first, under their
  own idempotency key, after a dry run of the records' commit, so a record of an
  unknown type fails before anything changes. A failure after that (a concurrent
  change, a storage error, a `reject`-mode shape) leaves the links retracted;
  repeat the call with the same key and both parts replay. Without the flag, or
  with more than 1,000 records, the call throws `rdf_native_graph` and removes
  nothing. `retract` accepts the same call options as `graph(name).retract`.

- `submitImport` throws `rdf_native_graph` before it uploads when the graph
  stores RDF. The server accepts such a job and fails it at its first commit.
  The check is one dry run of a commit that no graph accepts, sent on every
  call before the source is read; it writes nothing, a graph of records lets the
  job go ahead, and a refused job closes the source.

- `captureActivities` previews a write without `replace_owned` on a graph that
  stores RDF as the commit that owns nothing. It no longer reports the dry run
  as refused there.

## 0.33.0 (2026-11-02)

- `activities.agent(ctx, key, spec, options)` runs an agent step: a bounded
  loop in which a model reads a file and the graph with three tools
  (`graph.read`, `files.read`, `propose_write`), then the grounded values are
  written once as one owned commit and the rest go to Review. Each step has a
  fixed key, a pin of the code and the tools makes a changed resume wait, and a
  turn that runs again continues from the saved steps. `captureActivities`
  keeps the commit (after its dry run) and the Review items without writing
  them. Types: `AgentSpec`, `AgentResult`, `AgentProposal`, `AgentVerdict`
  and the related types.

- The agent step's tools answer in terms a model can act on. `files.read` states
  the size of the file in each result (`total_lines`, `total_rows` or
  `total_pages`), returns the part of a range that exists when the range runs
  past the end, names the last place when a range starts past it, and takes the
  input file when `file` is left out. A proposal's `value` may be a JSON number;
  the step keeps it as text. The prompt lists the value type of each owned
  property, the classes of the graph with their IRIs, and the class and name of
  each subject. This changes the pin of the agent step: a run that is half done
  during the deploy waits for its old code, as for any change of the tools.

- The default `maxCostMicroUsd` of the agent step is 40,000 micro-USD. It was
  200,000. It is the p95 cost of 30 measured runs of a real model (25,766)
  plus the most expensive single call (11,378), rounded up. The sources were
  small, so a task on long documents may need more. A spec that leaves the cap
  out gets a new pin: a run that is half done during the deploy waits for its
  old code, as for any change of the tools. A spec that sets the cap keeps its
  value.

- `activities.ground(items, { workflow })` calls the ground check
  (`POST /v1/workflows/activities/ground`) with no model: one verdict per
  proposed value. Name `workflow` for an environment key only.

- `OwnedWrite` has `subject_properties`, the owned fields of each subject on
  its own, and the generated schema adds `SubjectPropertiesInput` and
  `ReplaceOwnedInput.subject_properties`. A server that has the engine change
  "Own different fields on different records" takes the field.

- **Deprecation.** `EntityDetailResponse.history` and its row type
  `EdgeEventRow` (with `polarity` and `supersedes`) are deprecated. The entity
  read (`GET /v1/graph/entity`) sends `history` as an empty array, as before.
  Released SDKs require the field. Do not read it. A later release removes it,
  after a new SDK release and a notice period. Stored edge events do not
  change. Read a past state with SPARQL and `asOfCommitSeq`.

- The ontology define and evolve routes refuse four reducer tokens for a new
  relation: `valid_time_latest_wins`, `max_confidence`, `weighted_preference`
  and `boolean_retraction`. The refusal is `400 reducer_token_retired`. Use
  `latest_wins` or `single_active_value` for one current value. Use
  `multi_active_value` or `append_only` for a set. A relation that a graph
  already stores keeps its token and keeps working. The built-in vocabulary now
  gives `PREFERS`, `AVOIDS` and `OPTIMIZES_FOR` the token `multi_active_value`,
  and `LOCATED_IN` and `WORKS_AT` the token `latest_wins`. A graph created
  before this change keeps the old tokens.

- `workflows.named.run(name, { inputs })` runs chosen inputs of a hosted Agent
  workflow again. `inputs` has 1 to 16 entries, each `{ iri }` or `{ sha256 }`.
  The server sends each one as a new message of origin `manual`, with a new
  work key, and reads no watch. Without `inputs` the call is the run now it
  was. The generated schema adds `NamedWorkflowRunRequest` and
  `WorkflowRunNowInput`.

- `workflows.named.runs` and `workflows.triggered.runs` take `workKey`: only
  the attempts of one message (`wk_` and 16 hex characters). A run summary has
  the optional `work_key`. A run recorded before work keys has none.

- The generated schema adds the hosted Agent types. `WorkflowAgentSettings` is
  `params.agent`. `NamedAgentWorkflowRequest` creates an Agent with a content
  trigger. `workflows.named.put` takes `NamedWorkflowPutRequest`, which is
  that request or `NamedWorkflowRequest`. `WorkflowAgentRecord`, with
  `WorkflowAgentTrace` and `WorkflowAgentProposalCounts`, is the optional
  `agent` field of a run result and of a test result. `WorkflowAgentMeasures`
  is the optional `measures` of an experiment arm report, and
  `WorkflowAgentTestInput` serves Agent tests.

- The optional field `subject`, the record a value fills, is on
  `EvalExpectedValue`, `EvalExperimentUnlabeled`, `ReviewEvalOrigin`,
  `WorkflowTestAnswerRequest` and `WorkflowTestValue`. `WorkflowTestResult` has
  the optional `schema_validation`, and `EvalExperimentReport` the optional
  `guidance`.

- `workflowTestAnswerKey(subject, property)` gives the key of one target and
  property pair in the answers of a test result. Leave the subject out only
  for a record test.

- **Behavior change.** The fan-in id `test` is reserved for the test identity
  `starter.<name>.test`. `fanInIdentity(name, "test")` throws a `RangeError`,
  and `isFanInIdentity` is false for an id that ends in `.test`. A workflow
  built with `triggeredWorkflow` refuses a message for that identity unless it
  has the server's test origin.

- `LbbActivities` has two new methods, `ground` and `agent`. An object that
  implements the interface, such as a test double, must add both.
  `recordHostedAgentResult`, `recordHostedAgentRemoval`, `hostedAgentRecord`,
  `runHostedAgentTest`, `WorkflowTurnReader.agentClient()` and
  `LbbClient.graphEpoch` serve LBB's hosted Agent worker.

## 0.32.0 (2026-10-30)

- The client sends `Lbb-Version: 2026-10-27` by default (before:
  `2026-10-21`). `status()` without `version` follows the server. A server
  that has this release answers the current typed response. An older server
  answers the earlier one. The answer is not checked. Send
  `version: "status/1"` for a checked `CurrentStatusResponse`.

- `shadowEval`, `trainTick`, `trainSubmit` and `setTrainingConfig` are
  deprecated. They run the older semantic-search replay and the deterministic
  retrieval trainer. Class-declared embedding search does not replace them
  automatically. They work as before. A server with the capability
  `legacy_model_consumers_deprecation_v1` adds the header
  `LBB-Legacy-Model-Policy` and a deprecation `Link` to their answers.

- The generated schema adds the optional field `commit_error_code` to
  `ReviewEffects` and `ReviewAnsweredItem`. It names the check that refused a
  review commit: `review_upload_changed`, `review_source_generated`,
  `review_quote_not_verified`, `review_evidence_mismatch` or
  `review_property_not_owned`, or `review_commit_gave_up` after the last try.
  It is absent when the graph refused the value, which `commit_error` words.

- The generated schema adds `GraphCommitRequestBody` and
  `GraphCommitResponseBody`, the two kinds of body of `POST /v1/graph/commit`:
  the ordinary one and `records/1` (`RecordCommitRequest`,
  `RecordCommitResult`). Existing commit helpers are unchanged.

- The generated schema adds the operation `file_write` to
  `WorkflowExecutionOperation`. It is a grant of Little Big Brain's hosted
  workers for a turn of the hosted agent type: `POST /v1/files` with a
  `file_write` credential writes a generated file. The server also answers
  `409 file_generated` to `PUT /v1/files/pages` for a generated file, and
  `400 fit_text_invalid` to `POST /v1/ontology/fit-text` with one as
  `document`. No helper uses the operation yet.

- The generated schema adds the optional `workflow` field to
  `GroundActivityRequest`, the verdict `not_owned` to `GroundCode`, the optional
  `source_sha256` field to the object form of the evidence of a commit, the
  optional `uploaded_at` and `source_sha256` fields to `ReviewEvidence`, and the
  operations `model_call`, `review` and `revision_read` to
  `WorkflowExecutionOperation`. Those operations are grants of Little Big
  Brain's hosted workers. No helper uses them yet.

- The generated schema adds `GroundActivityRequest`, `GroundItem`, `GroundFile`,
  `GroundResult`, `GroundEvidence`, `GroundActivityResponse`, `GroundCode` and
  `GroundReason`. They describe `POST /v1/workflows/activities/ground`, which
  checks values that a model proposes against the files they come from. The
  answer has one verdict per item. No helper calls the route yet.

- `files.deleteExpiry(sha256)` calls `DELETE /v1/files/expiry`. It keeps a
  generated file, one that a workflow run wrote: it removes `expires_at`, so
  the file stays until a person deletes it and `files.list` shows it. It
  answers the record. A repeat answers the same record. The server answers
  `409 file_generated` to an upload of the bytes of a generated file.

- The server sends `X-Content-Type-Options: nosniff` and
  `Content-Disposition: attachment` with the bytes of a file
  (`files.content`, `files.contentStream` and `files.head`). The SDK reads
  bytes and is not affected. A page of yours that shows a file in an iframe
  or a link now downloads it.

- `FileRecord` has the optional fields `origin` (`FileOrigin`: `workflow`,
  `run`, `step`) and `expires_at`. `FileRecord.document` is now optional: a
  file that a workflow run wrote has no `Document`, so the server leaves the
  field out. Code that reads `file.document` as a string must handle
  `undefined`. `FileUploadResponse` has the optional `collision`
  (`FileCollision`: `retry` or `existing`). No route writes such a file yet.

- `ReviewEvalOrigin` has the kind `dataset` and the fields `item`, `property`,
  `value` and `stated`. An experiment files these review items for the values
  its arms differ on and the dataset does not label. Filter them with
  `reviews.list({ originId: "evals:datasets", evalId })`. A label of a dataset
  item (`EvalExpectedValue`) has an optional `source` (`EvalGradeSource`:
  `kind` `test` or `review`, `id`, `at`). The client exports both types.
  Send the `source` back as read, or leave it out. The server keeps the
  latest answer of a person.

- The OpenAPI contract names the response of `POST /v1/graph/import/rdf`
  `RdfImportResponse`. It is the ordinary bulk response
  (`GraphRdfImportResponse`) or, when a request carries
  `expected_graph_epoch`, the new `RdfImportCommitResult`
  (`object: "rdf_import_commit"`, with an original `receipt`). The generated
  schema adds `RdfImportResponse`, `RdfImportCommitResult`,
  `RdfImportCommitReceipt`, `RdfImportCommitProjection` and
  `RdfImportCommitObject`. `importRdf` sends no `expected_graph_epoch` and
  returns the bulk response as before. No helper selects the new binding yet.

- Add explicit-key `client.records.commit` and graph-scoped records commits with strict `records/1` selection, capability preflight, fixed retry bytes and checked original receipts. Protocol recognition does not activate or convert a graph; existing commit helpers are unchanged. A response that does not prove acceptance throws `LbbRecordCommitOutcomeError`: send the original body again with the same key.
- `client.files.sheets(sha256, { sheet, from, to })` reads an XLSX workbook
  (`GET /v1/files/sheets`): the outline of its sheets, or the rows of one
  sheet by A1 row. A cell has the `value` its file stores, as text, and its
  `formula` apart; nothing is calculated. The first read of a workbook parses
  it on the server, in a bounded child process.
- `spreadsheetFragment`, `parseSpreadsheetFragment`, `parseSpreadsheetRange`,
  `spreadsheetRange`, `cellRef`, `columnLetters` and `columnNumber` write and
  read a place in a sheet for evidence: `Sales!B2:D9`, `'Q3%20Sales'!B2`.
  The `rows` template writes `#Sales!A5:F5` for an XLSX file.

- `FilePage` has `ocr_required` and `FileParse` has `ocr_pages`. A page with
  fewer than 16 characters of text, whose images cover at least 40% of it,
  reads `ocr_required: true` (a scan: OCR is not built). Absent means
  false. The `documents-parse` template flags these pages as the server
  does, adds the `ocr_pages` property to the properties it owns and stores
  its pages under the parser id `poppler-<version>-scan1`. It needs
  `pdfimages` beside `pdftotext` (`LBB_PDFIMAGES`).

- `reason` takes the option `attempt` (1 to 10, type `ReasonOptions`). It says
  which attempt of one reading the call is. A workflow that retries a failed
  answer sends `2` on its retry, under its own `effectId`. The call log names
  it (`attempt` on a `ModelCall` and its row). Send it only on a retry: an
  older server refuses the field. A test value (`WorkflowTestValue`) names
  `attempt` too (`2` for a value of the retry). `settings.repair` shows the
  `repair` setting of a `values.extract` test. The `values-extract` template
  takes `repair: 0 | 1` in its `Settings`.
- `evals.experiments` compares two configurations of a workflow on a
  dataset: `create`, `estimate`, `list`, `all`, `get`, `cancel` and `wait`
  (`isEvalExperimentOpen`). B is the model of one use or a settings
  revision. The report gives the difference with a 95% interval. Guide:
  [Compare two versions of a workflow](https://docs.littlebigbrain.com/guides/experiments/).
- `WorkflowRevision.last_tested` (`WorkflowRevisionTested`: `test`,
  `finished`, `counts`) says whether a workflow test read inputs with a
  revision's settings: an object, `null` when the workflow has tests and no
  test is recorded for them, and `undefined` when the server does not say. An experiment's arm
  adds `experiment` (`id`, `arm`).
- `models.choices.put` takes `experiment` (an `exp_…` id) with `workflow`, and
  `workflows.named.activateRevision` takes `{ experiment }`: the write applies
  that experiment's B. The server answers `409 experiment_outdated` when the
  workflow no longer runs the experiment's A; when it runs B already, nothing
  changes. A choice row names its experiment (`experiment`).
  Use `experiment` only after every node runs the version with experiments: an
  earlier node ignores it on an activation and skips the check of A.

- A worker no longer retries a turn that fails with `403 write_outside_owns`.
  The server refuses the same commit again, so the turn fails at once and
  uses no more attempts.

## 0.31.0 (2026-10-26)

- `client.status({ version: "status/1" })` reads the current RDF and class
  diagnostics and checks their shape (`CurrentStatusResponse`). `status()`
  without `version` answers as before. `version: "legacy"` asks for the
  earlier shape and throws `LbbCapabilityError` when the server answers
  another one.
- `client.demoRun({ dataset, version })` runs the fixed RDF fixture checks
  (`POST /v1/demo/run`, dataset `semantic_graph` by default) and checks the
  answer (`DemoCurrentRunResponse`). It sends `version: "demo/1"` by default
  and needs the server capability `rdf_demo_checks_v1`: an older server
  throws `LbbCapabilityError`. `version: "legacy"` returns the earlier
  answer.
- Add `client.entities.retrieve` for versioned `records/1` entity reads: caller IRIs, native ids, activated schema keys, exact RDF terms, independent assertions, explicit snapshot/schema availability and whole-read limits. Existing `entities.detail` is unchanged.

- `client.models.choices`: the model each workflow use runs, for the
  environment or for one workflow (`GET`, `PUT` and `DELETE
  /v1/models/choices`). `list` takes `workflow`, `use`, `limit` and
  `cursor`; `all` pages through it; `put` takes `{use, model, workflow?}`;
  `delete` takes `{use, workflow?}` and returns `{id, object, deleted}`;
  `put` and `delete` send an idempotency key. The uses are `extract` (the reasoning
  model of an AI step) and `decide` (its decision model); `embed` is listed
  and takes no choice. A logged call (`ModelCall`, a call list row) gains
  `choice`: the row in force (`id`, `scope`, `source`) and `fallback`.
  Types: `ModelChoiceListOptions`, `ModelChoicesNamespace`.
  `client.workflows.tests.create` takes `models` (`{extract?, decide?}`):
  the test runs on those models, and the test's `models` names the ones
  it ran.
- `triggeredWorkflow({ onSchedule })` handles the slots of a workflow with
  a schedule trigger (`type: "schedule"`: the slot's time, the slots skipped,
  the commit range since the last run and `changed`), and `onInstances`
  becomes optional. A schedule message without `onSchedule` fails the turn
  for good. `WorkflowScheduleMessage` is exported.
- `triggeredWorkflow({ onEvents })` handles the batches of a workflow with
  a stream trigger (`type: "events"`): the worker reads the batch's blob
  and calls `onEvents(ctx, events, message, state)` with the events in
  order. A batch without `onEvents` fails the turn for good.
  `WorkflowEventsMessage`, `WorkflowEventRecord` and `EVENTS_MESSAGE_TYPE`
  are exported, and a handler's context has `blobJson(key)`, which reads a
  JSON blob of the workflow.
- `client.workflows.named.sendEvents(name, events)` sends 1 to 500 events
  to a workflow with a stream trigger (`POST /v1/workflows/named/events`).
  Each event's `id` is its idempotency key, so a refused send is sent
  again as it is; a `429` waits for its `Retry-After`.

## 0.30.0 (2026-10-22)

- `client.workflows.named` reads the history of a workflow's settings and
  uses earlier settings again: `revisions(name, { cursor, limit })`,
  `allRevisions(name)`, `getRevision(name, id)` and
  `activateRevision(name, id, { expectedRevision })`. A workflow has
  `active_revision`, and a run summary and a test have `revision`.
  `client.workflows.tests.create` takes `revision` (with `name`) to test a
  kept revision without activating it.
- `WorkflowWorker` reports what each run did with each input (the run's
  results) when the claim names `results_max`: `writeOwned` reports each
  subject `written` (or `no_value` when it sets nothing) with its fields and
  out-edges, `review` of an item with a `subject` reports it `review` with
  the item's id, `waitForReview` with what the wait ended with, and
  `requeue` reports each instance `failed`. The completion and the failure
  send them as `results`, at most 512 KiB; a `413` sends them again without
  `results`, and a server that names no `results_max` gets none. A step that
  reported inputs keeps them in its saved output, so a replay reports them
  again; the step's code sees its own value. An earlier version of this
  package does not unwrap that output: when it replays such a step (after a
  rollback, or in a fleet of mixed versions), the workflow's code gets
  `{lbb_step_results, run, results, value}` in place of its value. Roll
  workers forward only. `captureActivities(...).result()`
  gains `results`, the same records. Types: `WorkflowRunInput`,
  `WorkflowRunResultOutcome`, `WorkflowRunResultCounts`,
  `WorkflowRunResultsReport`.
- `client.reviews.list`, `patterns` and `all` take `evalId`: the items
  Evals filed for one record (a calibration session, a model call's
  check, a golden).
- The earlier test routes, `/v1/workflows/triggered/tests*`, answer as
  before until the release after the next one; their `starter` list
  filter is ignored. An unknown workflow name answers `404
  named_workflow_not_found` (before: `triggered_workflow_not_found`,
  the same status).
- A second save of a test keeps the items added to its dataset by hand,
  and a delete takes the dataset off its test (`dataset` is `null`
  again).
- `client.workflows.tests` calls `/v1/workflows/named/tests*`. `create`
  names a workflow of the graph with `name` (in place of
  `workflow: { starter, name }`), and `list({ name, limit, cursor })` takes
  no `starter`.
- A `WorkflowTest` has `dataset`: the id of the Evals dataset saved from its
  answers, `null` until the first save.
- `client.evals.datasets.create({ source: { kind: "test", id } })` keeps one
  dataset per test: a later save of the test brings that dataset up to date
  and returns it with the same id.
- `client.evals.datasets.delete(id)` deletes a dataset and its items
  (`DELETE /v1/evals/datasets`, with an idempotency key) and returns
  `EvalDatasetDeleted` (`{ id, object: "eval_dataset", deleted: true }`). A
  get or an export of it then fails with `404`, and the next save of its
  test makes a new dataset.
- `client.workflows.tests.all({ name })` and `client.evals.datasets.all()`
  read every page of the list.
- `client.workflows.tests.wait(id)` throws an `Error` named `TimeoutError`,
  with the test and its status in the message, when the test is still open
  after `timeoutMs` (default 10 minutes). Before, it returned the open test.
- `client.workflows.tests.dataset(id)` and the type `WorkflowTestDataset`
  are removed. Save the test with `client.evals.datasets.create` and its
  `source`, then read `client.evals.datasets.export(dataset.id)`.
- The client sends `Lbb-Version: 2026-10-21` by default. On this version
  the workflow lists answer in the list envelope,
  `{ object: "list", data, has_more, next_cursor }`, with `limit` and
  `cursor`: `workflows.named.list`, `queue`, `runs` and `documents`, and
  `workflows.triggered.runs` and `documents`. Read `.data` where you read
  `.workflows`, `.items`, `.runs` or `.documents`, and pass `next_cursor`
  as `cursor`. The queue's `next_cursor` is a string. The list methods
  always return the envelope, whatever `apiVersion` says; only a raw
  `client.request(...)` sent with `apiVersion: "2026-07-23"` gets the
  earlier shapes.
- Each list method reads both shapes. A server older than the envelope
  answers the earlier shape, and the method returns it converted, so this
  client works against an older data plane too. A `cursor` that server
  ignored is sent again under its earlier name (`before` or `after`).
- `workflows.named.list({ limit, cursor })` returns one page (`limit` 1 to
  200, default 100), and `all()` iterates every workflow.
  `runs(name, { cursor, limit, outcome })` and `allRuns(name)`,
  `queue(name, { trigger, cursor, limit })`, and the new
  `documents(name, { q, sort, cursor, limit })` and `allDocuments(name)`
  (`GET /v1/workflows/named/documents`). A workflow has `object: "workflow"`
  and `created`.
- `workflows.triggered.{list, get, refresh, pause, runs, run, runStats,
  documents, delete}` are deprecated; each doc comment names its
  `workflows.named` method. They keep working. `starters.use`,
  `triggered.preview` and the calibration routes have no named form and
  stay.
- `listAll` takes any page in the list envelope (`ListPage`, now exported);
  `ListResponse` extends it. The `before` option of `runs` and the `after`
  option of `queue` and `documents` still work and are deprecated in favor
  of `cursor`.
- `reviews.get` reads `GET /v1/reviews/get`, the new name of
  `/v1/reviews/detail`. A data plane without the new route answers its
  catch-all `404`, and the client then reads `/v1/reviews/detail`.
- `reviews.all(options)` iterates every item with the filters of `list`.
- `reviews.answer`, `answerBatch`, `withdraw` and `comment` send an
  `Idempotency-Key`: yours (`idempotencyKey`), else one the call makes. So
  the client's retry of a network failure or a 5xx is safe.

## 0.29.0 (2026-10-21)

- Activity calls name their step (`workflow.step`): `reason`, `decide` and
  `embed` called in a step of a `WorkflowWorker` turn send the step's key, so
  the call log names the step (`scope: live`). The worker records each step's
  effect id when the step starts. A call whose effect id is a step's, or
  starts with it followed by `.` or `:` (such as `${s.effectId}.2`), names
  that step; a call with no such step names none. `captureActivities` sends
  the step the same way. A data plane before this field refuses it, so roll
  the data plane first.
- `WorkflowWorker` stops a turn on `409 turn_lease_lost`, the code a turn
  route now answers when the attempt's token no longer holds its turn. It
  still stops on any other 409 or a 404, as an older server answers a lost
  lease `409 conflict`.
- `lbbActivities(client).waitForReview` names its steps `<key>.ask`,
  `<key>.answer` and `<key>.read`. A step key holds no `:`, so a worker
  refused the old names `<key>:ask`, `<key>:answer` and `<key>:read`. The
  scenarios of `sdk/conformance/workflow-worker` now pin the steps of
  `waitForReview` and of `captureActivities`.
- `captureActivities`: `waitForReview` on a trigger shard (`starter.<name>`)
  is refused with the live call's `WorkflowError`, and keeps nothing. Before,
  it ended unanswered, so a test passed where the live run fails.

- `files.putPages(sha256, parser, upload)` stores what a parser outside the
  server made of one upload of a file (`PUT /v1/files/pages`, with the
  upload's `uploaded_at`). `WorkflowTurnReader` gains the hosted workers'
  grants (`fileRecord`, `fileContent`, `fileContentStream`, `filePages`,
  `putPages`, `commitOwned`); a server issues them to LBB's work token
  only, with `LBB_WORKFLOW_EXECUTION_GRANTS`.

- `client.query.names({ text, min_commit_seq })` waits for the name index to
  hold a write's commit; `commit_seq` in the answer is the newest commit the
  index holds.
- `WorkflowWorker`: a `409` or a `404` on a turn route (a stale lease, or an
  instance that is gone) and a `409 workflow_fence_lost` of a fenced write stop
  the turn. The worker sends no `turns/fail` for it, and `run()` goes on. Before,
  the refusal of that `fail` was thrown out of `run()`. The scenarios of
  `sdk/conformance/workflow-worker` pin these rules for the TypeScript and the
  Python worker.

- Release 2 adds opt-in `WorkflowWorker({ executionReads: true })`, task-bound
  `WorkflowTurnReader`, and optional `WorkflowContext.sparql` for bounded
  SELECT/ASK. Custom contexts remain compatible without the method; feature-check
  it before use. Reads refresh credentials before first use and when the next
  read budget needs it, using monotonic elapsed time and server-issued lifetime.
  The server must return `issued_at_ms`; missing lifetime or elapsed refreshes
  fail retryably without sending a query. No query is automatically replayed.
  Named, acknowledged step outputs remain the workflow's retry-stable input;
  this does not add file/parser/import execution or snapshot retention.

- Environment selectors are trimmed and case-insensitive, including the legacy
  `stack` alias. A selector supplied with an environment API key must match that
  key's environment; a leftover selector for another environment now returns 403
  instead of being ignored. Remove it or select the authenticated environment.

- `environment` is the preferred scope option in `LbbClient`, `withScope`,
  and `graph(name, options)`. The deprecated `stack` option remains compatible;
  conflicting values fail before a request. The wire parameter stays `stack`.
- Optional `catalog` and `access` helpers organize existing graphs and issue or
  revoke scoped read tokens. `sparqlDataset` queries explicitly authorized primary
  and reference graphs with exact decimal-string epochs. These require separately
  enabled server capabilities; they add no delegated writes or automatic capacity.

- Phase 3 of the workflow engine (the server of this release):
  - `writeOwned` sends `workflow_fence` (the step's turn and token,
    `WorkflowStepContext.fence`): the server refuses a new commit of a
    worker whose lease ended (`409 workflow_fence_lost`), and a repeat of
    the effect id is a replay. It fences only a write to the turn's graph
    (`WorkflowStepContext.graph`, the worker client's graph; with a client
    that names none, the graph the write names).
  - A turn that throws `WorkflowWait(retryAtMs)`, or a step that meets
    `429 workflow_budget_exceeded` (`LbbError.retryAtMs`), fails with
    `retry_at_ms`: the turn waits and counts no attempt.
    `WorkflowHandle.wake()` ends such a wait (control action `wake`).
  - `workflows.start(definition, id, { onExhausted })`: `skip` moves a
    turn that failed for good to the history and goes on.
  - `client.workflows.named.requeue(name, { workflow_id, turn, items })`
    and `requeueFailed(client, ctx, stepKey, failed, { graph })` send the
    instances a turn could not do again later, at most 3 times.
  - `client.workflows.blobs.put(data, { workflowId })`, `get(key)`,
    `getText`, `putJson`, `getJson`: blobs of at most 8 MiB, keyed by their
    SHA-256 under the writing identity's workflow.
  - `triggeredWorkflow({ onFanIn })` handles the messages of a workflow's
    fan-in identity (`fan_in` of `named.put`); `fanInIdentity(name, id)`,
    `isFanInIdentity(id)`, `workflowOfIdentity(id)` and
    `WorkflowContext.workflowName` name them.
  - `named.put` takes `budget_usd_per_month`, `on_exhausted` and `fan_in`.
  - `lbbActivities(client).requeue(ctx, stepKey, failed, { graph })`:
    `requeueFailed` bound to the client, for the templates.
  - `lbbActivities(client).listReviews(options)` and `reviewItem(key)`:
    the review items of a workflow, and the one filed under a key with its
    evidence, so a workflow merges new evidence into its items.
- `stableHashHex(parts)`: the data plane's stable hash
  (`lbb_core::stable_hash_hex`, BLAKE3 over the parts, each followed by a
  zero byte, cut to 16 bytes). LBB's own workflows key their review items
  with it; a worker that files the same items uses it too.

## 0.28.0 (2026-10-16)

- A derivation belongs to one upload of its file.
  `client.workflows.derivations.check` names the upload of the live file
  as `content_uploaded_at`. A deleted file has no upload there, and no
  derivation. Send it back in `record`'s `content_uploaded_at`.
  Say the file was deleted since the check, or deleted and uploaded again.
  Then the record writes nothing. It throws `LbbError` 409
  `derivation_upload_changed`, which `isDerivationUploadChanged(error)`
  names. Then the run of the new upload does the work.
- `derive` sends the check's upload with its record. `DeriveResult` has
  `uploadChanged`: `true` when the file was deleted during `work`. Then
  nothing was recorded, `ran` is `false`, `outputs` are `work`'s and
  `derivation` is `null`. `DeriveResult` is now a union on
  `uploadChanged`: test it before you read `derivation`.

## 0.27.0 (2026-10-16)

- `client.files.list({ parseStatus, name })` filters the list: `parseStatus`
  (`parsed`, `unsupported`, `failed`, or `waiting` for a file without one)
  and `name` (a part of the name, in any case). The server reads the
  `Document` facts of the published generation for the page, and
  `FileList.as_of_commit_seq` names the commit it read. `limit` and
  `after` page it as they page the plain list.
- `SuggestionLinkSummary.document_name` names the file of a link review:
  the `Document`'s name for a `document` IRI, the name itself for evidence
  written before typed content.
- An upload without a type (or with `application/octet-stream`) gets the
  type the server detects: PNG, JPEG, GIF, WebP, the Office types of
  `.xlsx`, `.docx` and `.pptx`, and `text/csv`, `text/tab-separated-values`,
  `text/markdown`, `application/json` and `text/plain` for UTF-8 text with
  those names, beside the PDF it detected before.
- The starter workflow catalog (`client.workflows.starters.list()`) lists
  `rows` and `sections`, the templates your worker runs on files.
  `StarterWorkflow.media_types` names the media types of their content
  trigger, and their `watch` is `none`; their `params` are the settings of
  the template's code. Create their workflow with
  `client.workflows.named.put(trigger())`, as the template's
  `npm run setup` does: `client.workflows.starters.use` answers `400
  template_runs_in_worker` for them, and they have no Try on samples.
- `client.files.get(sha256, { deleted: true })` names the facts that cite
  a live file too (`cited_by`, at most 20): what
  `delete(sha256, { purge: true })` would retract.
- A deleted file's bytes, pages and derivations are freed after a grace
  (30 days by default), unless a fact's evidence still names the file.
  `client.files.delete(sha256, { purge: true })` also retracts those facts
  and answers `purged_edges`. `client.files.get(sha256, { deleted: true })`
  answers a deleted file until its content is freed, with `deleted_at` and
  `cited_by` (the facts that cite it, `FileCitation`). An upload of the
  same bytes during the reclaim throws `LbbError` 429
  `file_reclaim_in_progress`; retry it. The package exports
  `FileCitation`, `FileGetOptions` and `FileDeleteOptions`.
- `client.files.list({ limit, after })` reads one page of the graph's
  files, the newest upload first: `limit` is 1 to 1,000 (default 1,000),
  and the answer's `next` (`FileList.next`) is the `after` of the next
  page. A page can hold fewer than `limit` files while `next` is set.
  `client.files.counts()` (`GET /v1/files/counts`) counts the files by
  parse status over the `Document` entities of the published generation,
  with the commit it counted (`FileCounts`). The package exports
  `FileList`, `FileListOptions` and `FileCounts`.
- `client.files.get(sha256)` (`GET /v1/files/record`) reads one file's
  record from one object; a SHA-256 the graph has no file for, or a deleted
  file, answers `404 file_not_found`.
- Files of up to 1 GiB. `client.files.content(sha256, { range })` reads one
  byte range (`{ start, end }` with both bytes included, `{ start }` to the
  end, or `{ suffix }` for the last bytes) and still returns a
  `Uint8Array`. `client.files.contentStream(sha256, { range })` yields the
  bytes in chunks as they arrive, so a large file is never held whole.
  `client.files.head(sha256)` returns `{ bytes, contentType, sha256 }`
  without the bytes. A range with no byte of the file throws `LbbError`
  416 `range_not_satisfiable`; an upload above the server's limit throws
  413 `file_too_large`. `client.requestByteStream(method, path, opts)`
  streams any 2xx body.
- `client.files.upload(data, { name, language, schema })`: an upload can
  state the content's `language` (the natural language of the content, a
  BCP 47 tag such as `en` or `de-CH`, at most 64 characters) and `schema`
  (at most 256), which the file's `Document` stores. `FileRecord` gains
  `language` and `schema`. An upload also writes the file's `Content`
  (`content:<sha256>`) and the edge `HAS_CONTENT`, and the ontology gains
  `REPRESENTS`. `SuggestionLinkSummary.document` is the `Document`'s IRI
  for a link written since, and the file's name for one written before.
- The runs of a workflow: `client.workflows.named.runs(name, { before,
  limit, outcome })`, `getRun(name, runId)` (a run with its model calls)
  and `runStats(name, { hours })` read the run summaries a workflow keeps
  for 30 days (`WorkflowRunList`, `WorkflowRunDetail`, `WorkflowRunStats`).
  `client.workflows.triggered.runs(ref)`, `run(ref, runId)` and
  `runStats(ref)` read the same by starter and name, and
  `documents(ref, { q, sort, after, limit })` pages the documents of
  `documents.link` and `documents.map`.
- A `WorkflowWorker` turn names its run on each model activity call of
  `lbbActivities` (`workflow`: the identity, the turn, the run's id, and
  the `instance` option), and sends the calls' summed `usage` with the
  completion (and with a failure). The worker's code does nothing for it.
  This release needs a server that takes `workflow` and `usage`.
- `client.workflows.named.put` takes a content trigger:
  `{ content: { media_types: ["application/pdf"] } }` sends each upload of
  those media types as it is logged, without a wait for a publication, one
  content per message, routed by its SHA-256. `WorkflowTriggerResolved`
  gains `content`, and its `watch` is absent for a content trigger.
  `WorkflowMessageOrigin` gains `sha256`, `media_type` and
  `uploaded_at_ms` (an origin of kind `content`).
- `client.workflows.derivations.check(key)` and `.record(request)`
  (`/v1/workflows/derivations/*`): what one version of a workflow made of
  one content with one set of settings. `.derive(key, work, { runId })`
  checks, runs `work` when there is no derivation, and records what it
  returns.

## 0.26.0 (2026-10-14)

- `client.workflows.named` reads and writes workflows with triggers
  (`/v1/workflows/named`): `list`, `get`, `put` (your worker's workflow
  type, one `watch` trigger, `shards`, `route_by`, `window`, `batch`,
  `owns`), `run` (run now), `pause`, `delete`, and `queue` (what the
  watch has not sent yet, each item with its shard and origin, and per
  shard its message in flight and its inbox). `client.workflows.triggered`
  stays as the same workflows in their older shape.
- `WorkflowTriggerMessage` gains `origin`: the trigger, and a backfill, a
  commit range with the watched fields that changed and the requests that
  changed the instances, a run now or a schema change.
  `WorkflowMessageOrigin` gains `ontology_version`.

## 0.25.0 (2026-10-13)

- `client.evals.runAnswers({ runner, answers })` checks your own agent's
  answers to the question goldens (`POST /v1/evals/run/answers`): the
  server runs each answer's query and checks it as it checks Ask's answer.
  `client.evals.results({ runner })` reads one agent's runs.
- `SparqlTextRequest` gains `route`: with `request`, the route your app
  took (the `route` of `query.ask` in `mode: "route"`); the eval trace
  keeps it. `EvalLabelRequest` gains `route`, `EvalTrace` and `Golden`
  gain `route`, a verdict gains `route_check` (the router's pick against
  the golden's route), and `EvalResults` gains `runner`, `route_checked`
  and `route_right`. `EvalVia` gains `app`.
- `SearchRequest` gains `shown`, the app's cut (`min_score`,
  `min_relevance`, `limit`) for the eval trace of a search with `request`.
  `EvalTrace` gains `rerank` and `shown`, `Golden` and a verdict gain
  `shown`; a search trace's items hold `relevance` and `shown`.
- The step context of `WorkflowWorker` gains `progress(phase, {done,
  total, unit})`: progress in the convention the console draws as a
  Running line and a bar. It is coalesced (a phase change at once, then at
  most one write per `progressEveryMs`, 3 s by default or half the step's
  `heartbeatTimeoutMs`, and the last value when the step returns). A new
  worker option `progressEveryMs` sets the interval.
- `ctx.origin` names where the turn's message came from. `send` and
  `handle.send` take `origin`. New `workflows.inbox(id)` /
  `handle.inbox()` (`GET /v1/workflows/instances/inbox`) and
  `workflows.inboxByType(type, {version})` (`GET /v1/workflows/inbox`)
  list the messages that wait.
- `WorkflowInstance` and `WorkflowTurn` gain `progress`, and
  `WorkflowTurn` gains `origin`.
- A `writeOwned` write function gets the step's context, so it can report
  progress before the commit. `WorkflowProgressCounts` and `InboxOptions`
  are exported.

## 0.24.0 (2026-10-12)

- The starter workflow Values from text is `values.extract` (formerly
  `infer.llm`; the server still accepts the former id and answers with
  `values.extract`). The README names the project generator
  `npm create @littlebigbrain`.
- `ModelJob` gains `map` (the decisions of `documents.map`) and
  `ModelActivityFeature` gains `workflows`. The pause doc names
  `documents.map`.
- Review items group by instance (`review` workflow): a suggestion's
  `SuggestedFacts` gains `required`, the rows an accept must keep (the type
  of a new instance). `OntologyChangeSuggestionAcceptRequest` gains
  `facts`, the subset of the proposed facts to keep, each exactly as
  proposed. A suggestion gains `proposed_facts` (when a person left facts
  out) and `facts_written` (when the producer has written the facts).

## 0.23.0 (2026-10-11)

- `client.workflows.starters.try({ starter, params })` runs Try on samples
  (`POST /v1/workflows/starters/try`, SaaS mode): a new graph with the
  starter workflow's samples and the workflow on it. It is never retried.
- New `lbbActivities(client)` for the code of a workflow: `reason`,
  `decide` and `embed` call LBB's own models
  (`POST /v1/workflows/activities/*`), and `pages`, `sparql`,
  `writeOwned`, `review`, `evolve` and `ontology` wrap the routes a
  workflow reads and writes. A model call takes the request and
  `{ effectId, label }`: pass the step's `effectId`, and a step that runs
  again gets the first answer (`cached: true`) at no cost. `reason<T>`
  types the answer's `value`. A call with an effect id retries a `5xx` and
  a network failure; one without retries only a `429` the server returns
  before it runs the request. `reason` waits up to 5 minutes per attempt.
  `pages(sha256)` reads to the end of the file, 50 pages per call.
  `review({ workflow, ... })` files a suggestion with the origin
  `{ kind: "agent", id: "starter:<workflow>" }`. New
  `isActivityRefused(error)` (`422 activity_request_refused`) and
  `splitInHalves(items)` for splitting a refused request, and the types
  `LbbActivities`, `ActivityOptions`, `ActivityPagesOptions`,
  `ReasonRequest`, `ReasonResult`, `DecideRequest`, `DecideQuestion`,
  `DecideAnswer`, `DecideResult`, `EmbedRequest`, `EmbedResult` and
  `ReviewRequest`.
- `writeOwned` takes a function that returns the write: it runs inside
  the step, so the write can read inputs the turn does not save (a file's
  pages). A replayed step does not call it.
- New `workflows.starters` and `workflows.triggered` for starter workflows:
  templates a workflow is created from, and the workflows created from them
  (triggered workflows), which run when a published commit changes the
  class they watch. `workflows.starters.list()` reads the catalog
  (`GET /v1/workflows/starters`, each entry with its `group`) and
  `workflows.starters.use(request)` creates a workflow from one, or changes
  one (`PUT /v1/workflows/triggered`). `workflows.triggered.list()`,
  `get({ starter, name })`, `preview(request)`, `refresh({ starter, name })`,
  `pause({ starter, name }, paused)` and `delete({ starter, name })` call
  `/v1/workflows/triggered*`. Embeddings on classes (`search.embed`) and fit
  sources (`ontology.fit`) are triggered workflows too. `use`, `pause` and a
  preview without `propose` retry a failed call; `pause` defaults `paused`
  to `true` (pass `false` to resume); `delete` repeats the name as
  `confirm`. Also on `graph(name).workflows`. New types
  `StarterWorkflowsNamespace`, `TriggeredWorkflowsNamespace` and
  `TriggeredWorkflowRef`. Ontology starters stay `ontology.starters`.
- Developer workflows (`workflow@v1`): a triggered workflow of `workflow`
  sends the new and changed instances of a class to a workflow of your
  worker as trigger messages. `workflows.starters.use` takes its
  `workflow`, `owns` and `batch`.
- New `triggeredWorkflow({ name, version, initialState, onInstances })`
  defines the workflow that receives the messages. It checks each message
  with `parseTriggerMessage` (a message of another shape fails its turn
  without a retry), calls `onInstances(ctx, message, state)` with the typed
  `WorkflowTriggerMessage`, and keeps the state when `onInstances` returns
  none. `message.workflow` names the triggered workflow; a message stored
  with `starter` instead reads the same. The server creates the instance
  `starter.<name>` with the state `{}`, so `state` is `initialState` merged
  under the saved state: a saved key wins, and a null or empty saved state
  gives `initialState`. A handler can add to a number of `initialState`
  (`state.seen + n`) from its first turn.
- New `writeOwned(client, ctx, stepKey, write, options)`: inside the step
  `stepKey`, one `POST /v1/graph/commit` with `replace_owned` replaces the
  owned edges and fields of `write.subjects` with `write.triplets` and
  `write.entity_properties`. The step's effect id is the idempotency key, so
  a turn that runs again never writes twice. `options.graph` names the graph
  (pass `message.graph`); edges default to `skip_unchanged`. New types
  `WorkflowTriggerMessage`, `WorkflowTriggerReason`,
  `TriggeredWorkflowDefinition`, `TriggeredWorkflowTurn`, `OwnedWrite`,
  `OwnedWriteOptions` and `OwnedWriteResult`.
- New `entityRef(iri, type, name?)` and `entityIdFromIri(iri)`: the commit
  reference of an entity you know by its IRI (a trigger message's
  `instances`, a SPARQL answer). Its `key` is `ENTITY_ID_KEY_SENTINEL` and
  the entity's 32-hex id, so a commit or a `replace_owned` subject
  addresses that entity directly, a keyed one included. A namespace other
  than `ENTITY_IRI_NAMESPACE` or a malformed id throws a `RangeError`.
  `name` (default: the id) is the display name a triplet endpoint or a
  field row writes; `replace_owned` reads only the id.
- New `files` for the files of a graph: `upload(data, { name,
  contentType })` sends a `Blob`, `ArrayBuffer` or `Uint8Array` as the raw
  body of `POST /v1/files` (the same bytes again change nothing, so a failed
  call is retried); `list()`, `content(sha256)` (the bytes, a
  `Uint8Array`), `pages(sha256, { from, to })` (the parsed lines and words
  with their boxes) and `delete(sha256)` (repeats the SHA-256 as `confirm`)
  call `/v1/files*`. Also on `graph(name).files`. New types
  `FilesNamespace`, `FileRecord`, `FilePages`, `FileBody`, `BlobLike`,
  `FileUploadOptions` and `FilePagesOptions`.
- `RequestOptions` gains `responseType: "bytes"`, which returns a 2xx body
  as a `Uint8Array`; a `FetchLike` response may carry `arrayBuffer()`.
- `commit` and `graph(name).facts.create` send `replace_owned` and return
  `owned`; `ontology.suggestions.create` sends `facts`, and an accepted
  suggestion returns `facts_commit` (the request types come from the
  contract).
- `query.names` responses carry `index_complete`, `index_classes_read` and
  `index_gaps` (new types `QueryNamesIndexGap` and `QueryNamesGapReason`):
  whether the name index read every class in full, and the classes it did
  not, with the reason. The index reads people and organizations first.

## 0.22.0 (2026-10-08)

- The `ModelJob` type gains `ask`: the checked answer of one question
  (model checks and the call log, #1107).
- New `models.trials` and `models.switches`: test another model on a use of
  a model on the graph (`ask`, `route`, `rerank`, `fit`, `label`) against
  the ground truth of its checked calls, then switch the use to it.
  `trials.options`, `create`, `list`, `get`, `call` and `stop` call
  `/v1/models/trials*`; `trials.wait(id, { until, onUpdate, timeoutMs })`
  reads the trial until it compared the checked calls (or ended).
  `switches.create({ trial })`, `list` and `revert(job)` call
  `/v1/models/switches*`. Also on `graph(name).models`. New type aliases
  `ModelTrial`, `ModelTrialReport`, `ModelTrialModel`, `ModelSwitch` and
  `ModelJob`.
- New `ontology.fitSources` for fit from text: `list`, `get`, `declare`,
  `preview`, `refresh` and `delete` call `/v1/ontology/fit-sources*`. A fit
  source names the properties of a class that hold text (transcripts,
  documents); the server reads every instance and files ontology change
  suggestions with verified quotes. `preview({ ..., propose: true })` runs
  the models on up to 3 instances without filing anything. New types
  `FitSource*` and `FitProposal*`.
- `query.ask` returns `chart`: how to draw `rows` (`kind` `bar`, `line`,
  `scatter` or `table`, and the columns `x`, `y` and `series`), or `null`.
  The server checked the hint against the rows. New types
  `QueryAnswerChart` and `QueryAnswerChartKind`; `QueryAnswer` has `chart`,
  and so does the stream's `answer` event.

## 0.21.0 (2026-10-06)

Breaking: the server moved questions to `POST /v1/query/ask` and removed the
one-shot rewrite. `POST /v1/query/rewrite` answers 404. Every question now
runs the server's answer loop.

- Remove `query.rewrite` and `query.rewriteStream`. Use
  `query.ask(question, options)` and `query.askStream(question, options)`.
  Both call `POST /v1/query/ask`.
- `query.ask` answers in plain words by default. The model runs queries in a
  bounded loop, reads their rows, and answers. The result holds `answer` (the
  text, or `null` when the loop stopped first), `citations` (IRIs from the
  rows the loop read) and `steps`. `query` and `rows` are the query whose
  rows hold the answer.
- `mode` takes `"answer"` (the default) or `"route"`. `"route"` returns only
  the kind of question, from the router model. The `"rewrite"` mode is gone.
- Remove the `previous` option of `query.ask`: the loop corrects its own
  queries. The server answers `run`, `previous` and `mode: "rewrite"` with
  `400 invalid_ask_request`, which replaces `invalid_rewrite_request`.
- Rename `QueryAskResult.rewrite` to `QueryAskResult.response`.
- `query.ask` takes `includeGrounding`. The response then holds the graph
  description the models read, in `grounding.text`.
- Add `query.askStream(question, options)` with the options of `ask`. It
  yields `grounding`, `route`, a `step` per tool call, `answer`, and last
  `done` with the whole response. A second `route` comes when the loop chose
  another route. An `error` event throws the same `LbbError` as `ask`. The
  `query`, `run`, `rows` and `repair` events are gone.
- Rename the type `QueryRewriteStreamEvent` to `QueryAskStreamEvent`.
- `QueryRewriteHistory` loses `before` and `after`, and gains `key`,
  `changed` and `totals`. A comparison comes from the loop's `compare` step:
  `added`, `removed` and `changed` hold what differs, and
  `query.as_of_commit_seq` is the later point. `result` is absent for a
  comparison.
- The generated types drop `QueryRewriteStep`, `QueryRewritePoint`,
  `QueryRewriteQueryEvent`, `QueryRewriteRunEvent`, `QueryRewriteRowsEvent`
  and `QueryRewriteRepairEvent`. New types: `QueryAnswer`, `QueryAnswerStep`,
  `QueryAnswerTool`, `QueryAnswerStepEvent`. `QueryRewriteMode` is `answer` or
  `route`. `ModelJob` gains `answer`, the turns of the loop in the model call
  log. A `compare` step's `rows` counts the entries that differ.
- To run your own loop instead, use the four tools below with `query.sparql`.
- Add four tools for an app's own agent, none of which calls a model:
  `query.names({ text, limit })` (`POST /v1/query/names`) finds the entities
  a text names, with the candidates of each name, the one to prefer first;
  `query.describe({ question, classes, properties })`
  (`POST /v1/query/describe`) describes the classes and properties a
  question needs, with how many sampled instances hold each property and the
  values of small classes; `query.commitAt({ date } | { moment })`
  (`GET /v1/graph/commit-at`) finds the commit of a date; and
  `query.compare({ query, before, after, key })` (`POST /v1/query/compare`)
  runs one `SELECT` at two points and pairs the rows into `added`, `removed`
  and `changed`, with `totals` and a `cursor` for the next page.
- Evals ask a question again through the answer loop. The generated
  `EvalAskInput` drops `previous` and gains `timeline`. `EvalTrace` and
  `EvalVerdictDetail` gain `reply`: the loop's answer in words and the IRIs
  it cites (`QueryAnswer`).

## 0.20.0 (2026-10-05)

- The `search` report of a SPARQL query gains `rerank` and
  `timings.relevance_ms`, for a query with `search:rerank true`.
- Add `query.rewriteStream(body, opts)`. It sends `POST /v1/query/rewrite`
  with `Accept: text/event-stream` and yields one event per step: `grounding`,
  `route`, `query`, `run`, `rows` and `repair`. The last event, `done`, holds
  the same response as `query.rewrite`. The type of an event is
  `QueryRewriteStreamEvent`.
- An `error` event throws the same `LbbError` as `query.rewrite`. An error
  before the stream starts throws as `query.rewrite` does. The client never
  retries a stream, and it skips event names it does not know.
- Abort `opts.signal` to stop the request and the server's work. Leaving the
  loop early closes the response too. `timeoutMs` bounds the whole stream.
- A body that ends before `done` or `error` throws an error. A server without
  streams answers with JSON, and the stream then yields only `done`.
- Add `requestEventStream(method, path, opts)`, the low-level call that yields
  the server-sent events of one request. `FetchLike` responses may carry
  `body`, the stream it reads.
- `query.ask(question, { anchor })` sends entity IRIs the user picked, at
  most 10. The server reads each one, and the query uses the IRIs directly
  instead of matching their names.
- `query.ask` returns `linked`: the names of the question the server linked
  to entities (`text`, `iri`, `label`, `class`, `score`, `by`), for a "Did you
  mean …?". It also returns `anchors`, what the server read about each
  anchored IRI, with a `note` when an IRI is not in the graph.
- The generated types add `QueryRewriteRequest.anchor`,
  `QueryRewriteResponse.linked` and `anchors`, `QueryRewriteLink`,
  `QueryRewriteAnchor`, `QueryLinkMethod`, `grounding.names`, and
  `timings.link_ms` and `anchor_ms`.
- Add `query.rewriteProfile()` and `query.setRewriteProfile(body, { dryRun })`
  for the graph's rewrite profile: notes and up to 20 worked examples the
  rewriter reads for every question. Pass the `version` you read as
  `expected_version`; when another write came first, the call throws
  `409 conflict`.
- The `grounding` of a rewrite gains `focus_classes`, `focus_properties` and
  `profile_version`.
- The `search` report of a SPARQL query gains `rerank` and
  `timings.relevance_ms`, for a query with `search:rerank true`.
- `query.ask(question, { timeline })` sends dated points that stand for the
  graph's commits (`{ date, as_of_commit_seq, label? }`, at most 200). A
  history question about a date then reads the commit of the latest point on
  or before it. Without a timeline the server reads the last commit written
  by the end of that day. `query.rewrite` takes `timeline` in its body.
- `query.ask` returns `history`: the date, the commit it resolved to
  (`as_of_commit_seq`) and how (`resolved_by`). A question that asks what
  changed runs at both points: `history.before` and `history.after` hold the
  two runs, and `history.added` and `history.removed` the rows that differ.
- The generated types add `QueryRewriteRequest.timeline`,
  `QueryRewriteTimelinePoint`, the new `QueryRewriteHistory` fields,
  `QueryHistoryResolution`, `QueryRewriteTerm`, and `point` on the `run`
  event (`QueryRewritePoint`).

## 0.19.0 (2026-10-04)

Adds the server features the client did not cover yet, questions in plain
words (the server turns a question into a SPARQL query), and the search
rerank.

- Parsed SPARQL results (`sparqlRows`, `query.sparql`, `parseSparqlResults`)
  gain `search`, `traceId`, `rowPage` and `nextCursor`. `search` reports how a
  `search:similarTo` pattern in the query ran: the plan, the hits asked for and
  bound, `complete` and the lag of the vectors. `traceId` names the eval trace
  of a query sent with `request`. Each field is present only when the server
  sends it.
- Add `query.update(text, opts)` for SPARQL Update on the `/update` endpoint.
  The server accepts `INSERT DATA`. The client sends an idempotency key, so a
  retry replays the write.
- Add `ontology.drafts` with `create()`, `get()`, `validate()`, `promote()`
  and `reject()` for the `/v1/ontology/drafts` routes. `promote()` sends an
  idempotency key.
- Add `trainSubmit(body, { idempotencyKey })` and `trainJob(jobId)` for the
  durable trainer jobs at `/v1/models/train-jobs`.
- Remove the deprecated `asOf` option of `entityDetail` and
  `entities.detail`. The server answers a valid-time `as_of` with 400. Use
  `asOfCommitSeq` to read a record at a past commit.
- `embeddings.search()` takes `rerank`: `true` orders the best hits by the
  managed rerank model (TypeSafe's Jev), and each hit carries its
  `relevance`; `false` keeps the similarity order. Without it the graph's
  search setting decides. The response has a `rerank` report.
- Add `embeddings.searchSettings()` and `setSearchSettings({ rerank })` for
  `GET` and `PUT /v1/search/settings`: rerank every search of the graph, or
  none.
- Add `query.rewrite(body, { consistency })` for `POST /v1/query/rewrite`. A
  router model selects the kind of query, and a rewriter model writes it from
  a description of the graph. With `run: true` the server also runs the query
  and returns the rows in `result`. Each call uses model tokens, so the client
  does not retry a failed call unless `retry` is set.
- Add `query.ask(question, options)`. It calls `rewrite` with `run: true` and
  returns the route, the query, the rationale, the parsed `rows` and `vars`,
  the `boolean` of an `ASK` query, the `snapshot`, the `error`, the eval
  `traceId`, and the whole `rewrite` response. Add the `QueryAskOptions` and
  `QueryAskResult` types.
- Add `checks` (also on `graph(name)`) for the model checks of a graph:
  `calls()` and `call(id)` read the log of the model calls LBB makes for its
  own work, `checkCall(id)` asks the judge to check one call now, `list()`
  reads a month of checks, `review(id, body)` agrees with the judge or
  corrects it, `summary()` sums a month per job and model, and `export()`
  returns a month of checks as parsed JSON lines. `checkCall` spends the
  platform's judge budget, so the client does not retry a failed call unless
  `retry` is set. Add the `ModelCallListOptions`, `ModelCheckListOptions` and
  `ModelCheckExportLine` types.
- A response of type `application/x-ndjson` parses to a list of the lines'
  values.
- `embeddings.setSearchSettings()` documents the merged request of
  `PUT /v1/search/settings`: `rerank`, `rerank_depth`, `blend` and
  `probe_factor`. A field left out keeps its value, and `null` sets it back
  to its default.
- Add `embeddings.searchTuning` with `start()`, `list()`, `get(id)` and
  `apply(id)` for the `/v1/search/tuning` routes. A session runs the graph's
  own searches with other settings and proposes the best. `start()` spends
  the judge budget and is not retried unless `retry` is set; `apply()` sets
  the same settings again on a retry.

## 0.18.0 (2026-10-03)

Adds `client.integrations`: hosted integrations for a developer's end
customers, one graph per customer, with Google Drive among the connectors.

- Add the `integrationsUrl` option, `https://api.littlebigbrain.com` by
  default. The integrations routes take the client's `apiKey`.
- Add `integrations.connectors()`, `create()`, `list()`, `get()`,
  `setCredentials()`, `setSettings()`, `sync()`, `pause()`, `resume()`,
  `delete()` and `erase()` for the `/v1/integrations/*` routes of
  `contracts/integrations-openapi.json`. `sync()` sends an `Idempotency-Key`;
  without `idempotencyKey` it makes one per call, so its retries queue one
  sync.
- Add `integrations.suggestions()`, `accept()` and `dismiss()` for a
  connection's ontology suggestions on the environment endpoint. `accept()` with
  `sync: true` then sends the connection a sync under the message id
  `sync-after-<suggestion id>`.
- `LbbError` reads the integrations API's error body: `code`, the message and
  `details`. `retryAfterSeconds` comes from the `Retry-After` header when the
  body gives no wait.
- Add `googleDrive.authorizeUrl()` and `googleDrive.exchangeCode()`: the
  Google consent URL and the code exchange a developer's server runs before
  it creates a `google_drive` connection. The exchange returns the
  connection's `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
  `GOOGLE_REFRESH_TOKEN`, and fails with a `GoogleOAuthError`.

## 0.17.0 (2026-10-02)

Adds the ontology starters (`crm`, `documents`, `work`).

- Add `ontology.starters` with `list()`, `get(id)`,
  `apply(id, { dryRun, expectedOntologyVersion })` and `update(id)` for the
  `/v1/ontology/starters` routes. A starter is a versioned base ontology
  (`crm`, `documents`, `work`); `list` and `get` answer for a graph that does
  not exist yet. Add the generated `OntologyStarter*` types.
- Add `starters`: the starters' classes, properties, relations and
  competency questions as typed constants with their SPARQL IRIs, for example
  `starters.crm.classes.Organization.iri` and
  `starters.crm.relations.WORKS_AT.inverseIri`.
- A suggestion's `change` holds up to 128 operations (was 64).
- `LbbError.details` holds the per-item reasons of a refusal, for example
  the `conflicts` of `409 starter_conflict`.

## 0.16.0 (2026-10-02)

Breaking removal of `ontology.induce` and `induceOntology`, whose route is
removed from the server.

- A workflow value JSON cannot hold (`undefined`, a function, a symbol, a
  bigint, a non-finite number) still fails the turn for good, and the error
  now says where it is: `state`, `result`, `continuation`, `message`,
  `signal "<name>"` or `step "<key>"`, with the path to the field, such as
  `continuation.message.full is undefined`.
- Add `modelActivity({ month })` for `GET /v1/models/activity`. It reads what
  each managed model did for the environment in one month (`yyyy-mm`, UTC; the
  current month by default). The answer holds totals, rows by day and rows
  by graph per feature and model, the months with activity, and the model
  each feature uses now. Add the generated `ModelActivityResponse` types.
- `WorkflowInstance` gains `history_pruned_through`: turns up to it were
  removed by the server's history retention. Reading one answers 404, and a
  message id whose turn was removed is admitted again as a new message.
- Add `workflows.deleteInstance(id)` for `POST /v1/workflows/instances/delete`.
  It deletes a message workflow instance with its turns and history and
  answers `{ deleted }`.
- Add the `profile` option to `query.sparql` and `query.sparqlRaw` (and the
  `profile` body field on `SparqlTextRequest` and `SparqlSelectRequest`). A
  profiled answer carries `profile`: timings, reads, plan counters and the
  join order with estimates. `SparqlResults.profile` holds it.
- Add `plannerStats({ cursor, limit })` and `graph(name).plannerStats()` for
  `GET /v1/graph/planner-stats`, and the generated `PlannerStatsResponse` and
  `SparqlQueryProfile` types.
- Add `ontology.suggestions` with `list`, `get`, `create`, `validate`,
  `accept`, `dismiss`, `supersede` and `comment` for the
  `/v1/ontology/suggestions` routes. Integrations, agents and people file
  ontology change suggestions; a person accepts or dismisses them.
  `accept` takes `change_sources` with an edited change.
- Remove `ontology.induce` and `induceOntology`, and the generated types
  `OntologyInduceRequest`, `OntologyInduceResponse`, `OntologySuggestion`
  and `OntologySuggestionKind`. The route answered `429` on every graph and
  is removed from the server.

## 0.15.0 (2026-09-26)

Breaking removal of the Base-family reads. Their routes answered
`429 ingest_busy` on every graph. No publication job writes the Base read root
they need. The server now answers 404 and names the replacement.

- Remove `currentState`, `history`, `transitions`, and `why`. Read the graph
  at a past commit with `sparqlText({ query, as_of_commit_seq })`.
- Remove `entityNeighborhood`, `entityMetadata`, and `entities.get`. Use
  `entityDetail` or `entities.detail`. It returns the entity with its
  attributes and relationships.
- Remove `entityTypeSample` and `entities.sample`. Page class members with
  SPARQL.
- Remove the generated types of those routes. Also remove the types of
  `/v1/graph/changes` and `/v1/query/conflicts`, which are gone too.

Added:

- `SparqlResults` has a new `snapshot` field, and `sparqlRows` and
  `parseSparqlResults` fill it. For an eventual or pinned read,
  `snapshot.served_at_seq` is the commit the rows came from. A plain strong
  read returns `snapshot: null`.
- `sparqlText` and `sparqlRows` retry a retryable `429` within the retry
  budget. A read right after a write with `minIndexedSeq` now waits for
  `read_your_writes_pending` to clear. A `5xx` or a network failure is not
  retried, because the query could run twice.
- `CallOptions.retry` accepts `"rate_limited"`, which retries only a retryable
  `429`.
- The type of `entity_properties[].properties` accepts the flat
  `{ field: value }` map as well as the `{ field, value }` list. The server
  always decoded both shapes, but a flat map failed strict type checks. New
  generated types: `PropertiesInput` and `FlatPropertyValue`, a boolean,
  number, string, or array of numbers or strings.
- `SchemaBundleView` has a new `shapes` field: the active SHACL shapes as the
  validator parsed them. New generated types: `SchemaShapeView`,
  `SchemaShapeTarget`, and `SchemaShapeConstraint`.
- `ontology.conformance()` accepts `limit`, the number of result rows to
  return (server default 200, maximum 2,000).

## 0.14.0 (2026-09-25)

Breaking removal of branches, observe, and planner training. Every graph has
one line of history.

- Remove the `branch` option from `LbbClient`, `graph(name, opts)`, and
  `withScope`. A client is scoped by graph only.
- Remove `createBranch`, `mergeBranch`, `deleteBranch`, and `observe`, and the
  `branch()` and `deleteBranch()` methods of the graph namespace.
- Remove `plannerDataset`, `plannerPreferenceDataset`, and `promotePlanner`.
  The server no longer trains the planner.
- Remove the generated planner training types and the `planner` field of
  `ModelServingDefaults`.

Added:

- `sparqlText` accepts a `cursor` and returns `next_cursor` for
  snapshot-bound pagination of an indexed, ordered `LIMIT` query.

## 0.13.2 (2026-09-24)

- Add the `embeddings` namespace to preview and configure embeddings, change
  models, and search by meaning with class and relationship filters.
- Add the `evals` namespace for query traces, result labels, saved evaluation
  queries, and evaluation runs. Expose managed model settings with
  `managedModels()`.
- Refresh generated request and response types, including query trace IDs and
  commit selectors used by the MCP server.
- Rewrite the README with a complete RDF import and relationship query, expected
  output, commit replay, and links to the current guides.

## 0.13.1 (2026-09-18)

- Expose non-mutating schema publication and ontology evolution previews
  through `schema.publish(..., { dryRun: true })` and
  `ontology.evolve(..., { dryRun: true })`.
- Refresh generated schema contracts with publication preview and SHACL write
  enforcement results.

## 0.13.0 (2026-08-31)

Additive release covering the schema-observability surface that landed since
0.12.0.

- New `schemaSummary()`: the compact observed RDF schema attached to the
  immutable published base (`GET /v1/graph/schema-summary`), with class
  populations, resource- and literal-valued predicate counts
  (`resource_predicate_counts` / `literal_predicate_counts`; the literal field
  is `null` until a summary artifact written by a current server exists), and
  bounded OWL/RDFS statements.
- New `publicationStatus()` and `waitForPublished(targetSeq)`: the automatic
  RDF publication lifecycle (`PublicationStatusResponse`), available before
  the first generation exists, and a bounded poll until background
  reconciliation folds a commit into the published base.
- New `importRdfMany()`: multi-document RDF import in one call.
- Ontology and schema views carry each class's frozen `stable_id`, canonical
  query `iri`, and direct `super_types`; the evolve surface gains
  `AddSuperTypesOp`; ontology define accepts `dry_run`.
- Server side, defining Turtle/RDF/JSON-LD ontologies now imports
  `owl:DatatypeProperty` declarations as typed property fields instead of
  relations spanning every class. No client change is needed; `property_defs`
  simply carries the imported fields.

## 0.12.0 (2026-08-24)

Breaking removal of request-time SHACL models that had no supported client or
server operation.

- Remove `ShaclQueryRequest`, `ShaclNodeShape`, `ShaclValidationReport`,
  `ShaclViolation`, and the other retired `Shacl*` generated schema types.
- Publish RDF SHACL shapes with `schemaPublish`, then inspect the durable audit
  with `ontologyConformance`. There is no one-shot `/v1/query/shacl` route.

## 0.11.1 (2026-08-22)

- `createGraph` now creates the scoped graph with an empty ontology. The
  built-in AI-context vocabulary is opt-in through `ontologyDefine` with
  `merge_default: true`.
- `ontologyDefine` is safe to rerun on an existing graph: identical definitions
  are no-ops, additive differences are applied, and its response reports
  `graph_created`, `changed`, and the applied `changes`.
- Treat an absent first published generation as normal asynchronous build
  progress instead of retrying the metadata request until the generic retry
  budget is exhausted.
- Give publication waiters their own explicit deadline and continue through
  retryable metadata responses, including `429`, without multiplying nested
  retry loops.
- Determine readiness from the published generation and served RDF watermark,
  so RDF-only production deployments do not wait for removed search families.

## 0.11.0 (2026-08-21)

Breaking removal of every non-SPARQL query surface. The server now serves
SPARQL as its only query surface, so the client keeps only the SPARQL methods.

- Remove the search family: `search.hybrid`, `search.multi`, `search.fullText`,
  `search.vector`, `graphSearch`, `multiSearch`, `fullTextSearch`,
  `embeddingSearch`, `suggest`, `resolveTerm`, and `vocabExport`.
- Remove the managed embedding family from both `LbbClient` and
  `graph(...)`: `embeddingConfig`, `embeddingModels`, `setEmbeddingModel`,
  `setEmbeddingConfig`, `submitEmbeddingBackfill`, `embeddingBackfillJob`,
  `cancelEmbeddingBackfill`, `backfillEmbeddings`, and `promoteEmbedding`.
- Remove `decode`, `groundability`, `analytics`, and `query.analytics`.
- Remove the whole `context` namespace (`suggest`, `resolve`, `decode`,
  `groundability`) and the exported `ContextNamespace` class.
- Remove the `HybridSearchOptions` option type and the `SearchRequest`,
  `SearchResponse`, and `SearchResult` type aliases.
- Keep `query.structured`, `query.sparql`, `query.sparqlRaw`, `sparql`,
  `sparqlText`, and `sparqlRows`. Keep the temporal reads (`currentState`,
  `history`, `transitions`, `why`), the entity reads, relevance feedback, and
  every write, ontology, schema, branch, and operations surface.

## 0.10.0 (2026-08-21)

Breaking removal of the standalone graph-traversal surface.

- Remove `traverse`, `semanticTraverse`, and their request/response models.
- Entity neighborhoods and class samples now read the published Base family.
- Use SPARQL 1.1 property paths for exact multi-hop graph queries; semantic
  search continues to expose bounded graph-path evidence internally.

RDF import.

- `importRdf`'s server-side `batch` default changed from 1,000 statements to the
  1,000,000 cap — one internal commit per fully-buffered request. Pass an
  explicit `batch` to opt back into smaller internal commits.
- `importRdf` accepts `build`; pass `build: false` on every chunk except the
  last of a chunked bulk stream to defer the published-generation enqueue so the
  derived families build once at the final head.
- Drop the phantom `publish` query param from the generated import operations —
  the server never read it.

## 0.9.1

- `submitImport` now rejects an empty iterable before issuing the import POST,
  so a producer bug cannot create an opaque empty-upload server failure.
- The one-record preflight preserves streaming and one-shot iterator semantics.

## 0.9.0

Durable, asynchronous NDJSON imports.

- `submitImport` streams sync or async iterable input without constructing one
  complete body and requires an explicit idempotency key.
- `getImportJob`, `cancelImportJob`, and `waitForImportJob` expose durable
  grouped-commit progress and terminal state.
- Durable methods require the server's `durable_import_jobs_v1` capability and
  never silently fall back to the synchronous import route.

## 0.8.1

Adjacency-backed Explorer reads now report the coherent adjacency coverage
watermark instead of failing while a published run trails graph head. The
generated `SnapshotView` contract documents `stale_reason:
"adjacency_coverage"` and the append-safe WAL-prefix semantics.

## 0.8.0

Eventual-by-default read consistency and the read-your-writes floor.

### ⚠️ Behavior change — default read consistency is now `eventual`

The server's default read consistency flipped from `strong` to `eventual`
(server-side change; this SDK forwards `consistency` unchanged). A read that
does not specify `consistency` now serves the last **published** index/dataset
state at its watermark (surfaced on `snapshot.served_at_seq` with
`stale_reason: "eventual_consistency"`) rather than folding the un-indexed WAL
tail up to head. **Code that relied on the implicit `strong` default for
read-after-write must either pass `strong` explicitly or — preferably — use the
new `minIndexedSeq` floor below.**

### Read-your-writes floor (`minIndexedSeq`)

- Read methods on the `search`, `query`, and summary surfaces accept
  `consistency` and `minIndexedSeq` options (camelCase; forwarded as
  `consistency` / `min_indexed_seq`). Take the committed sequence a write
  returned and read with `minIndexedSeq` set to it:

  ```ts
  const { commitSeq } = await client.commit(triplets);
  const rows = await client.query.sparql(
    { query: "SELECT ?s ?p ?o WHERE { ?s ?p ?o }" },
    { minIndexedSeq: commitSeq },
  );
  ```

  Under the eventual default, a floor not yet covered by published state throws
  a retryable `read_your_writes_pending` `429` (with `Retry-After`) so a sync
  pipeline can poll for its own write instead of reading a stale answer.
- **Committed-sequence surfacing.** `commit`, `commitDryRun`, `import`, and
  `importRdf` results now carry a convenience `commitSeq` alongside the raw
  response fields, so the write→floor→read loop reads naturally.
- **Client-level default.** `new LbbClient({ …, defaultConsistency: "strong" })`
  sets the consistency used when a call omits it (and is carried across
  `withScope`); a per-call `consistency` still wins.

## 0.6.1

Composite environment endpoints: hosted environments are addressed by their own
`endpoint_url`, and a misroute is surfaced with actionable guidance instead of
being retried away.

### Endpoints

- **`baseUrl` is required.** For hosted use it must be the exact `endpoint_url`
  shown on the environment's Connect page
  (`https://<tenant-short-id>--<environment-slug>.db.eu.littlebigbrain.com`). Graph and
  branch stay client scope parameters; they are not encoded in the hostname. An
  empty `baseUrl` now throws at construction instead of silently defaulting.
- **Actionable routing hints.** `LbbError.endpointHint` carries copy-paste
  guidance for the composite-endpoint error codes `stack_endpoint_required`
  (HTTP `421`) and `stack_endpoint_mismatch` (HTTP `403`).

### Retry behavior

- **`421`/`403` are terminal.** Misdirection (`421`) and authorization (`403`)
  failures surface immediately — they were never retryable by status (only
  `429`/`5xx` are), and a test now pins that so the actionable `endpointHint` is
  never masked by retries.

## 0.6.0

Honest, deadline-bounded retries — so server-side backpressure stays invisible
to your code under sustained overload, not just a single blip.

### Server contract

- **Pressure ⇒ 429.** The server now returns `429` for every retryable
  pressure/throttle class, including the graph-scoped `ingest_busy` code (WAL
  backpressure, commit contention, busy full build) that previously came back as
  `503`. `storage_degraded` (a genuine storage-dependency outage) stays `503`.
  The client already retried both `429` and `5xx`, so this is **not
  wire-breaking** — existing retry behavior is unchanged.

### Retry behavior

- **Honors the server's typed body verdict.** A terminal error marked
  `retryable: false` in the body (e.g. an exhausted quota) is now surfaced
  immediately instead of being retried, and the body's `retry_after_seconds`
  hint is used for the backoff when no `Retry-After` header is present.
- **Full-jitter exponential backoff** (`fullJitterBackoffMs`) replaces the old
  linear delay, so many clients recovering from one outage no longer retry in
  lockstep.
- **Deadline-based retry budget.** New `retryBudgetMs` (default `60_000`, also a
  per-request `CallOptions` override) is the binding limit: idempotent requests
  keep retrying until the budget elapses, so a multi-second advertised
  `Retry-After` window is honored. `maxRetries` remains a secondary cap and its
  default is raised `2 → 6`.
- **Naked load-balancer `5xx`** (a bare `502/503/504` with an HTML body and no
  error envelope) is explicitly treated as a transient, retryable
  server-busy-equivalent with backoff.
- **Absorbed retries are observable.** New optional `onRetry` client callback
  receives an `LbbRetryEvent` (`attempt`, `status`, `errorCode`, `delayMs`,
  `elapsedMs`) before each backoff sleep; `onResponse` and `RawLbbResponse`
  continue to report final `attempts` / `retryCount` / `elapsedMs`.

All additions are backward-compatible: new optional options (`retryBudgetMs`,
`onRetry`) and a new exported `LbbRetryEvent` type. `retryDelayForAttempt` (an
internal helper, never part of the documented surface) is replaced by
`retryDelayMs` + `fullJitterBackoffMs`.
