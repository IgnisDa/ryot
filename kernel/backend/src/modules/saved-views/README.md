# Saved views

`definition_saved_view` owns built-in saved views from kernel definitions and active plugin
revisions. The `user_saved_view_effective` view projects a user's listed built-in views for
navigation, page preparation, and RyotQL. Changing a definition updates what the user sees without
copying it into each account; an unavailable definition does not appear in the effective view.

Kernel views use a kernel reference and local slug; plugin views use an exact local plugin ID and
local slug. Built-in IDs frame the user, owner kind, owner ID, and slug, and remain stable across
revisions. View names are messages stamped with their owner's namespace.

Entity-browser and collection-browser settings declare a `subject`: the entity table alias the
source exposes and one or more owner-qualified entity schemas. Validation requires the alias to
resolve to an `entity` table in the source query and subject schemas to be unique. For a single
subject, page preparation resolves its library or creation route from the owning plugin.

Renderer settings declare `controls: { search?, filter?, sort? }`. Search names a declared string
parameter; filter and sort enable the document's controls. Field definitions live in the authored
query document rather than in renderer settings. Browse controls resolve effective schema
declarations on the server; results-table and membership controls may name another rows projection
explicitly.

Built-in definition rows persist validated bound `arguments`, plus saved `filter` and `sort`. A
source entity reads this saved selection, isolated from the outer request's transient values. On
manifest materialization, the server adds the subject-schema guard and derives `count.count` and
`ids.id`; entity-browser sources also receive the six shared reserved fields in
`contract/modules/saved-views/entity-browser-fields`.

Read paths do not re-decode renderer settings: the repository, definitions, page preparation, and
the RyotQL saved-view source pass stored records through so typed consumers (kernel renderers and
the client saved-view route) decode them at the edge.
