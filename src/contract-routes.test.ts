import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Contract-drift guard for the hand-written TS client surface (S8). The
// generated types (schema.ts) are gated by the `contracts` CI job, but the
// hand-written `this.request("METHOD", "/path")` calls embed route strings
// nothing checks. This asserts every literal route the client issues is a real
// operation in contracts/openapi.json. (The /api/admin/* control-plane surface
// lives in apps/saas-api/src/controlPlaneClient.ts, not in this SDK.)
//
// `npm test` runs from the package dir. Locate contracts/openapi.json by
// walking up from cwd so the test works both in the monorepo (two levels up)
// and in the public lbb-typescript repo, where the package sits at the
// repository root next to contracts/.
function findContract(): string {
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, "contracts/openapi.json");
    if (existsSync(candidate)) return candidate;
    const parent = resolve(dir, "..");
    if (parent === dir) {
      throw new Error("contracts/openapi.json not found in any ancestor");
    }
    dir = parent;
  }
}
const OPENAPI = findContract();
// The namespaces (`client.query`, `client.evals`, `client.files`,
// `client.workflows.triggered`, ...) and the developer workflow helpers
// (`writeOwned`) issue routes too.
const CLIENT_SOURCES = [
  "src/client.ts",
  "src/compute.ts",
  "src/namespaces.ts",
  "src/files.ts",
  "src/sandboxes.ts",
  "src/reviews.ts",
  "src/erasures.ts",
  "src/triggered-workflows.ts",
  "src/triggered-workflow-worker.ts",
  "src/workflow-tests.ts",
  "src/eval-datasets.ts",
  "src/eval-examples.ts",
  "src/eval-experiments.ts",
].map((file) => resolve(process.cwd(), file));

const HTTP_METHODS = new Set(["get", "head", "post", "put", "patch", "delete"]);

function specOperations(): Set<string> {
  const spec = JSON.parse(readFileSync(OPENAPI, "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const ops = new Set<string>();
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const method of Object.keys(methods)) {
      if (HTTP_METHODS.has(method.toLowerCase())) {
        ops.add(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return ops;
}

function clientRoutes(): Set<string> {
  // Matches `this.request("POST", "/v1/graph/commit"`; only static string-literal
  // paths are captured (template-literal path-param routes are covered by the
  // methods that build them and are invisible here).
  const source = CLIENT_SOURCES.map((file) => readFileSync(file, "utf8")).join(
    "\n",
  );
  const re = /request\(\s*"([A-Z]+)",\s*"([^"]+)"/g;
  const routes = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    routes.add(`${match[1]} ${match[2]}`);
  }
  // The workflow lists read through `listPage(this.client, "/v1/…", …)`.
  const lists = /listPage\(\s*this\.client,\s*"([^"]+)"/g;
  while ((match = lists.exec(source)) !== null) {
    routes.add(`GET ${match[1]}`);
  }
  return routes;
}

test("every TS client route is contracted", () => {
  const spec = specOperations();
  const routes = clientRoutes();
  assert.ok(routes.size > 0, "no request routes parsed from client.ts");
  const missing = [...routes].filter((route) => !spec.has(route)).sort();
  assert.deepEqual(
    missing,
    [],
    `client calls route(s) absent from contracts/openapi.json ` +
      `(typo or removed route?): ${missing.join(", ")}`,
  );
});

test("the client issues the five routes of an external model", () => {
  const spec = specOperations();
  const routes = clientRoutes();
  for (const route of [
    "POST /v1/evals/models/external",
    "POST /v1/evals/models/external/update",
    "POST /v1/evals/models/external/finish",
    "POST /v1/evals/models/metrics",
    "POST /v1/evals/models/note",
  ]) {
    assert.equal(spec.has(route), true, `${route} is not in the contract`);
    assert.equal(routes.has(route), true, `the client does not issue ${route}`);
  }
});

test("the client issues the two routes of reported results and import", () => {
  const spec = specOperations();
  const routes = clientRoutes();
  for (const route of [
    "POST /v1/evals/models/results",
    "POST /v1/evals/models/import",
  ]) {
    assert.equal(spec.has(route), true, `${route} is not in the contract`);
    assert.equal(routes.has(route), true, `the client does not issue ${route}`);
  }
});
