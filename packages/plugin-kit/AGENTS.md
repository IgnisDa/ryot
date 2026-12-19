# Plugin Kit

- Public entry modules (`compression.ts`, `config.ts`, `effect.ts`, `import-inputs.ts`, `languages.ts`, `manifest.ts`, `messages.ts`, `operations.ts`, `ryotql.ts`, and `schema.ts`) are aggregation points. Internal imports use defining modules.
- Plugin Kit is the only plugin-facing path for environment-neutral code (Effect, RyotQL, recipes, schemas, messages, manifest helpers). Each symbol is exported from exactly one Plugin Kit or plugin SDK entry point.
