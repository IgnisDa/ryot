# Plugin Templates

The source trees an agent starts a private plugin from. Each template directory is a
complete plugin source tree (`manifest/`, `backend/`, `client/` and `shared/`), typechecked,
formatted and linted here against the plugin SDKs, so the code agents learn from is code that
builds.

| Template   | Starts                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------- |
| `blank`    | A workspace home screen and nothing else                                                     |
| `tracker`  | An item type with a `logged` event, the `log-item` operation and a home list with **Log**    |
| `screen`   | A screen over the person's existing data: the items they added most recently                 |
| `provider` | An item type filled by a provider that searches `https://api.example.com`, with **Add item** |

Template screens read their data through manifest queries with `client.data.queryDeclared`, the
only queries a shared screen's visitors can run.

From the repository root, `bun run --cwd kernel/backend generate:template-messages` writes each
template's git-ignored `shared/messages.generated.ts`. The kernel backend generator embeds the templates in
`kernel/backend/src/modules/plugins/drafts/templates.generated.ts`; creating a plugin from a
template replaces its placeholder package ID and its English `plugin.name` (see the [plugins module README](../src/modules/plugins/README.md)).
