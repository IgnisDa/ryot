# Ryot CLI

- Keep the CLI limited to `plugin build`, `plugin push` and `plugin messages`; derive script declarations from compiled entries, never the authored manifest.
- `plugin push` uploads source only and lets the server build it; it compiles locally only with `--check`, through the same steps as `plugin build`.
- Keep the build pipeline in `@ryot-io/plugin-build`; the CLI only reads the source tree, provides the build's ports, resolves dependencies from `node_modules`, and writes the archive.
- Validate manifests and definitions with `@ryot-io/definitions`, and require all declared backend/client compilation to succeed before replacing the archive. Archives carry the source tree the build read, plus the compiled build only with `--cache`.
