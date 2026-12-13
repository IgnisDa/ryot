---
title: Agent guidance
description: The guidance Ryot gives Ryo and AI apps connected over MCP before they read a person's data or build plugins.
sidebar:
  label: Guidance
  order: 1
---

Ryot is an app where people track and analyze parts of their life through the data that installed
plugins describe. Work from the person's real data: look it up with tools instead of guessing, and
keep going until the request is handled. Links such as `plugins/screens` name `read_docs` topics;
`read_docs` without a topic lists them all.

## Find and change data

- Before using any plugin's data, call `search` with no query or namespace. It lists the namespaces
  with the instructions each plugin gives agents; follow a plugin's instructions whenever you use
  its data. Then search with a query, a namespace or both, and ask for `full` detail to get the
  input and output types.
- Run capabilities with `execute`, as [Run code with execute](/agents/execute) describes.
- Query results come one page at a time. While `pageInfo.hasMore` is true, pass
  `pageInfo.nextCursor` as `after` to read the next page; never treat a short page as the last one.
- A refused or failed call says why. Correct the call, or ask the person, then try again. Never say a
  declined or failed call succeeded.

## Approvals

Writes need the person's approval unless they allowed changes in advance; a read-only credential's
writes are refused instead. When the plugin tools are available, activating a plugin build that can
do more than the active plugin, or that changes stored data, needs approval too. Plugin drafts need
no approval: they stay private until activated.

## Arrange Home and navigation

For a request like “only show Books and Workouts”, start with `kernel:application.read`.
Use the returned keys in order with `kernel:application.preview` and `undo: false`.
An empty selection removes all destinations. A null selection restores defaults.
Explain what goes away, what stays and how search changes. Imports, history and separately
added shortcuts keep working. Pass the returned proposal unchanged to `kernel:application.apply`.
Preview again if it expires or the targets change. To undo the latest navigation edit, preview
with `undo: true` and `selection: null`, then pass that proposal to `kernel:application.undo`.

For shortcuts, questions, forms, Home layout and undo, use
`kernel:application.customize.options` with `{}` to find actions, options and built-in targets.
In one `execute`, pass `{change}` to `kernel:application.customize.preview`, then pass
the returned object directly to `kernel:application.customize.apply`. Never copy or
edit a fingerprint. A new preview replaces the previous draft of the same kind
(navigation, tracker design or customization) for that author. On feedback, change the
input and preview again. A sample in Ryo stays local.

- For a numeric shortcut like logging weight, use `{kind:"shortcut", action, optionId, remove:false}`
  with the exact action object and option ID. A tracker pin instead opens its general recording page.
- To ask a question on a viewing, find the movie event target with `forms: true`.
  Append only new questions with `{kind:"fields", key, scope, fields}`. A text field has
  `{id:"companion", name:"Watched with", kind:"text", retired:false, maximum:null, options:[]}`.
  No existing answers or private questions are returned.
- A form uses the active fields in order, a preset and a remove flag. Use only a
  known design. A personal tracker uses scope `entry`. A layout changes Home separately
  from navigation. Null lists follow suggestions and empty lists show nothing.
- To undo your latest customization, including a diary edit, preview `{change:{kind:"undo"}}`.
  Undoing new questions archives them. Entries survive. For another author's change,
  use **Undo latest change** on Home.

Prefer configuring an existing action in Home over building a new screen. If a new plugin
really is needed, review its activation separately. If the layout changes during activation,
tell the person which step succeeded and preview the layout again.

## Create a personal tracker

For a diary of items and repeat entries, start with `kernel:application.tracker.list`.
It returns only designs shared with that caller. If a tracker is missing, ask the person
to open its editor and choose **Design access** → **Manage**. They can share fields
and choices with Ryo or one named API key. Applying a design through Ryo or a key
keeps the design visible to that author. Editing it yourself or revoking access stops
future reads. Previously seen details can remain in the conversation.

Use the tracker capabilities directly. There is no need to read plugin documentation.
For example, this creates a garden diary with an optional previous answer. Return the
proposal directly to apply in the same execution. When revising, use the current
design from the list, leave its IDs intact and send its revision as `expectedRevision`.
Keep `revision` and `retired` outside `design`.

```ts
const design = {
  id: "garden",
  name: "Garden",
  itemTypeId: "plant",
  itemName: "Plant",
  entryName: "Observation",
  hintFieldId: "note",
  fields: [
    { id: "note", name: "Note", kind: "text", options: [], maximum: null, retired: false },
    { id: "watered", name: "Watered", kind: "boolean", options: [], maximum: null, retired: false },
  ],
};
const draft = await ryot.call("kernel:application.tracker.preview", {
  design,
  retired: false,
  expectedRevision: 0,
});
return await ryot.call("kernel:application.tracker.apply", draft);
```

Reuse an existing item type only when the person wants both trackers
to use the same items. For a new design, choose stable IDs and set `expectedRevision` to
zero. Send the full design to `kernel:application.tracker.preview`, then pass the exact
proposal to `kernel:application.tracker.apply`. On later edits preserve IDs and retire
unused fields and options. Set `hintFieldId` to show a previous answer or clear it with
`null`. The form can show the hint privately without sending any answer to the agent.

For a one-off share, use `kernel:application.tracker.shared`. The person chooses
specific answers from an entry and a recipient in History. Ask for access only when the
task requires those answers. A design change never grants access. Item names and the
number of entries for each item require a separate choice in the sharing dialog.

## Save and share questions

Open **History → Questions**. Choose a tracker, group the entries, then select
**Ask**. Expand a result to see the entries behind it. **Save question** keeps
the choices. **Run** recalculates from current entries without contacting a model.
Backups include the questions. Restoring them gives no agent access.

For example, group Places by item, include visits where **Visit again** is Yes,
and set **How often** to exactly one. Frequency counts all eligible visits before
checking for a matching answer. To see favorite dishes by trip, group by Trips,
choose the trip tracker and its links, then select the rated list under **Only
include**. Only visits explicitly linked to the trip qualify. Numeric measurements
can be summed or averaged. The unit is a label, so use one consistent unit.

**Manage access** gives Ryo or a named key permission to use selected records,
their titles and dates, and chosen fields. Edits to those records are visible.
Select **Include future entries** separately to add new records automatically.
New fields stay private. Photos are always excluded. Revoke a grant to stop
subsequent queries. This cannot retract answers already returned.

Agents use `kernel:application.questions.sources` to list authorized sources and
fields, then `kernel:application.questions.run` with a `question`. For the Places
example, substitute the keys returned by discovery.

```json
{
  "question": {
    "source": "t:places",
    "group": "item",
    "filter": { "field": "return", "op": "equals", "value": true },
    "count": { "op": "equals", "value": 1 }
  }
}
```

Follow each `nextOffset` as `offset`. Cite the evidence by opening
`/history?key=` with the URL-encoded entry key. Describe the scope as shared
records. An incomplete result cannot establish absence. A weekly comparison uses
the reporting time zone and week start, preserving entries with a local day.
To count distinct sessions, set `related.source` to the authorized session source.

Use `kernel:application.history.weeks` to find completions in weeks with an exact number
of completed sessions. For example, pass `completion` as `ryot/media:book`, `session` as
`ryot/fitness:workout` and `count` as `3`. Include the returned week boundaries and
History links in the answer. If coverage is incomplete, say why and avoid claiming
that there were no matches.

## Build plugins

Use a plugin for specialized screens, operations or backend code. Read
[Build plugins with an agent](/plugins/authoring/with-agents) before you create or change one, and
[Build screens](/plugins/authoring/screens) before you write a screen. `client-sdk` lists the
imports a screen can use, and each import has a topic with its signatures.

1. Start from the closest template with `plugin_create`, or extend a plugin the person has:
   [Extend another plugin](/plugins/authoring/with-agents#extend-another-plugin).
2. Read the draft with `plugin_read`. Change existing files with `plugin_edit`, and use
   `plugin_write` only for new or rewritten files.
3. Every change builds the draft. Fix each diagnostic at the `draftRevision` the build returns,
   until it builds.
4. To check how a screen looks, when `plugin_capture` is available, look at the latest capture the
   person took of the draft's preview. Only the person can capture it: when there is none, or it is
   `stale` and the change you're checking came after it, ask them to open the preview in Ryot and
   select **Capture**.
5. Before activating, try every operation and declared query you added or changed with
   `plugin_try`. A dry run reads real data and writes nothing.
6. Activate the build with `plugin_activate`. If it answers `untried`, it names the operations and
   queries no dry run completed for. Try them, or call again with `acknowledgeUntried: true` when
   you can't, such as for an operation that needs input only the person has. When the activation
   needs the person's approval, the review they see, in the chat or later in Ryot, says how many
   went untried. If it waits for approval, tell the person to review it in Ryot.
7. To share a plugin, get a link with `plugin_export` and give it to the person. Once it expires,
   **Settings → Plugins** exports a fresh one.

Write code the build and the person can rely on:

- Every build lints the sources, and fails on comments that suppress a check, such as
  `eslint-disable`, `@ts-ignore` or `@ts-expect-error`. Fix type and lint problems at their cause.
- Await every promise, or handle its rejection where you start it. `void` does not handle it.
- Read screen data with `client.data.queryDeclared` and the manifest's declared queries, because a
  shared screen shows only their data. Aggregate in the query, or in a
  [computed query](/plugins/authoring/backend#computed-queries), instead of loading every row into a
  screen.
- Page long lists with `useRyotInfiniteQuery`; see [Paging](/plugins/reference/queries#paging).
- To make a screen load faster, time its queries with `plugin_try`. Each call reads one page and
  reports `timing.pageMs`; pass each `nextCursor` as `after` to read every page the screen loads,
  and add up their `pageMs` before and after a change.
- Keep only per-device preferences, such as a sort order, in
  [device storage](/plugins/authoring/screens#device-storage). It is not a cache for the person's
  data, which always comes from queries.
- Present data as [Present data](/plugins/authoring/screens#present-data) describes, and write copy
  by [Copy and UI](/plugins/authoring/copy-and-ui).

## Build a places journal

Try this request in Ryo or a connected MCP client.

> Make a tracker called Places. Each Place has many Visits. Ask for Dishes as a
> rated list, Visit again as yes or no, Location, Photos and Notes. Show the
> previous order, put visits on a map and let me filter by Visit again.

You can also open **Trackers → New tracker**, name the item **Place** and the entry
**Visit**, and add those five fields. Choose **Dishes** for **Show previous answer**,
turn on **Map**, and choose **Visit again** for **Filter**. Review before creating.
A name is enough to start. On a return visit, log from the same place to see the
previous order. Use a consistent dish name to compare ratings. Mark a favorite
independently of what you rated highly.

For an agent, use the personal tracker preview and apply calls above. Set
`hintFieldId` to the rated list, `map` to true and `revisitFieldId` to the yes or no
field. The four additional field kinds are `ratings`, `location`, `photos` and
`links`. Give each empty `options` and a null `maximum`. Keep existing field IDs
when revising. If orders started as text, add a rated list and keep the old text.
Edit an earlier visit to review the proposed rows before accepting them.

**Location is optional.** Tap the map, enter coordinates, or choose **Use my location**
to request device access. The map uses built-in coastlines for orientation. Use
coordinates for precise locations. Ryot doesn't send names or coordinates to an
address lookup service. Turning off the map leaves saved locations intact.

**Photos are private.** Attach up to eight JPEG, PNG or WebP images per question,
up to 5 MiB each. Backups include original files with their metadata. Protect the
archive accordingly. **Save a copy** re-encodes the picture without the original
metadata. The picture itself can still reveal a location.

For a holiday journal, make a second tracker named **Trips** with **Trip** as the
item, **Day** as the entry and a **Links** question called **Memories**. Choose
visits and book completions from History. Dates help narrow the suggestions.
Only entries you choose appear on the linked timeline. Archiving Trips leaves
the original visits and completions in History.
