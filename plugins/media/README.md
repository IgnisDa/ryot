# Media Plugin

Media owns its schemas, relationships, views, providers, operations, and lifecycle hooks. Providers,
hooks, workflows, import sources, and integration providers are declared by their `backend/`
definitions; `manifest/` authors the rest.
`shared/plugin-identity.ts` declares `ryot/media`. Generic authoring and execution contracts belong to
the [plugin authoring reference](../../apps/docs/src/content/docs/plugins/reference/index.mdx); provider declarations identify their root
entity schema, while saved views reference client renderers rather than sandbox scripts.

## Client

`client/media/` contains schema-agnostic engines. Each schema configures a recipe factory in
`shared/<slug>-recipes.ts` and a descriptor in `client/entries/<slug>/screen.tsx`:

| Family   | Recipes                | Descriptor                  | Pages                        |
| -------- | ---------------------- | --------------------------- | ---------------------------- |
| Flat     | `mediaFlatRecipes`     | `defineFlatMediaSchema`     | Overview, Activity           |
| Episodic | `mediaEpisodicRecipes` | `defineEpisodicMediaSchema` | Overview, Episodes, Activity |
| Group    | `mediaGroupRecipes`    | `defineGroupMediaSchema`    | Members, Overview, Activity  |
| Creator  | `mediaCreatorRecipes`  | `defineCreatorMediaSchema`  | Overview, Activity           |

All four render one detail screen, `defineMediaDetailSchema` (`client/media/detail-schema.tsx`):
the summary header, Overview and Activity tabs, and the family's own panels (Episodes, Members).
`defineMediaPresentationPair` builds the card and row content from a family's facts.

Descriptors supply vocabulary, facts, artwork, and extra sections, not engine copies. Engine tests
live in `client/media/` and shared recipe tests; schema tests cover descriptor output.
Related rails, credit lists, series members, and trending tiles use
`mediaLibrarySelection` to read the current user's `in-media-library` membership. Member titles
show a small muted check mark labelled "In your library"; activity,
monitoring, and collection membership alone do not set this indicator.
Library-only saved views and home rails keep their normal titles.
Title table views (every entity-browser view except people, companies, and groups) end with a
"Your rating" `rating` column (`userRating`) built from the shared `averageUserRating` expression.
`shared/media-schema-slugs.ts` owns builtin/group slug sets. `client/media/activity-copy.ts` owns
activity and progress verbs.

Activity tabs show a bounded summary. When older activity exists, View complete history opens the
shared detail modal with one event-root `history` query. It selects common event fields once, joins the
event's subject by ID, and uses existence checks for episode and season membership. History rows carry
`kind` and the fields for their subject. `pages.history` carries the native cursor in descending
occurrence, creation, and ID order. Episode history includes each completion and progress log, rather
than the summary's daily watches and latest progress milestones. Coverage truncation alone does not
expose the history button. History reuses the summary's row renderers and the shared SDK pagination.

Recipe extensions use `extraOverviewQueries`, `activityEventFields`, and
`mediaUnlinkedCreatorsOverviewQueries`. Extra relationship rails use `overviewRails`; their items
participate in visible IDs, managed assets, and emptiness checks. Summary-sourced sections use
`overviewLeading`, above the credits, or `overviewTrailing`, below them. Only Movie and Show select `mediaWatchProviderSelection` and render
`mediaWatchProvidersTrailing`. Movie, Show, Anime, and Video Game select `mediaTrailerSelection` and
render `mediaTrailersLeading`. `mediaSummaryHeaderDetail` adds rating before descriptor facts and
production status afterward; creator headers have neither.

The canonical sync selection includes `relatedPopulationStatus` as `{ availability, state }`.
Queued, running, and retrying related work shows a progress notice. Failed work shows "Couldn't load"
with Try again, which retries population through the kernel. Saved credits, companies,
recommendations, groups, and extra rails stay visible beside either notice, including partial data.
Idle missing data is not actively loading. Translation failures keep available text visible and
offer a separate translation retry using the user's trusted language preference.

Shared Media recipes choose one image for cards, credits, recommendations, seasons, and episodes.
Detail summaries add an image count and a preview of at most three images. The gallery reads
provider artwork by cursor and purpose when opened and mounts thumbnails in batches. While open it declares
`assets` interest, which fetches the full set the provider lists: held images show at once, placeholder tiles
follow while work is in flight, and a failure keeps the held images and offers Try again.
`useMediaGallery` opens it from detail pages, which offer it whenever images may remain unfetched, and
`useMediaChildGallery` from the artwork and Images button of a season or an episode whose provider lists a set. The lightbox uses a large rendition for the
selected image and shows a short strip of nearby thumbnails on desktop. Each surface registers
only its own managed locators. Home airing tiles prefer episode stills, then backdrops, then covers.
The Client SDK owns locator resolution and expiry. The UI SDK owns image rendering and fallbacks.

The summary waits for an applicable pending localization before requesting the primary image.
Artwork selection falls back to the canonical image when no localized match is available. The
canonical gallery stays available when localization changes.

### Flat And Episodic Schemas

Show and Podcast derive parent state from episodes through `EpisodicKindConfig`. Shows traverse
seasons; podcasts traverse episodes directly.

An episode descriptor may supply `credits` from `createMediaEpisodeCredits`, built on
`mediaEpisodeCreditsRecipe` and the full-list `mediaPeopleRecipe`; only Show does. When the episode's
related availability is not `none`, its details modal shows bounded guest-star and crew sections
with the shared related-status notices, opens the full cast and crew in the credits modal, and
offers **Refresh details** in its More menu. Opening the modal foregrounds the episode, which populates its
credits once; later changes need an explicit refresh. Episode lists are top-level cursor-paged queries,
never includes. Shared SDK pagination appends individual requests and preserves page-local asset
scopes; container counts come from aggregates rather than loaded pages. Show episodes ascend;
podcast episodes are newest first. Next-up resolves server-side
independently of loaded pages.

Show season selectors also use cursor pages. The activity logger's context includes one default
season, then its selector loads the full season list independently. Season totals and the next season
number come from aggregates, not the loaded season page.

Show episode orders affect presentation only. A device-local `episode-order:<entityId>` preference
selects an order by external ID; default or missing orders clear the preference. Alternate orders
regroup and page episode IDs while retaining their original episode labels. Lifecycle, coverage,
and next-up always use default seasons; next-up appears only in aired order.

| Schema            | Activity measure          | Distinct behavior                                                                   |
| ----------------- | ------------------------- | ----------------------------------------------------------------------------------- |
| Movie             | Canonical minutes         | Cover/backdrop and watch providers                                                  |
| Music             | Canonical minutes         | Stored duration is seconds, displayed `m:ss`; square cover                          |
| Book / Comic Book | Pages                     | Book supports unlinked creators; Comic Book has person credits only                 |
| Manga             | Chapters / Volumes        | Cumulative chapter or volume runs; chapters carry optional volume context; no group |
| Anime             | Episodes                  | Episode progress; no group; future airing schedule, with next episode in summary    |
| Audiobook         | Canonical minutes         | Author/Narrator credits, unlinked contributors, square cover                        |
| Visual Novel      | Canonical minutes         | No group; developer person credits; screenshots are gallery-only                    |
| Video             | Canonical minutes         | Stored duration is seconds, displayed `m:ss`; wide artwork; `creatorName` fact      |
| Video Game        | Recorded `timeSpent` only | Community time-to-beat is never consumed time; IGDB artwork appears in the gallery  |

`followedMediaSchemaSlugs` lists the types people wait for or return to, which is every builtin type
except Video. Monitoring, Upcoming, Calendar, the release and stale-progress schedules, the
Continue rail and the home suggestions read it instead of `builtinMediaEntitySchemaSlugs`.

Flat summaries return `{ summary, entitySchemaSlug }`; activity returns completion count, consumed
amount, unknown count, processing state, truncation, and events. Unknown measures render lower-bound totals,
not zero. Anime/Manga progress labels use the latest recorded position; the in-progress percentage is
that position divided by the total of its unit (episodes, chapters or volumes) when both are known,
else the latest recorded percentage.
`shared/consumption-recipes.ts` reads canonical contributions. A pending or failed fold replaces
the detail figures with an explicit state. Independent numbered items remain separate activity rows;
their editor supports item number/unit, chapter volume context, date precision, and recorded time.
Schemas without a
group omit both `groupSlug` and group descriptor copy. Unlinked credits appear as non-clickable
creator tiles and do not contribute sync marks.

Games use `video-game-to-video-game` from original to derivative. IGDB `version_parent` takes
precedence over `parent_game`; Bundle edges are omitted. Reverse lookups page outgoing groups
through durable continuations and reconcile authoritatively only after complete coverage.
Incoming groups remain authoritative. Overview rails group derivatives by relationship kind;
their first page favors ports/remakes/remasters over mods/DLC, and a longer list opens a paged
view of every derivative. Game type is shown unless Main Game.
Time-to-beat fields may be absent and share the completion extents' keys; only platform names are
guaranteed across providers. `shared/game-platforms.ts` owns platform names and aliases. Providers,
operations and the `media.consumption` policy write its spelling; other names are kept as written.

### Groups

Groups use `mediaGroupMemberSlugs` and `<group>-to-<member>` relationships. A title can belong to several
groups; its overview shows a "Part of" rail for each, up to ten. Members are cursor-paged
by relationship order, name, and ID, using the member schema's presentation. A group has no lifecycle:
its completed/total label is aggregated over members, while Activity contains reviews and collection
changes. Empty groups hide completion status.

Without its own artwork, a group uses its first ordered member's cover across all
presentations. `creatorGroupTargetSlugs` controls credit-bearing groups; other groups issue no
overview query. Group credits never select `character` or undeclared `publishYear`.

### Creators

Person and Company retain shared media cards/rows and supply detail pages. Their overview reads
source-side credit relationships in one creator-rooted document with an include per target, avoiding
the named-query limit. Rails are ordered/titled by `client/creator/credit-sections.ts`; media credits
sort by descending year, then name/ID, and yearless group credits by name/ID. Only person-to-media
credits select characters. Rails are bounded and expose View all when more results exist. View all
opens a cursor-paged credits modal. Media and group overviews use the same modal for their full
people and company lists, including unlinked contributors. Credit pages preserve overview ordering,
roles, and declared character fields. All credits are included without filters. The credits and image
gallery share the detail modal frame.

Credit relationships keep roles a provider names in `roles`, shown as written, and roles a provider
only implies (author, publisher, studio and the rest of `shared/credit-roles.ts`) as `roleCodes`,
labelled through the catalog. Unlinked creators carry one `role` or `roleCode`; only the
`publisher` code lists an unlinked creator among companies.

Creators have no lifecycle, ownership toggle, or Log activity action. Activity combines reviews and
collection changes. Person facts use provider birth/death data without inventing ages for partial or
future dates. Person art is portrait; company logos are square and contain-fit. Only HTTP(S) links
are rendered.

All People lists explicitly saved people and people credited on the current user's saved media or
credit-bearing groups. A video credit does not list its creator. Credit-based inclusion does not save the person or change their library badge.
Credits on another user's library alone do not include a person. Other saved views retain their
explicit library-membership scope.

### Home And Refresh

Cross-schema home recipes live in `shared/`; `manifest/query-recipes.ts` owns saved-view data sources.

- `lifecycle-list-recipes.ts` lists library media by stored state and recent activity, with the
  library summary's next-up episode and flat progress. A title lists once it has folded; the list
  reports how many library titles it cannot show yet because their first fold is pending or failed,
  and whether a rebuild of the Media folds is running, during which that count is only a lower
  bound. The home screen shows that as one note above its rails.
- `discovery-recipes.ts` selects suggestions from the latest completion that still has suggestions
  and interleaves the latest per-schema trending ranks. Both exclude titles classified as sexual
  content.
  Recommendations arrive only with a `full` population, so the `media.suggestion-source`
  automation asks for one (`populationRequests`) for the latest title each batch of completions
  finishes, such as a title an import populated at `base`.
- Collection recommendations (`collectionPages.recommendations`) rank every title that collection
  members suggest by how many members suggest it, then by name, with name search and cursor pages.
  They exclude the collection's own members and titles classified as sexual content but keep
  library titles, which
  show the in-library mark. The page separates a collection whose members have no suggestions from
  one whose suggestions are all already members, and a missing or inaccessible collection.
- `upcoming-recipes.ts` feeds the home Upcoming rail from four sources: unwatched regular show and
  podcast episodes of in-progress, caught-up or monitored titles; anime airings after the latest
  watched episode for in-progress or monitored anime; and monitored, incomplete flat releases
  (anime premieres included). States come from the stored library summary, so a title that has not folded follows only through monitoring. Dates use server-local today through the typed `daysAhead` argument in the account reporting
  timezone; anime airings use that civil-midnight instant window, excluding the
  provider's UTC-midnight premiere entry that the release source already lists. Undated items
  never appear, and stored dates are shown without waiting on provider freshness. Each source
  returns per-title `total` counts and its soonest occurrences, one per title when `onePerTitle`.
  The rail merges sources by account reporting day and, per title, keeps the soonest entry with "+N more".
  User settings `upcomingDaysAhead` (default 14, 1–365) and `upcomingOnePerTitle` (default on)
  control the window and deduplication.
- `activity-recipes.ts` reads canonical title completions, minutes, active days, and type shares over
  52 local Monday-start weeks in four period-filtered aggregates, plus source reviews dated in the
  window. Episode activity counts toward its parent. Date-only and timed observations group on one
  local calendar day; unknown dates do not enter the period. Figures show whatever contributions are
  ready and converge as folds finish; the section neither waits for nor polls processing.

The Home activity section binds stable reporting selections and uses the server clock and account
reporting timezone for calendar windows, and account-midnight/DST scheduling, retains refresh-failure state, and
links to Analytics.

Entity interest covers loaded subjects/selected seasons as foreground and displayed related entities
as visible. Activity declares referenced entity IDs, not event IDs. Settle marks commit after fresh
data renders. Hints do not promise arbitrary realtime updates or freshness for unloaded data.

### Calendar Sources

`manifest/calendar-sources.ts` contributes four kernel Calendar sources, each limited to the user's media
library through the subject's `in-media-library` link:

- `show-episodes` and `podcast-episodes` share a release-time projection. A known `airingAt` is a UTC
  instant and displays on the account reporting day. Otherwise `publishDate` displays as a calendar
  date. Season-0 specials appear in Calendar, art falls back to the parent, and completion follows
  the episode display state. Episodes declare `occursAtProperties: ["airingAt", "publishDate"]`, so
  the indexed `occursAt` bounds Calendar, Upcoming, and release schedule windows without reading
  the properties.
- `anime-airings` expands `airingSchedule` with a `jsonElements` join. The entry at UTC midnight of
  the anime's `publishDate` is the release row, not an airing. An episode is done when the anime is
  complete or the latest progress/list-state `position` reaches it.
- `releases` lists flat media by `publishDate`, captioned by a `select` over the schema slug's code
  (`video_game` for `video-game`); an anime with timed airings shows both its release and
  `Episode 1`.

### Signal Schedules

`manifest/signal-schedules.ts` reuses the Calendar source queries and the stored library summary.
Each schedule starts at the user's Media library and follows its `media-monitoring` links (releases)
or `in-media-library` links (stale progress, availability) to the titles, so an evaluation reads only
the user's linked titles and their episodes:

- `show-episode-releases`, `podcast-episode-releases`, `anime-airing-releases`, and `flat-releases`
  emit `media.released` for monitored library media once the release instant or date is due. Season-0
  specials are skipped. Delivery requires a check within 72 hours, using TVmaze's schedule
  confirmation for enriched episodes and the root's `providerCheckedAt` for other releases.
- `video-releases` emits `media.video-published` when a video credited to a monitored person comes out,
  within the same 72 hours of the person's `providerCheckedAt`. Videos already in the user's library
  and those from before the day the user started monitoring are left out. Video credits never emit
  `person.media.associated`.
- `in-progress-stale` and `on-hold-stale` emit `media.progress-stale` once when the stored lifecycle
  state has had no activity for 7 or 14 days. The occurrence includes the latest activity, so new
  activity starts a new period. Both require a validated Pro key.
- `show-episodes-available` and `podcast-episodes-available` emit `media.episodes-available` when the
  stored next release of an unmonitored caught-up series arrives; monitored series already receive
  `media.released`. Monitoring is never enabled implicitly.

## Images And Providers

### Genres

Root media links to `genre` entities through typed outgoing `<schema>-to-genre` relationships.
Genres have no lifecycle, library membership, monitoring, artwork, or detail page. The summary's
genre list reads relationship targets; saved views filter by entity IDs with any/all/none and empty/not-empty
operators. Choice search uses existing visible links of the selected media type.

All metadata providers use the local `genre.media-catalog` provider. Its identities use Unicode
NFC, collapsed whitespace, lowercase names, and explicit aliases; punctuation is preserved.
Display names are deterministic, with canonical names for known genres. Details reconstruct names
locally without network calls; search offers a small built-in set. Previously unknown names from
explicit genre fields remain valid. AniList tags, Giant Bomb themes, and MangaUpdates categories
are not genres. Open Library subjects, VNDB tags, Google Books categories, and Audible category
ladders contribute only recognized genre labels, without arbitrary compound-name splitting.

Successful genre responses replace links authoritatively, including empty responses. Missing
classifications do not clear links; malformed data fails population. Genre relationship schemas
declare `userWritePolicy: source-owner`: user writes require ownership of the source entity, while
authorized global provider population maintains global links. Custom media uses the shared
relationship picker, including catalog import and inline private genre creation. Private genres
remain separate identities even when their names match catalog genres.

`allowNsfw` ("Show adult titles") lets provider search return sexually explicit titles; a search from
an app-store client never does. Entity language is kernel-owned. The user settings also
hold one "Where you consume" list per builtin media type (`consumedOnBook` through
`consumedOnVisualNovel`, mapped from schema slugs in `shared/remembered-lists.ts`), seeded with
per-type defaults; logging appends each new value. The Log activity sheet suggests
the list for the item's type first, then the item's own history and recent sources (each element of
stored `consumedOn` arrays), ignoring case. For games these are storefronts; `platformsVideoGame`
holds the user's platforms, suggested after the ones the game was released on. Images contain remote
URLs or managed keys plus a declared purpose. Provider artwork may include language and sized
renditions. Translation writes a separate primary artwork field. Canonical image lists stay
independent of the user's content language.

`providerRating` is always 0-100, rounded to 2 decimals. Providers with native /5 scales (Audible)
are multiplied by 20 and /10 scales (MyAnimeList, MangaUpdates) by 10; AniList, TMDB, IGDB, and VNDB
already report /100. Spotify and Listen Notes store popularity scores, not ratings.

TMDB watch providers exist only on Movie/Show. Population retains every country; the client filters
to the user's `viewingRegion` country preference in Settings → Plugin preferences → Media.
The default, Automatic (browser region), uses the browser locale's region; choosing a country
overrides it on every device. Unknown regions and empty results hide the section. Country entries contain the watch link and
offers in `stream`, `free`, `ads`, `rent`, `buy` order. The UI credits JustWatch and sorts services by
name within each offer kind.

TMDB, TVDB, IGDB, and AniList details fill `trailers` with up to six YouTube videos, official trailers
first where the provider says which are official. Providers drop videos hosted elsewhere. The client
loads thumbnails from YouTube and opens the video there.

TMDB movie and show `details` honour the population `level`. `/movie/{id}` and `/tv/{id}` carry
`append_to_response` for videos and watch providers (and, for shows, episode groups) at `base`, adding credits
and recommendations at `full`; `base` returns no credit or recommendation groups. Both levels emit the primary artwork with the details result. The `assets` operation fetches all
TMDB artwork available through the movie, show, collection, person, company, season, and episode image
endpoints, with source language tags and sized rendition URLs. TMDB source IDs are file paths.
Media saves each distinct image and uses the details response to prefer the provider's primary
artwork. The episode change detector compares the primary artwork's source ID. Show seasons are
fetched through `/tv/{id}` appends, at most 20 seasons per request.

Title-side incoming creator inventories own authoritative credit metadata. Person and company
catalogs discover links additively, preserving richer title-owned roles, characters, and billing order.
Spotify artist-to-album associations are an exception: the complete artist catalog owns those links,
including appearances, while an album's primary artist list is additive discovery. It cannot remove
guest-artist associations that are absent from the primary artist list.
Population stays one hop deep: discovering related entities does not populate their inventories.
TMDB and TVDB show population enriches regular episodes with [TVmaze](https://www.tvmaze.com/api)
airtimes. It looks up the series by IMDb or TVDB ID and matches episodes by aired season, episode
number, and air date. The public API needs no key. The plugin caches each fetched schedule for an
hour, retains the last successful result during transient failures, and shows the attributed TVmaze
link on enriched episode details. TVmaze schedule data is licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Podcast population retains offset-bearing
or epoch publication timestamps from its existing providers.

TMDB and TVDB retain every returned credit rather than a fixed cast preview. TMDB keeps all crew
jobs and billing order, including multiple roles for the same person. Show aggregate credits cover
all episodes; guest and uncredited flags are recorded only when supported by source evidence.
A malformed credit inventory can add usable returned credits without removing older ones. An explicitly
empty complete inventory reconciles the provider's existing credits.
TMDB episode credits are `person-to-show-episode` relationships populated by the `related` operation of
`show.tmdb`, which declares `show-episode` in `relatedInputs` and reads `/tv/{show}/season/{n}/episode/{e}/credits`
through the same child path as translation. Regular cast are not guests; guest stars are guests
ordered after the cast. Episode credits do not feed association signals or person credit rails.

TMDB Show `episodeOrders` contains external IDs, descriptions, and ordered groups of episode IDs.
Positions belong to the alternate order, so stored episodes join by provider external ID, not season
and episode number. Unknown order types are dropped; an empty list clears removed orders. Every
listed supported order is fetched. Exceeding the sandbox budget fails population instead of silently
dropping orders.

TMDB companies return the first discover page of movies and shows from `details` with a
`{ page, totalPages }` continuation. The company `related` script fetches up to 40 further pages per
run, five at a time, and ends at the last page or TMDB's page 500.

Provider relationship pages declare complete, more, or source-limited coverage through the backend
SDK. Source-limited pages save discovered links, preserve unlisted links and leave related data incomplete.
Recommendations are curated selections, separate from exhaustive credits, group members, and
catalogs. Metron arc suggestions select the first three arcs and twenty issues per arc; TMDB trending
selects three pages. Execution limits are safety boundaries, not successful inventory truncation.

`media-trending` runs `movie.tmdb.trending` and then `show.tmdb.trending` as activities.
Each returns its fetched titles as global entity upserts and its own batch ranked from 1 at the
current time, under a `self` selector scoped to its entity schema, so the commit replaces only that
schema's `media-trending` rows and other schemas' batches stay. A failed fetch returns no changes, so the
previous ranks stay.

Metron series issues follow validated source next-page links through durable continuations and keep
global issue order across pages. Metron issue and series names match Metron's own labels, which add
the series format and start year (`Saga TPB (2012) #1`): listings use Metron's label as is, and
details rebuild it in `backend/lib/vendors/metron.ts`. The series format is stored as the comic
book's `format` property, and series search can filter by it. IGDB reverse game lookups also use durable pages, without a fixed
total child-game cap. Company and collection game lists use complete embedded source arrays; the
top-level IGDB result limit does not bound those arrays.

iTunes episode lookup can return fewer episodes than the podcast's reported count, even when the
requested limit matches that count. Such a response fails before replacing child entities. Listen
Notes also fails if a known episode total is not reached before its page cursor stops advancing.
Unknown provider-search totals remain absent rather than being fabricated from a preview page.
Podcast providers return episodes at every level, because an import that populates at `base` then
resolves episodes; only Listen Notes recommendations wait for `full`. Each population validates the
episode inventory before replacing children; an unknown iTunes total that
fills its two-hundred-episode lookup ceiling is incomplete, not proof of exhaustion.

MusicBrainz artist recordings and release groups use browse continuations. Album membership scans
all release candidates before loading the representative release's complete track list; root part
counts remain unknown until membership is available. Spotify artist catalogs include albums, singles,
appearances, and compilations in ten-item source pages. Artist tracks are discovered from those
albums rather than the top-tracks selection, and album tracks use fifty-item source pages. Related
runs batch bounded source requests and return continuations when work remains. Denied catalog
access is source-limited, never an authoritative empty inventory.

Provider refresh emits authoritative empty relationship groups where supported so removed links can
be deleted. YouTube Music artist credits use parsed item types, not section headings: songs and
videos become track credits, while albums (including singles and EPs) become album credits. List
and carousel item titles use their parsed string or text value; repeated releases are deduplicated, and
artist recommendations, playlists, and navigation items do not become credits.
Artist song and video credits follow their playlist endpoints through durable related pages. Album,
single, and EP carousels follow full discography endpoints, preserving endpoint params. Album members
come from the album's playlist endpoint rather than its initial shelf. Related pages replay from the
playlist root to retain each track's first global order, including non-adjacent duplicates, without
storing the inventory in a cursor. Replay fails beyond forty source pages. Known album track totals
must match before completion. Without a playlist endpoint, only a matching explicit track total proves
complete membership. Fetch failures fail the refresh instead of claiming complete coverage.
YouTube and YouTube Music share `backend/lib/vendors/youtube.ts` and one request limit, since both
call `www.youtube.com`. YouTube video details come from the player response, which describes a
video even when it cannot be played; only a missing video fails. Its chapters are read from the
description, by the rule YouTube itself applies, so they cost no request; chapters YouTube generates
are left out. Related videos need a second request, made only at `full`. Video search resolves a
pasted video link to that video.
A channel is a `person`. At `full` its details add its latest hundred uploads, read from the playlist
YouTube keeps of them without Shorts and live streams. That list gives only rounded ages, such as "2
weeks ago", so an upload's date is approximate until its own details are read.
YouTube and YouTube Music search follow continuation pages through bounded numeric-page replay. Sources without
an exact search total omit it; exceeding the forty-page replay budget fails explicitly.
Hardcover and AniList queries live in `backend/lib/vendors/{hardcover,anilist}.ts`, defined with
the backend SDK's [GraphQL helpers](../../packages/plugin-backend-sdk/README.md#graphql-services).
Their tests validate every query against the checked-in schema snapshots beside them; refresh the
snapshots with `HARDCOVER_API_KEY=... bun run graphql-schemas`. Hardcover rejects text-matching
operators such as `_ilike`, so publisher search uses its search endpoint. A Hardcover book's
publisher comes from its default physical edition; publisher details list each book once.
AniList person and studio catalogs use durable twenty-five-item pages. Studios attached to an anime
are an unpaged source list. Airing schedules exhaust their pages or fail at the request budget;
anime and manga recommendations select the top twenty-five by rating.
TMDB and TVDB cast credits and AniList staff voice credits preserve character names in
the person-to-media relationship's `character` field, separately from roles. Multiple names for one
credit are deduplicated and joined with `/`; missing names stay absent. Detail credit lists display
the recorded names as `as <character>`. Consumers use normalized properties, not provider-specific branches. Descriptions and
translations use canonical restricted Markdown; provider boundaries normalize rich input, including
VNDB BBCode and AniList spoilers. Clients never guess source syntax. See
[Markdown conversion](../../packages/plugin-backend-sdk/README.md#markdown-conversion).

Translation entry manifests declare each supported entity schema and the canonical properties
needed to address it. Root translations select no properties. TMDB show children select the parent
show ID and season number, plus the episode number for episodes. TVDB show children select the
parent show ID; iTunes episodes select the parent podcast ID. No other canonical properties enter
translation execution snapshots.

Translation requests preserve the user's BCP 47 region and script. Shared TMDB helpers prefer
the requested region, infer a region for script-only tags such as `zh-Hans`, and exclude
translation candidates with a different likely script. TMDB artwork uses the base language and
translates provider aliases such as Cantonese `cn` to canonical `yue`. iTunes supports only English
and Japanese response languages, as [documented by Apple](https://performance-partners.apple.com/search-api);
other languages return an empty translation so canonical content remains visible. AniList maps
supported English and Japanese tags to its English, native, or romaji title modes.
Providers that expose only a language code retain their own language-level conversion.

### Content classification

Providers record two independent classifications; each is `true`, `false`, or `null` when the
provider says nothing, and a provider refresh fills them:

- `sexualContent` marks sexually explicit titles: TMDB `adult` (movies, shows with their seasons and
  episodes, and people), AniList `isAdult`, MyAnimeList `nsfw: black` (`gray` stays unrestricted),
  and Audible adult products. Every schema that can carry it declares a `restriction` on it, so an
  app-store client receives such a title only as "Restricted movie" (and so on) with the retained
  dates, counts and lengths, without its name, artwork, description, genres or links. Its detail
  page drops the Overview tab and editing but keeps activity, progress, rating, collections and
  removal. The restriction also hides review text and spoiler flags in event properties. Editing
  a rating leaves the hidden fields unchanged. Hidden titles and administrator reports use generic
  labels and omit submitted details for restricted titles.
  Related-title rails, credits, group members and suggestions exclude restricted titles,
  and discovery excludes sexual titles for every client. A title with no classification shows.
- `explicitLanguage` marks explicit lyrics or speech (Spotify tracks and Listen Notes podcasts). It
  never restricts; music and podcast rows and headers show an **Explicit** label.

## Operations

Operation inputs and outputs live in `shared/`, including integration contracts.
The public operation contracts in `shared/operation-contracts.ts` provide the slug and codecs
for handlers, clients, and manifest JSON Schema generation.
They publish structural constraints; business checks, including timestamp ordering and stale-update
validation, remain authoritative at runtime. Every operation writes or calls a provider; reads are
computed queries in `backend/queries/`, whose contracts also live in `shared/`.

Expected media failures use
`MediaSandboxError`; recipe failures use `RyotqlRecipeDecodeError`, and host failures retain
`SandboxHostError`. List operations return aligned per-item misses rather than failing the whole
operation.

A failure that someone can fix themselves is an `OperationRejectedError` whose message says how, because the
run keeps no other detail: `backend/lib/service-failure.ts` covers unreachable services, wrong
addresses, refused keys, and accounts to connect again.

Episode resolution only reads existing entities, through one resolver in
`backend/lib/episode-resolution.ts`. The `resolve-episodes` computed query resolves one reference
from scalar parameters (`kind`, `parentEntityId`, and `seasonNumber`, `episodeNumber` or
`episodeTitle` as the kind needs, failing with `MediaSandboxError` when one is missing) and returns
one `{ entityId }` row, null without a single match.
The import workflow step `import.resolve-episodes` resolves a batch and echoes unique caller indexes;
missing, duplicate, or unexpected indexes fail the workflow. Each reference costs one database query
and resolves only an unambiguous visible candidate. Podcast references can match an episode number
or an exact title within the resolved podcast; local source episode indexes are not provider episode
numbers.

Every editable media/group/creator/child schema declares `/<schema>/new`, `/<schema>/$entityId/edit`,
and a manifest `editor` generated from `shared/media-entity-editors.ts`. Media and group editors own
their outgoing genre, related-game, and member links; media and credit-bearing group editors also own
incoming person and company credits, so creator editors declare no links. Show seasons, show episodes,
and podcast episodes declare their container link as a `parent` and are deletable. The shared entity
editor saves through the kernel editor save; the creation hook adds library membership except for
these children. Relationship targets are chosen in the kernel entity picker for the related schema.
Custom media, creator, and group details expose **Edit** only for owned, non-provider entities with an
editor declaration. Saves retain declared fields, nested values, assets, and untouched links. Entity
and relationship baselines reject stale edits without overwriting newer work. Duplicate actions are
not provided.

Container links declare `userWritePolicy: source-owner`, so only owned custom shows, seasons, and
podcasts receive user children; provider inventories stay read-only. They also declare
`retention: composition`, so the kernel keeps or deletes a provider show or podcast together with its
seasons and episodes. `media-trending` declares `retention: root` while an item trends. Episodes tabs of owned custom
parents offer **Add season**, **Add episode**, **Edit season**, and **Edit episode**; create routes
carry `parent` plus starting `seasonNumber`/`episodeNumber` search values. Season numbers are
immutable after creation, so episode season numbers match their season. Deletion is refused while
an episode has history or a season has episodes; a deleted child's container link is deleted with it,
so its title refolds.

The API-source before policy `media.custom-publish-year` derives a missing `publishYear` from a
valid full `publishDate` on custom media creation and update, including direct API writes. An
explicit year is preserved even when the date changes. Year-only metadata remains valid; partial
or invalid date strings do not produce a year. Provider population and historical import sources
are outside this policy.

The `recognize-streaming-page` page recognition tells the `streaming_websites` browser integration what a page plays. It
prefers the one episode, series or movie the page publishes as structured data, then the first
heading, then the page title, and matches it against TMDB. A show counts only with a season and
episode. Observations carry the TMDB identifier it answered with, and
`integration.streaming-websites` turns them into progress.
IGDB dynamic search options come from its provider and are backend-cached.

The `media-monitoring-status` computed query and the enable/disable operations accept at most 50
visible, global, provider-backed monitorable entities. Enable atomically adds library membership and
monitoring; disable removes monitoring only. Their schemas, the status query's contract included,
live in `shared/media-monitoring-operations.ts` for backend and client use. The summary monitoring
switch disables during a write, reports failures inline, and refreshes queries on success. Invalid
targets return aligned misses. Demo sessions can read monitoring status and resolve episodes through
these queries, but monitoring changes, ownership changes, and custom saves are protected.

The monitoring cron pages the live target query in stable entity-ID order and retains each target-page
result as durable workflow activity evidence before refreshing bounded provider batches with
deterministic child IDs. Individual refresh failures count toward `failedCount` across all pages.
Other targets continue, and `targetCount` includes failed targets. It does not build a global in-memory snapshot or deduplicate across the sweep;
user-owned fields are not exposed by the global query.

Provider-backed root detail screens offer **Refresh details** in the header's More menu, shown as
**Refreshing…** while work is queued, running, or retrying, with the last successful details check as
its tooltip. The item appears whenever related availability is not `none`. Shared population admission coalesces matching monitoring and
manual work; a completed manual refresh has a one-minute cooldown. Full refresh includes the root,
child inventory and declared related groups, not recursive graph refresh. Current-language translation
is checked even when canonical content is unchanged. Custom entities stay on the editor path, and
provider children refresh their canonical data through their parent; a refresh on an episode with
credits refreshes only those credits. Existing monitoring-change detectors still run.

Owned uses keyed `media-copy` relationships from the personal Media Library to a title or episode.
Open **Owned** or **Owned copies** in the title or episode details to manage copies and record
acquisition and technical details. The Owned browse filter matches titles with copies recorded directly
on them. Show and podcast headers count episodes with copies separately.
The **Movies I own** shared page section applies the same predicate. Owners can include
the year and poster with each title. A second copy does not duplicate the movie or reveal
inventory information. Shared reviews offer the subject’s artwork separately from text and rating.

Use the user-authenticated `media-copy-write` plugin operation to add, update, and remove copies.
An add takes a client-selected ID and returns the complete copy ID. Use the returned ID for
updates and deletes. The `owned-copies` RyotQL query pages the inventory and accepts technical
filters. Adding the first copy also saves the title. Removing the last copy clears its Owned status
while leaving the library membership and history. The plugin protects integration-managed copies
from manual edits: an update expects the copy's origin as it read it, so an update of a copy removed
or taken over by an integration since fails as a conflict instead of writing it back. The operation
returns its writes as its change set: a keyed `media-copy` upsert or delete and, for an add, an
`in-media-library` membership merge. Its schemas live in `shared/media-ownership-operations.ts`.

Jellyfin and Emby inventory integrations page through all visible movies and series, then through
each series' episodes, so they read each series once. Plex Yank adds copies when **Sync owned copies**
is enabled. It reads video and audio stream metadata from each Plex version. These scans write each
version by its upstream identity and the connection's portable source key, including copies with no
viewing history. Each copy's import write is identified by its source and upstream identity, not its
position in a batch. A copy already recorded is written against the title or episode it is recorded
on, without resolving or populating that title again; only new copies need a matching title or
episode. A scan that read every source page and saved every copy it saw removes that connection's
copies missing from the scan: the `integration.reconcile-inventory` activity returns one page of keyed
deletes per change set. Items the scan cannot identify or match do not prevent this. A scan that
misses a source page or fails to save a copy preserves previously recorded copies. Komga and Audiobookshelf
upsert the copies they identify. Hardcover and Trakt imports use the same copy model for their
explicit ownership records.

Imports populate media at the `base` level, without credits or other relationship groups. Monitoring
association notifications for imported media therefore arrive when the media is first opened in the
foreground (which populates its `full` level) or at the next monitoring sweep, not at import time.

The detail header leads with two buttons: the title's own actions, with **Add to backlog** or **Rate or
review** as the second when it has only one. Everything else is in the More menu, including
collections, owned copies, monitoring, **Refresh details**, reminders, and the user-data actions,
which use the protected `media-user-data` operation. **Delete title** deletes a title its owner
created with its seasons and episodes, up to 100 in one change set. **Delete your data** is a confirmed
destructive clear, not a membership-only toggle: it removes the caller's
history, reviews, ownership, monitoring, and collection memberships. Shows,
seasons and podcasts include their child data, including sessionless specials and retained historical
children. Provider metadata, custom metadata, and structural relationships remain. Imports and
integrations, including runs already in progress, can add the item and its events again; there is no
blocked-item state. Retrying a completed removal replays its result without deleting newly added data.

**Merge your data into…** selects an existing item of the same schema and definition owner. Explicit
history and reviews keep their IDs and dates; similar records are not deduplicated. Collection and
monitoring memberships combine, with destination property values and ranks winning conflicts and
source-only values retained. Recorded show children match by season/episode number; podcast children
also require a matching trimmed, case-insensitive title. Missing or ambiguous matches reject the
whole operation; the failure names no affected identities, so the user refreshes or corrects metadata
before trying again. Automatic completions move with their history, and the fold's occurrences move
with them, so an occurrence the user deleted on the source stays deleted on the destination. The operation returns an
`entities.clears` or `entities.merges` entry as its change set and an empty output; the kernel's
[entity user-data owner](../../kernel/backend/src/modules/entities/user-data/README.md) runs it
atomically under the operation's idempotency key with stale-state checks. The menu explains the
`changes-conflict` codes `state-conflict` (the data changed), `child-mapping-conflict` (missing or
ambiguous child matches) and `entity-not-found`, and shows the kernel's reason for a refused merge or
clear (same item, another type, mismatched identity). Only a failure whose outcome is unknown offers
a safe retry; any other failure says the change could not be finished.

`media-review-create` saves a review on a visible media, group, creator, season, or episode owned by
this plugin. Create and update accept a rating, nonblank text, or both; an empty review is rejected.
Both inputs carry nullable `text` and `rating` fields. Ratings use the finite 0–100 scale, including
zero and decimals. Text is trimmed; absent content is omitted from event properties. The spoiler
flag is stored only with text. Updates remove cleared content and preserve other declared fields,
including imported positional metadata. Imported rating-only reviews need no placeholder text.
The header and empty review activity tab use the UI SDK `ReviewComposer`, shared with collection reviews, with the rating
first, entered in the user's kernel rating scale, and spoiler controls shown only when text exists.
Activity rows, card presentations, and analytics show user ratings with the UI SDK rating components
in that scale; the header's provider rating stays a 0–100 provider fact. Clearing both fields while editing asks the
user to retain content or delete the review. Writes remain protected in demo sessions and use the
operation idempotency keys and stale-update snapshots. Successful writes refresh active queries
through the client SDK mutation notification. Review changes do not log consumption, and deleting
the last review does not remove library membership.

A review can name the one occurrence it is about through its optional `consumptionEventId`, a kernel
[event reference](../../kernel/backend/src/modules/events/README.md#event-references). Create and
update accept `consumptionEventId: string | null`; on update an absent field keeps the link and `null`
clears it. The target must be a `complete`, `item-complete`, `progress`, `dropped`, or `on_hold` event
of this plugin on the review's own entity, including automatic completions, so a show-episode review
names that episode's records. History events never carry review references, and several reviews may
name one occurrence. Deleting the occurrence, including a fold removing an automatic completion,
clears the link in the same write. The composer's **About** select lists the 20 newest occurrences of
the chosen subject and resets when the subject changes. When a finished completion opens the
composer, the select waits for that background log to settle and then chooses the newest completion
unless the user chose already. `shared/review-link-recipes.ts` resolves links for a timeline in
queries of at most 100 event IDs, paging the reviews that name them: review rows say what they are about in the schema's activity
vocabulary ("About your watch on Nov 3, 2026"), and consumption rows a review names show a
**Reviewed** link that opens that review. Show and podcast watch days aggregate completions, so the
activity recipe starts from the newest 100 reviews naming a watch-day completion and attaches each
named completion to its watch day by day, episode and source; more such reviews mark the activity
partial, deferring to History.

`media-activity-log` writes one logged activity for a builtin media item: a completion, progress
(a percent, or a cumulative `position` in the unit the type's profile declares: pages, minutes,
episodes, or possibly fractional chapters or volumes), a backlog/on-hold/dropped status,
or completions for up to 490 show or podcast episodes of one parent, which leaves room in the 500 events
one change set may write; the Log activity sheet sends a longer backfill as consecutive submissions. Completions and progress keep
an optional `startedOn`; episode batches carry no start or time spent. Dates must satisfy
`startedOn ≤ finishedOn ≤ submittedAt`; "now" and unknown dates use `submittedAt`. Picked dates are
day-only by default and travel as the day itself; **Add time** switches the sheet to local date and
time inputs in the user's time zone, and a timed entry writes an exact instant without
`calendarDate`.

`shared/activity-day.ts` places activity known only by its day. A finish happens at the end of that day
in the user's time zone, never after it is saved, so it comes after everything else done that day.
Unfinished progress stays at UTC midnight. Imports and integrations write every
such event at its day's UTC midnight with a `calendarDate`; the consumption policy moves the ones
that finish something and leaves any other instant alone. The shown day is always `calendarDate`.

Time spent and positions in minutes are entered as hours and minutes with the UI SDK
`DurationField`. Progress on one episode names its parent and counts in minutes of the episode's runtime.
A finish dated before later progress of its run sends `endsRun`, or is dated afterwards from its saved
message or an edit; `backend/operations/later-progress.ts` then moves that progress to the finish, because
the newest event decides a title's state, and undoing the log puts it back. For the same reason
`later-backlog.ts` moves a backlog entry to dated activity that is logged or edited before it, so logging takes a
title out of the backlog; an import leaves the entry where it is. The operation reads
only and returns one change set: every event create, keyed by `<eventSchemaSlug>:<entityId>`, and a
settings patch that appends each trimmed source and the platform of an entry to the settings lists of
the item's type (a show or podcast for episodes) unless a case-insensitive match exists, stopping when
a list holds 30. Sources, time spent, platform and completion extent travel as `details`;
`shared/activity-details.ts` declares each with the events that record it and
`shared/media-activity-profiles.ts` declares, per media type, how it is logged (episodes, positions,
or percent with pages or runtime) and which details it records and shows without More details. The
profile also supplies the basis captured when an event is written and the units of lifetime totals.
Show and podcast completions use an episode basis for the parent and a runtime basis for each episode.
Their activity totals sum episode minutes. Music tracks store seconds and capture their basis in minutes.
The manifest, log and edit operations, inherited completion facts, analytics and the Log activity sheet
derive from both. A detail
the record does not declare is refused; episode batches take only sources. The kernel commits the change set atomically under the
submission's idempotency key, so a retried submission writes nothing twice and a policy rejection of
any event rejects the whole log with the policy's message. A settings read that fails or returns a
malformed list is logged and leaves settings unpatched. It is protected in demo sessions. The header and the empty activity tab open
the same Log activity sheet. The sheet, one-press marks, episode marks, review composer, and
ownership and monitoring toggles hand their writes to the kernel's background submissions: dialogs
close once the kernel accepts, and the shell tray owns the outcome and Retry. Toggles show the
requested state optimistically and roll back visibly when the settled outcome is a failure.

`client/media/activity-log/title-mark.ts` works out what one press does for a title, from the values
its card or page already loads: the next episode or item, or the whole title. Covers show it as a
`CheckButton` and title pages lead with it; long types are started, then updated or finished.

The log's output carries `followUps`, which the shell tray offers beside the saved message:
`media-activity-follow-up` undoes the entry, moves it to another day, rates it (a finished title, a
full season or a show's last episode), or marks the unwatched episodes before the logged one. Another
day is offered only when one change set can hold every record it would move. Its
context keeps every progress and backlog entry the activity moved as it was before the first save. A new
day places each of them again from there and returns the new context, so Undo restores them after any
number of changes. It skips records deleted since. Deleting activity offers an
undo that writes the same records back.

`media-activity-update`, `media-activity-delete`, `media-review-update`, and `media-review-delete`
edit or remove recorded history and are protected in demo sessions. Each reads its targets through an
explicit allow-list (`complete`, `item-complete`, `progress`, `dropped`, `on_hold` and `backlog` on
built-in media and episodes for activity; `review` on library members for reviews), refusing
`list-state`, `add-to-media-library`, kernel collection events and other plugins' events, and returns
its writes as one change set. Inputs carry `submittedAt` and the background submission ID.

- Updates and single-record deletes send the row's full snapshot as a `fields` precondition, so a
  concurrent change fails the commit with `changes-conflict` instead of merging; a single-record
  delete whose record is already gone fails with `StaleBaselineError`, the same conflict. A review
  delete of an ID that resolves to nothing returns a count of zero.
- Edits never touch `sessionEntityId` and change `entityId` only through `episodeEntityId`: a show or
  podcast episode `complete` or `progress` record can move to another visible episode of the same
  title, and any other move is refused. Reviews naming the moved record stop naming it in the same change set, guarded by the old
  entity's event-scope revision. The session policy then recomputes the session, and the fold refolds
  the subjects the record leaves and joins.
- `shared/media-activity-fields.ts` mirrors the declared event schemas; undeclared fields, and stored
  records carrying keys their schema no longer declares, are refused. Progress takes a position on
  Anime/Manga and a percent elsewhere. Moving a date sets `occurredAt` (and `startedOn` where
  declared), a day the record already has keeps `occurredAt`, and so does an unknown date. Manga progress edits can switch unit, keeping a
  chapter's volume only while the unit stays chapters.
- Deletes accept up to 500 unique IDs, read in 100-ID chunks, and delete every ID that resolves in one
  change set. A refusal or conflict leaves every record untouched.

Activity and review rows in the Activity tab and complete history offer a row menu. Delete names
the number of records a folded row stands for; Edit appears only when the row is one completion,
progress update, or review, and opens the Log activity fields or the review composer. For an episode
record the sheet also shows the episode picker, prefilled with the current episode, and sends
`episodeEntityId` only when another one is chosen. Aggregated
daily watches in an episodic summary carry no record IDs and are edited from complete history.
Collection, library, and synced list-state rows have no menu.

History creation, edits and deletions reconcile automatic completions through the fold, which runs
right after the write. Full-progress corrections can create, move or remove their derived completion,
and episode corrections reconcile the affected parent and later cycles. Explicit completions are never
removed by inference; editing an automatic completion makes it explicit, and deleting one suppresses
its occurrence without deleting the supporting history, though a later independent repeat completes
again. Automatic completions run no after-hooks, so they send no notifications or Jellyfin pushes.
History correction leaves library membership and monitoring unchanged.

## Imports

`import` uses its admitted `source-parser` selection. Generic admission, capture,
reporting, cancellation, and replay contracts belong to
[imports](../../kernel/backend/src/modules/imports/README.md). Independent imports append history and
can duplicate earlier activity, except that an event with `unlessPlayedIn` is left out when its title
already has a completion inside that span. A Trakt movie history row with a positive history ID
and a Trakt movie ID carries its original identity and watch time in the immutable
source run. The import transaction skips a repeat and flags changed source evidence
for review. A correction keeps the source evidence. Deleting the event permits a
fresh import without reattaching its old answers.

| Source        | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMDb          | Watchlist/ratings CSV. Ratings 1–10 become reviews 10–100. Rating or rated date creates an undated completion; review dates do not establish consumption dates. Dates accept `YYYY-MM-DD` or `YYYY/MM/DD`. Rows with neither rating nor date create backlog; malformed values fail per row.                                                                                                                                                                                                                                                                                                                   |
| Trakt         | `user` imports history/ratings/watchlist/lists/collection; `list` imports a public user list; `export` imports an uploaded ZIP without API calls. API modes need `traktClientId`. List URLs are restricted to Trakt's `/users/{username}/lists/{slug}`. Export ratings/comments may target episodes and seasons.                                                                                                                                                                                                                                                                                              |
| Spotify       | Extended-history ZIP: each `trackdone` Spotify-track source row is independent, including equal `(track, ts)` pairs. Six-play transport groups do not change listening-event counts. Exact `ms_played` supplies recorded minutes; absent duration stays unknown.                                                                                                                                                                                                                                                                                                                                              |
| YouTube       | Google Takeout ZIP with English file names. History runs newest first and says only when a video was opened, so views another video followed within a minute are dropped, and the rest complete only if the gap covers the video's length. Shorts and titles without a name are dropped. With `countShorts`, every opened video that still has a name is also looked up to count the day's Shorts (see [Short videos](#short-videos)). History header separates songs from videos; playlist entries carry only an ID, so YouTube Music's player decides. Each play has `unlessPlayedIn` set to its local day. |
| Media history | `shared/media-history.ts` document: a JSON array of provider titles (`entitySchemaSlug`, `providerSlug`, `externalId`, `title`), each with events (`eventSchemaSlug`, UTC `occurredAt`, optional `UnresolvedEpisodeRef` `episode`, `properties`). Event schemas validate properties at write time; an episode the populated parent lacks fails per event.                                                                                                                                                                                                                                                     |

Rating scales belong to each source, not the rating value: Goodreads, StoryGraph, Hardcover, and
Grouvee use five points; MyAnimeList and Watcharr use ten; AniList exports use 100. MyAnimeList and
AniList imports write one cumulative progress event per entry with an episode or chapter `position`;
AniList volumes ride on a chapter position as its `volume` context, and volume-only progress (zero
chapters, some volumes) writes a volume position, as MyAnimeList `my_read_volumes` does. IMDb imports write no consumption source. Jellyfin imports keep played items without a
played timestamp with an unknown completion date; malformed nonempty timestamps fail per item.

Trakt's API and export parsers have separate compiler-derived configuration requirements. Setup checks
the selected installation/mode, not remote credential validity. Issues preserve source-record and
operation identity; reports exclude raw captures, credentials, and execution pins.

## Integrations

`integration` uses its admitted `integration-adapter` for collection and confirmation.
Imports and integrations share bounded application writers, but integration executable closures
exclude manual collectors. Adapter identities retain persistent cache namespaces. Collection stores
sorted artifacts and continuation before advancing; application never refetches captured source data.
The run guard covers collection through terminal settlement; independent sink deliveries remain
admitted while waiting for it.

The manifest's `httpOrigins` lists every provider and service API the scripts call. The iTunes
podcast provider alone declares `https://*`, because it reads each podcast's complete episode list
from the podcast's own feed, which lives on any host. Settings that hold the person's own server
(Jellyfin, Emby, Plex, Komga, Audiobookshelf, Radarr, Sonarr, and the server-backed imports) use the
`server-url` format (`serverUrlSetting`), which lets scripts call that server; a new provider or a
new endpoint on another host needs its origin listed.

Scheduled runs require readiness before admission. Accepted webhooks may wait for setup under the
fixed deadline documented by [imports](../../kernel/backend/src/modules/imports/README.md).
Release pins the connection name, provider settings, progress thresholds, user settings, and revisions;
OAuth refresh remains live. Collector-wide failures fail the run, attributed record failures remain
partial results, and expected skips do not fail health. Disabled or unauthorized integrations are
rejected at ingress, not retained as recoverable source work.

- **Spotify:** OAuth-backed yank reads the latest 50 plays. Later syncs request a one-hour overlap
  before `lastFinishedAt`; the first considers every returned play. Trackless plays are skipped.
  Created events use playback time, frozen track-duration estimates in minutes, and the connection’s consumption source. Only
  receipt-confirmed creations claim `["media.spotify-play", integrationId, trackId, playedAt]`, expiring
  30 days after collection began. Confirmation replay neither refetches nor extends claims; HTTP
  failures expose status only.
- **Jellyfin:** both official and nested episode webhooks use series-level provider IDs only. Missing show IDs are
  resolved through TVDB's episode endpoint, or TMDB's IMDb/TVDB episode lookup followed by a
  series-name search verified against the season's episode IDs. Lookups are cached for one day;
  external-ID-only misses are retried on the next event. Completion uses `MarkPlayed` or
  `PlayedToCompletion`; historical `Played` flags do not complete a current rewatch.
- **Plex:** accepts JSON or the multipart `payload` field, ignoring thumbnail parts. Scrobble always
  reports 100%, even with an offset. Play without an offset reports zero; stop, pause, and resume
  without an offset are skipped before provider lookups. Shared admission filters zero progress.
  Run issues name malformed fields and failed lookup stages using catalog messages. These messages
  contain no webhook values, raw bodies, or provider error text.
- **Komga:** requests authenticate with `X-API-Key`. A partly read manga chapter N writes position
  N-1 when N is an integer above 1 and nothing otherwise; a fully read chapter writes N. Manga never
  receive a chapter's own percent; other books keep whole-book percent. Metadata links can identify manga through AniList, MyAnimeList, and MangaUpdates, or books through
  Hardcover, Open Library, and Google Books. Ownership uses the same provider mapping.
- **Emby:** episode IDs are never treated as show IDs. Explicit series IDs avoid lookups; otherwise
  episode external IDs or verified series/episode names and coordinates resolve the TMDB show.
  Only successful full-identity lookups are cached. Ambiguous or unresolved episodes fail per record.
- **Audiobookshelf:** yank reads the account's in-progress items and fetches each item's current
  progress. The account's progress count supplies an explicit snapshot limit, avoiding the upstream
  default of 25 items. The higher audio/ebook fraction becomes a progress event; finished items at
  100% are skipped. Audible ASINs identify audiobooks, ISBNs identify books, and iTunes IDs identify
  podcasts whose current episodes resolve by title after population. Continuations retain the source
  snapshot and acceptance time. Optional ownership sync pages all libraries separately without
  emitting progress. Finished history belongs to the manual import, not this integration.
- **YouTube:** one cookie reads the YouTube Music and YouTube histories. Songs, videos and the count
  of Shorts each have their own switch.
  When only one can be read, the run reports a source failure and keeps the songs or the Shorts. Videos
  wait for a later sync, because without the YouTube Music history its songs would pass for videos.
  - Songs: the first confirmed local-day observation records 35% progress, the next records 100%, and
    the day's final ten minutes record 100% directly. Only created outcomes advance `:seen` and
    `:completed` claims; both expire at local midnight.
  - Videos: the history groups entries by day and gives YouTube's own percentage. A sync reads Today
    and Yesterday, the first one only Today. Yesterday's entries are dated to the end of that day.
    Running streams have no length and are skipped, as are entries at YouTube's 10% minimum, below
    the connection's minimum progress, or in the YouTube Music history. Each percentage is claimed
    per video and local day until the day leaves the window. `progressSince` limits duplicate
    detection and the completion threshold to that day, so a rewatch on a later day counts.
  - Shorts: they sit in shelves of their own. Each sync reports the different Shorts of each day it
    reads as that day's [count](#short-videos).
  - A sync reads at most ten pages. If its days go on past them, it keeps what it read and reports a
    source failure.
  - Confirmation replay makes no source request and does not renew retention. History requests send
    the origin used by cookie authentication. Sign-in pages and unrecognized layouts fail that
    history instead of reporting an empty day.
- **Streaming websites:** youtube.com is never matched to movies and shows; the YouTube connection
  owns it.

### Short videos

`short-videos` events on the user's `media-library` entity say how many short videos were watched in
an `app` on a `calendarDate`. They create no titles, so they take no part in the library, the fold,
or consumption. The count of an app's day is the sum of its events.

- `short-videos-set` replaces a day with one event, or with none for zero.
- Sources report `shortVideos` beside their entity groups. `import.read-batch` hands an unfinished
  day on (`openDay`), across batches and captured pages, so a day is written once with its whole
  count. `import.write-chunks` adds only what the recorded count lacks. A source therefore never
  lowers a day, repeats add nothing, and a day two sources know ends at the higher count, not the sum.
- `unsorted` holds videos a source cannot tell from short ones. The batch looks them up with the
  provider's operation in `videoFormats` before the day is written.

### AniList

AniList is a Pro yank using `integration.anilist`; `account` is required and `syncAnime`/`syncManga`
default true. OAuth has no scopes, PKCE, or refresh token; expired/revoked connections require
reconnection. Host configuration requires secret `anilistClientSecret` and `anilistClientId`, under
`RYOT_PLUGIN__RYOT__MEDIA__ANILIST_CLIENT_SECRET` and `RYOT_PLUGIN__RYOT__MEDIA__ANILIST_CLIENT_ID`.
The callback is `<FRONTEND_URL>/api/oauth-connections/providers/ryot/media/anilist/callback`.

Collection reads `MediaListCollection` in captured 100-entry windows, committing records before
advancing continuation. Confirmation performs no AniList request or cursor/checkpoint update.
Integration and metadata requests share the declared GraphQL-origin budget.

## Lifecycle

Support is declared by `manifest/schemas/entity.ts`. State comes from editable history ordered by
`occurredAt`, source creation time, then source order, not a separately stored state. Automatic
completions retain their source-order keys so their later insertion cannot move them past same-time
activity, and keep them when an edit makes them explicit. Other explicit records use their own
creation time and ID. Hooks use pinned projections of
immutable trigger evidence; current-state RyotQL cannot reconstruct omitted historical values.

| Hook family                     | Responsibility                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library membership              | Required user-scoped entity/provider-import and event-batch hooks merge `in-media-library` properties without clearing annotations. The library never links to itself. A required batch hook (`batchMaxItems` 80) records `add-to-media-library` once per newly created membership in one write; idempotent upserts do not. |
| Association / relationship sync | Batch hooks filter projected changes; association resolves credits together, and sync uses the population batch leader. Item-count chunks remain subject to the separate invocation byte limit.                                                                                                                             |
| Entity updated                  | Async population hook compares projected trigger-time fields, treating image order as irrelevant, and returns monitoring signals.                                                                                                                                                                                           |
| Episodic session                | Before-event policy on episode creates and on episode updates that change `entityId` patches only `sessionEntityId` (a season-0 special stays sessionless); missing/ambiguous parents reject the event and caller session IDs are replaced.                                                                                 |
| Completion reconciliation       | No hook. The `fold.media-history` fold runs on every history write and writes automatic completions; see [the fold](#the-fold).                                                                                                                                                                                             |
| Review / collection pushes      | Review includes kernel collection reviews; Radarr/Sonarr observe collection additions. Notifications/pushes have one attempt and no automatic external retry.                                                                                                                                                               |

After hooks return their signals, notifications, and fold requests as one change set, which the kernel
commits with the attempt. The Jellyfin, Radarr, and Sonarr pushes return none.

Association returns one `<person|company>.<media|media-group>.associated` signal per credited subject
and run, carrying every role it newly holds as `associations` (associated entity ID and name, plus a
named `role` or a standard `roleCode`). Each credit has one subject, so its batches are capped at the
change-set signal limit (`batchMaxItems` 100). The notification hook sends one message per
association, up to the change-set notification limit of 20; past that, the last message counts the
remaining credits.

Membership batch hooks run after the written prefix, so later items in that request cannot depend on
their effects. All membership hooks use user execution scope; global population plans none. Batch
hooks must filter items themselves and remain idempotent across chunks. The two batch limits above
stay under the 32 KiB item share of the invocation context (about 430-byte event items and
350-byte relationship items) and within the 100-item host read and event-write limits.

Flat schemas use their latest backlog/progress/completion/drop/hold signal; progress means
`in_progress`, no signal means `untracked`, and there is no `caught_up`. Completion boundaries are
entity-scoped, with progress reported only after the latest completion. `progressPercent` is optional
on progress, dropped, and on-hold events (above 0, at most 100); Show/Podcast parent dropped and
on-hold events carry neither percent nor position. A percent-less, position-less progress event means
"started". Anime/Manga progress, dropped and on-hold events carry a cumulative `position` ("consumed
through N") in episodes, chapters or volumes and no percent; a chapter's optional `volume` is context,
never a consumed volume. The Log activity sheet's Manga Chapter/Volume toggle defaults to the latest
position's unit; the next entry is that position + 1 in the same unit, capped at the unit's total, and
switching units starts at 1. The latest position is the one on the latest progress or list-state event that
carries one. Whole-entity completion carries no position. Reviews do not affect state.

Shows/Podcasts track child episodes. Parent aggregate signals can interrupt episode-derived activity;
later regular-episode activity resumes it. Complete aired coverage means `caught_up`, otherwise
activity means `in_progress`. A newly aired episode can therefore make a caught-up series incomplete.
Season completion is derived, never directly written.

Regular episodes share the parent session; season-zero specials are sessionless and outside cycles.
The active cycle begins strictly after the latest parent completion. Required episodes are aired
regular-season Show episodes or currently related aired Podcast episodes. An episode with a known
`airingAt` airs at that instant; otherwise it airs on its publish date in the account reporting
timezone, and one with neither counts as aired. Empty coverage is never complete. Specials and empty
seasons neither satisfy nor block it.

`episodeDisplayStateExpression` owns list state, counts, and next-up. Before a new cycle starts it
uses lifetime state, preserving the completed list; afterward it uses current-cycle state. Progress
after completion reopens an episode. Next-up prefers an in-progress episode, then a show's first
untracked episode after its highest completed position, or a podcast's newest untracked episode.
Shows without a completion anchor have no next-up; earlier gaps are skipped.

### The fold

`fold.media-history` folds every library member schema over its history event schemas, declaring
`entityProperties` per subject. `entityProperties` names what the fold reads: a title's
`publishDate` and `publishYear`, and for a Show or Podcast its `productionStatus` and its episodes'
`airingAt`, `publishDate` and `episodeNumber`. An episode with a parent session belongs to the parent's
fold, and a sessionless special to its own.

`backend/media-fold.sandbox.ts` reads, once per run and for all its subjects, the subjects, their
library links and summaries, and for replaying subjects their histories (packed into pages by event
count) and, where the replay judges a coverage completion, a Show's or Podcast's required episodes,
through the static recipes in `backend/fold/recipes.ts`, routing events with
`foldSubjectEventPredicate`; incremental reads stay per subject. `backend/fold/history.ts` derives automatic completions and
`backend/fold/consumption.ts` allocates consumption contributions. Each run returns the completions to
change, one contribution per consumption event with its `consumption` rollup row, the library summary
of each `in-media-library` link, and the fold's value.

**Library summary.** It holds the lifecycle state, release date and latest activity, and for a Show or
Podcast its aired, upcoming, completed and in-progress regular-episode counts, next-up episode and
next release (the instant, else the date, of its first upcoming regular episode). The fold returns that
release as its refresh time, so the title refolds when the episode arrives. `librarySummary` in
`shared/library-summary.ts` is the one reader. Lists, Upcoming, browse and signal schedules read only
the stored summary, even while `pending` or `failed`; the `in-media-library` projection declares
`lifecycleState` and `lastActivityAt` as its keys, so library lists filter and page by index. Title
presentations also compute it live for a title that never folded or is outside the library.

**Coverage completions.** The fold replays history in order, resetting coverage at each cycle boundary.
A new Show or Podcast completion needs a terminal production status (`Ended`, `Canceled` or
`Cancelled`, case-insensitive) and either a closing episode completion later than every one the
previous fold counted or the title newly turning terminal; an inventory change or an edit to an old
cycle completes nothing. The value keeps each coverage occurrence's key, status, last written
completion, closing source and required episode count, plus `counted` (the latest episode completion
counted) and whether the title was terminal, so it does not grow with a title's episodes. A replay
restores an occurrence at the first episode completion of a cycle that holds its closing source and
has completed as many episodes, so replaying the fold's own output changes nothing; otherwise it lapses
unless the title completes anew, and is `waiting` while its closing source is in the open cycle.

**Progress completions.** The value keeps a progress occurrence only while a writer has deleted
(`suppressed`) or edited (`overridden`) its completion. Each progress event's consumption projection
records, as `completion`, the completion the fold last wrote from it (the title, the progress revision
and whether it is silent); the fold returns that record with the completion, so both commit together,
and every history read returns it. While the source still reaches its total, a recorded completion that
is gone stays suppressed, and one edited while its source is unchanged becomes explicit; a changed
source writes it again. A record for another title counts only when that title's value was merged or
restored into this one. Projections are not backed up, so a restore compares completions afresh.

**Replays and refreshes.** A change to a declared title property replays the title for every user, and
one to an episode replays the titles of the users with events on it; other content changes fold nothing.
Other users' summaries follow episode changes through all-users fold requests that refold without
replaying: `media-entity-updated` sends one when an episode's `airingAt`, `publishDate` or
`episodeNumber` changes, and `media-relationship-sync` one for titles whose container links change. A
request holds at most 100 entities, so sync batches are capped at 100 items.

**Incremental runs.** A full replay (a new subject, a changed fold revision, a declared property change)
reads the whole history; `backend/fold/incremental.ts` handles a change list without it:

- Each touched title or episode replays from the latest unsourced completion before its earliest
  change, plus touched source runs in full. A game replays its whole history, because a completion
  closes only its platform's run. On an Anime or Manga a changed completion decides whether
  earlier progress completes, so that replay starts at the previous explicit completion.
- A Show or Podcast replays in full unless the change is an append or a deletion that leaves its
  coverage completions as they are. An append creates every changed event after every existing
  consumption event. It can only restore a `waiting`
  occurrence, complete a title that just turned terminal, or complete a terminal title once the kind's
  `uncovered` recipe finds no uncovered required episode, counting the episodes the append progresses.
  The append still advances `counted`, and an explicit title completion ends `waiting`.
- A deletion only deletes episode events. It keeps coverage when every stored coverage completion is in
  force and closed before the deleted events, the title did not just turn terminal, and no earlier
  progress completes in its place. When it deletes the completion `counted` names, `counted` moves
  back to the latest remaining one, which the run reads on its own.
- A run that would change a progress event's `completion` record but cannot rewrite its projection,
  because the event's allocation run is only partly known, replays in full.

Review, list-state and other non-consumption changes need no history work; links refresh on every run.
Completion time follows the closing coverage event, and consumption sources are the deduplicated union
of the sources of the episodes its cycle completed. A fold runs right after the write that caused it;
if it cannot finish, the write stands, a `fold` job takes over, and the previous values stay visible
as pending until it succeeds.

100% progress completes other flat media. Anime/Manga complete when a progress event's
position reaches the total of its basis, in the same unit (episodes, chapters or volumes), or its
percent is 100; no completion is written when
an equal-or-later completion exists, so repeated delivery stays idempotent and a later repeat
completes again. Completion needs no preceding progress. Source percentages retain their precision.
A completion's `occurredAt` is its completion time unless date-only or unknown evidence is present; unknown
dates stay out of per-day and per-type activity buckets but count in totals, and render as "Date
unknown". Distinct completion passes retain separate events and timestamps.

AniList writes `list-state` snapshots, not inferred progress/completion history. Snapshots contain
state, positions, repeat count, and partial dates at pinned observation time. Identical polls append
nothing even if source `updatedAt` changes, preserving later local actions. Missing remote entries
do not delete local history; ratings, notes, and custom lists are outside the integration.

Integration progress and direct completions store the connection's stable `integrationSourceKey`
and a one-item `consumedOn` array. The pinned connection name replaces the service name when set.
Browser activity keeps the site name and YouTube distinguishes videos from YouTube Music.
Progress comparisons use the connection key and, for these multi-source connections, the reported
source. Derived progress completions inherit both fields. Renaming a connection leaves past events
and replay detection unchanged.

Integration progress admission runs after population/episode resolution in `import.write-chunks`.
It accepts a percent or, for Anime/Manga, a position; an event with neither is rejected. Minimum
filtering, maximum clamping, and configured 100% debounce apply to percent only. Continuous progress from push integrations, Audiobookshelf, and Komga uses a rolling 30-second
interval per integration and resolved item, timed by when Ryot accepted each delivery. The first changed observation writes immediately. During
the interval, the newest observation replaces the pending value, which flushes at the deadline
even if the source goes quiet. Unchanged values append nothing. Completions bypass the sampling
window and clear older pending progress. Source-owned historical plays and list changes use their
own admission rules. For unsampled progress and completions, duplicate suppression compares the
latest matching observation of the same consumption source by position or percent. Missing sink timestamps are supplied and auto-completion retains the
trigger's time. Numeric normalization stays schema-owned. Source/event indexes and deterministic
population/write identities preserve attribution when admission filters records.

### Consumption source facts

`shared/consumption.ts` and `manifest/schemas/consumption.ts` define the retained source contract.
Progress, completion, independent item, dropped and on-hold events carry these fields. Backlog, reviews and AniList
`list-state` are not consumption observations.

| Field              | Stored meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `consumptionBasis` | `{ unit, property?, total? }`. Unit is `minutes`, `pages`, `episodes`, `chapters` or `volumes`. `total` is a finite nonnegative metadata estimate, never a recorded amount. Omission means metadata was unavailable; zero remains a known zero.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `progressPercent`  | Source-supported percent in `(0, 100]`, retained without decimal rounding. Exclusive with `position`. Missing denominator does not establish an absolute amount.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `position`         | `MediaPosition`: `{ unit: ConsumptionUnit, position: number, volume?: number }`, in a unit the type's profile declares. On progress, dropped and on-hold it is the cumulative amount exactly as entered or reported, never converted to a percent: pages of a book or comic, minutes of a movie or audiobook, integer episodes of an anime, chapters or volumes of a manga, either of which may be fractional. On `item-complete` it is required and identifies one independent item, never a quantity; Manga items may be chapters or volumes. On `list-state` it is the snapshot position, and on reviews the reviewed item. Optional `volume` is chapter context only, valid only with chapters, and contributes no volume quantity. |
| `consumedOn`       | Optional array of one or more sources, each nonblank after trimming and unique ignoring case; absent when there are none. Operations accept `null` in an edit patch to remove it. `shared/consumed-on.ts` owns the schema.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `platform`         | Optional, games only: the hardware of one playthrough, on progress, completion, dropped and on-hold events, nonblank text in its catalog spelling. Part of the run's identity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `completionExtent` | Optional, game completions only: `mainStory`, `mainAndExtras` or `completionist`. Never inferred, so an automatic completion carries none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `timeSpent`        | Finite nonnegative cumulative minutes in this run, including on progress. Original manual time is recorded evidence. Empty means unknown; explicit zero is known.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `calendarDate`     | Valid `YYYY-MM-DD` date-only evidence within one day of the UTC date of `occurredAt`. Keep this calendar day in every reporting timezone. Never use it in hourly activity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dateUnknown`      | `true` means no reliable consumption date. Cannot coexist with `calendarDate`. The row's `occurredAt` is then only a deterministic ordering timestamp.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `sourceRun`        | Optional nonblank source-owned identity, at most 200 characters. All observations from one independent imported run share it. Distinct explicit source records use distinct identities, even when their other fields match. Immutable on edits. No entity/event references are embedded in this identity.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `sourceProgress`   | Optional immutable `{ unit: "episodes" \| "chapters" \| "volumes", position: number, volume?: number, percent: number }`, retaining a source's ambiguous position/percent pair, including partial volume-only evidence and chapter volume context. Position is nonnegative; percent is `[0, 100]`. This raw evidence does not itself establish consumption and never drives automatic completion.                                                                                                                                                                                                                                                                                                                                       |

When both date fields are absent, `occurredAt` must be an actual observed instant. Importers must
classify precision from source evidence, not timestamp shape. A midnight timestamp does not establish
date-only precision. When a historical date/precision cannot be supported, retain the original
ordering timestamp and mark the observation undated instead of fabricating hourly activity.

Manual import runs namespace source identity with the ingestion run and original row/event indexes.
A Media history event's own `sourceRun` replaces the event index, so a title's events that share it
share one run.
Baseline progress and its explicit AniList/MyAnimeList completion share a run; independent repeats
and numbered items retain separate identities across paging. Goodreads/StoryGraph count-derived
repeats are undated except for the latest supported read date. Hardcover, Grouvee date-only history,
and Movary calendar history retain calendar dates. IMDb rating dates do not date consumption.
Watcharr fallback timestamps and imported status snapshots remain undated. Spotify preserves every
explicit record, including equal track/timestamp pairs; milliseconds convert exactly to minutes,
with missing duration distinct from recorded zero.
Live Spotify track duration is metadata, so it supplies frozen basis rather than recorded listening time.

Basis mapping is fixed: movies/audiobooks/show episodes/podcast episodes use `minutes/runtime`;
music uses `minutes/duration` with the source seconds divided by 60; visual novels use
`minutes/lengthMinutes`; books/comics use `pages/pages`; anime uses `episodes/episodes`; manga uses
`chapters/chapters`, except that a cumulative volume position uses `volumes/volumes`. Volumes are
never converted to chapters. Games use `{ unit: "minutes" }` with no metadata estimate. Show/Podcast parents
use `{ unit: "episodes" }` with no total; parent completion never supplies child duration.

Field shapes, position units per event, integer anime episodes, nonblank source runs and
calendar-date format are manifest property validation; manifest choices derive from the `shared/consumption.ts` literal
schemas. The single `media.consumption` before-policy keeps only cross-field and immutability rules and
captures a missing basis on creation across runtime writers. Updates retain the original basis, including an unavailable total,
unless an edit moves the cumulative position to another unit, which recaptures the basis for that unit. A
supplied basis on an event without a cumulative position may use either Manga mapping. Supplying an explicit
amount corrects the observation without rewriting the retained metadata. A supplied historical basis
must use the target's unit/property mapping. Automatic completions must supply retained evidence;
they cannot recapture current providers. A create carrying `sourceRun` must supply its basis, including
an explicitly unavailable total. Historical restore/migration supplies these facts directly.

Progress-derived completions copy their source's basis, calendar date, source run and inherited details;
coverage-derived parent completions have only the parent episode basis and closing date evidence. Each
occurrence carries a `key` fixed when it is created from its source event; the completion stores it as
`completionKey`, which identifies derived output. Editing a completion makes it explicit, and deleting
it suppresses its occurrence. Source facts introduce no new typed entity references. Backups carry the
fold's value, so a restored title keeps its suppressions and coverage occurrences; a restored completion
takes its source's new ID as its key when the title refolds.

Migration ordering and identity: use one deterministic `sourceRun` per original source occurrence
(for example `seen:<source-id>`), shared by its baseline and explicit completion. Do not deduplicate
independent completed source records. Do not manufacture intermediate amounts from update timestamps.
If a partial positional row does not prove consumed-through units, keep its original pair in
`sourceProgress`, leave the interpreted position absent, and retain any independently measured manual
time.

For an independently completed numbered Anime/Manga item, write `item-complete`, not `complete`
or cumulative `progress`. Retain one event and one original source identity per occurrence, even when
the same item number repeats. Do not add `progressPercent`. Keep the target's
normal basis mapping (Manga uses chapters even for a volume occurrence); the item's `position`
provides its exact unit. These events do not change title status or
trigger title completion. They use normal library admission and activity edit/delete ownership.

### Canonical allocation

`shared/consumption-allocation.ts` separates bounded run planning from replay. A plan retains five
recorded high-water anchors; replay retains five recorded amounts and progress fractions. Neither
state grows with history length. Callers supply ordered observations and retained automatic/suppressed
boundary evidence. A named `sourceRun` groups only that source's observations. Unnamed explicit
completions close local runs. Independent numbered items never advance or reset a local progress run.
A local run's unit is fixed by its first cumulative position; a position in another unit starts a new
run. The plan retains that first position's basis, and an observation without a position (such as
the completion closing a volume run) is measured against it, so it estimates the remaining volumes
rather than the chapter total.
Games may have an open run per platform. A platform's observation continues its run, else adopts the
latest run without a platform, else starts one; an observation without a platform continues the latest
run. A completion closes only its own run. A cross-save playthrough logged on two platforms is two runs.

Recorded quantities take precedence over estimates through their last recorded high-water anchor.
The positive increases in recorded amounts are attributed to their own observations. Lower or equal
readings add nothing. Earlier percentage observations stay active evidence when their estimate is
superseded; no negative quantity is emitted. After the last quantity anchor, new percentage intervals
can contribute a frozen estimate. Any recorded minutes suppress metadata-time estimation for that
run; later unmeasured progress has missing duration coverage instead of an invented remainder.

| Evidence in one run                                                                 | Allocation                                                                    |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Pages 40 → 70 → complete, frozen total 100                                          | Recorded 40 + 30, estimated 30.                                               |
| Percent 40 at total 100 → 40 at total 200 → 70 at total 200 → complete at total 200 | Estimated 40 + 0 + 60 + 60. A denominator change alone adds nothing.          |
| Percent 40 with unavailable total → 70 at total 100 → complete at total 100         | Missing first interval, estimated 30 + 30; no retrospective fill.             |
| Percent 40 at total 100 → exact pages 70 → complete                                 | Earlier estimate superseded, recorded 70 on its own date, estimated 30.       |
| Movie 90% at runtime 200 → explicit completion with 60 recorded minutes             | Earlier estimate superseded, recorded 60; original runtime evidence retained. |
| Movie recorded 120 minutes at 50% → completion without time                         | Recorded 120, missing completion duration; no metadata remainder.             |
| Game minutes 300 → 120 → 300                                                        | Recorded 300 + 0 + 0. Editing the original 300 replays the run.               |
| Complete with unavailable runtime / complete with recorded zero                     | Missing minutes / known zero minutes; both remain completion occurrences.     |

Automatic completions supply occurrence counts but no second quantity or active observation. Parent
Show/Podcast completions supply title counts, never child minutes. The volume context of a
cumulative chapter position is not a consumed volume; only volume runs and explicit volume occurrences
establish that quantity, which Analytics reports separately from chapters. Date-only observations retain their calendar date, unknown dates stay undated, and
reporting periods filter contributions after the complete run is allocated.

`backend/fold/consumption.ts` allocates contributions for one title at a time from the history the fold
already read, and treats frozen run boundaries as data. A write to any history schema refolds the
runs it touches, so allocation always follows its own completions in the same run. Review, list-state, item,
and library-admission writes also fold. Episode contributions belong to the parent's fold, and specials
to their own.

`shared/consumption-recipes.ts` holds the shared predicates: a contribution is ready when its
projection is visible, and a reporting period
filters contributions before aggregation on the source `calendarDate` or `occurredAt` that attribution
copies. The consumption policy keeps a `calendarDate` within one day of the UTC date of `occurredAt`,
so each bounded period also pads its `occurredAt` scan by two days on either side of the
start-inclusive, end-exclusive date window, which the event `(user, plugin, schema, occurred_at)`
index serves. Records and title activity read contributions this way.

`shared/consumption-rollup.ts` declares the `consumption` rollup on every Media fold and builds its
row from a contribution: the event's entity schema slug as `mediaType` and its own entity as
`entityId`; per unit but episodes the `Known`, `Missing` and `Superseded` counts and the `Recorded` and `Estimated`
amounts (zero without that unit); and `activeObservations`, `titleCompletions` and
`episodeCompletions`, which joins finished episodes with the episodes counted on a title, as with anime. Its bucket follows attribution: date-only evidence counts on its date, an
instant on its day in the reporting time zone, and unknown dates only in all-time totals. Summary
types, active days and distinct titles, trends, hours and rankings sum these rows, filtering the
period on their reporting day, so they read one stored row per contribution. Once folds have
settled, their results equal the same computation over the events' contributions; while a subject's
fold is pending or failed they show its last fold's numbers, which the processing note flags. `shared/analytics-recipes.ts` builds static Analytics documents from these predicates and
rows. Client queries pass stable typed arguments from `reportingArguments(selection)`; execution binds
the server clock and account reporting timezone to resolve windows and grouping expressions:

- `mediaAnalyticsSummaryRecipe` is one document: processing from the fold backlog of the titles whose
  consumption it covers, the undated count from `dateUnknown` source rows, and per period the per-media-type measures with distinct titles and active days, global
  active days, and per-type reviews (rated count and average, on the review's own date, for Media
  entities only). Previous-period queries remain in the document; their predicates disable them
  without comparison, for all-time ranges, and for daily consistency reads. The summary and trend decoders read the bound selection from a plugin projection and
  expose `previous: null` when no comparison period applies, while an enabled empty comparison
  retains its empty report. Processing is pending
  while the fold of a title with consumption in scope, or an unfinished rebuild of the Media folds, is
  pending, and failed when one failed. A title's activity reads its processing the same way.
- `mediaAnalyticsTrendRecipe` groups by the calendar bucket of each row's reporting day for the
  current and optional previous period, optionally for one media type.
  The contract's bucket limit bounds rows, so there is no client windowing. The daily heatmap reuses
  it with day grouping over at most the last 366 days of the period.
- `mediaAnalyticsHoursRecipe` groups timed rows by local hour. Rankings are one grouped aggregate
  of period rows per title, paged with a grouped cursor, that reads title names only for the page it
  returns; a ranked title whose entity no longer exists has no name until its fold settles and shows
  as unavailable. Records page source rows with cursors. Rows carry the media type slug and its
  message label: summary types and rankings read labels in a separate `mediaTypeLabels` query of the
  plugin's entity schemas, while reviews and records join them per row through `mediaTypeJoin`, and
  records also carry event schema labels. The client renders those labels in the active locale.

Values are always shown; a pending or failed state adds a processing note. Analytics queries refresh
on the kernel's projection page refresh when consumption processing settles.

Home, flat-detail, and episodic lifetime metrics use canonical contributions. Current episode coverage
and lifecycle status remain separate. Episodic activity never replaces missing frozen time with current
provider runtime. Library rating and completion columns read live source/canonical rows; browse
`userRating` (a `rating` browse field), library summaries, card presentations, and analytics share
`plugins/media/shared/user-rating.ts` for the review rating value and its per-entity average; relationship
projections cache only lifecycle fields, episode counts, the next-up episode and the next release. Pending folds yield null completion totals/dates. The last
completion timestamp uses only timed evidence; date-only completions do not invent an instant.

Domain recipes author static documents. Factories configure schema references and plugin identity;
entity IDs, searches, choices, reporting selections, and lists travel in typed arguments. Root limits
and cursors travel in request pages. Detail includes use `mediaDetailLimits`, shared with their
production callers. Reporting date windows and grouping expressions live in the generic
`reporting-parameters` helper, including civil-day DST handling and calendar-aligned bucket caps.

`manifest/queries.ts` declares library-by-state, activity-history, title-history, reviews, upcoming,
analytics-summary, analytics-trend, and analytics-ranking using these recipes. Entity-browser saved
views declare browse controls and an explicit `librarySearch` query with ranked search and summary
fields. Their search argument is persisted with the saved selection.

Media's `test:integration` script runs its database-backed executor regressions and the sandbox
ingestion check through the kernel's `ryot-database-test`; `test` runs the remaining node and DOM
tests without a database. Package test arguments pass through unchanged.

## Original language

Movie and show properties optionally store `originalLanguage` as a canonical ISO language code.
TMDB and TVDB base detail operations supply it from their original-language fields, independently
of requested translations; absent or blank source values remain absent. TMDB's `cn` and `xx` source
codes normalize to `yue` and `zxx`. Other media schemas and episodic children have no such property.

The shared language catalog owns canonical identities, validation, English display names, and
three-letter API conversion. Movie/show summary recipes select the code and their descriptors show
its name. The startup migration separately converts retained V1 movie/show values; translation and
interface preferences never supply a missing original language.
