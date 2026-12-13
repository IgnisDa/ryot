# Phase 13 journal rehearsal

The [Places recipe](../../../../apps/docs/src/content/docs/agents/index.md#build-a-places-journal)
uses the normal tracker editor and the same design contract available to Ryo and MCP.
There is no built-in Places package. Start with a named place and a Visit. Every
additional answer is optional in the uncustomized form.

## What required development

| Task | Where the original builder stopped | What the builder can now do |
| --- | --- | --- |
| Record a shared order | A rating described the whole visit. | Add a Rated list. Each row has its own rating, preference and favorite mark. Keep earlier text and review proposed rows when editing an old visit. |
| Compare return visits | The hint only displayed scalar answers. | Pick the list as the previous answer. Open an item to compare repeated names and see manual favorites separately from consistently high ratings. |
| Put visits on a map | Text coordinates could not produce pins. | Add Location, turn on Map and optionally choose a yes or no filter. The timeline includes entries without locations. |
| Keep photographs | No private file answer, thumbnail reader or restoration path existed. | Add Photos. The entry owns its attachments. Removing its last reference removes that photo. Unattached uploads are eligible for cleanup after seven days on a subsequent upload. Only attached photos enter backups. |
| Connect a holiday to books and visits | The builder could only copy their titles. | Create Trips with Links and choose the History entries. Date filters narrow candidates without asserting a relationship. Linked events receive their restored identifiers. |

## Boundaries

The map uses bundled Natural Earth outlines. It works without an external tile server
and does not offer street or address search. Precise coordinates come from manual
input or an explicit device request. The local calendar day is saved alongside the
instant. A visit does not store an inferred time zone. Summaries and the map reflect
the pages loaded so far. Repeated names are compared within a field and item, ignoring
case and surrounding whitespace. Distinct spellings remain distinct. Conversion from
free text requires reviewing each entry.

Trips is a second tracker over linked history. A separately launchable application
still belongs to the later application phase. Archiving a tracker leaves history
intact. An agent can propose these fields but cannot read their structured answers.

For coffee, use the item for a bean, the entry for a tasting and numeric questions
for dose, temperature and time. Repeatable rated lists work for sensory comparisons.
Repeatable groups of arbitrary measurements and interactive extraction charts still
need development. For Game Sack, links can reference existing game history. Linking
an unplayed catalog item, mapping episode segments onto a video player and retaining
segment progress through game merges need a specialist implementation. This phase
does not claim those workflows are available in the generic editor.
