---
name: pack
description: Coordinate an explicitly requested Pack session in T3 Code. Assign work across providers, track handoffs on the local Pack Board, review revisions and recover interrupted runs. Use for running or resuming a pack. Editing this skill or discussing model choices needs no live session.
---

# Run a pack

The board records work. T3 starts and resumes threads. A mention records a notification and cannot start a thread by itself.

## Host and alpha

The host is the thread the user talks to. Alpha owns the outcome and runs the pack.

- In Solo, the host is alpha and does the work.
- In every larger mode, the host creates the session, shares the board and launches alpha with `delegate_task` as its own T3 thread. Alpha's brief carries the session ID, the user's request and limits word for word, and explicit permission to launch workers. The host records alpha's thread with `pack_status` and waits for its reply.
- From then on the host reads no files, runs no builds and holds no card. It passes new user messages to alpha. It tells the user about a decision they must make, a blocker or the final result, and nothing else. Progress lives on the board.
- Alpha coordinates. In a pack of four or more it holds no card and owns no files. Integration, rendering and other long jobs are cards for members.
- If the runtime will not let a delegate launch workers, the host acts as alpha under the same two rules: no card of its own, and no progress narration to the user.

The host does steps 1 to 3 of Start or resume. Alpha does everything after that.

## Choose the smallest useful team

| Mode | Members including alpha | When it helps |
| --- | --- | --- |
| Solo | 1 | A focused fix or investigation |
| Pair | 2 or 3 | One owner and independent verification |
| Pack | 4 to 8 | Independent slices with clear file boundaries |
| Swarm | 9 or more | Several workstreams with separate leads or staggered waves |

These sizes are guides. Respect the user's limits, provider availability and runtime delegation rules.
Add people when independent work is ready, a question needs a second opinion or review is holding up the work.
Reuse context when the files remain coupled. A hard problem alone does not require a large team.

Read [model routing](references/model-routing.md) before choosing providers.
For several teams or a migration, read [team composition](references/team-composition.md).

## Stay lean

Spend where a defect is expensive. Save where a check catches it.

- Assign a reviewer only when no automated check proves the acceptance criteria, or the card touches security, concurrency or another owner's work. Otherwise leave `reviewers` empty and let the author `complete`.
- For security, concurrency or cross-owner integration, create two dependent review cards for reviewers from different model families. They review the same revision without reading each other. Ask the Apex model only when they disagree on a blocking finding.
- Evidence is self-reported. Before accepting a `complete`, rerun its check command at the submitted revision.
- Start each assignment at the lowest effort the [routing guide](references/model-routing.md) allows. Raise it only after a failed check or a `changes` verdict.

## Start or resume

1. For a new run, call `pack_session({action:"create", title, goalTitle, goalLine, threads})`. Use one of up to six `threads` per independent outcome, never one thread for the whole pack. Give each a `title`, a `goal` and the `members` who work on it, leaving out alpha, so the board groups members by workstream. A thread is a team of members who need each other's output, such as an author, the reviewer of that work and the member who consumes it. Avoid a thread per member. Update them with `action:"plan"` when the roster changes. Keep the returned `session.id` as `sessionId`. For a resumed run, find the exact ID with `pack_session({action:"list"})` and use [recovery](references/recovery.md).
2. Pass that explicit `sessionId` on every subsequent call, including batch updates, reads, posts and close. Never use the alias `active`.
3. Share the returned `boardUrl`. Preserve each thread link exactly as returned so the board can open its `t3code://threads/` destination. When the user asks to see the board, follow the host's preview rules and use the returned `previewTarget`.
4. Join as `alpha` with role `alpha`. For requested limits, save a checkpoint with the current head, summary, next action and any `concurrency` or `budgetUsd`. Count workers separately from alpha. Keep those limits on later saves.
5. For reviewed or dependent work, create cards with `pack_task({sessionId, op:"batch_create", items})`. Give each an ID, title, `workstream` matching its thread title, acceptance criteria in the description, assignees, reviewers, owned paths and any `blockedBy` IDs. A solo investigation can skip cards.

## Assign work

- Register a wave with `pack_join({sessionId, members})`. Include each name, role, provider, model, workspace, channels, owns, reportsTo, spawnedBy, state "waiting", brief and postBrief false. Use the actual starter for spawnedBy. Resolve overlapping ownership before work starts.
- Post shared interfaces as a decision with `contracts`. Use a proposal with named respondents for unresolved cross-team choices. Close it with a decision and `replyTo` the proposal.
- Connect members to each other. When one card needs another's result, set `blockedBy` so each brief names the owner on the other side. A reviewer's findings then go to the fixer in a post that mentions the fixer. Alpha does not carry results between members.
- Launch members who must talk to each other with `delegate_task`, so each has a thread that a wake hint can resume. A native subagent ends when it returns and cannot answer a later mention. Use one only for a member whose result nobody will question.
- Use `pack_dispatch({sessionId, agent, taskId, check})` for a brief. Resolve any returned reasons. Add the known facts and exact workspace from [worker briefs](references/worker-briefs.md). The tool prepares a brief. You still launch the worker.
- Follow the host's provider and delegation rules. Check `orchestrator_capabilities` before the first T3 delegation. Record the returned thread ID and link with `pack_status({sessionId, action:"set_state", name, state:"working", threadId, threadLink})`. Mark the card in progress. Record each launch before checking the next budget slot.
- Use a shared checkout for disjoint edits. Use isolated worktrees for competing solutions or conflicting builds. A reviewer needs the exact checkout or a reproducible patch and base revision. Uncommitted changes stay in their original checkout.

## On a completion or a wake

1. Read `pack_read({sessionId, agent:"alpha", unreadOnly:true})`. Follow cited posts with `seqs`. Read each result and its evidence once.
2. Route a card through [review and handoff](references/review-protocol.md). Start a fresh delegated review for every review or recheck. Do not wake an old reviewer for a fresh review.
3. For ordinary messages, address only the next actor. Use `replyTo` for replies. Put literal mentions in backticks, including CSS and quoted broadcasts. Use explicit `kind` when quoting tags.
4. Check `wakeTargets` against actual T3 state. Follow permitted `wakeup_hint` lines once per waiting target. Skip the starter, which receives the final reply automatically. Use urgent steering only when an active worker needs to change direction now.
5. Follow the runtime's completion instructions for running delegates. Never poll a delegate or use repeated board reads as a timer. If work appears stuck or a provider fails, use [recovery](references/recovery.md).
6. Reply to the host only when the pack is finished, blocked or needs a decision from the user. Say what changed, what remains and what they must decide. Include evidence paths and the board link when useful.

## Integrate and close

- Merge approved worktrees and check the integrated revision. Run the full relevant checks. Get independent verification of the integrated result for cross-owner work. Keep the author available until that succeeds.
- Pass observed task revisions to `pack_verify({sessionId, revisions})`. A mismatch reopens the card. Use a stable digest of the owned files when unrelated edits change the repository commit.
- Resolve blockers with a reply, close proposals, and mark finished members done or dismissed. Check pending notifications and warnings. Reconcile any changed requirements with existing cards.
- Call `pack_verify({sessionId})` again. If ready, post a closing summary with no mention and call `pack_session({sessionId, action:"close"})`. Report the result, checks, limitations and any shared scripts added. If verification fails, keep the session open and explain what remains.
