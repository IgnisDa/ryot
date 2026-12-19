# TS Utils

`@ryot-io/ts-utils` holds small, environment-neutral helpers that know nothing about Ryot's domain.
Each module is its own entry point, such as `@ryot-io/ts-utils/json`.

| Module            | Provides                                                                      |
| ----------------- | ----------------------------------------------------------------------------- |
| `backoff`         | Exponential backoff delays.                                                   |
| `bytes`           | Byte array comparison, concatenation and UTF-8 encoding.                      |
| `crypto`          | SHA and HMAC digests, and canonical hashes of file sets.                      |
| `executable-text` | Exact UTF-8 encoding for script source, keeping the BOM and every code point. |
| `json`            | Stable stringification, JSON equality and byte-size limits.                   |
| `listeners`       | A minimal listener set.                                                       |
| `lodash`          | The few lodash functions the codebase uses.                                   |
| `metrics`         | Recording an Effect metric with attributes.                                   |
| `order`           | Code-unit string ordering that does not depend on locale.                     |
| `path`            | Canonical relative path checks.                                               |
| `posix-path`      | POSIX path operations; importing it builds Effect's `Path` service.           |
| `predicates`      | Plain-object and array type guards.                                           |
| `slug`            | Slug generation.                                                              |
| `uuid`            | UUID generation.                                                              |

Plugins do not depend on this package directly; `@ryot-io/plugin-kit` exposes the helpers they need.
