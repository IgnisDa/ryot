# Client artifacts

Compiled client artifacts are immutable code and assets. `ClientArtifactsRepository` writes the generic `client_artifact` and `client_artifact_file` tables under the caller's transaction. Plugin revisions and authored pages reference an artifact hash; the repository does not depend on plugin ownership. Installing an archive trusts its compiled executable client code: archive validation checks structure, format, content hashes, limits, MIME types, and manifest consistency, but does not reproduce compilation or prove provenance.

Kernel and page artifacts store the client versions they were built for as data; reads decode any
recorded versions, and `isCurrentServerArtifact` decides whether they match the running ones.
`ClientArtifactStore.retain`, which snapshot capture uses, fails with `ClientArtifactOutdated` for a
stored artifact recorded with other versions, so capture never freezes code awaiting a rebuild.

Page artifacts preserve `pageDeclarationHash` in generic artifact metadata and reconstruct with `kind: "page"`; immutable conflict detection includes that declaration identity. Page source definitions stay in the authoring-owned page table.

Assembly writes one `plugins/client-image.json` with runtime and kernel renderer bytes and the public hashes of shipped plugin archives. Shipped plugin bytes stay in the archives and are persisted by ingestion. `ImageClientArtifacts` validates this manifest on startup. `ClientArtifactStore` reads image bytes first and otherwise reads persisted bytes. Public visibility is determined solely by the image hash set: a private revision referencing a public image hash receives the same public bytes. Runtime-installed system plugins and user plugins without an image-public hash require a capability.

Every static file uses `/api/page-bundles/:artifactHash/:accessKey/*`. `accessKey` is `public` for an image-public hash or a reusable, 15-minute, per-user/per-hash grant token. The stored grant key holds only the token hash. The asset handler checks the hash, canonical path, and access capability before reading the file. Successful files are immutable and cacheable (public cache for image-public bytes, private cache otherwise). A cached file remains available in the browser after grant expiry. Composition documents are generated separately by the authenticated client-page document endpoint.

Artifact grants may carry a generic scope validated by the feature's `ClientArtifactGrantAuthority`.
Publication scopes bind file access to a live visitor session and publication revision, including
link revocation and expiry, owner disablement, and the publication switch. Owner document grants
remain unscoped. Unknown scoped grants are denied by the default authority.
