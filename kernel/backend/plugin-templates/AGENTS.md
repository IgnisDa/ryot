# Plugin Templates

- Templates teach agents: write them as the shipped plugins are written, with neutral vocabulary
  that agents rename.
- Each template declares its package ID once, as the literal `"template/plugin"` in
  `shared/plugin-identity.ts`, and names itself with `plugin.name` in `shared/messages/en.json`.
  Creating a plugin replaces both.
- Ship only `en.json`.
