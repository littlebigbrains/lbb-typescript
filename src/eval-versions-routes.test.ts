import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Contract-drift guard for the routes of dataset versions, rights, import and
// the upload URL (`eval-versions.ts`, `eval-intake.ts`). The generated
// contract (`contracts/openapi.json`) is owned by the server change that adds
// the routes. Until it has a route, the test for that route is skipped with
// the reason. From the moment it has one, the client must issue exactly that
// route, and a route the client issues that the contract lacks cannot stay
// skipped: delete the route from `EXPECTED` only with the route itself.
//
// When the contract has all of them, add both files to `CLIENT_SOURCES` of
// `contract-routes.test.ts` and delete this test.
function findContract(): string {
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, "contracts/openapi.json");
    if (existsSync(candidate)) return candidate;
    const parent = resolve(dir, "..");
    if (parent === dir)
      throw new Error("contracts/openapi.json not found in any ancestor");
    dir = parent;
  }
}

const EXPECTED = [
  "POST /v1/evals/releases",
  "GET /v1/evals/releases",
  "GET /v1/evals/releases/get",
  "GET /v1/evals/releases/pages",
  "POST /v1/evals/rights/draft",
  "GET /v1/evals/rights/draft",
  "GET /v1/evals/rights/check",
  "POST /v1/evals/examples/import",
  "POST /v1/files/upload-url",
];

function clientRoutes(): Set<string> {
  const source = ["src/eval-versions.ts", "src/eval-intake.ts"]
    .map((file) => readFileSync(resolve(process.cwd(), file), "utf8"))
    .join("\n");
  const routes = new Set<string>();
  const re = /request(?:<[^>]*>)?\(\s*"([A-Z]+)",\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null)
    routes.add(`${match[1]} ${match[2]}`);
  return routes;
}

function specOperations(): Set<string> {
  const spec = JSON.parse(readFileSync(findContract(), "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const ops = new Set<string>();
  for (const [path, methods] of Object.entries(spec.paths))
    for (const method of Object.keys(methods))
      ops.add(`${method.toUpperCase()} ${path}`);
  return ops;
}

test("the client issues the routes of the server and no route that signs", () => {
  assert.deepEqual([...clientRoutes()].sort(), [...EXPECTED].sort());
  assert.ok(![...clientRoutes()].some((route) => /sign/.test(route)));
});

test("each route is in the contract, or waits for it", async (t) => {
  const spec = specOperations();
  for (const route of EXPECTED) {
    await t.test(route, (sub) => {
      if (!spec.has(route))
        return sub.skip(
          "contracts/openapi.json does not have this route yet (the server change owns the generated contract)",
        );
      assert.ok(clientRoutes().has(route));
    });
  }
});
