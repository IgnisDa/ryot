## Screen presentation guidance

Use SDK components and theme tokens for consistent screen layout. Charts, tables, Markdown, icons,
sync marks and schema forms have the exact public subpaths listed below. Their implementation
dependencies are private. Use bridged `compact` and safe-area values from `useRyotViewport`,
not iframe media queries or CSS `env()`. Use `QueryStatus` around decoded query data and
`LoadMoreButton` with `isFetchingNextPage` for paginated results. Load more, filtering and detail
navigation must be disabled for snapshot publications. A shared screen shows only data from its
plugin's manifest queries, so read screen data with `client.data.queryDeclared`, naming the manifest
query built from the same recipe, never with inline `client.data.query`.

Choose a `MetricUnit` using `countUnit`, `durationUnit`, `measureUnit` or `percentUnit`; pass that
same unit to figures and chart axes. Reporting charts take an explicit reporting time zone.
A missing value is `null`, distinct from zero. Charts render supplied aggregates; declared queries
own data selection and aggregation. Use `EntityArtWell` for missing artwork and presentation
helpers for entity cards instead of reconstructing plugin-specific fields.

### Compact aggregate presentation

```tsx
import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useDisplayText } from "@ryot-io/plugin-client-sdk/react";
import { countUnit, MetricGrid } from "@ryot-io/plugin-ui-sdk";
import { RankedBarList } from "@ryot-io/plugin-ui-sdk/charts";

export default function AggregatePresentation() {
  const { compact } = useRyotViewport();
  const text = useDisplayText();
  return (
    <main className="space-y-4 p-4">
      <MetricGrid
        compact={compact}
        variant="panel"
        comparisonLabel={text("")}
        metrics={[
          {
            key: "recorded",
            label: text("Recorded"),
            value: 12,
            unit: countUnit((count) => (count === 1 ? "item" : "items")),
          },
        ]}
      />
      <RankedBarList
        rows={[{ key: "recorded", label: text("Recorded"), value: 12 }]}
        formatValue={(row) => String(row.value)}
      />
    </main>
  );
}
```
