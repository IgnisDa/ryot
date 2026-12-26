# Docs

The documentation site, built with Astro Starlight. Pages live in `src/content/docs`.

`check` runs `tooling/check-phrases.ts`, which rejects filler phrases such as "simply", "out of the
box" and "This page covers" in page prose, ignoring fenced and inline code. The phrases come from
`@ryot-io/i18n/compiler/phrases`, shared with the app's catalogs and the website. Its `EXCEPTIONS` map lets
a page quote a phrase it names, such as the copy guide.

The import and integration tables use the same catalog as the website. `tooling/public-catalog.ts`
owns publication decisions and descriptions. Use `null` for a shipped entry that belongs on neither
site, or `website: false` for an import shown only in the docs. Names, integration types and Pro
requirements come from the shipped manifests. After building the shipped plugins, refresh the
checked-in catalog from the repository root and commit it with the changes.

```sh
bun apps/docs/tooling/generate-configuration.ts --write-public-catalog
```

Normal docs generation verifies publication decisions, page links and the snapshot.
