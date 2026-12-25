---
title: Write copy and design screens
description: Write plain interface text and build screens from Ryot's components so your plugin reads and looks like the rest of Ryot.
sidebar:
  label: Copy and UI
  order: 5
---

These rules apply to every screen in Ryot, both its own and the ones plugins add. The terminology also
applies to emails and these docs. Every word, badge, icon and animation must do at least one of three
jobs: show people where they are, tell them the state of something, or make a task quicker. If it does
none of them, remove it.

`ryot plugin messages` rejects some of these patterns in English catalog messages, such as filler
words, and warns when a hint only repeats its label. If the text is right anyway, list the rule in the
message's `copyExceptions`. Lint rules catch more in Ryot's own screens, website and docs. Review
catches the rest.

## Voice

Write plain, literal text in sentence case and US English. Describe the person's task, not how Ryot
carries it out.

| Instead of                                                   | Write                             |
| ------------------------------------------------------------ | --------------------------------- |
| Accepted by providers                                        | Sent                              |
| Make it yours                                                | Create your account               |
| Your training starts here                                    | Log your first workout            |
| Just started? Skip the amount                                | Skip amount                       |
| Could not load your imports. Check the server and try again. | Couldn't load imports. Try again. |
| Saved Views                                                  | Saved views                       |

- Write errors as "Couldn't _verb_ _thing_. Try again." Retry buttons say **Try again**. Never write
  "Could not", "Unable to" or "Please".
- Contract "not": "can't", "isn't" and "won't", with a straight apostrophe.
- Leave out exclamation marks, emoji, slogans and the words "simply", "just" and "easily". Don't use
  hype verbs or adjectives ("unlock", "supercharge", "seamless", "powerful") or "not just X, it's Y"
  phrasing. Say what happens.
- Don't announce what a screen or page is about ("This page covers…"). Start with the content.
- Ellipsis is the single character "…": "Loading…", "Sending…".
- Sentence case covers every label, title, type name, saved view name and property label: "Started
  at", "Comic book series". Acronyms stay uppercase: "RPE", "1RM", "URL".
- Type names and field labels stand alone in visible text, as a title, heading or label beside a
  plain verb button, never inside a sentence such as "New Show season". Only an accessible name,
  whose letter case isn't heard, may embed one.
- Keep instructions and symbols out of labels. "New superset · pick two or more" becomes the heading
  "New superset" with the hint "Pick two or more exercises." Use a menu's checked state, not "✓" in
  the label.

## Leave out the machinery

People see their library, not Ryot's internals. Never show IDs, slugs, package IDs, revisions,
schema names, queue or provider states, byte limits or unformatted timestamps. Format numbers,
dates and lists with `useFormatters()` or the date styles in your messages.

| Instead of                                               | Write                                 |
| -------------------------------------------------------- | ------------------------------------- |
| Entity not found                                         | Item not found                        |
| Retry submission                                         | Try again                             |
| This entity browser configuration is invalid.            | This view is set up incorrectly.      |
| Package names are metadata, not publisher verification.  | Ryot doesn't verify who published it. |
| Test notification queued. Waiting for provider outcomes. | Sending test notification…            |
| A tooltip with the plugin's package ID                   | No tooltip                            |

Administration screens can show technical detail when an administrator needs it to fix something,
such as a plugin's revision in a collapsed **Technical details** section.

## Say it once

- A hint, description or subtitle must add something its label, title or button doesn't. Delete
  "Optional name for this integration" under **Name**. Under the title and button **Turn off
  two-factor authentication**, replace "Turn off two-factor authentication for your account?" with
  "You'll only need your password to sign in."
- A loading state is a title only: "Loading season…", without "Fetching this season's episodes."
- An empty state keeps its title. If the page already has an intro, the empty state doesn't explain
  the feature again.
- A load error states what failed, followed by "Try again." It doesn't repeat the title in other
  words.
- A disabled button keeps its normal label, such as **Import**, never "Choose a file first". If the
  reason isn't obvious, say it in text next to the button.
- A confirmation before deleting names the thing and says what goes with it: "This deletes the entry
  for Dune from 3 Mar 2026." Mention photos, reviews or links only when this one has them, and say
  "This can't be undone" only when nothing brings it back.
- Don't reassure people that nothing changed ("Your selection is unchanged.") unless a draft could be
  lost.

## Status

- Badges mark exceptional or non-default states only: **Paused**, **Disabled**, **Failed**, **Needs
  attention**, **Unpublished**, **Sending…**. Normal states get no badge: no "Ready", "Active",
  "Enabled", "Connected", "Synced", "Scheduled" or "In library".
- An integration row reads "Synced 2h ago", not "Active · Synced 2h ago". It gets a **Paused** badge
  only while paused.
- Don't prefix a state with "Status:".
- Show categories as muted text, not badges. Integration kinds read "Webhook", "Scheduled" or "Push".
- A rare state must look rare. The banner shown while acting as another user uses the warning tone,
  not a neutral surface.

## Terminology

| Use                                   | Not                                          | Notes                                                         |
| ------------------------------------- | -------------------------------------------- | ------------------------------------------------------------- |
| Plugin                                | App                                          | The thing people install                                      |
| Item                                  | Entity                                       | In kernel text; plugins use their own nouns                   |
| Paused, with **Pause** and **Resume** | Disabled, Inactive                           | Integrations and notification channels                        |
| **Turn on**, **Turn off**             | Enable, Disable                              | Settings. User accounts are "Disabled".                       |
| Remove                                | Delete                                       | Takes something out of a collection or draft; it still exists |
| Delete                                | Remove                                       | Destroys it                                                   |
| Time zone                             | Timezone                                     |                                                               |
| Sign in (verb), sign-in (noun)        | Log in, login                                |                                                               |
| Ryot Pro; **Pro** as a short label    | PRO, (Pro)                                   |                                                               |
| Your server administrator             | Deployment administrator, your administrator |                                                               |
| The demo                              | Demo session, shared demo account            |                                                               |
| MB                                    | MiB                                          |                                                               |
| Rate or review                        |                                              | The entry point for reviews in the Media and Fitness plugins  |

The Media plugin uses these terms:

| Use                                                          | Not                            | Notes                                               |
| ------------------------------------------------------------ | ------------------------------ | --------------------------------------------------- |
| Title                                                        | Item, entity                   |                                                     |
| S1 · E2, E3                                                  | S01E02, Season 1 Episode 2     | Write "Season 1" or "Episode 3" only as a heading   |
| Movie series                                                 | Collection                     | "Movie series"                                      |
| Game franchise                                               | Collection                     | "Game franchises"; the credits section "Franchises" |
| Movies                                                       | Films                          |                                                     |
| Credited on                                                  |                                | Linking a person to a title                         |
| Plex playback, Plex library                                  | Plex sink, Plex yank           |                                                     |
| Jellyfin playback, Jellyfin watched status, Jellyfin library | Jellyfin sink, push, inventory |                                                     |
| Emby playback, Emby library                                  | Emby, Emby inventory           |                                                     |

The Fitness plugin uses these terms:

| Use                         | Not     | Notes                                          |
| --------------------------- | ------- | ---------------------------------------------- |
| Exercise, workout, template | Item    |                                                |
| Personal best               | PR      | "PR" only where space is tight, such as badges |
| Muscles                     | Targets |                                                |
| Energy, burned              |         |                                                |
| Last done                   |         | For exercises and templates                    |
| Set timer                   |         | The timer during a workout                     |

## Destinations

Name each destination for the activity or items people expect to find there. Use
`client.trackers` keyed by saved view slug to declare a short name, searchable entity
schemas, and an optional numeric action. Mark only the most useful starting pages as `suggested: true`. People can add the others later. The person
can remove any destination while continuing to use a separately added numeric shortcut.

A named tracker appears in **Trackers**. Leave out the name for an alternate view
that belongs under other pages. Use the same localized name for the tracker and
its page heading.

A pinned action opens the tracker page by default. Set `providerSearch: true` to
open **Add to library** for a single subject whose entity schema declares `library`.
Alternatively, set `capturePath` to a declared, parameter-free client route such
as `/new`. Hiding a tracker hides its pin and keeps the underlying data available.

## Layout and visuals

The app uses Geist for text, titles and figures. Use `font-display` for titles and figures. Keep
surfaces plain, with pine for navigation and selection and orange for the next action. Don't add
other fonts, serif headings, monospace labels, cream backgrounds, gradients or purple glows. Use theme
color tokens, never hard-coded colors.

Build screens from [UI SDK](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-ui-sdk/README.md)
components instead of styling your own versions:

| Need                                     | Use                                                           |
| ---------------------------------------- | ------------------------------------------------------------- |
| A real object, such as a record          | `Card`                                                        |
| Settings or facts in divided rows        | `RowGroup` with `Row`                                         |
| An exceptional state                     | `Badge`                                                       |
| Independent filters and toggles in a row | `ChipButton`, or `MultiSelect` with `variant="chip"`          |
| A filter menu in a row of chips          | `MenuButton` with `trigger="chip"`                            |
| A chosen value someone can remove        | `RemovableChip`                                               |
| One of a few fixed modes or filters      | `SegmentedControl`                                            |
| One value from a longer or changing set  | `ChipRadioGroup`, or `Select` for long lists                  |
| One form option that needs a description | `RadioList` with `variant="card"`                             |
| An action                                | `Button`, with an unsized `AppIcon`; `width="full"` on phones |
| A link that looks like a button          | `buttonClassName(variant, size)` on the link                  |
| The header of a detail screen            | `DetailHeader` inside `PluginScreenFrame` with `hideTitle`    |
| Nothing to show                          | `EmptyState`                                                  |
| A message inside the content             | `Notice`                                                      |
| Work in flight                           | One `Spinner` with text, or `Skeleton`                        |
| A list that is loading                   | `ResultsSkeleton`, in the layout the list will have           |
| Content that failed to load              | `EmptyState` with `tone="danger"` and a **Try again** action  |
| Figures, such as totals for a period     | `MetricGrid`: `tiles` on its own, `plain` inside a surface    |
| A chart or table under its own heading   | `ChartCard`, with controls such as a `SegmentedControl`       |
| Rows of data                             | `DataTable`, which brings its own surface                     |
| A paged ranking of rows                  | `RankingReport` from `./charts`                               |
| A date or time                           | `formatDate` with a named style from `./datetime`             |
| The current time or today's date         | `useNow` or `useLocalToday` from the client SDK               |

- Type sizes come from the theme scale (`text-micro`, `text-label`, `text-body`, `text-heading`,
  `text-metric`, `text-title`, `text-timer`, `text-display`), never arbitrary sizes such as
  `text-[13px]`. `font-display` pairs only with `text-metric`, `text-title`, `text-timer` and
  `text-display`. Icons use `AppIcon` size tokens (`xs` to `2xl`).
- Section labels are sentence case `text-label font-semibold text-text-muted`. Never add uppercase,
  letter-spaced or monospace labels above headings.
- Begin with the work someone came to do. A reading list can lead with covers and progress,
  a workout with the next set. Put the next action beside that content. In an empty view,
  offer a first action instead of showing example records or empty totals.
- Use `SegmentedControl` for mutually exclusive filters and `Tabs` for separate panels.
  Keep the selected option distinct from hover and keyboard focus in both themes. Reuse the
  component’s selected style. A group of secondary buttons loses that distinction.
- Structure a screen with spacing, dividers and type. Never put a card inside a card: a review step
  inside a wizard uses dividers, not a second bordered box. A single setting is a `Row` in a
  `RowGroup`, not a card of its own. Don't use grids of cards as decoration, or cards with a
  notched or accent-edge corner.
- Use icons only where they add meaning, not as decoration beside every heading. Use one icon per
  meaning. The crown means administration, so Pro gets a different icon. Don't put
  tinted tiles behind icons that repeat a row's title, or chevrons on rows that open nothing.
- Compose text in your message catalog with ICU arguments, never by joining strings in code:

```tsx
// Instead of
<p>{`${name} · ${text("workout.sets", { count })}`}</p>

// Write
<p>{text("workout.summary", { name, count })}</p>
```

```json title="shared/messages/en.json"
{ "workout.summary": "{name} · {count, plural, one {# set} other {# sets}}" }
```

## Motion and playfulness

Playful touches are welcome when they don't distract: rating faces, a poster lifting on hover, a
short highlight when a value settles.

- Animate continuously only while work is in flight. Ryo, the assistant, sits still while idle and
  moves only while working or thinking.
- Never pulse or glow an indicator on a static item, such as a "live" dot beside a normal row.
- Play one-shot motion only when the state changes or the person acts. An error wobble plays once,
  then rests.
- Fade content in with `animate-appear` when it replaces a placeholder.
- Never dress up sample data as the person's own. A first-run screen shows an empty state, not a
  made-up activity heatmap.
- Ryot stops animation when someone asks for reduced motion; keep any motion your screen needs to be understood optional.
