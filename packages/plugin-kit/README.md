# Plugin Kit

`@ryot-app/plugin-kit` is the only plugin-facing path for environment-neutral code shared across the
manifest, backend sandbox and client. Each symbol is exported from one entry, here or in a plugin
SDK; plugin sources never import `@ryot-app/contract`, `@ryot-app/ryotql`,
`@ryot-app/ryotql-recipes` or `effect` directly.

| Entry                                  | Provides                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| `@ryot-app/plugin-kit/compression`     | `deflateSync` and `inflateSync`                                                |
| `@ryot-app/plugin-kit/config`          | `definePluginConfig` and its `stringField` and `integerField` builders         |
| `@ryot-app/plugin-kit/effect`          | Effect modules (`Effect`, `Schema`, `Option`, `Result`, `DateTime` and others) |
| `@ryot-app/plugin-kit/import-inputs`   | Import-source upload input schemas                                             |
| `@ryot-app/plugin-kit/languages`       | The shared language catalog helpers                                            |
| `@ryot-app/plugin-kit/manifest`        | `definePlugin` and the manifest authoring schemas, fields and data sources     |
| `@ryot-app/plugin-kit/messages`        | Message schemas and builder types                                              |
| `@ryot-app/plugin-kit/messages-module` | The generated `catalogMessage` builder module                                  |
| `@ryot-app/plugin-kit/operations`      | Operation recipes and `operationJsonSchema`                                    |
| `@ryot-app/plugin-kit/ryotql`          | RyotQL builders, recipe helpers and request types                              |
| `@ryot-app/plugin-kit/schema`          | Shared schemas, brands, `JsonValue`, review and reporting helpers              |
| `@ryot-app/plugin-kit/testing`         | `compilePluginCatalog` for plugin tests                                        |

## Plugin authoring reference

Plugin authoring documentation lives on the docs site. The pages are authored in
`apps/docs/src/content/docs/plugins/reference/`:

| Topic                   | Source                                                                                                                                                 | Published                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Overview                | [`apps/docs/src/content/docs/plugins/reference/index.mdx`](../../apps/docs/src/content/docs/plugins/reference/index.mdx)                               | <https://docs.ryot.io/plugins/reference>                       |
| Package layout          | [`apps/docs/src/content/docs/plugins/reference/package-layout.md`](../../apps/docs/src/content/docs/plugins/reference/package-layout.md)               | <https://docs.ryot.io/plugins/reference/package-layout>        |
| Manifest                | [`apps/docs/src/content/docs/plugins/reference/manifest.md`](../../apps/docs/src/content/docs/plugins/reference/manifest.md)                           | <https://docs.ryot.io/plugins/reference/manifest>              |
| Data contracts          | [`apps/docs/src/content/docs/plugins/reference/data-contracts.md`](../../apps/docs/src/content/docs/plugins/reference/data-contracts.md)               | <https://docs.ryot.io/plugins/reference/data-contracts>        |
| Queries and recipes     | [`apps/docs/src/content/docs/plugins/reference/queries.md`](../../apps/docs/src/content/docs/plugins/reference/queries.md)                             | <https://docs.ryot.io/plugins/reference/queries>               |
| Execution and authority | [`apps/docs/src/content/docs/plugins/reference/execution.md`](../../apps/docs/src/content/docs/plugins/reference/execution.md)                         | <https://docs.ryot.io/plugins/reference/execution>             |
| Lifecycle hooks         | [`apps/docs/src/content/docs/plugins/reference/lifecycle-hooks.md`](../../apps/docs/src/content/docs/plugins/reference/lifecycle-hooks.md)             | <https://docs.ryot.io/plugins/reference/lifecycle-hooks>       |
| Imports and ingestion   | [`apps/docs/src/content/docs/plugins/reference/imports-and-ingestion.md`](../../apps/docs/src/content/docs/plugins/reference/imports-and-ingestion.md) | <https://docs.ryot.io/plugins/reference/imports-and-ingestion> |
| Messages and languages  | [`apps/docs/src/content/docs/plugins/reference/messages.md`](../../apps/docs/src/content/docs/plugins/reference/messages.md)                           | <https://docs.ryot.io/plugins/reference/messages>              |
| CLI                     | [`apps/docs/src/content/docs/plugins/reference/cli.md`](../../apps/docs/src/content/docs/plugins/reference/cli.md)                                     | <https://docs.ryot.io/plugins/reference/cli>                   |
