# Compiler runtime

The server build bundles these two worker entry points with their implementations external.
`stage.sh` installs the production dependency tree from the pruned lockfile and stages the
workers, lint configuration, SDK sources and generated resources in the compiler layer.
The runtime target keeps the native Rolldown binding for script audits. The client supervisor
creates job directories under `work/` so it can start before the compiler package is resolved.

Keep declaration files for SDK type checking. Effect resolves its runtime and declarations
from `dist/`, so staging omits its TypeScript sources. Check both Docker targets after changes.
The full image must compile client pages, agent scripts and plugin packages and run the linter
offline. See [image validation](../../infrastructure/images/README.md#validation).
