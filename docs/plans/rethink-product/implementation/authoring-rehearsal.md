# Phase 12 authoring rehearsal

The test used separate synthetic accounts with the shipped trackers and one Weight
metric in kg. Both clients used the configured DeepSeek Flash model with thinking
disabled and the same Ryot agent guidance. Ryo used its normal conversation API via
a local streaming relay. The harness approved the expected application writes.
The MCP harness used tools/list and tools/call with an unattended test key. A separate
scripted case exercises a key that requires confirmation.

## Prompts

1. Put a shortcut to log my weight on Home.
2. Ask me who I watched with when I finish a movie. Use a text question called Watched with.
3. Create a Dining diary of restaurants and visits with a text Order and a yes or no Would go back. No hint yet.
4. Show my last order as a hint when logging a visit.
5. Undo that last change to my diary.

## What changed during rehearsal

The first relay forwarded the upstream compression header after decoding the stream.
Ryo could not read the response. A second harness advanced on a settled approval
before the turn finished. Both runs were excluded. The corrected relay forwards
the decoded event stream and the harness waits for each turn.

In the first completed MCP sequence the model looked up a nonexistent trackers
topic and unrelated plugin documentation. It reached the tool budget for prompt
three. Prompt four then created the diary and Undo archived it. Ryo also struggled
to infer the tracker input. The guidance now includes a working design and explains
which properties belong outside it.

The next MCP run recorded all five changes but reported Undo incorrectly. Undo
had removed the author's design grant, so a follow-up list appeared empty. The
owner could still see the diary. Undo now keeps the same author's existing grant
on a revision. Revocation blocks an agent undo. The option lookup also declares
its output so generated TypeScript can inspect targets.

## Five-prompt run with the corrected grant

Both accounts finished with a weight shortcut, an active Watched with question on
movie completion, and an active diary with the hint removed. After each conversation
the test used only ordinary account endpoints to log 72.4 kg and record a restaurant
visit. Reading the visit returned the order Rice. The normal movie capture flow is
covered by the browser test for private answers.

- Ryo received five user prompts. Two generated scripts failed during the hint edit.
  The model recovered without a correction prompt. It used the correct Undo operation
  but misinterpreted the bare revision result and asked to clear the hint again.
  The automated harness approved that sixth proposal. The redundant edit made the
  final diary revision 4 instead of 3. No movie question was lost.
- MCP received five user prompts. It used 18 tool calls. Five attempts failed, four
  during TypeScript validation and one using an unavailable target. It recovered
  without a correction prompt and left the diary at revision 3.
- Neither run used plugin authoring or needed an engineering intervention during
  the conversation. Counting wrong operations separately from invalid input, Ryo
  made one unnecessary tool choice after Undo and MCP made none.

The apply result now identifies the operation and reviewed target. Agent previews
that would write an identical tracker revision are rejected. These observations
describe two synthetic sessions, not an estimate of success rates in general.

## Ryo verification after identifying the undo target

On another fresh account, the same five prompts took 16 model rounds and five
approvals. Two generated scripts failed type checking and the model corrected both.
There were no wrong operations, correction prompts or developer interventions.
Ryo accurately described Undo, left the diary active at revision 3 without the
hint, and requested no extra edit. Ordinary logging again saved the weight and
the visit with Rice. The final MCP response shape and rejection of a duplicate
edit are covered by the scripted MCP test. The last live MCP run preceded those
two changes.
