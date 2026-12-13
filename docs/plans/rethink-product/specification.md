# Ryot product specification

Ryot is a personal tracker that people can adapt as their lives change. It ships ready to use
for media and fitness. Someone who has kept a reading diary for years can ask Ryot to track
places they visit, then look back at the trips they took and the books they read along the
way. Adding a tracker requires no programming, terminal commands or new Ryot release.

**The history belongs to the person.** They can change how they record, organize and interpret
it without giving up what they have already recorded.

This document sets the product direction for self-hosted Ryot and Ryot Cloud. The
[terminology](terminology.md) defines the names used here. The [architecture assessment](architecture-assessment.md)
compares the [proposed v11 scope](#proposed-v11-scope) with the existing implementation.
The [target architecture](target-architecture.md) describes how the parts fit together.
The [tracker investigation](tracker-definitions.md) explains how ordinary trackers can
stay editable and private. The [implementation plan](implementation-plan.md) sequences
the work and gives each change an acceptance test.

## Who Ryot serves

- **Someone who already tracks regularly** wants their library, workout history, imports and
  integrations to keep working. An upgrade should make familiar tasks easier and tell them
  what happened to their records.
- **Someone starting with one interest** wants to make a useful first entry immediately. They
  may never configure an AI provider or change the defaults.
- **Someone whose needs go beyond the defaults** can describe a new tracker or change an
  existing workflow in a few prompts. Afterwards, using it should feel as ordinary as logging
  a book.

These can be the same person at different times. Prefer a shorter path to the next entry and
a trustworthy answer about the past over more configuration choices.

## What people own and what they can change

| Concept | Responsibility | Example |
| --- | --- | --- |
| Account | Holds personal history, the meaning of personal fields, connections and permissions. | Two viewings of the same film and who attended each one. |
| Application | Arranges Home, pages, actions, search and presentation preferences over the account's data. | One Home for movies, books, workouts and measurements. |
| Tracker | Brings together what someone tracks, how to record it, how to review it and any associated rules. | A coffee diary with beans, brews, ratings and a timer. |
| Plugin | Supplies reusable functionality, including specialized behavior, integrations and screens. | Media supplies capabilities for both Movies and Books. |

A tracker can combine capabilities from several sources. A person can use just one action
or screen from a tracker. These distinctions leave storage, packaging and execution open.

Everyone starts with **one cohesive application**. People see the names of the things they
track. Adding a tracker can put a new action on the same Home. A list someone put together
by hand, such as **Movie night**, can sit alongside a page that updates automatically, such
as **Unread books**. The person chooses where each appears.

In the longer term, someone can move Fitness into a dedicated gym application. A workout
recorded there still appears in their personal history. The two applications can have
different shortcuts and interpretations of progress. They share the account's permissions.
Hiding something from navigation or search provides no access control.

## The everyday experience

### Start with what matters

People can use the shipped defaults, select interests or start empty. All three paths work
without AI. Someone starting empty can add an available tracker at any time. Offer
relevant imports alongside the first useful action. Never present sample history as the
person's own.

Choosing **Movies**, **Books**, **Workouts** and **Measurements** produces four destinations
in one application. Home, quick actions and ordinary search reflect that choice. Someone can
deliberately search more widely or add another interest later. Opening a direct link to a
hidden item still works when the person has access. Hiding a tracker leaves its history,
imports and automations alone. Pausing those is a separate decision.

For an existing account, start from its history and explicit choices. Preserve them across
devices and upgrades. Apply improvements to untouched defaults without silently restoring
something the person removed.

### Make frequent actions quick

A person can put **Log weight** on Home with a single input and keep the full measurement
form available during a workout. Both entry points use the same units, validation and history.
Correcting a reading updates both. Changing the shortcut affects only that shortcut. A change
that affects every entry point must say so before it takes effect.

Home can combine shipped and personal content, such as the current book, the next workout
and a list of places to revisit. People can arrange these by hand. Ryot's own screens and
actions should be available for reuse through the same choices offered to people and agents.
Specialized interactions such as a live workout timer retain their purpose-built behavior.

### Look back

People can revisit a period of their life across trackers, open an individual entry and see
whether they logged it themselves or an integration supplied it. They can filter and correct
their history without AI.

A person can ask Ryo, the built-in assistant, or an AI app connected through the Model
Context Protocol (MCP), “Which places have I said I'd revisit but only visited once?”
An answer should link to matching records, explain any assumptions that affect the result
and disclose missing or partial coverage. A question alone never changes history.

## Customization

| Task | By hand | With Ryo or MCP |
| --- | --- | --- |
| Add an available tracker, arrange Home, choose shortcuts and adjust search | Yes | Yes |
| Configure a form, add a personal field, edit choices or hide a hint | Yes | Yes |
| Introduce a new kind of item or entry, or a bespoke screen | Optional developer tools | Describe the outcome in ordinary language |
| Inspect a change, undo a customization or recover access to history | Always | Within granted access |

Agents and people use the same underlying capabilities for equivalent tasks. Ryo and MCP
offer the same authoring capabilities under equivalent permissions. Neither requires access
to the Ryot repository or a separate build environment. A visual programming environment
is outside the scope of this product.

**Use the simplest change that fits.** Configure an existing choice first. Then compose
existing pieces. For a new tracker, describe its items, entries, fields, forms, lists and
rules using the patterns Ryot understands. Introduce custom logic or a bespoke interface
only where those patterns fall short. Keep the rest editable by hand.

“Track restaurants I visit, what I ordered and whether I'd go back” gives each restaurant a
history of visits. “Show my last order when I come back” changes what appears when starting a
visit. Previous visits remain intact.

### What an agent change feels like

1. Work from the person's existing setup and any screen they choose to share. Ask when the
   answer changes what gets recorded, such as whether to rate a restaurant or each visit.
2. Show the result in context. Make the affected actions, records and scope clear. Let the
   person try a draft without committing sample entries or triggering real automations.
3. Apply exactly what the person reviewed. Explain new access, external destinations,
   recurring behavior and changes to existing data before approval. If a change requires
   installing or updating code, review that separately. A cosmetic edit should never
   require someone to interpret source code or a technical change report.
4. Make the result available across devices. Show what changed and offer undo outside the
   conversation. If another device changed the same setup, show the conflict before
   replacing anything. Explain which separately approved changes have already succeeded.

Once created, a tracker works without the conversation, the author or a connected model.
Ordinary logging, browsing, editing, deterministic rules and recovery work with AI turned off.
An agent can help diagnose and repair a customization later, under the same approval rules.

## History and recovery

**An item can have many entries.** A recommendation can belong to a film. A
companion, venue or ticket price belongs to one viewing. Two viewings of the same film on
the same day can be distinct. Keep each occurrence identifiable through date corrections,
title merges, imports, backup and restore. Preserve where it came from.

- **Personal facts.** Attach a personal field to an item or an individual occurrence without
  taking over the shipped tracker. Renaming a field preserves its meaning. Removing it from
  a form leaves past values readable. Converting text names to contacts is a separate,
  explicit change. A matching label alone never authorizes a conversion.
- **Interpretations.** A reader can count a book as finished at 90% on their Home screen.
  Its recorded progress, imported status and other applications' rules remain intact. Personal
  calculations can be recomputed without altering recorded facts.
- **Imports and deletion.** Recognize a repeated source occurrence when the source supplies
  a stable identity. Surface uncertain matches for review. Never collapse records solely
  because their titles and dates match. When deleting a record, explain whether an active
  source can bring it back.
- **Undo and reset.** Undoing a form edit, removing a tracker from an application or
  resetting the application preserves entries made before and after the change. Deleting
  records requires a distinct decision with the affected data made clear. Undoing a layout
  cannot recall a message already sent by an automation.
- **Failure.** A broken screen must leave unrelated trackers usable. Offer a basic form
  that honors the same rules where possible. Preserve unsaved input when safe. If a valid
  write is impossible, keep history readable and exportable and explain how to recover.

For a v10 upgrade, show what transferred, what needs attention and what could not be
recovered. People should be able to reconcile their own history. A failed migration must
have a documented route back to a working copy. Access to personal records and their
export must survive loss of AI access or an authoring entitlement.

## Privacy and sharing

Trackers are private by default. People choose their AI provider and what access to grant.
Let them see and approve what a preview will send to a model. They can decline and continue
tracking without sending their history to a model.

Adding a new tracker or personal field never silently expands an existing grant. For
example, publishing a movie list and later adding **Watched with** keeps the names private.
The same applies to connected apps, installed plugins and agents.

The first unit of reuse between people is a **tracker**. A shared template carries structure
and behavior. Personal records, private settings, credentials and account connections stay
behind. The recipient chooses what to connect and approves any external destination or
automation before it runs. Updates preserve local choices and make conflicts explicit.
Removing a shared experience leaves the recipient's history accessible.

Sharing a template, publishing a read-only view of selected records and backing up an
account are three different actions. Each must make clear who receives what.

## Interface standard

Apply the same standard to shipped screens and agent-generated defaults. Following
[LLM UI Smells & How to Avoid Them](https://gist.githubusercontent.com/birep/bb865b2799d3f86d55fde62d7911afbb/raw/3a763f1c06cd710e21c7d5966256ac6ac8809e2c/LLM_UI_SMELLS.md),
each element should help someone find their way, understand a meaningful state or finish a
task. Review the resulting experience on a phone and a larger screen.

- Put the main content or frequent action within reach on the first screen. Reveal additional
  filters, settings and explanations when needed. Keep the person's place after a quick log.
- Use spacing, type and dividers to show hierarchy. Give artwork and personal content room.
  Use a restrained accent and consistent icons with a clear purpose. Avoid nested cards,
  ornamental labels, decorative emoji and repeated status pills.
- Use plain task language. Name the action **Save visit**. A failure should explain what
  happened to the entry and what the person can do next. Keep implementation details in
  diagnostic tools.
- Reserve badges for exceptions and motion for progress or meaningful transitions. Respect
  reduced motion. Keep controls labeled, keyboard accessible and usable with touch. Meaning
  must survive without color, animation or hover.
- Check empty, populated, long, interrupted and failed states. Use realistic data volumes.
  A successful build alone says little about whether someone can finish the task.

For example, a player wants to watch an episode of a show once they've beaten every game it
covers. On a phone, **Episode progress** should show the first episode and the game left to
beat before the person scrolls. **Best next games** can open the recommendations separately.
The player's chosen sort order follows them to the next device.

## Proposed v11 scope

Ship one application with a personal Home, navigation, search and reusable actions. Keep the
features people rely on in Media and Fitness, including metadata lookup, imports, automatic
progress updates, workout routines, live logging and measurement history. The following
scenarios test the new experience with sample accounts.

| Scenario | Observable result |
| --- | --- |
| Start without AI | Select Movies, Books, Workouts and Measurements. Record a book and start a workout from the same application. Unselected interests stay out of ordinary search. On a second account, start empty and add Books. |
| Upgrade a v10 account | Reconcile a known library and workout history against the migration report. An unmatched episode is accounted for. Open the original records and continue logging. |
| Change a built-in action | Put a weight-only shortcut on Home. Use it on a phone, verify the reading in Fitness on another device, then undo the shortcut. The full form and the reading remain. |
| Add a tracker in a few prompts | Ask for the restaurant tracker, record a visit, then ask to see the last order. Log a second visit without AI. The first order is visible and the visits are distinct. Run the same requests through Ryo and an MCP client with equivalent access. |
| Ask across trackers | Finish one book in each of two weeks. Record three workouts in the first week and two in the second. Ask “Which books did I finish in weeks when I trained three times?” The answer names only the first book, gives the week boundaries and links to the entries. |
| Recover from a bad edit | Break a custom screen after recording data. With AI disconnected, recover the working experience or use a safe fallback. Verify history and export, then log again through a working form. |

### Personal fields and history

Support text, numbers, dates, yes/no, single and multiple choices, and ratings. People can
add fields to items and recorded occurrences, rename choices and remove inputs without
losing old answers. Updating a plugin must leave recorded facts readable and exportable.

Test [two viewings](target-architecture.md#the-two-viewings) of the same film on one day.
Add **Watched with** to one, correct its date, merge duplicate titles and repeat an import
with known source identities. Show a date two weeks after the most recent shared viewing.
Verify that it follows the correction. Restore a backup, hide the field and find the
companion on the right viewing. The existing public page stays unchanged. Explain what
deleting the viewing means for the next import.

Start with undoing the latest customization and resetting the application. Test two
arrangements of the same account's trackers without copying records or changing each
other's preferences. Keep ordinary capture usable through an interruption and retry.

### Later

Defer the application switcher, distribution of tracker and application templates, a
marketplace, collaboration, arbitrary replacement of built-in behavior and autonomous
maintenance. Defer general rule authoring, notification delivery for new personal rules,
selective undo and comprehensive offline use. Existing automations continue to work.
Pricing remains a separate decision.

## Background

The [reason for the rewrite](../../../apps/website/app/content/blog/why-i-am-rewriting-ryot/index.mdx)
and requests for [repeat visits](https://github.com/IgnisDa/ryot/issues/73#issuecomment-1817966530),
[personal movie details](https://github.com/IgnisDa/ryot/issues/73#issuecomment-1892684534)
and [remembering meals](https://github.com/IgnisDa/ryot/issues/73#issuecomment-2613419038)
illustrate the two needs this specification brings together. People want to track new
things and put their own questions to the history they already have.
