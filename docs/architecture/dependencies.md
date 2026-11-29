# Dependency graph

An arrow or table entry means the row imports or declares a dependency on the listed target.
This inventory groups statically identifiable source imports and declared package dependencies.
It excludes computed imports, SQL dependencies, generated source, Effect Layer wiring, and native
or external package graphs. Test and tooling edges are distinguished where the manifests do so.
Feature cycles below are paths between directory groups. A group cycle can span separate files
without producing a JavaScript import cycle.

## Workspace manifests

- `apps/browser-extension`
  - Runtime → packages/contract, plugins/media, packages/plugin-kit, packages/ts-utils
- `apps/docs`
  - Development or peer → packages/config, packages/contract, plugins/fitness, packages/i18n,
    kernel/backend, packages/kernel-messages, plugins/media, packages/plugin-archive, apps/server
- `apps/server`
  - Runtime → packages/contract, packages/definitions, plugins/fitness, kernel/backend,
    packages/languages, plugins/media, packages/plugin-backend-compiler, packages/plugin-backend-
    sdk, packages/plugin-client-compiler, packages/plugin-kit
  - Development or peer → packages/kernel-renderers, packages/plugin-archive, packages/plugin-
    client-contract, packages/ryotql, packages/ryotql-recipes, kernel/sandbox, packages/testing
- `apps/website`
  - Runtime → packages/email-templates, packages/instance-contract, packages/ts-utils
  - Development or peer → packages/testing
- `e2e`
  - Development or peer → packages/contract, plugins/fitness, plugins/fixture, packages/i18n,
    kernel/client, plugins/media, packages/plugin-archive, packages/plugin-backend-compiler,
    packages/plugin-backend-sdk, packages/plugin-client-compiler, packages/plugin-client-contract,
    packages/plugin-kit, packages/ryotql, packages/ryotql-recipes, apps/server, packages/testing,
    packages/ts-utils, apps/website
- `kernel/backend`
  - Runtime → packages/compiler-worker, packages/config, packages/contract, packages/definitions,
    packages/email-templates, packages/i18n, packages/instance-contract, packages/kernel-messages,
    packages/kernel-renderers, packages/languages, packages/plugin-archive, packages/plugin-
    backend-compiler, packages/plugin-backend-sdk, packages/plugin-client-compiler,
    packages/plugin-client-contract, packages/plugin-kit, packages/ryotql, packages/ryotql-
    recipes, kernel/sandbox, packages/ts-utils, packages/vite-compiler
  - Development or peer → packages/testing
- `kernel/client`
  - Runtime → packages/contract, packages/i18n, packages/instance-contract, packages/kernel-
    messages, packages/plugin-client-contract, packages/plugin-client-sdk, packages/plugin-ui-sdk,
    packages/ryotql, packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/ryotql, packages/testing
- `kernel/sandbox`
  - Runtime → packages/contract, packages/plugin-backend-compiler, packages/plugin-backend-sdk,
    packages/ts-utils, packages/vite-compiler
  - Development or peer → packages/testing
- `packages/cli`
  - Runtime → packages/contract, packages/definitions, packages/i18n, packages/plugin-archive,
    packages/plugin-backend-compiler, packages/plugin-client-compiler, packages/plugin-client-
    contract, packages/plugin-kit
  - Development or peer → packages/plugin-backend-sdk, packages/testing
- `packages/compiler-worker`
  - Development or peer → packages/testing
- `packages/config`
  - Runtime → packages/contract
  - Development or peer → packages/testing
- `packages/contract`
  - Runtime → packages/i18n, packages/instance-contract, packages/kernel-messages, packages/ts-
    utils
  - Development or peer → packages/testing
- `packages/definitions`
  - Runtime → packages/contract, packages/i18n, packages/kernel-messages, packages/ryotql,
    packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/testing
- `packages/email-templates`
  - Runtime → packages/i18n
- `packages/i18n`
  - Runtime → packages/ts-utils
  - Development or peer → packages/testing
- `packages/instance-contract`
  - Development or peer → packages/testing
- `packages/kernel-messages`
  - Runtime → packages/i18n
  - Development or peer → packages/testing
- `packages/kernel-renderers`
  - Runtime → packages/ts-utils
  - Development or peer → packages/contract, packages/kernel-messages, packages/plugin-client-
    contract, packages/plugin-client-sdk, packages/plugin-ui-sdk, packages/ryotql,
    packages/ryotql-recipes, packages/testing
- `packages/languages`
- `packages/plugin-archive`
  - Runtime → packages/contract, packages/i18n, packages/plugin-client-contract, packages/ts-utils
  - Development or peer → packages/testing
- `packages/plugin-backend-compiler`
  - Runtime → packages/compiler-worker, packages/contract, packages/i18n, packages/plugin-backend-
    sdk, packages/plugin-kit, packages/ts-utils, packages/typescript-compiler, packages/vite-
    compiler
  - Development or peer → packages/testing
- `packages/plugin-backend-sdk`
  - Runtime → packages/contract, packages/i18n, packages/languages, packages/ryotql,
    packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/testing
- `packages/plugin-client-compiler`
  - Runtime → packages/compiler-worker, packages/contract, packages/i18n, packages/kernel-
    messages, packages/plugin-client-contract, packages/plugin-client-sdk, packages/plugin-kit,
    packages/plugin-ui-sdk, packages/ryotql-recipes, packages/ts-utils, packages/typescript-
    compiler, packages/vite-compiler
  - Development or peer → packages/testing
- `packages/plugin-client-contract`
  - Runtime → packages/contract, packages/i18n, packages/ts-utils
  - Development or peer → packages/testing
- `packages/plugin-client-sdk`
  - Runtime → packages/contract, packages/i18n, packages/kernel-messages, packages/plugin-client-
    contract, packages/plugin-ui-sdk, packages/ryotql, packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/testing
- `packages/plugin-kit`
  - Runtime → packages/contract, packages/i18n, packages/languages, packages/ryotql,
    packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/testing
- `packages/plugin-ui-sdk`
  - Runtime → packages/contract, packages/i18n, packages/kernel-messages, packages/ts-utils
  - Development or peer → packages/testing
- `packages/ryotql-recipes`
  - Runtime → packages/contract, packages/i18n, packages/kernel-messages, packages/ryotql,
    packages/ts-utils
  - Development or peer → packages/testing
- `packages/ryotql`
  - Runtime → packages/ts-utils
  - Development or peer → packages/contract, packages/testing
- `packages/testing`
- `packages/ts-utils`
- `packages/typescript-compiler`
  - Development or peer → packages/testing
- `packages/vite-compiler`
  - Runtime → packages/ts-utils, packages/typescript-compiler
  - Development or peer → packages/testing
- `plugins/fitness`
  - Runtime → packages/config, packages/contract, packages/plugin-backend-sdk, packages/plugin-
    kit, packages/ryotql, packages/ryotql-recipes
  - Development or peer → packages/cli, packages/definitions, packages/i18n, kernel/backend,
    packages/kernel-messages, packages/plugin-client-compiler, packages/plugin-client-contract,
    packages/plugin-client-sdk, packages/plugin-ui-sdk, kernel/sandbox, packages/testing,
    packages/ts-utils, packages/typescript-compiler, packages/vite-compiler
- `plugins/fixture`
  - Runtime → packages/contract, packages/plugin-backend-sdk, packages/plugin-kit,
    packages/ryotql, packages/ryotql-recipes
  - Development or peer → packages/cli, packages/kernel-messages, packages/plugin-client-sdk,
    packages/plugin-ui-sdk, packages/testing
- `plugins/media`
  - Runtime → packages/config, packages/contract, packages/plugin-backend-sdk, packages/plugin-
    kit, packages/ryotql, packages/ryotql-recipes, packages/ts-utils
  - Development or peer → packages/cli, packages/definitions, plugins/fitness, plugins/fixture,
    packages/i18n, kernel/backend, packages/kernel-messages, packages/plugin-client-contract,
    packages/plugin-client-sdk, packages/plugin-ui-sdk, packages/testing

The direct source import scan found no undeclared package imports and no workspace import
cycles. The docs generator uses a declared development dependency on the server tooling export.
Media also declares Fitness and the fixture plugin for test scenarios. Package manifests also
declare CLI and compiler dependencies reached via task commands and compilation inputs.
The Kodi adapter and native sandbox are outside the Bun workspace graph.

## Kernel feature imports

The following graph includes top-level backend/client module groups and backend platform groups.
Rows omit test files and imports within the same group. Each list uses paths relative to
the relevant kernel source directory. Only groups with outgoing edges are listed.

### Backend

- `modules/accounts` → modules/assets, modules/automations, modules/changes, modules/derived-
  values, modules/entities, modules/imports, modules/live-updates, modules/mutations,
  modules/plugins, modules/scheduler, modules/scripts, platform/config, platform/db,
  platform/http, platform/jobs, platform/transient-values, platform/workflow
- `modules/agent-tools` → modules/accounts, modules/definitions, modules/pages, modules/plugins,
  modules/ryotql, modules/saved-views, modules/scripts, platform/entitlements, platform/messages,
  platform/tool-result
- `modules/assets` → modules/accounts, modules/scheduler, modules/scripts, platform/config,
  platform/db, platform/storage, platform/transient-values
- `modules/assistant` → modules/accounts, modules/agent-tools, modules/definitions, modules/live-
  updates, modules/mutations, modules/pages, modules/plugins, modules/saved-views,
  modules/scripts, platform/config, platform/db, platform/http, platform/entitlements,
  platform/messages, platform/tool-result, platform/workflow
- `modules/automations` → modules/changes, modules/definitions, modules/entities, modules/garbage-
  collection, modules/mutations, modules/plugins, modules/relationships, modules/scheduler,
  modules/scripts, platform/config, platform/db, platform/jobs
- `modules/backups` → modules/accounts, modules/assets, modules/automations, modules/definitions,
  modules/derived-values, modules/entities, modules/events, modules/integrations,
  modules/mutations, modules/pages, modules/plugins, modules/publications, modules/relationships,
  modules/saved-views, platform/config, platform/db, platform/http, platform/jobs,
  platform/storage
- `modules/calendar-sources` → modules/definitions, platform/db
- `modules/changes` → modules/automations, modules/definitions, modules/derived-values,
  modules/entities, modules/events, modules/mutations, modules/notifications, modules/plugins,
  modules/relationships, modules/scripts, platform/db
- `modules/collections` → modules/automations, modules/changes, modules/definitions,
  modules/entities, modules/mutations, modules/relationships, platform/db, platform/entitlements,
  platform/validation
- `modules/definitions` → modules/plugins, platform/db
- `modules/derived-values` → modules/automations, modules/changes, modules/definitions,
  modules/entities, modules/events, modules/live-updates, modules/scheduler, modules/scripts,
  platform/db, platform/jobs
- `modules/entities` → modules/accounts, modules/automations, modules/changes,
  modules/definitions, modules/derived-values, modules/events, modules/live-updates,
  modules/mutations, modules/plugins, modules/relationships, modules/ryotql, modules/scheduler,
  modules/scripts, platform/config, platform/db, platform/jobs, platform/observability,
  platform/slug, platform/transient-values, platform/validation, platform/workflow
- `modules/events` → modules/automations, modules/changes, modules/definitions, modules/derived-
  values, modules/entities, modules/mutations, modules/plugins, platform/db
- `modules/garbage-collection` → modules/plugins, platform/config, platform/db, platform/workflow
- `modules/imports` → modules/accounts, modules/assets, modules/automations, modules/backups,
  modules/changes, modules/collections, modules/definitions, modules/entities, modules/mutations,
  modules/plugins, modules/scripts, platform/config, platform/db, platform/http, platform/jobs,
  platform/storage, platform/workflow
- `modules/instance-admin` → modules/accounts, modules/definitions, modules/derived-values,
  platform/config, platform/db, platform/http, platform/storage
- `modules/integrations` → modules/accounts, modules/automations, modules/definitions,
  modules/imports, modules/mutations, modules/oauth-connections, modules/plugins,
  modules/scheduler, modules/scripts, platform/db, platform/entitlements, platform/jobs,
  platform/workflow
- `modules/live-updates` → platform/broadcast, platform/db
- `modules/mcp` → modules/accounts, modules/agent-tools, modules/scripts, platform/build-info,
  platform/config, platform/entitlements, platform/messages
- `modules/mutations` → platform/db, platform/jobs, platform/workflow
- `modules/notifications` → modules/accounts, modules/entities, modules/mutations, modules/ryotql,
  platform/config, platform/db, platform/egress, platform/jobs, platform/messages
- `modules/oauth-connections` → modules/imports, modules/plugins, modules/scheduler,
  modules/scripts, platform/config, platform/db, platform/entitlements
- `modules/pages` → modules/definitions, modules/entities, modules/mutations, modules/plugins,
  modules/ryotql, modules/saved-views, platform/config, platform/db, platform/entitlements,
  platform/process, platform/transient-values
- `modules/plugins` → modules/accounts, modules/assets, modules/backups, modules/changes,
  modules/definitions, modules/derived-values, modules/garbage-collection, modules/imports,
  modules/integrations, modules/mutations, modules/oauth-connections, modules/pages,
  modules/saved-views, modules/scheduler, modules/scripts, platform/broadcast, platform/config,
  platform/db, platform/entitlements, platform/jobs, platform/messages, platform/process
- `modules/publications` → modules/accounts, modules/assets, modules/definitions, modules/pages,
  modules/ryotql, platform/config, platform/db, platform/entitlements, platform/http,
  platform/transient-values, platform/validation
- `modules/relationships` → modules/automations, modules/changes, modules/definitions,
  modules/derived-values, modules/entities, modules/mutations, modules/plugins, platform/db
- `modules/reminders` → modules/automations, modules/changes, modules/definitions,
  modules/entities, modules/mutations, modules/notifications, modules/plugins, platform/config,
  platform/db
- `modules/ryotql` → modules/accounts, modules/collections, modules/definitions, modules/pages,
  modules/plugins, modules/saved-views, modules/scripts, platform/db, platform/entitlements,
  platform/storage
- `modules/saved-views` → modules/definitions, modules/mutations, modules/plugins, modules/ryotql,
  platform/db, platform/slug, platform/validation
- `modules/scheduler` → modules/mutations, modules/plugins, modules/scripts, platform/config,
  platform/jobs
- `modules/scripts` → modules/automations, modules/definitions, modules/mutations, modules/pages,
  modules/plugins, platform/config, platform/db, platform/egress, platform/entitlements,
  platform/jobs, platform/observability, platform/process, platform/server-run, platform/tool-
  result, platform/transient-values, platform/validation, platform/workflow
- `modules/signal-schedules` → modules/automations, modules/changes, modules/definitions,
  modules/mutations, modules/ryotql, platform/config, platform/db, platform/entitlements
- `modules/system` → modules/assets, platform/build-info, platform/config, platform/db,
  platform/entitlements
- `platform/broadcast` → platform/db
- `platform/config` → platform/egress
- `platform/db` → platform/config
- `platform/entitlements` → platform/config
- `platform/http` → platform/config, platform/egress, platform/transient-values
- `platform/jobs` → platform/broadcast, platform/db
- `platform/observability` → platform/config
- `platform/storage` → platform/config
- `platform/transient-values` → platform/db
- `platform/workflow` → platform/broadcast, platform/db, platform/jobs

### Client

- `modules/access` → modules/demo-protection, modules/device, modules/entitlements, modules/ui
- `modules/assistant` → modules/entitlements, modules/page-authoring, modules/pages,
  modules/plugins, modules/publications, modules/shell, modules/ui
- `modules/auth` → modules/i18n, modules/navigation, modules/server
- `modules/background-submissions` → modules/auth, modules/pages
- `modules/backups` → modules/ui
- `modules/collections` → modules/settings, modules/ui
- `modules/command-center` → modules/assistant, modules/plugins, modules/settings, modules/shell
- `modules/demo-protection` → modules/auth
- `modules/device` → modules/navigation, modules/plugins
- `modules/entity-watches` → modules/auth
- `modules/external-links` → modules/navigation
- `modules/i18n` → modules/plugins, modules/settings
- `modules/imports` → modules/plugins, modules/ui
- `modules/instance-admin` → modules/auth, modules/device, modules/downloads, modules/navigation,
  modules/ui
- `modules/integrations` → modules/auth, modules/demo-protection, modules/device,
  modules/entitlements, modules/imports, modules/navigation, modules/plugins, modules/settings,
  modules/ui
- `modules/navigation` → modules/device
- `modules/notifications` → modules/demo-protection, modules/ui
- `modules/page-authoring` → modules/entitlements, modules/settings
- `modules/pages` → modules/assets, modules/background-submissions, modules/collections,
  modules/demo-protection, modules/device, modules/downloads, modules/entitlements,
  modules/entity-watches, modules/external-links, modules/i18n, modules/ios-live-activities,
  modules/navigation, modules/plugins, modules/provider-add, modules/publications,
  modules/reminders, modules/shell, modules/theme
- `modules/plugins` → modules/auth, modules/entitlements, modules/i18n, modules/ui
- `modules/provider-add` → modules/demo-protection, modules/plugins, modules/ui
- `modules/publications` → modules/assets, modules/auth, modules/collections, modules/demo-
  protection, modules/device, modules/entitlements, modules/external-links, modules/navigation,
  modules/pages, modules/shell, modules/theme, modules/ui
- `modules/reminders` → modules/ui
- `modules/server` → modules/navigation
- `modules/settings` → modules/assistant, modules/auth, modules/entity-watches, modules/i18n,
  modules/navigation, modules/plugins, modules/shell, modules/theme
- `modules/shell` → modules/assistant, modules/auth, modules/background-submissions,
  modules/collections, modules/command-center, modules/demo-protection, modules/device,
  modules/ios-live-activities, modules/navigation, modules/plugins, modules/ui
- `modules/ui` → modules/device

The platform HTTP composition group supplies validated configuration to egress transport.
Configuration uses the pure egress address policy and egress has no configuration import.

## Cycles requiring further decomposition

- The backend graph has a 23-feature component covering the write pipeline, query
  projections, plugin installation, assets, imports, workflows, and lifecycle consumers.
- The client graph has a 20-feature component covering shell, navigation, auth, page
  hosting, query and UI affordances. The previous Imports–Integrations component is gone.

The task pool records the concrete next investigation for each area.
