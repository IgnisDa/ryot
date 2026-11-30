# Definitions

- Resolve precedence and effectiveness per read in `DefinitionCatalog`; cache only immutable revision rows and kernel definitions. Change a definition rule in `DefinitionCatalog` and the matching catalog view in `platform/db/user-catalog.ts` together. A sandbox run's host calls share one `RunUserPlugins` snapshot for `DefinitionCatalog` reads, while SQL readers, including the catalog views, read committed installations; write paths pass their `WriteScope` to share one reading per preparation or transaction. Mutate kernel definitions only under the plugin ingestion lock.
- Kernel ownership uses `pluginId: null`; `kernelDefinitionSource` from `@ryot-app/definitions/kernel-definitions` is source zero, not a synthetic plugin.
- Add a definition reader only when it owns policy; otherwise use `DefinitionRepository` or its ownership-scoped projections.
- Never write `user_plugin` directly; change its rule in the `user_plugin_resolved` view and keep its writers within the locking described in the plugins README.
