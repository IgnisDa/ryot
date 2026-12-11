# Kernel Messages

`@ryot-io/kernel-messages` owns the kernel's message catalogs. Copy stays product-agnostic.

- `messages/<locale>.json` are the sources, in the `@ryot-io/i18n` catalog format. English
  (`en.json`) is the source locale and contains only keys that code references.
- `bun run build` validates locale JSON and ICU arguments, then generates `dist/catalog.ts` and
  the data and declarations under `dist/locales/`, including `en-XA`. The build's inputs are the
  catalog sources and compiler dependencies, so it also runs in pruned workspaces. The production
  image ships `dist/` alongside the compiler workspace sources.
- `bun turbo check:references --filter=@ryot-io/kernel-messages` checks the generated English
  catalog against the kernel and shared package sources. It fails on unknown and unused keys.
  The root check and Main CI workflow run this task from the full checkout. Turbo tracks scanned
  sources as inputs to this task.
- `/catalog` exports `KernelCatalog`, `kernelLocales`, `KernelLocale` and
  `loadKernelCatalog(locale)`, which imports a locale module lazily. `/locales/<locale>` exports
  that locale's compiled `catalog`.
- `/message` exports `kernelMessage`, the typed builder for `kernel` namespace messages, and
  `kernelText`, the local builder for the manifest text of kernel definitions
  (`packages/definitions`), whose namespace is stamped where they are served:

  ```ts
  kernelMessage("settings.preferences.week-start.default", { day: "Monday" });
  ```

- `/testing` exports `testKernelRegistry`, `testKernelText` (renders a `Message` in English),
  `testFormatters` and `testText` (brands a literal as rendered `Text`) for kernel, SDK and plugin tests.

UI keys are prefixed by owner: `common.*` for generic words, `ui.*` for the UI SDK, `sdk.*` for the
client SDK, `renderer.*` for kernel renderers and `recipe.*` for kernel recipe display text.
`plugin-review.*` describes a plugin activation review wherever it is shown: the client and MCP
confirmations render it through the contract's `modules/plugins/activation-review`.

Type names and field labels are sentence case, so visible text shows them on their own, as a
title, heading or label beside a plain verb button, never inside a sentence ("New Show season").
Only an accessible name, whose letter case is not heard, embeds one (`ui.select.search-field`).

Error reasons use `error.<area>.<problem>` keys, where `<area>` is the owning backend module or
contract concept (`error.storage.write-failed`, `error.validation.invalid`). One sentence has one
key; callers in other modules reuse it. Identifiers, paths and user text are string parameters,
counts and limits are `number` arguments, and enumerations are `select` codes, never English
fragments.

`kernelLocales` lists the available translation catalogs. The account locale can carry a regional
tag such as `en-AU` while using the `en` catalog. The language picker shows the pseudo-locale
`en-XA` when it is the saved locale.

The authored locales are English (`en`), German (`de`), French (`fr`), Spanish for Spain
(`es-ES`), Brazilian Portuguese (`pt-BR`), European Portuguese (`pt-PT`), and Simplified Chinese
(`zh-Hans`). Non-English translations are drafts awaiting native-speaker review. Add each locale's
catalog here and in the plugins that ship translated UI; the shared compiler, preference schema,
and language picker discover kernel locales from these files. Native resources follow the
[client's localization instructions](../../kernel/client/README.md#native-text).
