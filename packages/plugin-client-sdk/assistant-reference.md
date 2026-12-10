## Page authoring conventions

A page definition contains `entry`, `files`, `pluginDependencies`, `queries` and optional
`pluginQueries`. `page_write` takes each file as `{ path, text }` with its UTF-8 source; stored
definitions, such as `kernel:pages.get` results, carry the same files as base64 `content`.
Read an existing draft's files with `page_read` and change them with `page_edit` instead of
rewriting the whole definition.
Use an entry such as `client/page.tsx` exporting a React component as default, with no required
props. The host mounts it with the SDK providers; do not call bootstrap or create a React root.
Keep source files under `client/**` and environment-neutral helpers under `shared/**`.
Only the supported author imports listed below are available; package exports alone do not grant
compiler access. Use `@ryot-io/plugin-kit/effect` for Effect and Schema and the other
`@ryot-io/plugin-kit/*` entries listed below for environment-neutral code. Shared files may import
only those entries and relative shared files.
Plugin component imports require a declared dependency and the public
`@ryot-io/plugins/<dependency-alias>/<export>` path; discover real exports before using them.

Prefer a dependency's declared query over writing your own: find them with `search`, add the
result's `dependency` reference to `pluginDependencies` under an alias, and map a local name to the
alias and query in `pluginQueries`, for example
`{ "summary": { "dependency": "journal", "query": "entry-summary" } }`. Each of its named queries
runs as `<local>.<query>`, such as `summary.averages`, and shares the page's parameters; a parameter
defined differently by two sources fails compilation. Otherwise put one static RyotQL document in
`queries`, with named queries and typed AppSchema parameters. Find tables, fields, entity schemas and
their properties with `kernel:data.describe`; do not invent names. Every compile validates both, and
a `definition-invalid` result names the broken query. Execute names through
`client.page.query(name, request)`. The request carries runtime `arguments`, `filter`, `sort`,
`pages` and a Result-returning `decode`. `client.page.describe(name, arguments?)` discovers controls
and parameter metadata. Do not send inline documents, saved-view queries or references to another
page from a page.
Decode responses with source-owned schemas or recipe decoders, and derive types from schemas.

Use `EntityResults` from `@ryot-io/plugin-client-sdk/plugin` for entity cards. Request a rows output
with `presentation: { entityId: "id", scope: "entity" }`, or `"owner"` when the page intentionally
includes owner enrichment. Pass decoded presentation envelopes and entity references to the
component. The shared backend resolves the owning plugin's declaration; `prepare` renders captured
data without fallback reads. Generic metrics and charts
can render decoded aggregate fields directly.

Compile the saved draft, inspect diagnostics, repair its source and compile again before preview.
Draft preview identity consists of the compiled draft revision, definition hash and artifact hash;
use the compile tool's returned identity unchanged. Editing invalidates that identity. Preview is
read-only. Publishing is a separate owner-approved write; assistant edits clear page write access.
Every write from a published page, including plugin operations, collection and entity changes,
uploads and enrichment, needs the owner's write grant; without it the call fails with
`page-write-access-required`. Render client errors with `formatError(t, error)`, which explains a
missing grant. Visitors cannot perform writes.

### Declared aggregate query page

This component expects a declared query named `summary` whose aggregate output selects a numeric
`total` (for example a count aggregate). Keep its decoder beside its query recipe.

```tsx
import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { createRyotQuery, useDisplayText, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { countUnit, MetricGrid, QueryStatus } from "@ryot-io/plugin-ui-sdk";

const SummaryResponse = Schema.Struct({
  data: Schema.Struct({
    summary: Schema.Struct({
      type: Schema.Literal("aggregate"),
      items: Schema.Array(Schema.Struct({ total: Schema.Number })),
    }),
  }),
});
const summaryQuery = createRyotQuery(({ client }) =>
  client.page.query("summary", { decode: Schema.decodeUnknownResult(SummaryResponse) }),
);

export default function SummaryPage() {
  const { compact } = useRyotViewport();
  const query = useRyotQuery(summaryQuery);
  const text = useDisplayText();
  return (
    <main className="p-4">
      <QueryStatus query={query} onRetry={query.refetch}>
        {(response) => (
          <MetricGrid
            compact={compact}
            variant="tiles"
            comparisonLabel={text("")}
            metrics={[
              {
                key: "total",
                label: text("Total"),
                unit: countUnit((count) => (count === 1 ? "item" : "items")),
                value: response.data.summary.items[0]?.total ?? 0,
              },
            ]}
          />
        )}
      </QueryStatus>
    </main>
  );
}
```
