# Legacy Bootstrap

This shipped startup migration converts deployed V1 Rust data to the V2 TypeScript schema. Fresh V2 installs and normal E2E do not exercise it.

## Model And Restart Behavior

User-authored data migrates fully. Provider data migrates only when user data references it unless a mapping below defines a domain-specific rule, because V2 population can reconstruct the rest. Referenced provider metadata that V1 already fetched migrates populated, so V2 does not repopulate its base details through the sandbox. GitHub fitness exercises migrate as global provider entities with `populated_at = NULL` so entity-watches population can refresh their provider-owned properties, including `kind`; used standard exercise targets and equipment migrate populated from the fitness catalog.

| V1 data                        | V2 rule                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User-authored entities         | Preserve IDs and properties; no provider.                                                                                                                                            |
| Referenced provider entities   | Metadata passing the populated gate keeps its properties and gets `populated_at = last_updated_on`; all others are global skeletons with empty properties and `populated_at = NULL`. |
| Unreferenced provider entities | Omit.                                                                                                                                                                                |
| Provider identity              | `(external_id, entity_schema_slug, provider_id)`, plus `user_id` for user scope. Provider ID, not script ID, is provenance.                                                          |
| Relationships                  | Preserve user-authored rows and, as global rows, the provider credits and group memberships of populated metadata; population rebuilds the rest.                                     |

`_referenced_global_entity_ids` includes references from seen rows, reviews, collections, library membership, user-authored relationship endpoints, and the people, companies, and groups credited on populated metadata.

New entities use the schema's `content_generation = 1` default. Canonical name or property changes during conflict updates, description normalization, and asset rewriting advance that generation only when the stored content changes; ownership and success-timestamp changes alone do not. `populated_at` records successful base details, not full related completion. All migrated `related_populated_at`, `related_population_generation`, and `related_population_started_at` values remain unset: V1 inventories and credits do not prove that every V2 related page and sweep finished or identify an active V2 sweep. Existing relationships remain available while a lazy full ensure reconstructs missing related data. No enrichment requests or failure history are synthesized; `entity_enrichment_request` stays empty. V1 translations remain omitted, including cached overlays, because they have no matching source content generation or declared per-schema selected-property provenance. Runtime translations must record the entity's current `source_content_generation`.

Original-language conversion joins retained metadata IDs only, restricted to TMDB/TVDB movies and
shows with nonblank V1 values. It writes canonical ISO codes, including TMDB labels that are not ISO
names, such as Cantonese, Oriya (Odia, `or`), Moldavian (`ro`) and No Language. Unknown or ambiguous
names leave the language unset and are reported as `original-language-unmapped`. This known source value can be retained on a
skeleton without marking its other details populated. The value update, generation advance,
warning, and completion report commit atomically; a completed phase preserves subsequent edits.
Historical timestamps remain unchanged.

### Artwork cutover

After legacy data is copied, the server moves stored Media provider URLs into the provider asset
inventory and creates size-specific TMDB URLs. It retains managed images and user-authored
artwork. Cached image translations become localized primary artwork, and matching translation
overlays remain current across the property change. It fetches nothing from providers; an entity's full
artwork loads when its gallery is first opened.

### Game playthrough cutover

After legacy data is copied, the server splits hardware out of video game sources once, guarded by its
`migration_report` phase, so migrated and existing records convert alike. A completion, progress,
dropped or on-hold record whose `consumedOn` names exactly one platform of the Media plugin's catalog
moves it to `platform`; records naming none or several stay as they are. Known platforms in a user's
video game source list become their platform list. Stored `timeToBeat` values take the completion
extents' keys, and provider games' `platformReleases` their catalog names. Event revisions stay, so
an automatic completion, which splits like its source, still belongs to the fold. The revision install
before it queues the fold rebuild that runs after startup.

### Populated gate

`_populated_metadata_ids` holds referenced provider metadata whose lot `*_specifics` column is set. V1 periodically re-flags every library row `is_partial` to schedule refreshes, so that flag cannot tell fetched rows apart; specifics are written only by a details fetch. The gate excludes rows in any V1 `Monitoring` collection, all podcasts, and non-TMDB shows: V2 `ensure` never rewrites populated base details, and its first refresh diffs migrated properties, including every child episode, against provider output, so children must match what V2 population writes. TMDB seasons and episodes of a populated show inherit its `populated_at`, and all provider show children carry `parentShowExternalId`. TMDB children carry V1's single poster or still, which the artwork cutover converts to sized renditions. TVDB artwork is language-selected and iTunes V1 kept 60px episode artwork, so those parents stay skeletons. Migrated metadata images get `purpose: cover` because V1 stored none. A provider parent with handed-off records (see [History handoff](#history-handoff)) gets `populated_at = NULL` in the phase that stages them, so the handoff's import population fetches its current episode list; restarts keep it unset because conflict updates only repopulate empty skeletons.

Legacy tables are renamed before Drizzle creates V2 tables; copying starts afterward. System plugin ingestion runs before copying and initializes the database singleton encryption key and active encrypted environment configuration. The migration selects Media and Fitness by their canonical package identities, then resolves definitions, providers, integration providers, and scripts from their persisted active revisions by plugin ID, active revision ID, and local slug. Missing, stale, ambiguous, unsupported, or invalid required mappings abort startup; the migration does not read mutable plugin package fields or require an encryption-key environment variable.

Copied media descriptions are normalized to Markdown after bulk copying on the same reserved connection. Each mapping stages original legacy text, source, format, base URL, and target entity ID in `_legacy_description_inputs`, a connection-local temporary table preserved across commits. Only custom or populated metadata, groups/people/companies whose descriptions are copied, and selected season/episode/podcast child inventories contribute; empty-property skeletons do not. Child selection keeps the mapping's latest-row choice. TMDB, TVDB, and IGDB use plain-text normalization; VNDB uses its markup converter; AniList converts native HTML and legacy `~!…!~` spoilers before rich normalization; other supported legacy sources use rich normalization for mixed HTML/Markdown. Bounded keyset batches patch only `properties.description`, retain historical timestamps and other fields, and report counts by source and format. Conversion or target failures abort startup. The staging table is dropped before releasing the connection, including on failure; restart rebuilds it from original legacy text so converted descriptions are never escaped twice. This bootstrap does not repair existing installations or migrate legacy translations.

Users are inserted first. Deterministic IDs, exact installation identities, conflict guards, active revision/configuration validation, and persistent claims make completed work safe to encounter after restart; claims created by an earlier attempt are not replaced. Media NSFW, Media where-you-consume lists, and Fitness preferences are written after exact installations resolve, with every mapped record validated against its persisted active settings schema. The preference phase and its report commit together; a completed report prevents restart from replacing user choices. Normal bootstrap then creates built-in views, with plugin user-bootstrap dispatch disabled. Only documented omissions and restart guards may skip data; all other unexpected state fails the migration.

## Mappings And Omissions

Person-to-media credits preserve legacy character names as a `character` string. When legacy rows
collapse onto one credit, nonblank trimmed names are deduplicated, sorted, and joined with `/`.
Company and group credits do not receive character fields.

V1 credit roles and free-creator roles that name a role the Media plugin stores as a code
(`plugins/media/shared/credit-roles.ts`), such as `Author`, `Publisher` or `Publishing`, become
`roleCodes` on credits and `roleCode` on unlinked creators; `legacy-credit-roles.ts` lists the
case-insensitive names. Other roles stay provider-named text in `roles` and `role`.

Genres of custom and populated media become shared, populated `genre.media-catalog` entities and
typed media-to-genre relationships. Custom media links retain the media owner's user scope;
provider media links are global. Skeleton media still omit genres. Identity normalization and
aliases use the Media plugin's shared genre rules, not SQL approximations. Legacy sources that
mixed tags, themes, subjects, or category ladders into genres retain only recognized genres;
unmapped classifications are intentionally omitted and counted in the report. Other genre fields,
including custom media, retain unknown names. A genre whose name is blank is skipped with its links,
and each skipped link is reported as `genre-name-blank`. Genre writes and reports commit atomically,
reuse existing exact provider identities, and reject deterministic entity or relationship ID
conflicts. No genre string property is copied.

Copied `provider_rating` becomes `providerRating` on a 0-100 scale, multiplied by a factor keyed on
the legacy lot and source and rounded to 2 decimals. Legacy sources stored provider-native scales,
so unscaled copies would mix /5, /10, and /100 values in one property.

| Lot / source                                                                              | Legacy scale | Factor |
| ----------------------------------------------------------------------------------------- | ------------ | ------ |
| `audio_book` / `audible`; `book` / `google_books`, `hardcover`, `openlibrary`             | /5           | x20    |
| `anime` / `myanimelist`; `manga` / `myanimelist`, `manga_updates`                         | /10          | x10    |
| Every other source (AniList, TMDB, TVDB, IGDB, VNDB; unrated or popularity-score sources) | /100 or none | x1     |

| Domain                    | Mapping                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Intentional omissions or constraints                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users/auth                | Preserve IDs; use lowercase email usernames or `<normalized-name>@ryot.local`, resolving collisions with `+<id>`; mark email verified. Disabled users map to `disabled_at`; OIDC users get minimal Better Auth account stubs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Password credentials use instance-admin reset links. Omit sessions, 2FA, OAuth redirect URL, admin lot, and token lifetime.                                                                                                                                                                                                                                                                                                                                                                        |
| Media/provider entities   | Migrate referenced metadata through the populated gate, groups, people, and companies as skeletons; custom rows in full. Expand show/podcast seasons and episodes into child entities and relationships; custom parents' children and relationships are owned by the parent's user and scoped to that parent. Merge legacy people or companies that share source, identifier, creator, and kind into the earliest-created row before any phase reads them; references move to that row, keeping one link per key (the earliest library or collection membership, otherwise the kept row's own link), and each merged row is reported. Before any phase reads them, a user's seen rows, reviews, library memberships, and own collections' memberships that reference another user's custom media move to a copy that user owns, so every migrated record targets an entity its user can read. Each copy has a deterministic ID, the original's row, genres, and credits and group memberships of provider or the user's own people and groups, and is reported as `custom-media-copied`.                                                                                                                                                                                                                                                                                                        | Omit unreferenced provider rows, provider-only suggestions, genres and relationships of skeleton metadata, V1 translations, `metadata.watch_providers` (stale by nature and refilled on the next population, and V1 rows carry no offer kind), and a custom media copy's credits and group memberships of the original owner's custom people and groups.                                                                                                                                           |
| Measurements              | Create one `measurement-metric` entity per user and normalized statistic key, named from the first-seen statistic name and carrying the unit from the user's V1 `fitness.measurements.statistics` preference (absent when V1 has none). Create one user-owned `measurement-entry` per nonempty V1 row, preserving its timestamp and non-empty comment, and one `measurement-reading` event per statistic linked through `session_entity_id`. The V1 composite primary key is trustworthy row provenance; equal timestamps across users never merge entries. Entry IDs are deterministic MD5s of user, the `measurement-entry` namespace, and timestamp; metric and reading IDs remain derived from user/key and user/timestamp/key. Pin each user's first two metrics by first-seen time, then key, to their Fitness Library, keeping that order in creation times.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Drop measurement names. Omit rows with no named statistic and report their count. Abort when a row has two statistics with the same normalized key, a statistic name has no letters or digits, a user's preferences give one measured key more than one unit, or a user with metrics has no Fitness Library.                                                                                                                                                                                       |
| Fitness                   | Map workouts/templates to entities, sets to events, and template/repetition links to relationships; normalize media to top-level `images`/`videos`. Preserve GitHub exercise IDs, provider identity, and non-taxonomy properties, but set `populated_at = NULL` so entity-watches population can refresh them. Convert legacy imperial weight and distance to kg and km, convert durations from minutes to seconds, and store set measurements as metric. Normalize measurements and seed event streams; declared processors rebuild derived statistics and personal bests after startup. Preserve confirmed set times even when they fall outside the workout interval and report those records. Migrate used standard targets and equipment as global, populated fitness-catalog entities, then link both GitHub and custom exercises to their legacy taxonomy memberships. Preserve custom exercise owners and leave legacy target roles unset.                                                                                                                                                                                                                                                                                                                                                                                                                                              | GitHub rows cannot have creator IDs. Omit and report custom exercises with no creator only when they have no V1 user-to-entity, review, collection, workout, or workout-template reference; abort if any such reference exists. No post-import revision scheduler exists in V2.                                                                                                                                                                                                                    |
| Seen lifecycle            | Preserve source-supported facts with source-row identity, cumulative manual minutes, unknown date precision, and frozen metadata bases. Resolve show/podcast positions to episodes; regular child events use the parent session and specials are sessionless. Preserve independent explicit completions and numbered Anime/Manga `item-complete` occurrences. Replay regular coverage with frozen parent correction evidence; later progress reopens an episode. Parent `dropped`/`on_hold` uses self-session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Report unresolved episode positions; completed or in-progress watches of an absent position on a provider parent are handed off (see [History handoff](#history-handoff)). Numbered items never imply whole-title completion or cumulative progress. Empty/special-only series cannot complete. Parent completion requires full regular coverage and `Ended`, `Canceled`, or `Cancelled` status.                                                                                                   |
| Reviews                   | Map to historical `review` events outside lifecycle sessions, with episode resolution; a show review naming only a season lands on the resolved `show-season` entity. After seen history migrates, a review named by `seen.review_id` gets `consumptionEventId`: the migrated completion, else status, else progress event of that seen row on the review's own entity, choosing the latest finished row (then highest seen ID) when several rows name one review.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Omit visibility and comments; exercise reviews keep only rating and text. A review of an absent episode or season on a provider parent is handed off (see [History handoff](#history-handoff)). A review whose seen rows produced no completion, status, or progress event on its own entity stays unlinked. V1's Trakt import stored some users' ratings on a larger scale: their ratings above 100 are divided by 10, or by 20 when any exceeds 1000.                                            |
| Collections/library       | Seed each migrated user with the canonical `Media Library` (`media-library`) and `Fitness Library` (`fitness-library`) entities, because plugin user bootstrap does not run during migration; map media `user_to_entity` rows, global and custom, to `in-media-library`; map exercise `user_to_entity` rows to `in-fitness-library`; map normal collections and historical add events. Collection names are trimmed; information templates become strict member schemas keyed by the V1 field name (reserved keys `rank`, `__proto__`, `constructor`, `prototype` gain a `-field` suffix in both schema and member values), with text and text-list suggestions from non-empty, de-duplicated possible values (V1 never restricted values to them, so members keep any stored value), label-fallback descriptions, and defaults kept only when valid for the field type. `Owned` creates one copy per member, carrying each readable `Owned on` date as `acquiredOn` and reporting dropped unreadable dates; `Monitoring` creates `media-monitoring` for monitorable global provider entities.                                                                                                                                                                                                                                                                                                  | Skip collections in the `user_to_entity` path. When one user's collection names collide after trimming, the earliest by creation time and ID keeps the name and each later one takes the first unused ` (2)`, ` (3)`, … suffix, reported as `collection-name-duplicate-renamed`. Abort on collection names that are blank or over 200 characters after trimming and on blank template field names.                                                                                                 |
| Assets                    | Stream legacy S3 locators, hash bytes, copy per user to `permanent/<owner-namespace>_<sha256>.<extension>`, register managed assets, then rewrite properties. Delete old objects only after commit and only when all references migrated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Unowned, unresolved, or unsupported locators are reported and retained. Post-commit deletion failures warn but do not invalidate migrated data.                                                                                                                                                                                                                                                                                                                                                    |
| Integrations              | Resolve providers from the exact active media revision, validate current settings, attach the owner's installation, and reuse each sink's legacy integration ID as its webhook token so existing sink URLs keep working. Use the first nonblank value from `extra_settings.consumed_on` and `name` as the trimmed connection name. Leave it unset if both are blank. Turn `youtube_music` into the `youtube` provider with both of its switches on. Migrate unexpired debounce and YouTube Music cache rows as persistent script cache values with remaining expiry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Skip removed `generic_json` and `ryot_browser_extension` integrations and integrations whose only validation failure is the base URL. Report each omission to its owner. Other unknown providers or invalid settings fail. Omit trigger, recipient, run, attempt, and notification history. Ambiguous or unresolved cache targets are reported and skipped. Set `RYOT_PLUGIN__RYOT__MEDIA__PROGRESS_UPDATE_THRESHOLD_HOURS` separately if the old non-default threshold must survive claim expiry. |
| Notifications/preferences | Convert supported notification specifics; turn off on each channel the notification types whose V1 event its `configured_events` left out (`MetadataMovedFromCompletedToWatchlistCollection` decides `media.episodes-available`); map `display_nsfw` to the exact Media installation's `allowNsfw` user setting with V1's `true` default, and map each `preferences.general.watch_providers` `{lot, values}` entry to that lot's Media `consumedOn<Type>` user setting (trimmed values in V1 order; lots V1 does not list keep the schema defaults). Keep `disableIntegrations` and `language` in kernel user preferences, and map `preferences.general.review_scale` to `ratingScale` (`OutOfHundred` or absent → `hundred`, `OutOfTen` → `ten`, `OutOfFive` → `five`, `ThreePointSmiley` → `three-point`); stored ratings stay on 0–100. V1 uses the deployment's `TZ`, not a per-user reporting zone. Initialize `reportingTimeZone` from the configured server time zone (`TZ`, default `Etc/GMT`); reject invalid IANA zones before copying users. Existing users keep their preferences on restart. Use feature flags to seed the initial page order once. Media and Fitness pages use exact installation IDs. Collections and Calendar use kernel references. Accounts without a feature preference object inherit the suggested pages. Removing a page leaves the installation running. | Drop credential-bearing descriptions. Provider languages start as global `null`; Audible marketplace is provider identity and is not migrated as a preference. Drop `disable_watch_providers`. Omit empty or blank watch provider values, case-insensitive duplicates, values over 100 characters, and values past a lot's 30th, reporting each count as a warning. Abort on an unknown lot or a watch provider list that is not `{lot, values}` entries of text, or on an unknown review scale.   |

Normal collection memberships receive spaced integer ranks in legacy rank, creation-time, and ID
order. The initial spacing is reduced only when necessary to stay inside the runtime's safe integer
range. Stored decimal values are not an alternate runtime ordering format. Historical add events
retain the migrated membership properties, including the assigned rank. Validate collection counts
and complete ordered relationship-ID hashes against the source before and after migration and restart.

Media `user_to_entity` memberships also create sessionless `add-to-media-library` events, including
custom titles, people, companies, and media groups. Events use the library relationship's creation
time, empty properties, and a deterministic relationship-derived ID. Restarts backfill missing
events even when the relationship already exists, without duplicating events or changing library
annotations. Fitness and collection memberships receive no Media library event.

Legacy `Watchlist` collection memberships also create `backlog` events for Media titles, including
custom titles. Each event keeps the membership's creation time, empty properties, and a deterministic
membership-derived ID, so later activity takes precedence and restarts do not duplicate events.
Shows and podcasts use the title itself as their session. Collection membership remains intact;
non-title members receive no backlog event.

Memberships in the exact V1 `Reminders` collection with non-null `information` create independent
`needs-scheduling` reminder records. Deterministic IDs derive from membership identity. The payload
is keyed by the collection's template field names, so the `Text` message and date-only `Reminder`
value are preserved exactly, with no active UTC instant or timezone. No notification work is
created. Missing owners/targets, ownership conflicts, malformed dates, and invalid messages abort with membership IDs and a recovery instruction. Memberships whose information
is SQL NULL remain inert collection data: the V1 worker also skipped them because they contained no
reminder payload. Both counts are reported. Collection metadata and memberships remain unchanged.
The inserts and completion reports commit atomically; an interrupted restart repeats the whole
uncommitted phase, while a committed phase never replaces a later user edit.

Plugin-owned definitions and views retain qualified stable plugin provenance; kernel definitions retain `NULL` provenance. No private package or unsupported plugin state is synthesized. Mapping files remain authoritative for exact field transforms, clamping, deterministic IDs, and SQL.

Seen conversion retains one source-supported cumulative baseline or explicit completion per original
row, rather than interpolating quantities across `updated_at`. Each row gets `sourceRun: seen:<id>`;
independent source records remain independent. Completion ordering keeps `finished_on` when present,
otherwise the last update; partial progress uses its last update only for ordering. A completion
with `finished_on` is dated by it: a UTC-midnight value (V1 date-only imports write UTC midnight)
becomes its `calendarDate` and happens at the end of that day in the deployment's `TZ`, any other
value is an exact instant. Completions without `finished_on` and
all other observations carry `dateUnknown: true`; a show/podcast parent completion takes the date of
the episode completion that finishes it.
`startedOn` retains the available source start timestamp. Manual seconds convert to cumulative
`timeSpent` minutes, including zero, on the fact carrying consumption. A resolved episode's terminal
parent status does not repeat its child manual time.
`consumedOn` keeps V1's full `providers_consumed_on` array in stored order, trimmed and deduplicated
case-insensitively, skipping blanks; an empty result is omitted.

`seen-consumption-mapping.ts` captures the frozen basis from legacy metadata, even when the migrated
parent is a skeleton. Basis units, properties, and divisors are generated from the Media plugin's
consumption basis rules for the recorded entity's schema. Episode runtimes use the already resolved legacy child entities. Music seconds
convert to minutes; games have no estimated total. Missing totals remain absent and zero remains
known. V1 percentages are retained without interpolation or rounding; no exact pages are inferred
from a percent. Ambiguous partial Anime/Manga position/percent pairs remain raw `sourceProgress`.
Numbered completed Anime/Manga rows create one sessionless `item-complete` per source row, with no
synthetic baseline, cumulative progress fields, or `completionKey`. `position` identifies one
episode, chapter, or volume; its number is never a consumed quantity. Anime positions require
nonnegative integers. Manga preserves fractional positions; chapter `volume` is optional context,
not another consumed volume. Volume-only items retain the normal frozen Manga chapter basis.
Independent repeats remain separate, including equal item numbers and zero positions. A numbered
in-progress row at 100 percent completes that item. An unpositioned explicit completed row retains
whole-title `complete`; unpositioned Anime/Manga in-progress rows at 100 percent abort as ambiguous.

Partial volume-only rows retain `{ unit: "volumes", position, percent }` in immutable, noncontributing
`sourceProgress`, without interpreted percent or volume progress. Partial chapter-plus-volume rows
retain raw chapter progress with its `volume` context in `sourceProgress`. Source assertions require
exactly one item event per completed numbered row and reject cumulative fields, derived-completion
identity, or extra baselines.

Show/Podcast parent completions are not migrated as derived output. Each enabled migrated user queues a
`fold-rebuild` job for Media and Fitness, and the fold recreates the automatic completions of titles whose
production status is terminal from the copied history. Source copying commits with a separate phase
report. Restart skips completed phases, preserving later edits.

Workout exercise notes live in workout `exerciseNotes`, keyed by zero-based `exerciseOrder` and separate from set `note`; templates keep exercise notes. Workout and template set durations convert legacy minutes to seconds, imperial workout and template weights and distances convert to kilograms and kilometers using each stored exercise's unit system, and rest times remain unchanged in seconds, including zero. Template measurements round to the Fitness schema scales. Missing or unsupported template unit systems and invalid template rest values abort. Each workout set stores its V1 workout exercise `lot` as `exerciseKind`; a missing or unsupported lot aborts. This historical snapshot never takes the current exercise entity's `kind`, even when a provider refresh changes that kind. The migration removes copied `pace`, `oneRm`, `volume`, and `personalBests` fields from source events and seeds their event streams. After startup, the declared Fitness processor rebuilds those values in projection storage from normalized measurements, tracking bests per exercise and kind.

Each legacy workout also creates one sessionless `workout-completed` event with its original name
as `workoutName` and its recorded finish time as both `created_at` and `occurred_at`. Event IDs are
deterministic per workout. This pass runs independently of the workout entity completion report,
so restarts backfill missing events without rewriting workouts or duplicating events. Missing or
empty names and missing or mismatched migrated workout entities abort with a recovery message.
Templates receive no completion events, and historical events do not replay notification hooks.

Each saved workout exercise position also creates one `workout-exercise` event, including repeated
uses of the same exercise in one workout. Its exercise is the event entity, its workout is the session,
and its timestamp is the workout start, not evidence of a timed set. The recorded kind comes from the
workout occurrence. Typed target IDs with null roles and typed equipment IDs freeze the exercise's
assignments at export time. Empty arrays remain empty. Target and
equipment IDs resolve against exact active schema/provider identity, with the catalog's curl-bar
alias. Templates produce no occurrence snapshots. The phase verifies each source set joins its
occurrence by owner, plugin, session, exercise, position and kind, checks deterministic output conflicts,
and commits its completion report atomically. A completed phase does not recapture changed taxonomy.

Workouts copy nonnegative V1 `duration` directly to `activeDuration` in seconds, without recomputing it
from timestamps or constraining it to the recorded interval. Negative durations and energy values are
omitted as unknown and reported with original values, user/workout identity, units, and timestamps.
Start/end timestamps remain unchanged, including reversed intervals. Energy uses canonical kcal; a
missing legacy energy preference uses V1's kcal default. Nonnegative energy history with a non-kcal
preference aborts because V1 recorded no per-workout unit: the operator must confirm and convert the
source values to kcal, not simply relabel unknown history. Workout/template entity completion reports
guard their phases against repeat writes and duplicate duration/energy anomaly reports.

Workout exercise attachments are stored once in `exerciseMedia`, keyed by zero-based `exerciseOrder`,
not on set events. Templates retain attachments on their exercise entries. Workout-level attachments
remain in the workout's `images` and `videos` fields.

Fitness settings flatten V1 display units, four set-type rest durations, sound mute, rest prompting,
duration countdown, and energy unit onto the exact installation. Missing preference blocks use V1
defaults; unset rests in an existing rest-settings object become zero. Null non-rest choices and
unsupported values abort active-schema validation. `weeklyWorkoutGoal` has no V1 source and stays
unset. Exercise rest overrides and duration units belong to the user-owned `in-fitness-library`
relationship, never provider exercise properties. Missing/null
overrides remain absent and inherit; stored zero and default-looking values are preserved. Invalid
exercise overrides abort. Omit `exclude_from_analytics` intentionally; no equivalent behavior exists.

The canonical nonnegative kcal field definition is for fresh installs and restored V1 databases.
Already migrated development databases cannot upgrade an older Fitness field definition through the
additive schema checker; restore a V1 dump into a separate fresh database instead. No repair or upgrade
path is synthesized.

When legacy debounce rows collapse to one V2 claim, preserve the longest remaining expiry. The claim namespace includes the migrated integration ID, resolved entity ID and schema, progress kind, and normalized legacy consumption provider, matching the runtime claim key. Cache keys use the runtime's canonical persistent namespace: user, exact local Media plugin ID, and stable script slug, without revision-specific script IDs. Normalize known provider labels to the display names runtime writers use as `consumedOn` (for example `Plex` and `YouTube Music`) and resolve show/podcast markers to episode IDs; zero or multiple matching integrations, ambiguous browser-extension, removed-provider, and unresolved targets are reported omissions. A pending YouTube Music row creates `seen`; a completed row creates both `seen` and `completed`.

Historical rows are copied directly and never replay current lifecycle or notification hooks; handed-off history is written later by an ordinary import run, under the normal import lifecycle. The workout-set pass normalizes recorded values. A final pass queues one `fold-rebuild` job per enabled migrated user for Media and Fitness; it does not dispatch workflows or hooks. The migration aborts if the migration creates any automation triggers, recipients, runs, or attempts; with no runs, it cannot emit automation notifications. Notification channels and their choices are current user configuration, not notification history, and remain migrated.

Before copying, the migration analyzes the legacy tables, then defers the bulk-loaded `entity`, `relationship` and `event` tables' foreign keys, non-unique indexes except `entity_user_schema_name_idx`, and data-change triggers, and lowers the entity fillfactor so later property rewrites stay on their page. The statements that undo each change are recorded in `legacy_bulk_load_deferred` in the same transaction. After the game playthrough cutover, and at the start of any later boot that finds the table, indexes are rebuilt in parallel, foreign keys are validated, triggers re-enabled, one `data_change` row is recorded per changed user and global schema, and the table is dropped, before the server listens. Primary, unique, and constraint-backed indexes remain active throughout. Phases that rewrite entity properties without changing their declared date properties disable the per-row occurs-at trigger inside their own transaction; the episodic phase computes `occurs_at` itself. Its inserts skip existing rows themselves from sources that are distinct by identity, so it also drops the remaining entity and relationship indexes other than primary keys and rebuilds them before commit; a duplicate identity still aborts the phase. Bulk connections raise work memory and skip synchronous commit. Targeted statistics refreshes follow bulk loads before downstream joins and lifecycle validation.

### History handoff

A watch of a show or podcast episode missing from the parent's stored episode list cannot become an
episode event. For a global provider parent, a completed or in-progress watch, or a review naming an
absent episode or season, is staged instead, including for disabled users: the seen and review phases
write one Media history event per legacy row to `legacy_history_handoff` (watches keep
`sourceRun: seen:<id>`), report it as `seen-episode-handed-off`, `review-episode-handed-off` or
`review-season-handed-off`, and clear the parent's `populated_at`, in the phase's transaction. Dropped and on-hold rows stay
`seen-episode-absent`, since an imported progress event would sort after their status event and
reopen the title; custom parents keep the `*-absent` codes too.

The table outlives the legacy tables. Once the server listens and the import workflows are registered,
`history-handoff.ts` builds each user's Media history document from the staged rows (by parent, then
watches before reviews, then legacy ID), split at title boundaries within the upload file limit, and
admits one `media-history` import run per part. That import populates each parent at `base` level,
which creates the provider's missing episodes without announcing them, and writes the events through
the normal import lifecycle; an episode the provider also lacks becomes an issue in the run's report.
Once no enabled user waits, the phase `history handoff -> import runs` reports the run count and the
users disabled, deleted or without a resolvable Media history source, and removes every staged row
except disabled users'. Those wait for the first start after the user is enabled; the table is dropped
once no rows remain. A start whose only staged users are disabled logs them and reports nothing.
Migration-only mode leaves the table for the next normal start.

**Personal upgrade report.** Settings → Upgrade report reads only the signed-in account's
outcomes. Each source kind and ID has one row per owner. A measurement session counts once
regardless of its readings. The report covers watches, reviews, authored items, lists and
memberships, library links, workouts, templates, measurements, explicit interests, settings
and connections. Provider cache entries, individual derived values and administrative
diagnostics are outside these totals. An entry marked transferred can include multiple
writes. A lost episode position on a preserved status or a lost review link needs attention.
A watch or review with no saved record links to its parent title.

Before upload, the server binds the original item and event offsets to each staged record
using the same operation ID as Media. Pinning the import plan records the run ID. The
event transaction retains the saved event and its destination. Failed operations and any
unresolved records at settlement need attention. Neither deleting an import report nor a
restart clears this evidence. To investigate a mismatch, compare the owner's source kind
and ID, admission key, run and operation with the event and target in `upgrade_outcome`.
The personal endpoint excludes those internal source and import identifiers.

Each part's SHA-256 is its run's admission key, and its prefix names the file
(`media-history-<sha256 prefix>.json`). A part whose key already admitted a run is skipped before
upload, and a run that never finished admission is aborted and replaced. A user whose Media import is
not ready (it requires `tmdbAccessToken`) or whose admission fails, which is logged, waits for the next
start while the other users are admitted.

| Code                                     | Phase                                                        | Meaning                                                                                                                                               | Per-record detail |
| ---------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `seen-episode-absent`                    | `seen -> event`                                              | The watched position is not in the parent's stored episode list, and the parent is custom or the row dropped or on hold.                              | yes               |
| `seen-episode-handed-off`                | `seen -> event`                                              | The watched position is not in the parent's stored episode list; the watch was staged for its user's Media history import run.                        | yes               |
| `seen-episode-ambiguous`                 | `seen -> event`                                              | Several stored episodes claim the watched position.                                                                                                   | yes               |
| `seen-episode-malformed`                 | `seen -> event`                                              | The legacy row stored no usable episode number.                                                                                                       | yes               |
| `review-episode-absent`                  | `review -> event`                                            | The reviewed position is not in the parent's stored episode list, and the parent is custom.                                                           | yes               |
| `review-episode-handed-off`              | `review -> event`                                            | The reviewed position is not in the parent's stored episode list; the review was staged for its user's Media history import run.                      | yes               |
| `review-episode-ambiguous`               | `review -> event`                                            | Several stored episodes claim the reviewed position.                                                                                                  | yes               |
| `review-season-absent`                   | `review -> event`                                            | The reviewed season is not in the show's stored season list, and the show is custom.                                                                  | yes               |
| `review-season-handed-off`               | `review -> event`                                            | The reviewed season is not in the show's stored season list; the review was staged for its user's Media history import run.                           | yes               |
| `review-season-ambiguous`                | `review -> event`                                            | Several stored seasons claim the reviewed season number.                                                                                              | yes               |
| `review-consumption-shared`              | `seen review -> review consumption`                          | Several seen rows named one review; the latest finished row's event became its `consumptionEventId` and this row stays unlinked.                      | yes               |
| `review-consumption-unresolved`          | `seen review -> review consumption`                          | A seen row named a review, but no migrated record of that row exists on the reviewed entity, including a handed-off watch; the review stays unlinked. | yes               |
| `integration-invalid-url`                | `old_integration -> integration`                             | The current provider rejected the base URL. Recreate the integration with a valid URL. Only the integration ID appears in warning details.            | yes               |
| `integration-cache-provider-unmapped`    | `application_cache -> integration progress persistent cache` | A debounce marker's service has no V2 equivalent, or its user has no migrated integration of that service or more than one.                           | yes               |
| `integration-cache-entity-unresolved`    | `application_cache -> integration progress persistent cache` | A debounce marker points at an unmigrated item.                                                                                                       | yes               |
| `exercise-ownerless-unreferenced`        | `exercise -> entity`                                         | A custom exercise without a creator or V1 references was omitted; detail preserves its taxonomy and asset data.                                       | yes               |
| `person-identity-duplicate-merged`       | `legacy person identities`                                   | Legacy people or companies differing only in `source_specifics` were merged into one row; detail names the merged and kept rows.                      | yes               |
| `custom-media-copied`                    | `legacy custom media ownership`                              | A user's records on another user's custom media moved to a copy that user owns; detail counts the moved records.                                      | yes               |
| `genre-name-blank`                       | `media genres -> relationships`                              | A legacy genre has a blank name, so its link was skipped.                                                                                             | yes               |
| `collection-name-duplicate-renamed`      | `collection -> entity`                                       | A collection's trimmed name repeats another of the same user's collections, so it gained a numbered suffix.                                           | yes               |
| `original-language-unmapped`             | `metadata original language -> entity`                       | The stored original language has no unambiguous language code, so none was set.                                                                       | yes               |
| `asset-locator-unresolved`               | `legacy S3 assets -> managed_asset`                          | A file was not copied: no owner, storage not set up, unsupported type or failed copy. Its reference is kept.                                          | yes               |
| `asset-deletion-failed`                  | `legacy S3 assets -> managed_asset`                          | A copied attachment could not be deleted from the old bucket.                                                                                         | no                |
| `workout-set-completion-outside-session` | `workout sets -> event records`                              | A valid confirmed set time falls before the workout start or after its end; the time is preserved, not clamped.                                       | yes               |
| `workout-active-duration-invalid`        | `workout -> entity`                                          | A negative recorded workout duration was omitted as unknown; detail keeps the original value and times.                                               | yes               |
| `workout-energy-invalid`                 | `workout -> entity`                                          | A negative recorded workout energy was omitted as unknown; detail keeps the original value and unit.                                                  | yes               |

Any warning whose code is not in `AnomalyCode`, and any other unexpected state, aborts startup. On restart, existing report rows remain and orchestration logs only newly appended rows.

Per-record details are emitted set-based through `buildAnomalyReportSql` with `buildReportDetailSql`,
or through bound parameters with `insertAnomalyReport`. Their `key`, `label`, `sentence`, and
`provenance` fields are display-ready; Server administration does not interpret anomaly codes. Legacy SQL
uses quoted bare table names so `search_path` selects the schema. Only controlled values are inlined
through `quoteSqlString`; legacy user input is never interpolated into SQL text.

A `RAISE EXCEPTION` rolls back its own `DO $$` block, so an abort can leave nothing behind in `migration_report`; the exception message is the only thing an operator sees. Abort messages therefore state what was found — with a bounded sample of offending identifiers — why it blocks the migration, and whether the fix is to change the V1 data, use a different build, or report a migration defect.

## Validation Runbook

For internationalization, inventory every distinct role and its count before migration:

```sql
SELECT source, role, count(*)
FROM (
  SELECT 'metadata_to_person' AS source, role FROM "metadata_to_person"
  UNION ALL
  SELECT 'metadata_group_to_person', role FROM "metadata_group_to_person"
  UNION ALL
  SELECT 'metadata.free_creators', creator->>'role'
  FROM "metadata", jsonb_array_elements(coalesce(free_creators::jsonb, '[]'::jsonb)) creator
) roles
GROUP BY source, role ORDER BY source, role;
```

Compare trimmed, lowercased roles with `legacyCreditRoleCodes` in `legacy-credit-roles.ts`.
For retained credits, require mapped values in `roleCodes` and unmapped provider text unchanged
in `roles`. For retained free creators, require mapped `roleCode` values with the original `role`
removed; unmapped roles stay verbatim. Account for the existing recursive removal of null object
properties when comparing creator records.

Check that shipped plugin revisions store message-shaped names and descriptions and have their
English, translated, and pseudo-locale catalogs. Migrated users must have null `interfaceLocale`
and `contentLanguage`, with `reportingTimeZone` matching the dump's deployment `TZ`. In an isolated
interrupted run, change those preferences after the user phase commits, restart with another valid
`TZ`, and require the stored values to survive. A completed restart must preserve counts, credits,
preferences, plugin revision identities, and catalog contents.

For original language, compare each retained TMDB/TVDB movie/show with its nonblank legacy value
and canonical code, including skeletons. Other media and blank values must remain absent. Repeat an
interrupted migration with legacy tables retained: codes, timestamps, generations, and report counts
must stay unchanged. An unknown retained language must stay absent and appear in the
`original-language-unmapped` details.

For enrichment, verify positive `entity.content_generation` values, empty `entity_translation` and `entity_enrichment_request` tables, and no `related_populated_at`, `related_population_generation`, or `related_population_started_at` values after import. Compare `populated_at` with the populated gate and retained credits/child relationships with the legacy rows; base success must not imply complete related coverage. Check show routing fields `seasonNumber`, `episodeNumber`, and `parentShowExternalId` remain present where mapped. In an interrupted migration with legacy tables retained, repeat unchanged content writes and verify generations do not advance; a real name/property change must advance once, while ownership or success-timestamp-only changes must not. Verify workout-set `exerciseKind` against its recorded V1 workout exercise `lot`, not the current exercise entity. After normal startup, a provider kind refresh must leave those historical set snapshots unchanged, and a full ensure must finish all related pages and sweeps before setting `related_populated_at`.

For the history handoff, after migration-only mode compare `legacy_history_handoff` with the
`seen-episode-handed-off`, `review-episode-handed-off` and `review-season-handed-off` details: one
row per detail, including disabled users' rows, none for custom parents or dropped and on-hold rows,
and no event for any staged row. Each staged parent must have `populated_at IS NULL`, and no other
parent may lose it. A second migration-only run must leave the rows unchanged. After normal startup
with Media providers configured, each enabled user with staged rows has `media-history` import runs
whose file names match their documents, only disabled users' rows remain (the table is gone when
there are none), and the `history handoff -> import runs` row counts those runs; another restart
admits nothing. Enable a disabled user with staged rows and restart: that user's runs are admitted
and the table is dropped once no rows remain. Check that a handed-off watch landed on the episode the
provider supplied, and that positions the provider lacks appear in the run's issues. Without a TMDB
access token, startup must keep the table and log the deferral.

For person identities, verify that each V1 group of people or companies sharing source, identifier,
creator, and kind becomes exactly one entity whose ID is the group's earliest-created row, that
every credit, review, translation, library, and collection link of the merged rows now resolves to
it, and that `person-identity-duplicate-merged` details list each merged row. A restart must report
no further merges.

For measurements, compare every nonempty V1 row with exactly one entry of the same owner, time and
comment, and compare all named statistics with its complete session-linked children. Include a row
with more than 100 statistics, equal timestamps for different users, and zero values. Entry and event
counts and IDs must stay unchanged on restart. Verify entry properties against the active entry
schema, and reading properties against the active reading schema; comments belong only to entries.

For genre mapping, verify that copied media properties have no `genres` key, each retained genre
uses the exact active Media provider identity, and genre relationships have the same user scope
as their source media. Compare source memberships after the documented broad-classification
filter and alias deduplication with migrated memberships. Verify that skeleton metadata has no
genre links, all genre entities are populated and have no library memberships, and a migration-only
restart leaves genre and relationship counts unchanged.

Restore a legacy dump, run migration-only mode, then inspect logs, `migration_report`, and migrated rows in the same database:

For Watchlist mapping, compare each legacy Media-title membership with exactly one `backlog` event
of the same user, entity, and creation/occurrence time. Include custom titles, shows, and podcasts;
show and podcast sessions must equal the title ID, and other titles must be sessionless. Verify
non-title members and other collections create no backlog events, normal collection memberships
remain, and later lifecycle activity retains precedence. An interrupted restart with legacy tables
present must leave backlog event counts and IDs unchanged.

For Media library mapping, compare each migrated `user_to_entity` library relationship with exactly
one sessionless `add-to-media-library` event of the same user, source entity, and creation time.
Include custom titles, people, companies, and media groups. Verify Fitness and collection rows
produce no Media library event. An interrupted restart must backfill an absent event for an existing
relationship, leave existing annotations unchanged, and preserve event counts and IDs on later runs.

After normal startup, wait for every `in-media-library` relationship of an enabled account to read
`projectionStatus` `ready`; disabled accounts receive no rebuild jobs and run no plugin work, so their summaries stay empty.
Enabling an account queues rebuilds for its effective plugins that declare folds in the same
transaction as enablement.
Then compare each stored library summary with the Media library summary computed live from the
user's history, including shows with specials, rewatch cycles, and list-state snapshots.

For workout completions, compare every legacy workout with exactly one `workout-completed` event
of the same owner and entity, with its original name, finish time, and Fitness plugin provenance.
Verify events are sessionless and templates receive none. With legacy tables present and the
workout entity phase already reported complete, remove a completion event and rerun: only that
event must be backfilled, with workout data unchanged. Later runs must preserve event counts and
IDs, and all automation history tables must remain empty.

For reminder mapping, compare the complete source/destination sets over membership identity, owner,
target, original date and exact text. Require `needs-scheduling`, null `due_at`/`timezone`, and no
formatter/trigger/dispatch identity. Check the explicit inert NULL-information count separately.
Run migration-only mode twice and an interrupted restart with legacy tables retained; IDs, content
and counts must remain unchanged. Normal startup and due scans must leave these records inactive.
Verify `notification` and `notification_delivery` are empty as well as automation history. If the
dump has no non-null reminder payloads, add controlled valid and malformed cases in an isolated copy;
do not report that supplementary evidence as original-dump coverage.

Use disposable PostgreSQL and object storage. `just restore-db` clears its configured database and S3
bucket; the asset phase also deletes copied legacy keys after commit. Never use production
storage for validation. Rebuild shipped plugin archives and run server assembly before migration-only
mode; `run-migration` builds the kernel runtime and renderers, not the Fitness archive.

Set `TZ` to the V1 deployment's time zone before running migration-only mode or normal startup
against a restored dump; the dump does not contain this deployment setting. Verify every inserted
user has that `reportingTimeZone`. In an isolated interrupted run with legacy tables retained, change
one user's zone and restart with a different valid `TZ`; existing preferences must remain unchanged.
An invalid `TZ` must abort before user copying with instructions to correct it.

For asset validation, run `just sync-s3` after restoring the dump to seed the disposable local bucket
from its cached or remote source.

```bash
just restore-db 'tmp/file.sql'
cd 'apps/server' && bun run run-migration
```

The instance-admin Migration Report shows warnings first, then newest rows. Validate both normal and larger available dumps; generated-SQL tests do not exercise startup orchestration, external assets, or realistic volume.

For each restored dump, also verify that `plugin.active_revision_id` and the encrypted environment `plugin_config_revision` agree for media and fitness, deterministic migrated installations are ready, and `automation_trigger`, `automation_trigger_recipient`, and `script_run` are empty. Check migrated workouts retain fractional start/end seconds, set values use metric units with seconds-based duration, computed fields are absent from source events and fold rebuilds are queued for enabled users; after normal startup, projections match the shared fitness rules. Verify every out-of-session confirmation appears in `migration_report_detail` without a changed `occurred_at`. Check each user with metrics has `least(2, metric count)` `measurement-metric-pinned` relationships targeting their Fitness Library, ordered by creation time like their metrics' first-seen order, and that the pin count matches its `migration_report` row. Restart migration-only mode once against the migrated database to verify idempotence.

In each migrated workout, compare the anchor's `occurrenceKey` and `exerciseOrder` with its
zero-based V1 position. Each migrated set must match exactly one anchor by session, exercise,
recorded kind, and occurrence key. Verify that set properties carry the key and that positions are
unique on anchors. Both migration-only runs must retain the same event IDs, properties, and times.

Also compare recorded active duration with V1 `duration`, template rest times and canonical imperial
conversions with their source sets, exact Fitness installation preferences with V1 settings, and
per-exercise overrides with V1 exercise settings. Invalid duration/energy properties must be absent,
with one detail per offending value retaining its original text. Keep recorded zero values and reversed
intervals unchanged. Exercise memberships without settings must remain free of invented overrides.
For an interrupted-run check, stop after the preference phase commits, change a stored choice in that
isolated database, and restart with legacy tables present; the completed phase must not replace it.

For the workout-set record pass, verify on a dump with more than 1,000 sets:

- Sets scan in ID order across batches; zero and missing values survive, and warning details name the offending record.
- A malformed set (missing session, workout, user match, exercise, valid timestamps, supported kind, or valid values) aborts naming its event, user, and exercise.
- An incomplete patch write aborts, and an empty scan writes no patches.
- Patching sets never rewrites `occurred_at`, `created_at`, or `updated_at`.
