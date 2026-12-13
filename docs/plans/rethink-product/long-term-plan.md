# A personal Ryot, from the next entry to independent apps

**Product proposal after the Phase 8 audit of `a27f32269c`.** The first seven phases
built a foundation. The [original plan](implementation-plan.md) records their intended
scope. The audit found gaps in those promises. This proposal sequences the remaining
work and expands the destination beyond the [v11 specification](specification.md).
The v11 release boundary is open.

## The experience to build

A person can tell Ryot what they want to remember, get a working app, change it as
their life changes and keep everything they have recorded. Everyday use works with
the agent disconnected. A decade of history makes Ryot more valuable each year.

Start with one personal journal. Offer Books, Movies, Workouts and Measurements ready
to use, alongside anything the person makes. Someone who only wants Books can start
there. Someone who wants a dedicated gym experience can eventually launch it directly
and leave the rest of their account out of sight.

**On a normal day**, Home puts frequent actions within thumb reach, a small number
of things in progress nearby, and recent moments in the remaining space. Show the
current book with its cover, yesterday's walk and the photo from dinner. A busy day
can collapse into a short summary. Keep a complete chronological History for inspection
and correction. Never present a suggested memory as a recorded fact.

**On the first day**, offer one useful action, an import and a way to choose interests.
Skip empty summary cards. Start empty is a real choice. Let a person make a tracker,
a focused dashboard, a map or an ongoing session their starting screen. No app picker
until they have a reason to use one.

**On a reflective day**, open a month, place, trip or person and move between connected
moments. Ask a question, inspect the supporting entries and save a useful answer as a
page that updates itself. Dates, source attribution and privacy still apply when AI is off.

## The first demanding example

Build **Places** through the same authoring path available to a self-hosted user.
Keep the result as a reusable example. New capabilities must make sense for another
tracker too. Avoid a restaurant-specific branch in the kernel.

> I want a journal of places I visit. Let me drop a pin or type a name, attach photos,
> remember dishes I liked and see the places on a map.

A useful first draft works with a typed name alone. The agent proposes a visit form,
a place page, a journal and a map. It explains that photos are private and that
looking up an address could share a search with an external service. A person can
decline location access, skip lookup, and finish logging.

> Show me what I liked last time when I return. Sometimes we share several dishes.
> Let me rate each one and remember what I'd order again.

One place has many visits. A visit has its own local date, notes, photos and ordered
dishes. A dish can recur across visits to the same place. Each opinion belongs to a
particular tasting. Favorites are derived from those opinions, with a manual favorite
kept separately. A return visit shows the previous order without copying it. Revising
the original simple form preserves prior free text and offers a reviewed conversion.

> Give me a map of places I'd revisit, and put the photos from my last holiday next
> to the books I finished there.

Map and list use the same selection. A place with no coordinates stays in the list.
A trip can explicitly include visits and books. A completion during a trip is a
suggestion until linked. Date overlap alone cannot establish where someone read.
Provide a useful photo timeline when maps or the model are unavailable.

**Proof of ownership.** Log two visits at different local times, change one dish rating,
merge a duplicate place, remove the map, restore from backup and open the original
photos. Rebuild the map from the retained facts. Make a second app for trips over the
same visits. Remove it. Places and the personal journal still agree.

## Decisions I recommend

| Decision               | Default                                                                                                                                 | Boundary to protect                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What an app is         | A separately launchable experience with its own home, routes, forms, actions, theme, queries and rules                                  | Shared account history and maintained domain operations. A second app needs no copy of a library or a second sync job.                                      |
| How far Ryot goes      | Apps about things people track, remember, plan and act on                                                                               | Invest in history, connections, capture and reflection. Avoid taking on arbitrary hosting, payments or general business infrastructure.                     |
| Where a change applies | Start with this shortcut or screen, then offer this app. Show every inheriting surface before a broader change.                         | A change to a shared tracker, connection, account policy or stored fact needs a separate explicit choice.                                                   |
| Design freedom         | Start with accessible Ryot controls and editable layouts. Allow branded themes, bespoke screens, gestures and specialized interactions. | The host retains sign-in, consent, permissions, change review, recovery and access to history. Bespoke code runs within declared access.                    |
| How people share       | Copy an app or tracker privately. Offer optional reviewed updates from its author.                                                      | No records, secrets, access grants or enabled external destinations travel by default. Publishing results and collaborating on data are separate decisions. |
| Agent authority        | Ryo and MCP use the same operations under equivalent permissions. A person can make common edits by hand.                               | Authoring, reading records and acting on the world are separate grants. Creating a tracker never requires reading the person's history.                     |
| Cloud and self-hosting | Use the same data, app and export formats. Support user-selected agents and ordinary use without inference.                             | Preserve the ability to read, correct and export history after losing access to a model, subscription or template author.                                   |

### One example of rule scope

Reading progress is 92%. The reader asks to count books as finished at 90%.
Preview which books would change and let the reader choose where it applies.

- In Reading, show the book as finished under that app's rule. A second app still sees
  the recorded progress and any explicit completion. The book can move below 90% after
  a correction.
- For an account-wide default, Books must expose a supported policy and explain effects
  on statistics, imports and reminders. Apps with their own interpretation keep it.
- To record an actual completion, show a separate action with a date and provenance.
  Never invent a completion event when recalculating. Replaying an import must not fire
  a historical notification.

The same distinction applies to favorite dishes, personal records and streaks. A person
can inspect whether a result came from a recorded fact, an imported fact or a rule.

## Delivery order

Each phase ends at a reviewable product outcome. Use small `rethink:` commits, fresh
desktop and phone screenshots for affected states, focused regression tests and a review
stop. Keep one approval boundary per phase. Within each phase, deliver the smallest
complete workflow before generalizing its implementation.

### 9. Make change safe

Start with cases the [upgrade rehearsal](implementation/upgrade-rehearsal.md) did not
exercise. Turn each finding into a failing regression test before fixing it.

1. Merge two items annotated under different field revisions. Keep both answers with
   a complete definition, handle collisions explicitly, export and restore in both
   merge directions. Keep calculated follow-up dates when hiding an input. Removing a
   calculation is a distinct change.
2. Protect design metadata as well as values. Test a pre-existing Ryo session, MCP
   credential and publication before and after adding a private field and choice.
   Check discovery, previews, queries, counts and revocation. A tracker designer can
   receive a narrowly scoped grant without access to entries.
3. Disclose initial placement, shared item types and effects on other surfaces in every
   confirmation. Bind them to the approved change. Make the latest change undoable after
   reload outside chat. Undo a tracker after its first entry by retiring unused structure
   and preserving its history. A stale undo cannot overwrite a newer edit.
4. Restore phone editing, preserve drafts and uncertain saves, and support confirmed
   deletion of accidental entries. Interrupt between creating a place and saving its
   first visit. Retry without duplicates. Break a custom screen and reach a working
   form, History and export with AI disconnected.

**Exit** — two devices, an interrupted save, a bad edit and a clean restore leave the
person in control. Handle privacy and backup findings before broader agent access.

### 10. Give every tracker the same everyday controls

Expose shipped and personal trackers together. Preserve their different storage and
execution paths. A tracker describes the actions, fields, pages, search and summaries
it actually supports. Keep alternate views and lists available under their human names.
Retire the contradictory empty state and align page headings with navigation.

Start with Movies and the dining diary. Find either by name, search its records, open
the exact matching entry, edit what it asks, pin an action and remove it from Home.
Hiding a tracker affects ordinary search and leaves imports alone. Check an empty
account, an existing library and a paused provider. Move the other shipped interests
through the same path.

**Exit** — the four-interest account shows four trackers. Adding a fifth requires no
knowledge of plugins or saved views. The first phone screen always offers a useful task.

### 11. Customize everyday inputs and Home

Start with three distinct actions. Log weight through a preset, record a viewing with
a companion, and log a visit with the previous order in view. Let people change field
order, visibility, defaults, required answers and conditional questions. Show the
scope of each edit. Keep a full form available and preserve the live workout experience.

Save personal answers with the exact domain occurrence in one checked write where a
target is available. Otherwise retain the pending answer and offer an explicit second
step. Let people arrange summaries, lists and actions independently of page order.
Offer the journal default, a focused start and an explicit empty arrangement.

**Exit** — edit Movies once and record a companion during normal logging. A second
shortcut can ask different questions. Both lead to the correct viewing in History.

### 12. Author by conversation and by hand

Expose each new operation to Ryo and MCP as it is built in phases 10–11. This phase
proves the complete loop. Show an interactive draft with local sample input, a readable
change summary, new access and any installation steps. Offer **Revise** before approval.
Changing a draft invalidates its old approval. Confirm only the reviewed version.
Explain partial success if code installation and arrangement commit separately.

**Exit** — from ordinary prompts, both agents pin weight, add a viewing field, create a
diary, revise the hint and undo an edit. Use real model sessions with synthetic accounts
as well as scripted contract tests. Count prompts, incorrect tool choices, developer
interventions and whether the resulting experience works without AI.

### 13. Build Places and the personal journal

Deliver the example above in three increments. First record repeat visits and multiple
dishes. Then add location, attachments, thumbnails and backup restoration. Finally add
the map, trip links, timeline and return-visit experience. Support manual coordinates,
clear location consent, private original files, removal of location metadata in public
copies and graceful failure during upload or lookup.

Use two other examples to decide what belongs in the platform. Coffee tastings exercise
repeatable measurements and comparisons. Game Sack exercises links to existing games,
episode segments and progress that survives game merges. Keep a specialized interaction
in a plugin when it does not generalize.

**Exit** — author Places without a repository checkout, use it on a phone, change the
design after real entries exist, and recover it on a clean account. Record every place
where the builder still needed a developer.

### 14. Ask useful questions and save the answers

Use one permission-aware query path for lists, summaries, maps, agent answers and
saved questions. Extend the existing query infrastructure where it fits. Support links,
grouping, calendar periods, units, counts, comparisons and drill-down. Allow a grant for
selected fields over a defined set of records, including an explicit choice about future
records. Keep one-off sharing. New fields always start outside existing grants.

Test more than 40 visits with the only qualifying place on the oldest page. Distinguish
an incomplete answer from no matches. Use stable evidence links and reveal no excluded
record names or counts. Repeat for books finished during three-workout weeks, films
watched with a companion, and favorite dishes by trip. Save a question and run it again
with the model disconnected.

**Exit** — questions survive pagination, corrections, revocation and time-zone changes.
Replace special-purpose query implementations only after proving equivalent results.

### 15. Give people independent applications

Keep application identity explicit in the earlier work. Prove it here with Personal,
Gym and Trips. Give each an independent launch link, start screen, navigation, theme,
forms, rules and search. Offer mobile shortcuts to launch directly. An empty app can
start from a request, an existing tracker or a copy of another app's structure.

Use Gym to test a genuinely different interaction, such as a one-handed live session.
Use Trips to test photo-led navigation. An app can narrow its own access. Hiding an
interest never grants, revokes or proves permission. A malfunctioning app cannot block
account recovery.

**Exit** — the same workout appears in two apps with different interpretations. Change
one layout, retry a log, update a plugin and remove one app. The other app still works,
the workout exists once and the connection runs once.

### 16. Make the platform dependable for daily use

Build on the earlier draft and retry paths. Support disconnected capture, queued photo
uploads, explicit conflict recovery and predictable synchronization across devices.
Add inspectable rules for reminders, goals and actions. Show a dry run against history
before enabling a rule. Give each external action an owner, recipient, pause control
and delivery record. Treat an interrupted send or restored backup as uncertain until
reconciled. Keep the current date calculation useful without notification delivery.

**Exit** — finish an offline workout and record a visit on another device. Reconnect,
resolve a competing correction and restore an older backup without silently resending
a reminder. Measure daily capture time and responsiveness with substantial histories.

### 17. Share creations and evolve them safely

Start with a direct export or private link. Separate portable definitions, optional
example data, executable dependencies and required permissions. Preview installation
with the recipient's own choices. Updates show local changes, new privileges, conflicts
and a recovery path. Verify that independent copies survive their author's departure.

Next, support publishing deliberately selected results. Consider a catalog once unrelated
authors can publish and maintain useful creations. Introduce collaborative records only
after defining ownership, departures, revocation, deletion and export for each participant.
A shared household food diary is the test for that decision.

**Exit** — a second person installs Places, customizes it, accepts an update, declines a
new external destination and removes the app. Neither person's private history crosses
accounts. The recipient can still read and export their own visits.

## Engineering decisions to make early

- **One interface over several implementations.** Adapt Media and Fitness to a shared
  catalog of supported actions, forms, summaries and queries. Keep domain validation,
  providers, imports and specialized operations with their owners. A personal definition
  should be enough for commonplace tracking. Use the existing plugin pipeline for code.
- **Make a change inspectable.** Bind a typed proposal to the actor, account, affected
  applications, definitions, revisions and permissions. Generate review text from the
  same checked proposal. Keep enough previous state to reverse the latest customization
  without rewriting facts. Test deletion, restore and paused dependencies at every step.
- **Give links durable meaning.** Design stable identities for occurrences, relationships,
  field choices and media attachments. Exercise them with a place merge and a game merge
  before generalizing the editor. Preserve local dates, instants, time zones and units
  explicitly where they have different meanings.
- **Keep custom work maintainable.** Record which choices the person made and which
  defaults they follow. Validate updates against representative workflows. Isolate a
  broken contribution, offer the maintained controls and preserve the data. An agent
  may propose a repair. It cannot silently expand access.
- **Design for the second app early.** Test two arrangements over one account while
  building forms and shortcuts. Keep recordings, media files, connections and delivery
  identities independent of the active application. Introduce a switcher when there
  are genuinely separate experiences to launch.

## Possible v11 boundaries

No release is selected here. Each option requires the release checks below on the
same candidate build. A beta may exercise later phases while those checks are open.

| Candidate | What people can rely on                                                                            | What remains for later                                              |
| --------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| After 12  | Upgrade, shape shipped trackers, build simple trackers through conversation and safely revise them | Rich linked journals, broad questions and independent apps          |
| After 14  | All of the above plus Places, a reflective journal and evidence-backed questions across trackers   | Separate launches, broader offline use, rules and distribution      |
| After 15  | All of the above plus independently launchable apps over one account                               | Expanded offline and automation coverage, sharing and collaboration |

**Recommended planning target — after 14.** Places tests whether the platform can solve
a substantial new need the founder actually has. The questions phase demonstrates why
keeping that data beside existing history is useful. Reassess after 12 using working
software. Move the boundary earlier if the first candidate already earns the upgrade
and later work is additive. Move it later if the second-app experiment exposes an
ownership or portability problem that would make upgrades unsafe.

### Release checks for every candidate

1. Repeat the [operator rehearsal](implementation/upgrade-rehearsal.md) with matched
   storage and provider access. Verify original time zones, deferred imports, continued
   logging, corrections, backup restoration and historical notification behavior.
2. Exercise clean and upgraded accounts, Cloud and self-hosted deployments, phone and
   desktop, a disconnected model and an interrupted save. Review translated labels,
   keyboard operation, screen-reader names, reduced motion and recovery screens.
3. Test a shipped update over locally modified trackers, an unavailable extension and
   an expired permission. Require safe access to the person's history and export.
4. Document what works manually, through Ryo and through MCP. Align onboarding,
   contributor guidance and public claims with demonstrated capability. Include upgrade
   instructions and a recovery procedure before recommending migration.

## How to tell whether the product is getting better

Use one small collection of synthetic accounts throughout development. Keep a separate
personal installation for real daily use. Do not require a panel of beta testers to make
progress. Invite a customer to try a specific workflow when the opportunity arises.

- **Capture.** Compare time, taps, abandoned attempts and duplicate saves for the
  founder's ordinary tasks against the existing experience. Test first use and the
  fiftieth entry. Preserve the fast path when fields are added.
- **Agency.** Record the prompt, what changed, whether anyone edited source or fixed a
  database, and whether the person can revise it later without AI. Keep difficult cases
  in the next evaluation. Never send private history to a model for evaluation by default.
- **Reflection.** Look for recurring use of a journal, map, saved question or past entry
  that helps with a decision. A generated dashboard people never reopen is weak evidence.
- **Reliability.** Treat unexplained loss, duplicate facts, expanded access and unusable
  backups as blockers. Measure load time, upgrade time and repair effort on large libraries.
- **Sustainability.** Track recurring storage, map, model and support costs separately.
  Compare new paid use, renewals and cancellations by product milestone. Test demand for
  managed hosting, private media backup and optional managed AI before changing entitlements.
  Keep existing customer commitments explicit. Self-hosted use with a chosen model or MCP
  should remain a complete way to create and use an app.

## First implementation checkpoint

Begin with the two-title merge in Phase 9. Add an older private field on one title,
introduce another field on the second, merge in both directions and restore into clean
accounts. Verify the labels, answers, permissions and future edits. Then address private
design reads before exposing any additional authoring capability.
