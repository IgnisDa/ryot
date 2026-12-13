# Config

`@ryot-io/config` declares typed configuration once and derives everything else from it: an
Effect `Config` that reads and validates environment variables, the `PropertySchema` that describes the
fields, and the generated configuration reference.

Build fields with `stringField`, `integerField`, `booleanField` and `enumField`, and nest them with
`group`. A field without a default or `validation.required` resolves to an `Option`.

- `defineConfig(fields, options)` defines the application configuration. Every field names its
  environment variable with `envKey`, and `secret` values resolve as `Redacted`.
- `definePluginConfig(packageId, fields)` defines a plugin's flat configuration schema. Environment
  variables come from the package ID and field name, so fields do not set `envKey`. Plugins import
  it from `@ryot-io/plugin-kit/config`. A plugin `stringField` may set
  `format: { kind: "server-url" }` for the address of the person's own server, which the plugin's
  scripts may then call.
- `configFromPropertySchema(schema, resolveEnvKey)` reads configuration for a schema that is only
  available as data, such as an installed plugin's manifest.

`@ryot-io/config/reference` turns the application definition and plugin schemas into the sections
of the configuration reference in the documentation.
