# @littlebigbrain/client

TypeScript client for [little big brain](https://littlebigbrain.com), a search
platform for AI applications such as chatbots, search tools, and agents.
Load facts, query their relationships, and keep the data version behind an answer
so you can check it later.

The client has no runtime dependencies and includes generated request and response
types. It uses `fetch` and supports Node.js 18+, browsers, and edge workers.
Keep environment API keys on your server or local machine, outside browser bundles.

[Documentation](https://docs.littlebigbrain.com/sdks/typescript/) ·
[Quickstart](https://docs.littlebigbrain.com/start/quickstart/) ·
[Issues](https://github.com/littlebigbrains/lbb-typescript/issues)

## Install

```sh
npm install @littlebigbrain/client
```

## Load facts and run a query

Create an environment in the [console](https://cloud.littlebigbrain.com) and open
**Connect**. Copy its complete endpoint and an environment API key:

```sh
export LBB_URL="https://<your-complete-environment-host>"
export LBB_API_KEY="<your-environment-api-key>"
```

This example creates a graph named `quickstart` on its first write. It stores
three facts: a service writes to a database, and each has a label. The data uses
Resource Description Framework (RDF), where each line names a subject, a
relationship, and a value or another record. SPARQL is the query language for
those facts.

Save as `quickstart.mts`, then run `npx tsx quickstart.mts`:

```ts
import { LbbClient } from "@littlebigbrain/client";

const lbb = new LbbClient({
  baseUrl: process.env.LBB_URL!,
  apiKey: process.env.LBB_API_KEY!,
  graph: "quickstart",
});

const facts = `
<https://example.org/auth-service> <https://example.org/writesTo> <https://example.org/user-db> .
<https://example.org/auth-service> <http://www.w3.org/2000/01/rdf-schema#label> "Auth Service" .
<https://example.org/user-db> <http://www.w3.org/2000/01/rdf-schema#label> "User Database" .
`;

const imported = await lbb.graph("quickstart").facts.importRdf(facts, {
  format: "ntriples",
  idempotencyKey: "sdk-quickstart-v1",
});
const commitSeq = imported.committed_commit_seq;
if (commitSeq == null) throw new Error("The import did not return a commit sequence.");

const query = `
  SELECT ?service ?database WHERE {
    ?s <https://example.org/writesTo> ?db .
    ?s <http://www.w3.org/2000/01/rdf-schema#label> ?service .
    ?db <http://www.w3.org/2000/01/rdf-schema#label> ?database .
  } ORDER BY ?service ?database LIMIT 10
`;

const { rows } = await lbb.sparqlRows(
  { query },
  { consistency: "strong", minIndexedSeq: commitSeq },
);

for (const row of rows) console.log(`${row.service} -> ${row.database}`);
```

On a fresh graph, this prints:

```text
Auth Service -> User Database
```

The query follows the stored relationship between the service and database.
`consistency: "strong"` makes the new facts available to this read without
waiting for a background index job. Reads default to eventual consistency, so
omit this option only when an earlier version is acceptable.

The idempotency key makes repeating the same import safe. Use a new key if you
change the data.

## Read the same version again

Run the query at the commit returned by the import:

```ts
const replay = await lbb.sparqlRows({
  query,
  as_of_commit_seq: commitSeq,
});
console.log(replay.rows);
```

Save the query, its options, and the commit sequence with any answer you need to
check later. See [history and replay](https://docs.littlebigbrain.com/guides/time-travel-audit/)
for retention and evidence handling.

## Ask a question in plain words

`query.ask` answers a question about the graph in plain words. A router model
picks the kind of question. A reasoning model then runs queries in a loop,
reads their rows, and answers. The loop is bounded: a question takes about
8 s.

```ts
const result = await lbb.query.ask(
  "Which services write to the user database?",
  { context: "Services and databases of the platform team." },
);

console.log(result.answer);
console.log(result.citations); // the IRIs the answer names
for (const row of result.rows) console.log(row);
```

`citations` holds the IRIs the answer names; each one is in the rows the loop
read. `steps` lists the tool calls of the loop. `query` is the query whose rows
hold the answer, and `rows` hold its rows. `traceId` names the eval
trace of those rows, so you can label them. When the loop runs out of time,
`answer` is `null`, `error` says why, and `rows` hold the best rows it read.

`chart` says how to draw `rows`, or is `null`: `kind` is `bar`, `line`,
`scatter` or `table`, and `x`, `y` and `series` name columns of the rows. The
server checked the hint: the columns exist, and `y` holds numbers for `bar`
and `line` (`x` and `y` for `scatter`). `title`, `x_label` and `y_label`, when
present, are plain words for the reader, such as "Career h-index". Draw them
instead of the column names.

```ts
if (result.chart?.kind === "bar") {
  const { x, y } = result.chart;
  drawBars(result.rows.map((row) => [row[x!], Number(row[y!])]));
}
```

`{ mode: "route" }` returns only the kind of question, in about 0.25 s. No
query runs. Each call uses model tokens, so the client does not retry a failed
call.

The graph can keep notes and worked examples that the model reads for every
question. Store them with `query.setRewriteProfile({ notes, examples,
expected_version })` and read them with `query.rewriteProfile()`. A call's
`context` still adds notes for that call.

The server finds the names in the question ("Quelmann", "TU Dresden") in the
graph, and the queries use the IRIs it found. `result.linked` lists them, so
you can show "Did you mean …?". When the user has a record open, pass its IRI
in `anchor` (`{ anchor: [iri] }`, at most 10).

A question about a date ("Which findings were open on 18 June?") reads the
last commit written by the end of that day. `result.history` names the commit
and how the server found it. When your commits stand for other dates (a
demo's milestones, an import of old records), pass `timeline`:
`{ timeline: [{ date: "2026-06-18", as_of_commit_seq: 5, label: "Addendum" }] }`.
A question that asks what changed compares two points.
`result.history.added`, `removed` and `changed` hold what differs, and
`result.history.totals` counts each list. `query` is then the compared query,
read at the later point.

### Show progress

`query.askStream` takes the same arguments and yields an event for each stage.
The last event, `done`, holds the whole response.

```ts
const controller = new AbortController();
for await (const event of lbb.query.askStream(
  "Which services write to the user database?",
  { signal: controller.signal },
)) {
  if (event.event === "route") console.log("route", event.data.kind);
  if (event.event === "step") console.log(event.data.tool, event.data.rows);
  if (event.event === "done") console.log(event.data.answer?.text);
}
```

The events are `grounding`, `route`, a `step` per tool call, `answer` and
`done`. An error event throws the same `LbbError` as `query.ask`. Abort the
signal to stop the server's work. The client skips event names it does not
know.

### Tools for your own agent

When your app runs its own agent loop, four calls give it what only the
server knows. None calls a model.

```ts
// The IRI of a name, the person before a document with the name.
const { candidates } = await lbb.query.names({ text: "Summarize Mara Lindqvist's deals" });
// The classes and properties a question needs: how many instances hold each
// property, and the values of small classes such as stages.
const { text } = await lbb.query.describe({ question: "Which deals moved stage?" });
// The commit of a date.
const { as_of_commit_seq } = await lbb.query.commitAt({ date: "2026-06-18" });
// What changed between two points, paired by entity.
const diff = await lbb.query.compare({
  query: "SELECT ?deal ?stage WHERE { ?deal <https://x.test/p/stage> ?stage }",
  before: { date: "2026-06-01" },
  key: ["deal"],
});
console.log(diff.totals, diff.changed, diff.next_cursor);
```

`compare` reads up to 20,000 rows per point and pages each list: pass
`next_cursor` back as `cursor` with the same request.

## Model calls in a workflow

A workflow your `WorkflowWorker` runs can call LBB's own models from a
durable step. `lbbActivities(client)` returns them with the other calls a
workflow makes:

| Activity | Does |
| --- | --- |
| `reason(request, options)` | The reasoning model answers `prompt` with JSON that follows `schema` |
| `decide({ state, questions }, options)` | The decision model answers choice questions about `state`, each with a choice, a confidence and the probability of each option |
| `embed({ texts }, options)` | The embedding model embeds up to 256 texts |
| `pages(sha256, { from, to })` | The parsed pages of a file, with every line and word box |
| `sparql(query, options)` | A SPARQL query, its rows flattened |
| `writeOwned(ctx, stepKey, write)` | An owned write, committed inside a step |
| `review({ workflow, title, rationale, facts })` | A review item: facts or ontology changes for a person to accept |
| `evolve(ops, { dryRun })` | An ontology change, or what it would do |
| `ontology()` | The graph's classes, relations and properties |

Pass the step's `effectId` to a model call. When the worker stops after
the model answered and before the step was saved, the next attempt sends
the same effect id, and the server returns the first answer with
`cached: true` at no cost:

```ts
import { isActivityRefused, lbbActivities } from "@littlebigbrain/client";

const lbb = lbbActivities(client);
const answer = await ctx.step("define-p3", (s) =>
  lbb.reason<{ code: string; description: string }>(
    {
      prompt: 'Which code does this row define? "P3 Drip tray 55x45"',
      schema: {
        type: "object",
        properties: { code: { type: "string" }, description: { type: "string" } },
        required: ["code", "description"],
      },
    },
    { effectId: s.effectId, label: "define P3" },
  ),
);
console.log(answer.value.code, answer.cost_micro_usd);
```

`reason` runs the model your model choices give the workflow. Pass `model`
in the options to run one call on another model, a model id of
`GET /v1/models/choices?use=extract`. Give that call its own `effectId`.

The calls count against the environment's model budget for workflows
(`429 workflow_budget_exceeded` past it). A request that is too large for
the model fails with `422 activity_request_refused`: `isActivityRefused`
names that error, and `splitInHalves(items)` splits the items of a request
so each half goes in its own call. The starter workflow templates in
`sdk/templates` are complete examples; `npm create @littlebigbrain` copies
one into a new project.

## Preview an examples import

These helpers send `POST /v1/evals/examples/import` with `dry_run: true` to an **existing
examples dataset** on the scoped client. Inspect `plan.preview`; only `await plan.confirm()`
writes, with the same request and idempotency key. Pass `{ idempotencyKey }` as the second
argument to reuse your key after a restart. Neither preview nor import enables training
or authorizes use of a model or processor.

**Ordinary sources** (`files`, `archive`, `dataset`, `coco`, `jsonl`) require
`examples_import_guard_v1` for the reviewed flow. Unlike legacy `importExamples`, this
helper sends the preview's guard, including `guard.expected_preview_digest`, unchanged on
confirmation. It binds the write to the source, mapped window and destination revisions you saw.

```ts
const plan = await client.evals.examples.previewOrdinaryImport({ dataset, source: { kind: "jsonl", file: sha } });
console.log(plan.preview.counts, plan.preview.problems);
// Only after approving this window's sample, mapping, counts and rights:
// const receipt = await plan.confirm();
// const following = await plan.previewNext(); // another dry run, or null; never confirms it
```

Each window takes at most 50 rows. A `files` list has no offset or limit: split lists over
50 explicitly and give each list its own key. `previewNext()` keeps the original caller,
key and source digest. To resume manually, pass the same inputs with the returned
`next_offset` as `source.offset`, and options `{ idempotencyKey: plan.idempotencyKey,
expectedSourceDigest: plan.preview.guard.source_digest }` from the first preview. For a
lost response, retry **the original confirmation**. On `409 import_preview_changed`, stop:
get a fresh preview under a new key and get approval again. Earlier windows remain written.

**Synthetic routes.** On a server that supports `synthetic_routes` and has examples enabled,
use a dataset created with `kind: "examples", template: "text.route", origin: { kind: "synthetic" }`.
The server's `route/1` recipe uses a fictional graph, `state` and `instructions` text slots,
six route labels and explicit independence groups. It accepts a uint32 seed and 1–8 items per
route, not a customer graph, labels or model input. The preview includes counts, rights and
up to six `todo` items. Confirmation creates review items, **not gold**; no model is called
or charged. The SDK does not create the dataset as a side effect.

```ts
const plan = await client.evals.examples.previewSyntheticRoutes({ dataset, seed: 7, per_route: 2 });
console.log(plan.preview.counts.created, plan.preview.generation.review_required);
// Only after approval: const result = await plan.confirm();
```

## Next steps

- [Search by meaning](https://docs.littlebigbrain.com/guides/search-by-meaning/): choose which facts to embed, find records from a text description, and search inside a SPARQL query with `search:similarTo`.
- [Load your own RDF](https://docs.littlebigbrain.com/guides/load-rdf/): import Turtle, N-Triples, N-Quads, or TriG.
- [Work with JSON records](https://docs.littlebigbrain.com/guides/without-rdf/): define a schema and write records without writing RDF.
- [Validate writes](https://docs.littlebigbrain.com/guides/sparql-and-shacl/): define constraints with the Shapes Constraint Language (SHACL).

Every new graph stores RDF statements. `commit` and `facts.create` add facts to
it: when the graph refuses a plain commit, the client sends the same facts again
with a `replace_owned` that owns nothing. The commit removes no link or field
that it does not name. It replaces the other values of a field it sets, the label
of a record it names, the target of a relation that keeps one target and, with
`property_merge: "replace"`, the other fields of the records it names. A record
left with no field and no link by such a replacement loses its type and label.
History stays readable. A link with `confidence` or `valid_time` needs an
`evidence` entry, which stores them; without it the commit is refused before it
is sent. `retract` with `entities` needs `purge_entity_properties: true` there
and removes each record whole; a record left with no link and no field because
of it loses its type and label too. `entity_embeddings` and `preconditions` are
refused with the reason in the error. `facts.import` and `submitImport` need a
graph that holds JSON records; `importRdf` loads RDF.

## Integrations for your customers

`client.integrations` connects each of your customers' HubSpot, Linear,
SharePoint or Google Drive to a graph of their own. Notion, GitHub and Slack
use opt-in developer-owned apps: register your app in the console, then create
a customer consent link from your backend. Its routes are on the
integrations API, `https://api.littlebigbrain.com` by default
(`integrationsUrl`). They take the
same environment API key. An operator turns on developer access per environment; ask us
first.

```ts
const { apps } = await lbb.integrations.providerApps();
const app = apps.find((app) => app.active && app.kind === "notion");
if (!app) throw new Error("Configure a Notion app first");
const session = await lbb.integrations.createConnectSession({
  appId: app.id,
  graph: customer.graph, // from your authenticated customer record
  connectionId: "notion-main",
  returnUrl: "https://your-product.example/settings/connections",
});
// Redirect the customer to session.url; never log this bearer link.
// On return, verify lbb_session via getConnectSession(id), including graph/status.
```

See [developer-owned app setup](https://docs.littlebigbrain.com/guides/developer-owned-integrations/)
and the [runnable embedded product example](examples/embedded-integrations/README.md).
The example includes status and disconnect. Disconnect retains imported graph
data and does not uninstall the provider app. Resource changes require a new
graph in this beta. Hosted app connections refuse raw token creation.

For credential-based connectors:

```ts
const graph = "c-5f1c9a0e3b7d2c4a8e6f1b0d"; // one opaque graph per customer

await lbb.integrations.create({
  graph,
  id: "hubspot",
  kind: "hubspot",
  credentials: { HUBSPOT_TOKEN: token },
});
const { connections } = await lbb.integrations.list({ graph });
const open = await lbb.integrations.suggestions("hubspot", { graph, status: "open" });
await lbb.integrations.accept(open.suggestions[0].suggestion_id, { graph, sync: true });
await lbb.integrations.erase(graph, { confirm: graph });
```

Google Drive connects through your own Google app. `googleDrive` builds the
consent URL and turns the callback's code into the connection's credentials:

```ts
import { googleDrive } from "@littlebigbrain/client";

const url = googleDrive.authorizeUrl({ clientId, redirectUri, state });
// On the callback, after `state` matches:
const { credentials } = await googleDrive.exchangeCode({
  clientId,
  clientSecret,
  redirectUri,
  code,
});
await lbb.integrations.create({ graph, id: "google-drive", kind: "google_drive", credentials });
```

See [Integrations for your customers](https://docs.littlebigbrain.com/guides/integrations-for-your-customers/).

## Errors and retries

Failed HTTP requests throw `LbbError`, with a status, error code, message, and
request ID. Use `rawRequest()` when you also need response headers or timing.

Safe reads and writes with an idempotency key retry rate limits, retryable server
errors, and network failures. Retries wait at least `Retry-After`, plus jitter up to the same again, and use a 60-second
budget by default. A commit that the server answers with `429 commit_in_progress` is still
running: the client sends the same request with the same key again, up to `commitWaitMs`
(10 minutes by default), and spends no retry on it. See the
[client reference](https://docs.littlebigbrain.com/sdks/typescript/)
for timeout and retry options.

## Development

From a clone of this repository:

```sh
npm ci
npm run typecheck
npm test
```

The request and response types are generated from the API contract. See
[CONTRIBUTING.md](CONTRIBUTING.md) for changes to generated types.

## License

[Apache-2.0](LICENSE).

## Environment scope

An environment API key already selects its environment. For an account-scoped
session token, pass `environment: "production"` to the client. This uses the
existing `stack` query parameter and does not change the endpoint or grant access.
The older `stack` option remains supported; conflicting values throw locally.
`withScope` and `graph(name, options)` also accept `environment`.

## Optional application catalog and reference reads

Start with a graph and an environment API key. Your backend chooses the graph
for an authorized user; the environment key can access every graph in its environment.
Catalog ownership and short-lived delegated read tokens are optional. They require
separately enabled `application_catalog_v1` and `scoped_graph_reads_v1` support.
The `reference_dataset_reads_v1` capability adds explicit SELECT/ASK reads over one
primary graph and up to four authorized reference graphs in the same environment.
Capabilities describe support, not whether a deployment enabled the feature.

Use `client.catalog` to create namespaces, adopt an existing graph at its exact
`expected_graph_epoch`, page membership, and inspect or repair pending operations.
Use `client.access.createReadToken` and `revokeToken` to manage delegated reads.
`client.sparqlNamespace({ namespace_id, query })` selects every ready graph in a
catalog namespace (descendants included by default), up to 256 sources. It
requires environment credentials and the catalog/reference feature gates.
`GRAPH ?project` exposes `urn:lbb:graph:<graph_id>` names; ordinary patterns read
the RDF set union. An empty namespace stays empty. Source failures or limits
refuse the whole request; `coverage` and exact `sources` describe each success.
The client's graph and epoch do not scope this method. See
[namespace queries](https://docs.littlebigbrain.com/guides/query-a-customer-namespace/).

`client.sparqlDataset` takes the primary epoch and explicit references; its `sources`
vector identifies the independently pinned versions. Epochs are decimal strings,
not JavaScript numbers. Catalog pages can be empty with a non-null `next_cursor`;
continue until that cursor is null.

These helpers do not move graph ownership, grant writes, or create an atomic
cross-graph snapshot. See [How to model your app](https://docs.littlebigbrain.com/start/model-your-app/).


## Optional owner usage reports

On deployments with reporting activated, an environment administrator can read
one bounded owner page. Keep that key on the backend; scoped query tokens cannot
read reports. Replace the example owner and timestamp with your catalog identity
and selected period.

```ts
const owner = await client.catalog.resolve("acme");
const page = await client.catalog.usage({
  ownerId: owner.identity.id,
  ownerIncarnation: owner.identity.incarnation,
  periodStartMicros: "1800000000000000", // a UTC-hour boundary
  profile: "registered-request-resource-v1",
  limit: 16,
});
const pageCpuNanos = BigInt(page.page_totals.cpu_nanos);
// Repeat with cursor: page.next_cursor until that value is null.
```

`CatalogUsageOptions`, `CatalogUsageProfile` and `CatalogUsagePage` are exported.
Use a decimal timestamp string if it cannot be represented as a safe integer.

Every result contains **page totals**. Preserve decimal resource quantities as
exact integers and follow all continuations, including empty pages. The default
`registered-request-resource-v1` profile selects an admission-time hour; a complete
result certifies only that registered profile and selected hour. Missing/crashed
outcomes, partial activation and unattributed work remain gaps. For raw history,
choose `raw-resource-receipts-v1` and a UTC-day boundary; it always remains partial
with no completeness watermark. These domains overlap: **never add their totals
together**. Erased reports are unavailable, not zero. This is resource reporting,
not a new billing charge. See [How to model your app](https://docs.littlebigbrain.com/start/model-your-app/#optional-owner-usage-reports).

An opted-in request can finish its execution but fail to confirm the durable
reporting handoff. The server then returns HTTP 503
`application_usage_handoff_unconfirmed` with `retryable: false` and no
`Retry-After`. The original measured execution is retained once; this response
does not mean that no work ran. The SDK surfaces it without automatic replay.
Check operation state before explicitly retrying, because a new request can
execute and be measured again. A pre-execution `application_usage_unavailable`
response remains retryable.

## Optional model comparisons

For [comparison reads](https://docs.littlebigbrain.com/sdks/typescript/#compare-models),
check `client.evals.supportsModelComparison()`. Use `modelTable()` in the target graph.
With `supportsModelComparisonDirection()` and an explicit caller choice, pass one
reported column's key and `direction: "lower"` or `"higher"` to `modelProgress`,
`modelBest` or `modelEffects`. Each call checks both capabilities and its own echo.
Omitting direction keeps highest-first ranking. Never reverse a partial answer or
interpret a reported rank as a finding. Read `scan` and the signed differences.

## Optional workflow execution reads

With workflow execution and batch admission enabled on the server, opt a worker
in with `executionReads: true`. `ctx.sparql` accepts bounded SELECT/ASK for the
claimed graph and attempt; custom `WorkflowContext` implementations may omit it.
Feature-check it, then checkpoint the small materialized result as an ordinary
named step:

```ts
import { workflow, WorkflowWorker } from "@littlebigbrain/client";

const analyse = workflow({
  name: "app.analyse", version: "v1", initialState: {},
  async onMessage(ctx) {
    if (!ctx.sparql) throw new Error("This context does not support execution reads");
    const read = ctx.sparql.bind(ctx);
    const input = await ctx.step("capture", () =>
      read("SELECT ?s WHERE { ?s a <urn:Document> } LIMIT 20", { timeoutMs: 10_000 }),
    );
    return { state: {}, result: input.results };
  },
});
await new WorkflowWorker(client, [analyse], {
  worker: "analysis-worker", executionReads: true,
}).runOnce();
```

The reader refreshes through the control client before its first read and when
remaining lifetime is at most the next read's budget (capped at 30 seconds) plus
one second. It uses monotonic elapsed time from the refresh request's start,
not the worker's wall clock. A shorter lease still caps the query timeout.
The server must supply `issued_at_ms` with `expires_at_ms`; absent lifetime or an
already elapsed refresh throws an ordinary retryable error without sending the
query. Upgrade servers before enabling this helper. Queries never automatically
replay on 401/403 or fall back to the control bearer. The ordinary worker failure
policy may retry a turn; only acknowledged checkpoints prevent redoing a step.
Keep checkpoints below 64 KiB; a row LIMIT does not bound response bytes.

## Versioned records commits

`client.records.commit` and `client.graph("main").records.commit` send the strict
`records/1` contract on the existing commit resource. The server must advertise
`records_commit_v1`; an older or unknown server raises `LbbCapabilityError`
before a mutation is sent. That marker means strict protocol recognition. It
does not activate a graph, create a missing graph, convert existing RDF, or
promise mixed first-write support. Graphs without qualified support return a
typed server error. There is no activation option in this helper.

On an existing support-enabled graph, full IRIs and explicit RDF values avoid
implicit key or datatype conversion:

```ts
const result = await lbb.records.commit({
  version: "records/1",
  entities: [{
    id: "https://example.org/service/auth",
    set: {
      "https://example.org/title": {
        "@value": "Auth Service",
        "@type": "http://www.w3.org/2001/XMLSchema#string",
      },
    },
  }],
}, { idempotencyKey: "auth-title:v1" });
console.log(result.receipt.commit_seq, result.receipt.projection);
```

An explicit key is required. The helper snapshots the encoded body, key and
options before capability lookup and reuses them for transport retries. Retain
that original body and key for a later retry after a lost reply or timeout;
a new key can accept a second operation. An exhausted POST transport failure or a legacy/malformed success raises
`LbbRecordCommitOutcomeError` with the original `idempotencyKey`; it is an unknown
outcome, not proof of no write. No request
falls back to the legacy commit body. `expectedGraphEpoch` adds an incarnation
guard; the epoch in the receipt remains an exact decimal string.

`receipt` is the original acceptance on replay, including schema revision,
resolved IDs and visible RDF statement counts; `idempotent_replay` describes
this call. Support can change with zero visible additions/removals. Publication
and class embedding readiness are separate observations. The helper refuses
unsafe JavaScript receipt integers. Use explicit lexical RDF envelopes for
large integers and decimals, and preserve returned IRIs unchanged. Friendly
schema-bound scalars/keys require the explicit matching `schema_revision`.
Existing `commit` and `facts.create` keep their legacy contract.
