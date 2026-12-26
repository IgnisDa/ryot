---
title: Build screens
description: Add pages, item pages and components to your plugin with React and the Ryot client SDK.
sidebar:
  label: Screens
  order: 4
---

A plugin's screens are React components in `client/`. Ryot compiles them, loads them into an
isolated frame inside the app and gives them a small SDK to read data, run actions and navigate. The
examples use the Houseplants plugin from the [quick start](/plugins/authoring/quick-start).

## Register screens in the manifest

Screens are listed in the manifest's `client` section. Each file under `exports` is one entry point
whose default export is a React component. Entry files live in `client/entries/`; `ryot plugin build`
rejects an entry anywhere else:

```ts
client: {
	homeView: null,
	entities: { plant: { detailPage: "plant-page" } },
	exports: {
		home: { ...page("client/entries/home.tsx"), routes: ["/"] },
		"new-plant": { ...page("client/entries/new-plant.tsx"), routes: ["/new"] },
		"plant-page": page("client/entries/plant-page.tsx"),
	},
},
```

- **`exports`** names each entry. Its `kind` is `page` for a full screen, `component` for a piece
  other plugins or pages can import, `presentation` for how an item looks in a list or grid,
  `home-section` for a section of Home, or `analytics-section` for a section of the Analytics screen.
- **`routes`** on a page export lists the addresses that open it. `/` is the plugin's home page,
  which people add to the sidebar. A segment that starts with `$`, such as the final segment of
  `/plants/$plantId`, is a parameter.
- **`entities`** chooses what Ryot shows for your entity types: a `detailPage` when someone opens
  one, `listPresentation` and `gridPresentation` for views, and an optional `createRoute`.
- **`homeView`** can name one of your saved views to use as the plugin's home page instead of a
  route.
- **`sections`** on a section export gives each placement a slug, heading, icon and sort order.
  See the [manifest reference](/plugins/reference/manifest#sections-on-home).
- **`notFoundPage`** can name a page to show for unknown addresses.

Your plugin's pages live at `/p/<publisher>/<name>` in the app. You never write those addresses
yourself: navigate with route targets, as shown below.

## Frame a screen

Wrap each page in `PluginScreenFrame`. It renders the title bar, back button, actions and spacing
the same way every Ryot screen does, on phones and desktops:

```tsx
<PluginScreenFrame title={message("home.title")} primaryAction={<Button>…</Button>}>
  …
</PluginScreenFrame>
```

The frame also takes `actions`, `menuActions` (collected into a **More actions** menu) and a `hero`
image area.

Build the content with components from `@ryot-io/plugin-ui-sdk`, such as `Button`,
`StatusMessage`, `QueryStatus`, `Modal`, `Tabs` and `TextField`, and style it with Tailwind utility
classes. Ryot's colors are available as classes such as `text-text`, `text-text-muted`, `bg-surface`
and `border-border`, and they follow the user's light or dark theme. Follow
[Copy and UI](/plugins/authoring/copy-and-ui) for wording, status and layout.

:::caution[Use the SDK's layout values]
Your code runs in a frame, so CSS media queries measure the frame, not the device. Read
`useRyotViewport()` from `@ryot-io/plugin-client-sdk/plugin`, which returns `compact` and the
safe-area insets that Ryot supplies.
:::

## Show text

Every piece of text comes from your message catalog:

- `useMessages(PLUGIN_PACKAGE_ID, catalogMessage)` returns a function that renders a message to a
  string for use in JSX, such as `text("home.empty")`.
- `useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage)` returns messages for props that Ryot
  renders itself, such as a `PluginScreenFrame` title.

Format numbers, dates and lists with `useFormatters()`, so they follow the user's language.

## Read data

Data comes from **recipes**: typed RyotQL queries with a schema for each selected field. Wrap a recipe
in `createRyotQuery` and read it with `useRyotQuery`:

```tsx
const plantsQuery = createRyotQuery(({ client }) =>
  client.data.query(plantsRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)), {}),
);

const plants = useRyotQuery(plantsQuery);
```

`client.pluginIdentity(PLUGIN_PACKAGE_ID)` tells the query which installation's entity types to
read. `QueryStatus` from the UI SDK shows loading and error states and calls its children with the
data once it has loaded.

Queries refresh automatically after your plugin's actions change data. A page can hold fewer rows
than its limit, so follow `hasMore` rather than counting rows; see
[Paging](/plugins/reference/queries#paging). For long lists, use `useRyotInfiniteQuery` with
`LoadMoreButton`, and show its loading state from `isFetchingNextPage`. A screen you share reads its
data through declared queries instead, and a read that needs code runs as a
[computed query](/plugins/authoring/backend#computed-queries); both go through
`client.data.queryDeclared`, as in
[Read declared queries from screens](/plugins/reference/queries#read-declared-queries-from-screens).
Operations change data or call another service, so read through a query unless the read needs an
outside service.

## Present data

Import charts, tables, Markdown, icons, sync marks and schema forms from their UI SDK subpaths, such
as `@ryot-io/plugin-ui-sdk/charts`, never from the libraries behind them.

- Choose a `MetricUnit` with `countUnit`, `durationUnit`, `measureUnit` or `percentUnit`, and pass
  the same unit to figures and chart axes.
- Charts draw the aggregates you give them, so select and aggregate data in declared queries.
  Reporting charts take an explicit reporting time zone.
- A missing value is `null`, never zero.
- Use `EntityArtWell` for missing artwork, and the presentation helpers for item cards instead of
  rebuilding a plugin's fields.

A compact summary of figures and a ranked list:

```tsx
import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useDisplayText } from "@ryot-io/plugin-client-sdk/react";
import { countUnit, MetricGrid } from "@ryot-io/plugin-ui-sdk";
import { RankedBarList } from "@ryot-io/plugin-ui-sdk/charts";

export default function AggregatePresentation() {
  const { compact } = useRyotViewport();
  const text = useDisplayText();
  return (
    <main className="space-y-4 p-4">
      <MetricGrid
        compact={compact}
        variant="tiles"
        metrics={[
          {
            key: "recorded",
            label: text("Recorded"),
            value: 12,
            unit: countUnit((count) => (count === 1 ? "item" : "items")),
          },
        ]}
      />
      <RankedBarList
        rows={[{ key: "recorded", label: text("Recorded"), value: 12 }]}
        formatValue={(row) => String(row.value)}
      />
    </main>
  );
}
```

## Run an action

To change data from a screen, call one of your plugin's operations with `createRyotMutation` and
`useRyotMutation`. This button records a watering through the `water-plant` operation built in
[Backend code](/plugins/authoring/backend):

```tsx title="client/water-button.tsx"
import { createRyotMutation, useMessages, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Button } from "@ryot-io/plugin-ui-sdk";

import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { waterPlantContract } from "../shared/water-plant";

const waterPlant = createRyotMutation<
  typeof waterPlantContract.input.Type,
  typeof waterPlantContract.output.Type
>(({ input, client }) => client.operations.invoke({ input, contract: waterPlantContract }));

export function WaterButton(props: { readonly plantId: string }) {
  const water = useRyotMutation(waterPlant);
  const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
  return (
    <Button
      variant="secondary"
      disabled={water.isPending}
      onClick={() => water.mutate({ plantId: props.plantId, wateredAt: new Date().toISOString() })}
    >
      {text("home.water")}
    </Button>
  );
}
```

If the operation refuses the request, the error carries the operation's own message. Show it with
`formatError(t, error)` from `@ryot-io/plugin-client-sdk/react`.

## Collect input in a form

Build forms with `useAppForm` and `Form` from `@ryot-io/plugin-ui-sdk/form`. Plugin frames can't
submit native `<form>` elements, so `Form` submits when someone presses Enter in a text field, and
`form.SubmitButton` submits on click. Each field's `field.TextField`, `field.TextArea`,
`field.NumberField`, `field.Select`, `field.RadioList`, `field.TagInput` or `field.Checkbox` draws the
label and connects its error. Errors appear once a field loses focus or after a submit attempt.

```tsx title="client/plant-form.tsx"
import { useMessages, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";

import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { renamePlant } from "./rename-plant";

export function RenamePlantForm(props: { readonly plantId: string }) {
  const rename = useRyotMutation(renamePlant);
  const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
  const form = useAppForm({
    defaultValues: { name: "" },
    onSubmit: ({ value }) =>
      Effect.runPromise(
        rename
          .mutateEffect({ plantId: props.plantId, name: value.name.trim() })
          .pipe(Effect.ignore),
      ),
  });
  return (
    <Form form={form} label={text("plant.rename.title")}>
      <form.Field
        name="name"
        validators={[
          {
            triggers: ["change", "blur"],
            run: ({ value }) => (value.trim() === "" ? text("plant.rename.required") : undefined),
          },
        ]}
      >
        {(field) => <field.TextField label={text("plant.rename.name")} />}
      </form.Field>
      <form.SubmitButton>{text("plant.rename.save")}</form.SubmitButton>
    </Form>
  );
}
```

Validators return translated text, so every error reaches people in their language. A refused
request stays on the mutation; show `rename.error` with `formatError(t, error)` beside the form.

For entity types with an `editor`, you do not need an operation to create or edit them:
`EntityEditorScreen` from `@ryot-io/plugin-client-sdk/entity-editor` renders Ryot's form and saves
it for you.

## Navigate

- `PluginLink` renders a link: `{ kind: "entity", entityId }` opens an item, and
  `{ kind: "plugin-route", packageId, path }` opens one of your routes.
- `useRyot().navigation.push(target)` and `.replace(target)` navigate from code.
- `usePluginParams()` reads route parameters such as `$plantId`, and `usePluginSearch()` reads the
  query string.
- `usePluginLocation()` tells an entity page which item it is showing:

```tsx
const location = usePluginLocation();
if (location.kind === "entity") {
  // location.entityId and location.entitySchemaSlug
}
```

Ryot keeps scroll position and focus as people move back and forth, so do not reset them yourself.

Back leaves the screen. When a step or an unsaved form should react to Back instead, call
`useBackGuard(enabled, onBack)` from `@ryot-io/plugin-ui-sdk`: while `enabled`, a Back press runs
`onBack` and the screen stays open. An open menu or dialog still closes first.

## Device storage

`useDeviceStorage` keeps a per-device preference, such as a chosen sort order. It is not a cache for
data. The frame has no `localStorage`, so the hook goes through Ryot:

```tsx
const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
const order = useDeviceStorage({
  key: "episode-order",
  schema: Schema.String,
  pluginId: identity.pluginId,
});
```

Once `order.status` is `"ready"`, `order.value` holds the stored value and `order.set` and
`order.remove` change it. They return nothing and update `value` straight away. If the write fails,
`value` goes back to what it was and `order.error` holds the reason until the next write. `value` is
`null` until something is stored, or when the stored value no longer matches the schema. Values are kept per server, user and plugin, are never synced to other
devices, and are removed when the person signs out. Each value can be up to 64 KiB of JSON and each
plugin up to 1 MiB in total; a write past that fails. Draft previews read and write the same values
as the active plugin. Keep anything that matters on the server through an action instead.

## Other capabilities

| Need                               | Use                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------- |
| Keep a preference on this device   | `useDeviceStorage`. See [Device storage](#device-storage).                  |
| Read the user's plugin preferences | `usePluginUserSettings`, for fields in your manifest's `userSettingsSchema` |
| Upload a file                      | `client.uploads.uploadTemporary` or `uploadPermanent`                       |
| Show items in a list or grid       | `defineEntityPresentation` and `EntityResults`                              |
| Suggest prompts to Ryo             | `client.assistantStarters` in the manifest                                  |

To load a file shipped with your client, such as a sound, use `HttpClient` from
`@ryot-io/plugin-client-sdk/plugin` instead of `fetch`, and run the effect with
`useRyotSchedule().run`, which provides the client. A screen can request only client files;
read data through queries and actions.

The [client SDK](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-client-sdk/README.md)
and [UI SDK](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-ui-sdk/README.md) READMEs
describe every export, and the
[fixture plugin's screens](https://github.com/IgnisDa/ryot/tree/main/plugins/fixture/client) use
most of them.

## Let people share your items

People can put your items on a [shared page](/concepts/sharing). Visitors see values that Ryot
copied, and never load your screen or run its queries. Without any declarations, a page shows an
item's name only.

- Pass the cover image to `publishingFields` in the entity's presentation.
- Add `sharing` to the browse fields a page may show. Say whether each one is about the item or
  about its owner. A rating, a date or a status says something about the owner.
- Add `publishing` to a query whose totals or chart people would want to show.
- Add `startingPoints` for pages people are likely to want from your plugin.

The [manifest reference](/plugins/reference/manifest/#shared-pages) describes each of them. Then
share one of your items and check that everything about you starts unticked.
