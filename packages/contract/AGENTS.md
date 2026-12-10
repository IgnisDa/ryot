# HTTP Contract

- Keep this package client-safe, including type imports: no backend, database, auth-server, Node, or Bun dependencies.
- Keep HTTP wire schemas generic. Plugin manifests and environment-key naming live in `src/modules/plugins`; bridge schemas belong to `@ryot-io/plugin-client-contract`.
- `src/schema/brands.ts` aggregates the full API's branded identifiers, including identifiers shared with `@ryot-io/instance-contract`.
- HTTP endpoint changes update `src/contract.ts`, the contract module, and its backend implementation.
- `mutationPolicy` treats an `AuthMiddleware` endpoint as `read` for GET and `write` otherwise. Annotate `MutationPolicy` only to override that: `read` for POST reads, `demo-write` for writes demo accounts may make.
