# Client UI SDK

`@ryot-io/plugin-ui-sdk` provides presentation and interaction primitives shared by the kernel and
plugin documents. Runtime code, base styles, and tokens enter every plugin document, so additions
must justify their bundle cost.

## Styles And Exports

`theme.css` maps Tailwind tokens and contains shared accessibility base rules. Token values and fonts
come from `@ryot-io/brand` (`palette.css`, `fonts.css`). The kernel loads all three, and the shared
client runtime's `runtime.css` ships them once; plugin artifacts reference their tokens without
emitting them. A Tailwind utility outranks the base layer, so
a component using `outline-none` must provide an equivalent focus indicator.

Touch-layout text inputs stay at least 16px to prevent persistent iOS page zoom.

`ActionForm` provides named form semantics without native form submission. Enter submits from a one-line
field, and Command or Control with Enter submits from anywhere, including multiline text.
Use it in plugin documents, whose iframe sandbox does not grant the `allow-forms` capability.

Heavy or optional surfaces remain on subpaths:

| Subpath         | Contents                                                                      |
| --------------- | ----------------------------------------------------------------------------- |
| `./form`        | `useAppForm`, bound fields and the frame-safe `Form`                          |
| `./schema-form` | `PropertySchema` form and its contract/form dependencies                      |
| `./table`       | Generic data table and column contract                                        |
| `./charts`      | Heatmap, ranked bars and reports, sparkline, time-series and reporting charts |
| `./icon`        | The complete registered product icon set                                      |
| `./sync`        | Entity population and translation marks                                       |
| `./markdown`    | Safe Markdown content, documents and spoiler-free plain preview               |

`./canvas` (canvas creation and release, image decoding and encoding) serves the kernel and the
client SDK; plugin sources cannot import it.

Do not re-export these from the root barrel. Components draw their own control icons (chevrons,
checks, close, clear, search, remove, steppers, drag handles and paging). Callers pass icons only as
content, such as an empty state's or a chip's `ReactNode`; `ScreenFrame`'s `titleIcon` names an
`AppIcon` the frame sizes and colors. Schema forms
accept upload transport as a prop, keeping this package independent of auth, servers, and client
capabilities.

## Ratings

Ratings are stored 0–100 and shown in the user's rating scale, which callers pass as `scale` (plugins
read it from the client SDK's `useUserPreferences`). `RatingValue` renders one rating as an
accessible image labelled like "7.3 out of 10": out of 100 and out of 10 as numbers, five stars
filled to the nearest half, and three-point as a face with Sad, Neutral, or Happy. `RatingInput` is a
decimal field for out of 100 (whole numbers) and out of 10 (one decimal place), a half-star radio group
for five stars, and three labelled choices for three-point; star and choice inputs offer **Clear
rating**. `QuickRating` saves a rating in one tap, as stars for every numeric scale and faces for three-point. `useRatingDraft(initial, scale)` owns the scaled draft and its stored result; an untouched
draft keeps the exact stored rating. `ratingUnit(scale)` formats stored ratings in metric figures; a
three-point change shows no absolute difference.

## Review Composer

`ReviewComposer` owns rating/text drafts, validation, spoiler controls, focus, dismissal, and
optional confirmed deletion. Callers supply the rating `scale`, `onSave`, optional `onDelete`,
submission state, error copy, and an optional `subject` node rendered above the rating for callers
that let the review target something narrower than the whole entity, and `canSave` to block saving
while that subject is incomplete; the component does not invoke client capabilities. Collection and
plugin review editors use it with the shared review content model. Drafts remain intact on submission
failure.

## Visual Foundations

Structure comes from spacing first, then hairline dividers, then a surface. A filled surface marks a
real object (a record, a settings group, a dialog), and surfaces nest at most one level. Shadows are
reserved for things that float: menus, tooltips, and dialogs. Radii follow hierarchy: `rounded-sm`
for artwork, `rounded-md` for controls, `rounded-lg` for cards and row groups, `rounded-xl` for
dialogs and sheets.

| Role       | Tokens                                                                       |
| ---------- | ---------------------------------------------------------------------------- |
| Canvas     | `bg` page, `surface` cards and inputs, `raised` overlays                     |
| Fills      | `surface-2` neutral buttons, cells, tracks; `surface-3` their hover; `hover` |
| Lines      | `border` dividers, `border-card` card edges, `border-emphasis` outlines      |
| Boundaries | `border-strong` input and control edges (3:1)                                |
| Text       | `text`, `text-muted`                                                         |
| Brand      | `brand` on `brand-soft` for selection, `brand-text` for figures and progress |
| Accent     | `accent` fill with `accent-ink`, `accent-text` text, `accent-deep` controls  |
| Status     | `success`, `danger`, `warning`, `info`, each with a `-soft` background       |

Surfaces are neutral with a slight green tint, and cards keep a visible `border-card` edge in both
themes. Navigation sits on the brand's `pine` surface. Contrast tests in `@ryot-io/brand` require
4.5:1 text and 3:1 boundaries. The app uses Geist throughout. Use `font-display` at weight 800 for
titles, timers and figures. Theme tokens own exact type, radius, and motion values. Use roles,
not pixel sizes:

| Role           | Size | Use                                                     |
| -------------- | ---- | ------------------------------------------------------- |
| `text-display` | 48px | Entity and hero titles, with `font-display`             |
| `text-timer`   | 36px | Running timers, with `font-display` and tabular digits  |
| `text-title`   | 30px | Page titles, with `font-display`                        |
| `text-metric`  | 24px | Figures, with `font-display`                            |
| `text-heading` | 18px | Section headings and compact bar titles                 |
| `text-body`    | 16px | Primary row text, controls, dialog titles, empty states |
| `text-label`   | 14px | Field labels, compact controls, notices, metadata       |
| `text-micro`   | 12px | Badges, keys, secondary metadata                        |

Section and group labels are sentence-case `text-label font-semibold text-text-muted`; never
uppercase translated text with CSS. Use tabular digits for changing values.

`AppIcon` sizes are tokens: `xs` 12, `sm` 14, `md` 16 (default), `lg` 20, `xl` 24, `2xl` 36 pixels.

Artwork carries identity: give tiles one aspect per shelf or grid, keep chrome away from art, and put
one primary action per region with secondary actions in a `MenuButton`.

Controls grow under `pointer-coarse:`; plugin iframe width is not device size. `theme.css` stops
animation under reduced motion in every kernel and plugin document.

## Component Usage

| Component                         | Use and caller obligations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`                          | One primary next step per region; secondary for frequent actions, outline on artwork, ghost for tertiary controls. Destructive entry uses `dangerGhost`, confirmation `danger`; `link`/`linkPlain` are inline text actions that ignore `size` and default to `type="button"`. Loading preserves its accessible label; icon-only buttons require one. `shortcut` sets `aria-keyshortcuts` and shows the keys in a decorative hover hint instead of an inline keycap. Buttons size their icons; pass an unsized `AppIcon`. `size` and `width` (`auto` or `full`; choose with `compact`) own padding, height and width, so callers pass only placement classes. `buttonClassName(variant, size, width)` styles a link as a button. |
| `CheckButton`                     | The round check that marks a record done in one press. `progress` (0 to 1) draws a ring around it, `done` fills it, and `label` names both the action and the record. `tone="glass"` sits on artwork.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `MultiSelect` / `MenuButton`      | Several values from a searchable list, or an action menu. The `chip` variant fits filter rows. `MenuButton` defaults to a more-horizontal overflow trigger sized by `trigger` (`inline`, `toolbar`, or `bar` for screen bars); `trigger="chip"` shows the current `value` beside an optional icon and marks a non-default value `active`. Items may name an `AppIcon`; `note` adds a footnote, and `align`/`matchTriggerWidth` place the popup. `triggerRef` shares the trigger with follow-up dialogs. Supply a custom button as `triggerElement`; the SDK composes trigger behavior. Closing restores focus.                                                                                                                  |
| `Field` / inputs                  | Field connects label, hint, and error. `TextField` and `SearchField` set their own height from `density` (`compact` or default); callers set only width. `CellInput` serves repeated numeric entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `CopyField`                       | Read-only value with a labelled copy action: one-line truncated URLs, or `multiline` wrapping secrets; `href` adds an open-in-new-tab link. Callers inject `action`: its `kind` (`copy` or native `share`), the `perform` effect, and a clock-backed `run` (the client SDK schedule's `run`). Copy failures show an inline message; "Copied" reverts after two seconds.                                                                                                                                                                                                                                                                                                                                                         |
| `SwitchRow` / `Checkbox`          | `SwitchRow` applies immediately; a checkbox belongs to saved forms. The row's title names the switch and its description describes it; the whole row toggles, so keep other controls, such as drag handles and delete buttons, beside it rather than inside.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SegmentedControl` / `Tabs`       | Two to five fixed modes or mutually exclusive filters versus one object's content areas. The control fits its segments in any parent, so callers add no alignment; `fill` spreads them across the row instead. Segments never shrink below their label, and the control scrolls when they do not fit; `optionClassName` replaces their sizing only for fixed widths or tighter padding. `Tabs` renders the active option's content from `children` in its labelled panel and places `actions` beside the tab list.                                                                                                                                                                                                              |
| Other choices                     | `ChipRadioGroup` picks one value from a data-driven or longer set, such as seasons or scale points, in a row that wraps or scrolls. `RadioList` picks one form option that needs its own line; `variant="card"` adds each option's `description`. `Select` commits one value from a long list, `compact` in toolbars. `ChipButton` toggles an independent filter, or without `pressed` starts a quiet secondary action beside a large `Button`; `Chip` shows a selected value and `RemovableChip` adds its remove button.                                                                                                                                                                                                       |
| `Disclosure`                      | Reveals secondary content in place: `DisclosureTrigger` draws the chevron and `DisclosurePanel` animates its height. A `row` trigger spans its container with the chevron at the end; an `inline` trigger sits beside its content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `FileButton`                      | A regular button that opens the system file chooser and reports one picked file; no file input renders.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Card` / `RowGroup`               | Real objects versus divided settings/fact rows. `Row` and `SwitchRow` take side padding only from the `RowGroup` around them, so a bare row lines up with the content beside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Badge` / `Notice`                | Status uses text, not color alone; danger notices are alerts. `StatusMessage` `action` adds one inline follow-up such as a retry. `QueryStatus` renders a query's first-load and failed-refresh states. `EmptyState`/`Skeleton` cover empty/loading content; `ResultsSkeleton` holds a list's place in its own layout and `ResultSkeleton` one item's; `EmptyState` `tone="danger"` reports a load failure in place of content as an alert, and leaves out `title` when the screen title already names the state.                                                                                                                                                                                                               |
| `Dialog`                          | Choose compact sheets and pass safe-area padding. `closeButton={false}` requires footer decisions; touch users cannot rely on tooltips.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ActionDock`                      | Mount through the floating root, pass bottom inset, and pad scrolled content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `SelectableItem` / `SelectionBar` | Selection mode: the item covers its inert content with one checkbox toggle; the bar is an `ActionDock` with the count, one extend link, bulk actions, and Done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Stepper`                         | Integer stepping; `clockFormat` adapts seconds to `formatClock` text. `inputMode="decimal"` offers a decimal keyboard when `parse` accepts fractions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `DateTimeField`                   | A local date and time in a named zone. `useDateTimeInput(original, timeZone?)` owns the text, occurrence, and resolution; controlled callers pass `resolveDateTimeInput` results. Nonexistent times are rejected, repeated times offer both offsets, and an unchanged value keeps the original instant.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DurationField`                   | Whole hours plus minutes; `parseDuration` returns minutes, `undefined` when empty, and `null` when invalid, so a recorded zero differs from unknown. `durationDraft(minutes)` seeds it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `TagInput`                        | Creatable multi-value text input: Enter, comma or blur adds the trimmed text, ignoring blanks and case-insensitive duplicates; Backspace on empty text removes the last tag. `maxItems` disables the input when full and `maxLength` caps each tag. Spread `Field` control props onto it.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ProgressBar`                     | Determinate progress in a semantic tone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DataTable`                       | Rows of data on its own horizontally scrolling surface, flush inside a `Card`. Callers pass data and columns; a column adds `align: "end"` for figures and actions, and only class names for its own cells such as muted text or widths. `bounded` caps the height under a sticky header; `minWidth` (`md`, `lg`, `xl`) keeps wide tables scrolling sideways instead of squeezing. `metricColumn` formats one `MetricUnit` figure per row.                                                                                                                                                                                                                                                                                      |
| `Shelf`                           | Horizontal item rail with hidden scrollbar, Arrow-key item focus, and desktop paging controls. Bleeds to the compact gutter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `MetricGrid` / `ChartCard`        | Labelled figures and titled chart surfaces. A `Metric` is a value with its `MetricUnit` (optional `delta`, `atLeast`) or caller-formatted `text`, plus an optional `hint` and `warning` tone; labels sit above `font-display` figures. `tiles` divides them on one surface and `plain` adds none, for figures inside another surface. Change badges add the optional `comparisonLabel`, such as "vs previous period", and otherwise show only the signed change. `ChartCard` titles one chart, table, or figure group with an optional `description` and trailing `controls`, such as a `SegmentedControl`.                                                                                                                     |
| `Timeline`                        | `TimelineGroup` dates and `TimelineEntry` rows with semantic markers; `expand` reveals collapsed batches. Markers are decorative, so titles carry the meaning.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ActivityTray`                    | Shell-owned activity notices: attributed `source`, text-only `title`/`status`/`detail`, one optional action, and dismissal by button or swipe. `brief` shows only the title; `actions`, `date` and `rating` add quiet follow-ups, and `onHold` tells the caller to wait while a person is using them. The tray owns one visually hidden polite region; callers throttle its `announcement`. Compact trays span the screen at the `edge` the shell gives, so they never cover the actions of an open sheet.                                                                                                                                                                                                                      |
| `JsonSchemaValues`                | Read-only labeled view of a JSON value described by a JSON Schema document. Follows `$defs` references and `anyOf`/`oneOf` branches, shows only fields whose schema has a `title`, in schema order, and renders nothing when none has one. Nested objects and object arrays render as labelled groups with their field or item count under a left rule; groups below the second level start collapsed.                                                                                                                                                                                                                                                                                                                          |

`groupColors` and `groupColorVariable` provide labeled group identity; never communicate identity
through color alone.

`resultsLayoutClasses` supplies the shared `grid` and `list` result layouts. Place the result grid
inside an `@container` wrapper so its columns follow the available width. A card with
`resultCardClass` puts its artwork and text in rows it shares with the cards beside it: artwork of
different shapes ends on one line and titles start on one line. Every element between the grid and
the card needs `resultFrameClass`.

`SchemaForm` renders `PropertySchema` with caller-supplied upload, preview, OAuth, and haptic transports.
Missing capabilities/dynamic choices produce field errors. OAuth and temporary uploads must be
top-level fields. Decoding and normalization match backend writes: required means present/non-null,
clear writes null, and empty lists remain `[]`. Date-only values are unchanged; datetimes submit UTC
using the supplied/device zone. Edit disables immutable fields. Omitted object secrets and unchanged
secret-bearing arrays are retained; editing an array replaces it and requires its secrets again.
Static enums with more than eight choices use a searchable `Select`; shorter lists use chips or
segmented controls. Neighbouring switches share a `RowGroup`, except inside a `Card`.
Labels, hints and choice labels render through the active catalogs; a field shows its `hint` as
help and never its model-facing `description`.

## Markdown

`MarkdownContent` takes `text` and an `onOpenLink(url)` callback. It renders paragraphs, emphasis,
lists, blockquotes, breaks, and absolute HTTP/S links checked with the contract's `HttpUrl` schema.
Producers resolve relative URLs. Link activation prevents document navigation and delegates to the
caller, which owns capability execution and error reporting. Anchors retain real hrefs for copying.
Raw HTML is skipped. Unknown directives retain their content without applying attributes.
`:spoiler[text]` uses an independent reveal button; `:::spoiler` uses initially closed native details.
Directive attributes are ignored. `markdownPlainText` parses the same directive syntax, removes
spoiler bodies and raw HTML, and produces readable text for clamped previews. Typography is inherited
from the caller; all component styles use scannable Tailwind utilities and theme tokens.

`MarkdownDocument` takes the same props for longer generated text. It also renders headings (shifted
below the screen heading), horizontal rules, inline and block code, strikethrough and GitHub tables,
with the same link, raw HTML and URL rules.

## Charts

`./charts` wraps chart dependencies; plugins import Ryot components, not TanStack directly.
`RankedBarList` keeps labels/values as wrapping-aware HTML. `Sparkline` is chrome-free with area fill
and a highlighted last point.

`RankingReport` lays out a paged ranking inside `PagedReport`: its heading at `headingLevel`, the
first ten rows with a preview value as ranked bars, and every loaded row in a `DataTable`. Callers
pass rows in rank order, the paging result, columns, preview accessors, and all copy.

`TimeSeriesChart` uses epoch milliseconds and calendar ticks. Reading marks own focus/tooltips;
trends and comparisons are decorative. Callers compute trends; comparisons use a separate
right axis for potentially different units. Root theme variables also apply to portaled tooltips.
`TimeSeriesPoint` uses `{ at, value }`; `value: null` marks a missing-data line break, not zero.
Points may represent observations or caller-labelled bucket averages.

Figures format through `metric-format` in the active locale. `useMetricFormat()` returns
`formatNumber`, `formatRating`, `formatMetric`,
`formatAxisValue` and `metricParts`. A `MetricUnit` (`countUnit(label)`, `durationUnit`,
`measureUnit`, `ratingUnit`, `percentUnit`) drives them, tile figures, compact axis ticks, and
whole-number count axes. A count unit's `label` names the counted thing for a count, such as a
plural catalog message. Keep units referentially stable, at module scope or memoized.
`metricDelta` compares with the previous period and separates new activity from unknown values;
`metricDeltaDisplay(t, format, delta)` gives its badge text and tone for callers outside `MetricGrid`.
`formatDuration(formatters, seconds, smallestUnit?)` is the one compact duration (`1h 5m`), also
used by duration units; `formatClock(seconds)` is the one elapsed clock (`m:ss`, `h:mm:ss` from an
hour). `./datetime` names the date presentations: `formatDate(formatters, style, value, timeZone?)`
formats an instant in a `DateStyle` (`date`, `dayMonth`, `monthYear`, `year`, `weekday`, `time`,
`longDate`, `weekdayDate`, `fullDate`, `dateTime`, `longDateTime`, `weekdayDateTime`) in the
device zone unless given, `dateFormat` returns that style's formatter for ranges, and
`formatCalendarDate` formats a `YYYY-MM-DD` value in UTC so it keeps its day. `formatDaysAgo` names
relative calendar days. Plugins pick a style rather than spelling out `Intl` options.

The reporting charts (`PeriodTrendChart`, `HourlyHistogram`, `CalendarHeatmap`) take `ariaLabel`,
bridged `compact`, and a stable `unit`, which keys the chart definition. `value: null` is missing,
while `0` is a recorded zero; a period chart or histogram with nothing but missing values and zeros
shows an empty state instead. Each has a Chart/Table toggle whose table, built only while shown,
lists every value with its `detail` context; pass `view` to hold that choice above a query boundary
so it survives reloads. Charts are generic over the caller's point type:
optional `onSelect` receives that point from chart selection (Arrow keys inspect, Enter selects) and
from the table's record buttons. Charts render data only; owning sections show query status with
`QueryStatus`.

`PeriodTrendChart` compares the same metric and unit on one shared, zero-inclusive axis. `current`
and optional `previous: { label, points }` are ordered buckets aligned by index; a longer previous
period extends the x axis and its extra buckets appear in the tooltip and table, where periods sit
side by side. `mark` draws bars for per-bucket totals (the default, with the previous period as
muted bars behind) or lines for levels such as averages. `grouping` picks axis and tooltip date
labels. Include missing buckets so lines have visible gaps. `at` accepts an ISO instant or
`YYYY-MM-DD`; instants display in the reporting `timeZone`, while calendar dates retain their
original day. Build buckets with `calendarBuckets` from the client SDK.

`HourlyHistogram` accepts `{ hour, value, detail? }` buckets already aggregated in `timeZone`. It
always lays out 24 local hours; omitted hours are missing, not zero, and repeated DST hours share
one bucket.

`CalendarHeatmap` lays out the supplied `{ date, value }` days as week columns with weekday and month
labels, a zero level plus five positive bands of the maximum, and portaled tooltips outside its
scroller. Cells grow to fill the available width up to a maximum size. It summarises active days
and the longest streak. Supply every day to show; missing dates and `null` values render as blank
cells. Plugin Kit's `calendarDayTotals` sums points into every local day of a period, zero-filling
empty days.

`CoverageBar` splits one total into labelled `solid`/`soft`/`empty` shares with a value legend.

Chart and reporting dates format in one explicit locale through cached formatters, never the host
default. `formatReportingDateTime(at, timeZone)` renders an instant as a date and time in the
reporting time zone for record tables.

DOM tests cover these wrappers' semantics, timezone labels, exact values, keyboard inspection and
selection. Visual acceptance uses the browser harness described in `e2e/README.md`.

## Sync Marks

`fieldSyncState` returns `ready`, `pending`, `failed`, or `absent` from a selected value and entity
sync state. Present values are always ready; status matters only when a selected value is missing.
Sync fields use the shared `{ availability, state }` contract. `isEnrichmentActive` is true only for
queued, running, or retrying work. Missing idle values are absent, not loading. `isTitleProvisional`
uses active translation work; failed translation leaves canonical text usable without a progress pip.
`EntityArtWell` shows a plain monogram, without pip or shimmer, for `failed`, and failed items are not
counted as populating.

`EntityArtWell` is the product's artwork surface and missing-image placeholder. `SyncPip`,
`SettleHighlight`, `TranslationChip`, and `SyncCountLine` provide the matching status vocabulary.

## Shortcuts And Overlays

`MotionList` animates keyed insertions, removals, and position changes. `Collapse` animates intrinsic
height without scaling its contents; `MotionSwap` handles keyed state changes such as mode changes.
These primitives use Motion and respect reduced motion inside each document. Use CSS transitions for
control colors and press feedback. Keep ticking numbers and input values outside animation keys.
`animate-appear` fades content in once when it replaces a placeholder; `animate-appear-late` waits
400ms first, so a spinner for a short wait never shows.

Use `MotionScrollRoot` for a scroll container containing layout-animated elements. The client SDK
uses it for each plugin screen. `ScreenFrame` and `ActionDock` mark top and bottom scroll obstructions.

The UI SDK bundles Base UI privately. Modal and anchored popup components own their portals,
focus, Escape, outside dismissal and position in their own document. Use controlled `open` for
overlays whose owners persist across close so primitive transitions run to completion. Keep the
SDK's centered and side dialogs, swipeable sheets, and alerts on their respective modal
primitives. Bottom sheets keep their content scrollable and leave the bridged safe-area values
to the SDK layout.

`useFocusedFieldVisibility` runs once per document, shared by mounted callers. Kernel startup and
`RyotProvider` install it for their own realms. Focus and viewport changes reveal editable fields
inside their scroll containers, clear of pinned chrome. Native iOS keyboard resizing requires a
second reveal after WebKit resets its scroll insets; sandboxed plugin focus is not visible to the kernel.

`useShortcut` registers shortcuts in the nearest active overlay scope. Ordinary shortcuts stay
document-local, and the client SDK forwards reserved kernel shortcuts semantically. The overlay
Back adapter also stays document-local and knows which open overlay can handle a platform Back
request. A veto consumes Back while the overlay stays open. Route-owned modals opt out of
registration because navigation already represents their state. `useFieldEscape` gives standalone
search fields clear-then-blur behavior.

## Screen Frame

`ScreenFrame` renders one screen with compact and wide layouts. It owns the sticky bar, one `<h1>`,
title/header area, gutters, and content rhythm, but creates no scroll container. The caller supplies
the scroller through `scrollRootRef`.

Layout branches use the kernel-provided `compact` boolean, not responsive utilities, because a plugin
iframe's media queries measure the iframe rather than the outer viewport. The frame accepts no class
name for its owned layout; use `width="readable"` for a narrow column and
`width="wide"` for a dashboard, so the title lines up with the centred content. Safe-area top is a numeric prop.

Detail screens pass `hideTitle` and render `DetailHeader` as their first content: one `<h1>` at the
display size (title size when `compact`), with optional `media` (poster or artwork), a muted `meta`
line, a `status` row, `actions`, and `children` for content between the identity and the actions.
Inside a dialog whose own title is already a heading, pass `headingLevel={2}` so the page keeps a
single `<h1>`.

`useFollowEnd(scrollRoot, content, key)` keeps a growing scroller pinned to its end while the reader
is there. Scrolling away stops following until the reader returns to the end; a new `key` moves them
to the end again, and `undefined` disables it. `content` must wrap everything inside the scroller so
its growth is observed.

`createViewHistory` is the one navigation scroll and focus policy, shared by the kernel shell and the
client SDK. `enter` classifies each displayed view `{ key, identity }` against the previous one:
`initial` for the first, `restore` when returning to another entry saved with the same identity, `new`
when the identity changes, and `same` otherwise. Each caller chooses an identity that changes exactly
when its view shows different content, saves per-entry state while a view is active, and applies the
result. `restoreScrollTop` sets a saved offset and retries as content grows, until it is reached or the
reader scrolls.

Title-collapse observation follows the sentinel node, including search-row replacement. Search keeps
a visually hidden semantic `<h1>` and opaque bar.

A hero is `{ height, node }`. The frame positions its box out of flow from the scroll origin through
the safe area, bar, and declared art height; the node fills it. The declared height is also the title
collapse threshold. Hero content must not add safe-area or bar arithmetic.

`ScreenBarButton` owns bar control geometry, text color, and hover, so every screen bar matches;
callers add only layout classes such as `relative`.

## Controls

`LoadMoreButton` uses `isFetchingNextPage` for its loading label and spinner. Its independent
`disabled` prop can block interaction during background refresh without claiming that another page
is loading. Labels default to the kernel's "Load more" and "Loading more…"; callers pass `label` or
`loadingLabel` only for more specific text. The component does not depend on query or transport
services.

`PagedReport` frames a paged reporting result: its count caption and refresh, first-load, refresh and
failure notices with retry, the empty state, and Load more. Callers pass the paging state, copy, and
the loaded content; `report` places the caption and first-load notices in the surrounding report.

`RadioGroup` owns radiogroup semantics, roving focus, and Arrow/Home/End selection; disabled options
are announced but never selected, focused by arrows, or used as the tab stop. Consumers provide
visuals through `renderOption`; `SegmentedControl`, `ChipRadioGroup` and `RadioList` are its shared
compositions. `searchable` turns `Select` into a filtered picker. `MultiSelect` shares the searchable list and stays open while
options toggle. Pass its `search` state to use choices supplied by the caller's query.
`ActionSearch` provides a keyboard-navigable list of externally ranked actions.

`ReorderableList` ships pointer and keyboard reordering without a drag-and-drop dependency. Its drag
handle is a real button, supports Arrow/Home/End, and announces the new position through a live
region. Consumers supply item key, label, handle icon, and pickup/drop platform feedback. Successful
keyboard moves also give drop feedback.

Screen presentation guidance, with a composition example the kernel's agent docs tests compile,
lives in the docs site's [Present data](../../apps/docs/src/content/docs/plugins/authoring/screens.md#present-data)
section, which agents read as the `plugins/screens` docs topic.

## Report images

`createReport` and `ReportProvider` collect ordered, immutable snapshots of the displayed report.
`MetricGrid`, `ChartCard`, `DataTable`, reporting charts, tabs, and status/empty notices register
through the same formatters and values used on screen. Chart axes and legend colors remain part of
the report, and text layout uses measured font widths. `ReportText` registers additional factual
text; use text or inline markup with textual children, and let custom components register their own
values. Tables use column-owned cells; mark action columns `report: false`. Dialogs are outside the
surrounding report scope. Only mounted report content and loaded table rows enter a snapshot.

`useReportReady` blocks capture while required queries or sections have no loaded data. Background
refreshes preserve the displayed values and their status notices. `renderReportPng` composes report
blocks and native chart SVG exports into a bounded PNG with the captured theme. It performs no new
queries or metric calculations, and reports oversized images explicitly. Image resources are scoped
to the rendering Effect. File saving belongs to the client capability, outside this package.
