# Documentation Assembly

- Content lives in `src/content/docs`; the sidebar in `astro.config.ts` autogenerates leaf directories ordered by `sidebar.order`, except `concepts`, whose pages are listed explicitly. Add redirects there when moving a page, and keep `importing/<slug>` and `concepts/pages` stable: shipped manifests and the client link to them.
- Write short, actionable user documentation for a non-technical audience. Plugin authoring pages (`plugins/authoring`, `plugins/reference`) address developers and are the canonical authoring contract: update them with plugin-facing contract changes.
- `src/data/configuration.json` (kernel configuration and shipped plugin manifests) and `src/content/docs/changelog.md` (the root `releases/` directory) are outputs of the `generate` task; `build`, `check` and `dev` depend on them, and they are not committed.
- Keep the `satteri` dev dependency on the exact version `@astrojs/starlight` depends on; it lets the build externalize Starlight's component processors so their native binding resolves under Bun's isolated install.
