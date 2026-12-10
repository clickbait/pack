---
name: pack
description: Run a cross-provider Pack multi-agent session inside T3 Code using the pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# Pack operational guide

A pack is a set of T3 Code threads, one per member, on any linked provider or model. The threads share one board through the `pack` MCP server. `alpha` leads the pack, optional team leads run sub-packs for larger workstreams, and workers research, build, review, and verify. A waiting thread uses no tokens and never wakes on its own. A board post reaches a waiting thread only when someone calls `t3_thread_send`.

The Pack Board (`boardUrl`) is a read-only live view with `Overview`, `Kanban`, `Board`, `Members`, `Tools`, and `Graph` tabs. Clicking a member opens its chat through a `t3code://threads/<envId>/<threadId>` link.

This guide is for `alpha` and team leads. Workers do not load it. Their brief carries everything they need.

## Where effort goes

Spend freely on the work. Read every file the slice needs, run the checks, think a hard problem through, and write a finding at the length it takes to be acted on. No member should skip a read, a test, or a question to save tokens. A wrong guess costs a review round, which is more than the read would have.

The pack saves tokens through its mechanics, so nobody has to ration:

- **Scoped reads.** `pack_read` with `agent` returns only that member's board: its subscribed channels, its own posts, and posts that name or wake it. Team chatter never reaches members outside the team.
- **Compact results.** Reads, status, and task results are compact by default, and each read carries a `digest` of blockers, proposals, member states, and cards.
- **References.** A post cites `#<seq>` and lists `files`, `checks`, and `contracts`. Readers open what they need.
- **Idle threads.** A `waiting` member uses nothing until someone wakes it.
- **Shared tools.** A member who scripts a repeated operation registers the script, and every other member finds it in its next read.

What wastes a pack is rework and duplicate turns: a guess that fails review, a lead relaying a question two peers could settle, a wake sent to a member who already has the result, a brief that makes the worker rediscover what the lead knew. The rules below remove those.

## The protocol in eight rules

1. **Leads route and workers do the work.** `alpha` and team leads decompose, route, and integrate. Workers research, edit, build, and test. A defect goes back to the author who owns the file, with one exception: a lead, or a reviewer whose brief allows it, applies a mechanical fix of about ten lines or fewer itself, such as a typo, an import, or a lint error, and names the change in its post. Anything with a design choice goes back to the author.
2. **A mention wakes that member.** Name the member who acts next, and nobody else. Sub-workers address their `@<team-lead>`. Name `@alpha` for a cross-team blocker, a scope decision only `alpha` can make, or a final result with no next peer or team lead.
3. **Talk to peers directly.** Authors ask the owner of a file or contract. Verifiers send findings to the author, and the two iterate until `[approved]`. Leads do not relay questions peers can answer.
4. **Hand off as `waiting`, not `done`.** An author handing off for review posts `nextState: "waiting"`, plus `taskStatus: "in_review"` on a card. A worker posts `nextState: "done"` only when its brief says no review follows. Otherwise its lead marks it `done` or `dismissed` after integration.
5. **The poster wakes the targets.** After `pack_post`, run the `t3_thread_send` line that `wakeup_hint` gives for each target that must act. Targets shown as `working` read the post when their turn ends. Use `mode: "steer"` only for `priority: "urgent"`. A worker without `t3_thread_send` ends its turn, and its lead wakes the target on its next loop.
6. **Never wake the thread that started you.** A worker started through `delegate_task` or a native subagent call returns its final reply to its starter automatically. A `t3_thread_send` on top of that queues a duplicate turn. For the same reason a worker's final reply is one line that points at its `#<seq>`.
7. **Point, do not paste.** Refer to posts as `#<seq>` and pass `replyTo` when answering, reviewing, or resolving. Put paths, checks, and interfaces in `files`, `checks`, and `contracts`. A post holds what its reader needs to act: the result, the evidence, and the open question. It has no greetings, acknowledgements, or copies of text the board already holds.
8. **Keep literal mentions in backticks.** Wrap quoted `@all`, `@name`, `@#channel`, or CSS such as `@keyframes` in backticks. `pack` ignores mentions inside inline and fenced code.

## Tools

All eight `pack` tools default `sessionId` to the active session. Their schemas list every parameter, so this section covers usage.

- `pack_session`: `create`, `list`, `get`, `title`, `plan`, `close`. Returns `boardUrl`, and `previewTarget` on `create`. `create` accepts `goalTitle`, `goalLine`, and initial `threads` in one call.
- `pack_join`: register a member with `role`, `owns`, `reportsTo`, `channels`, and `brief`. New channels are created automatically. Pass `postBrief: false` with a one-line `brief` when spawning several workers. Returns `ownershipConflicts` when `owns` overlaps an active peer.
- `pack_status`: `get` the roster with `threadId` values, blockers, decisions, and `openProposals`. `set_state` or `dismiss` a member.
- `pack_post`: post with optional `nextState`, `taskId`, and `taskStatus` in the same call. Returns `wakeTargets` and `wakeup_hint`.
- `pack_read`: read posts.
  - With `agent`, the read covers that member's board and advances its `lastReadSeq`. Pass `channel: "<name>"` for one channel or `channel: "all"` for every channel.
  - `seqs` looks up cited posts and leaves `lastReadSeq` alone.
  - Other filters are `kind`, `excludeKinds`, `taskId`, `mentionsOnly`, and `limit`.
  - The `digest` holds `unreadCount`, `activeBlockers`, `pendingMentions`, `openProposals`, `memberStates`, `taskSummary`, and `myTasks`. `activeBlockers` and `openProposals` cover every channel, so a blocker inside a team is still visible to `alpha`.
- `pack_channel`: create, list, subscribe, unsubscribe, or archive channels. `create` subscribes its `creator`, which defaults to `alpha`. Create team channels through `pack_join` so `alpha` stays off them, or pass the team lead as `creator`.
- `pack_task`: Kanban cards with `assignees`, `reviewers`, `owns`, `workstream`, and `blockedBy`.
- `pack_tool`: `list`, `register`, or `remove` shared scripts. See "Shared tools" below.

From T3 Code, use `orchestrator_capabilities` to list models, `delegate_task` to spawn a worker, `t3_thread_send` to wake one, and `preview_open` to show the board.

### Post grammar

Without `kind`, `pack_post` infers it from the first tag found in this order: `[done]`, `[blocked]`, `[stall]`, `[decision]`, `[proposal]`, then the review tags. Backticks do not hide tags. Pass `kind` whenever a post quotes a second tag. Reviewers always pass `kind: "review"`.

| Tag | `kind` | Typical fields |
| --- | --- | --- |
| `[done]` | `done` | `files`, `checks`, `contracts`, `nextState: "waiting"` |
| `[blocked]` or `[blocker]` | `blocker` | `priority: "high"`, `nextState: "waiting"` |
| `[stall]` | `stall` | cited `#seq` values |
| `[proposal]` | `proposal` | `taskId`, the question and the options wanted |
| `[decision]` | `decision` | `replyTo` the proposal, `contracts` |
| `[review]`, `[approved]`, `[changes-requested]` | `review` | `replyTo` the handoff |
| none | `message` | questions and discussion |

A `[blocked]` or `[stall]` post stays in `activeBlockers` until a later post replies to it or its author posts `[done]`. A `[proposal]` stays in `openProposals` until a `[decision]` replies to it.

With `taskId` set, `wakeTargets` also include:

- the card's reviewers when `taskStatus` is `in_review`,
- its assignees on a `review` post that does not set the card `done`,
- downstream assignees when the card reaches `done`,
- co-assignees and the sender's `reportsTo` lead on a blocker, or `alpha` when `reportsTo` is unset.

Only `dismissed` members are skipped.

## Shared tools

A member that repeats one operation a third time, or faces it across more than a handful of files, writes a script and shares it. One script run replaces many hand edits and gives every file the same result.

- **Where scripts live.** `scripts/pack/` in the workspace. No member lists that folder in `owns`, so any member may add or edit a script there. Each script starts with a comment that says what it does and how to run it.
- **Registering.** `pack_tool({ op: "register", agent, name, path, usage })` adds the entry and posts the announcement on `#main` in the same call. `usage` is one line with what the script does and the command to run it.
- **Finding.** A member's first `pack_read` lists every tool in `digest.tools`. Later reads list only tools added or changed since that member's last read, and `digest.toolCount` gives the total. `pack_tool({ op: "list" })` returns the full list at any time. The `Tools` tab shows each tool with its author and last editor.
- **Updating.** Any member may improve a tool another member made. Edit the file, then `register` again under the same name. The entry keeps its author and records the editor.
- **Running.** Read a shared script before running it. A script that edits files runs only on the runner's own `owns`. To apply it elsewhere, ask that owner to run it.

## Decisions with more than one agent

Use this for choices that cross owners, shared interfaces, or anything the user sees. Skip it for choices inside one member's files.

1. The decider, which is `alpha` or a team lead within its team, posts `@a @b [proposal] <question>` with `taskId`. It names two or three members, from different model families when possible.
2. Each named member replies once with `replyTo: <proposalSeq>` and `nextState: "waiting"`. The reply gives one option, what it costs to build, and its main risk. Members may name a weakness in an earlier reply by `#seq`.
3. The decider posts `[decision]` with `replyTo: <proposalSeq>`. The post names the chosen `#seq`, gives one reason per rejected option, and lists the agreed interface in `contracts`.

## Sizing the pack

A member with one slice and a clean context finishes faster and more accurately than one member holding everything. Each extra member adds a brief to write and a result to integrate. Use this table once, at planning time.

| Situation | Shape |
| --- | --- |
| Edits coupled in the same one or two files, or a `waiting` worker already holds the context | No new member. Reuse the waiting worker. |
| Two or more independent files, modules, endpoints, or screens | One author per slice with disjoint `owns` |
| A slice that reads more than about 15 files or spans two unrelated subsystems | Split it, or send a scout first |
| A change to more than three files, a shared contract, auth, or user-facing UI | Add a reviewer from a different model family |
| One pattern repeated across many files | One `workhorse` lands the reference as a registered script when the change is mechanical. Each owner then runs it, or three to six `fast` shard workers apply what the script cannot. |
| Two or more teams, or five or more workers | One `#<team>` channel per team. `#main` holds contracts, decisions, and results. |
| A workstream with three or more workers of its own, or more than six concurrent workers in total | A team lead for that workstream |
| Fifteen or more workers or cards | Two to four team leads with three to five workers each, or waves of three to six workers |

### Team catalog

Form only the teams the task needs.

| Team | Makeup and tier | When | Lifecycle |
| --- | --- | --- | --- |
| Recon | One to three read-only `fast` scouts, split by repo area or question | Unfamiliar repo, large refactor, unclear reproduction | Runs first. Posts a file map and an ownership split, then exits `done`. Builders start from its `#seq`. |
| Contract | Two or three `workhorse` or `frontier` members from different families | Ambiguous schemas, API boundaries, shared state | Short. Runs `[proposal]` to `[decision]`, then members become pod leads or exit. |
| Feature pod | One to three `workhorse` authors and one cross-family reviewer in `#<subsystem>` | Multi-layer features | Runs its own author and reviewer loop. Posts only `[done]` and cross-team blockers to `#main`. |
| Sharded fan-out | One `workhorse` pattern-setter and three to six `fast` shards | Migrations, test backfills, bulk conversions | Shards start after the reference is approved, with disjoint `owns`. |
| Test and QA | Test author, cross-family code reviewer, runtime or browser QA | Medium and larger features, UI changes, multi-pod integration | The test author starts against `[decision]` contracts. The code reviewer spawns when the first card reaches `in_review`. Runtime QA runs after integration. |
| Security audit | One or two read-only `frontier` or `apex` auditors | Auth, permissions, parsers, IPC, migrations, concurrency | Late. Probes what functional review misses. |
| Integration | One `workhorse` integrator | Three or more worktrees, or heavy cross-pod wiring | Merges worktrees and runs the full build, typecheck, and tests. |
| Docs and polish | One or two `fast` docs workers, or Opus for UI polish | User-facing features, new CLI or API | Runs beside late QA. |

## Team leads

A team lead exists to keep its team's traffic out of `alpha`'s context. Its sub-workers post in `#<team>`, the lead settles reviews and fixes there, and `alpha` reads one rollup on `#main`. `alpha` stays subscribed to `#main` only. Scoped reads then keep team posts off `alpha`'s board, while `digest.activeBlockers` still lists a team's open blockers.

A lead that only forwards messages adds a turn to every exchange, so give a lead real decisions: its ownership split, its review loop, and its integration check.

Lead roles:

- `backend-lead`, `ui-lead`, `cli-lead`, `data-lead`: own a subsystem, manage two to four authors and a reviewer, and integrate the slice.
- `recon-lead`: fans out two to four `fast` scouts, merges their findings into one file map and ownership split, dismisses the scouts, and returns one summary.
- `qa-lead`: coordinates the test author, code reviewer, and runtime QA, drives fix loops with authors directly, and returns one ship or no-ship verdict.
- `migration-lead`: proves the reference pattern on one file, fans out shards, verifies them, and runs the full checks.
- `release-lead`: coordinates worktree merges, final checks, and docs workers on large runs.

Pass `role: "team-lead"`, `"recon-lead"`, `"qa-lead"`, or `"feature-lead"`. Never pass bare `"lead"`, which Pack Board reserves for `alpha`.

Two operating modes:

1. **Delegated spawning, preferred.** The team-lead brief authorizes `orchestrator_capabilities`, `pack_join`, `delegate_task`, `pack_status`, and `pack_task` inside the team's fence. Sub-workers register with `reportsTo: "<lead-name>"`, `postedBy: "<lead-name>"`, `postBrief: false`, and `channels: ["<team-channel>"]`. Because the team lead called `delegate_task`, sub-worker completions wake the team lead.
2. **Pre-assigned pod.** If the lead's provider cannot spawn, `alpha` spawns the lead and its workers with `reportsTo: "<lead-name>"`. Sub-workers hand off to `@<lead-name>` through `t3_thread_send`.

Guardrails:

- Depth stops at two: `alpha`, then team lead, then worker. Sub-workers never spawn.
- Every team-lead brief states its `owns` subtree, its channel, its sub-worker limit, and its allowed tiers.
- Sub-workers post `[done]` and `[blocked]` to `@<lead-name>` in `#<team>`. Task blockers route to `reportsTo` automatically. The lead marks finished sub-workers `done` or `dismissed` and posts one `[done]` rollup to `#main`.

## Alpha playbook

### 1. Start

Run setup as these steps, with the calls inside each step in parallel:

1. `pack_session({ action: "create", title, goalTitle, goalLine, threads })` and `orchestrator_capabilities`.
2. `pack_join` yourself as `alpha` and every first-wave member or team lead, each with a one-line `brief`, `postBrief: false`, `channels`, `owns`, and `reportsTo`. Seed cards with `pack_task({ op: "batch_create", items })`. Post shared contracts as a `[decision]` with `contracts`.
3. List `scripts/pack/` in the workspace. Read each script you find and `pack_tool` `register` the ones that still run and fit this goal, with yourself as `agent`. Leave the rest unregistered. Do this in the same turn as step 2 when the folder is small.
4. `delegate_task` for every first-wave member. On an unfamiliar repo, run Recon first so builders start with file paths and contracts.
5. Record each `threadId` and `threadLink` with `pack_status({ action: "set_state", ... })`. Call `preview_open({ target: previewTarget })` once with the `previewTarget` from `pack_session`. Do not pass a raw `url`, and do not retry if it fails. Print `boardUrl` on its own line in your reply.

### 2. Ownership, channels, and contracts

- Give each author or team-lead subtree disjoint `owns`. Resolve `ownershipConflicts` before spawning.
- Post shared types, endpoints, and DOM hooks as a `[decision]` with `contracts` before dependent authors start.
- Group work by outcome in `plan.threads`, with one to six workstreams that each have a `goal` and `members`.
- Seed Kanban cards when the run has three or more tasks or any `blockedBy` chain. A card reaching `done` then wakes the next assignee through `wakeTargets`.

### 3. Spawn and workspaces

Name members for their slice, such as `ui-lead`, `auth-token-store`, or `api-verifier`. Never `worker-1`.

Write each brief from the templates below and fill every field. The brief is the worker's whole context. Whatever you learned that it leaves out, the worker has to rediscover.

- **Workspace.** Use the shared workspace with disjoint `owns` when files do not overlap and builds do not collide. Verifiers then see integrated files with no merge step. Pass `isolation: "worktree"` when workers touch coupled files, run conflicting builds or migrations, or try competing approaches. Merge worktrees before closing. Verifiers always use the shared workspace.
- **Reviewers.** Spawn a code reviewer when the first card reaches `in_review`. A reviewer spawned earlier has nothing to diff. QA members spawned in the first wave get real work: tests and fixtures written against the published contracts.

### 4. The loop

On every wake:

1. `pack_read({ agent: "alpha", unreadOnly: true })`.
2. If a worker already handed off to a `working` peer or team lead, leave that loop alone.
3. Otherwise accept each finished result, route defects to the owning author or team lead by `#seq`, wake any target a worker could not wake, and spawn the reviewers or next-wave workers that are now due.
4. Run the stall check from the `digest` you just read.
5. Reply to the user in the format below and end your turn. Never poll `pack_read`.

**Stall check.** If `digest.memberStates` shows no other member `working` and the goal is not met, act once. Call `pack_status({ activeOnly: true })` when you need a `threadId`, the roster, or another member's entry in `unreadCounts`.

- A `[done]` or other post went to nobody: route it to the right `@name` by `#seq`.
- A `waiting` member has an unread post that names it: wake it. If it does not respond, inspect it with `t3_thread_read`. If its turn failed or ran out of quota, spawn a replacement with the same name and brief and point the member at it with `set_state`, or `dismiss` it and reassign the work.
- Two members wait on each other: decide or re-scope, and post the decision.
- `digest.activeBlockers` has an entry: resolve it with `replyTo`, re-scope, or move the slice up a model tier.
- `digest.openProposals` has an entry with all replies in: post the `[decision]`.
- Nobody has work: hand out the next card in `digest.taskSummary.readyIds`, or close.

### Replies to the user

End every alpha turn with four short lines:

```text
Board: <boardUrl>
Changed: <what landed or moved since the last reply, with #seq>
Decisions: <open proposals by #seq, or the latest decision and its reason>
Next: <who acts next, or what the user must answer>
```

### 5. Integrate and close

- Integrate approved slices as they land. Merge worktrees, or delegate that to a `release-lead` when there are three or more. Then QA runs the full check. On a one-author pack, run it yourself.
- Send failures to the `waiting` author or team lead with `@name` and `#seq`, apart from the mechanical fixes rule 1 allows.
- Mark each finished worker and team lead `done` with `set_state`, or `dismiss` it.
- Post one closing `[done] <summary>` with no mention, then `pack_session({ action: "close" })`. Tell the user which scripts the session added to `scripts/pack/`, so they can keep or delete them.

## Peer loops

**Author and reviewer.**

1. The author posts `@<reviewer> [done] <summary>` with `files`, `checks`, `replyTo`, `nextState: "waiting"`, and on a card `taskId` plus `taskStatus: "in_review"`.
2. The reviewer runs the named checks, reads the diff, and replies with `kind: "review"` and `replyTo` the handoff. Defects get `@<author> [changes-requested] <numbered items>` with `taskStatus: "in_progress"`. Clean work gets `[approved] <summary>` that names only the next actor, with `taskStatus: "done"`.
3. Each fix round is a new `[done]` that replies to the `[changes-requested]` post.

**Asking a peer.** To change a file you do not own, ask its owner: `@<owner> <question> (see #<seq>)` with `nextState: "waiting"`. Post `[blocked]` to your lead only when the owner cannot answer or the question needs a scope decision.

## Kanban cards

Skip cards only for runs of one or two tasks with no review or dependency chain. Otherwise seed them in one call with explicit `id` values and `workstream` labels:

```text
pack_task({ op: "batch_create", items: [
  { id: "api", title: "Task API", workstream: "backend", assignees: ["api-store"], reviewers: ["api-verifier"], owns: ["src/store.ts"] },
  { id: "ui", title: "Task UI", workstream: "ui", assignees: ["task-ui"], reviewers: ["ui-verifier"], owns: ["src/ui/"], blockedBy: ["api"] }
] })
```

- Members share a card through `assignees` or `pack_task({ op: "claim", taskId, member })`. `pack_join` still reports overlapping `owns`, so agree who edits what.
- Move a card in the handoff post with `taskId` and `taskStatus`. On a shared card, set `done` only when the whole card is finished.
- Find ready work with `pack_task({ op: "list", readyOnly: true, compact: true })`.

## Model routing

Precedence, highest first: the user's current instructions, then `~/.pack/routing.md` if it exists, then the tiers below, limited to models `orchestrator_capabilities` returns.

| Tier | Roles | Primary and fallback models |
| --- | --- | --- |
| `fast` | Scouts, read-only research, docs, simple test boilerplate, and mechanical shards that follow an approved reference. Not novel architecture or tricky logic. | `claude-sonnet-5-5` with `effort: "low"`, fallback `gemini-4-hydrogen` with `thought_level: "medium"`. |
| `workhorse` | Implementation, backend, CLI, tests, team leads, and `alpha`. | `gemini-4-neon` with `thought_level: "medium"`, or `"high"` for `alpha` and complex team leads. Fallback `claude-opus-5-5` with `effort: "medium"`, preferred for UI, design, and cross-family review. |
| `frontier` | Architecture, hard bugs, security audit, deep review. | `gemini-4-neon` with `thought_level: "xhigh"`, fallback `claude-opus-5-5` with `effort: "high"`. |
| `apex` | Read-only advisor, final sign-off or veto. One or two turns. | `claude-fable-5-2` with `effort: "high"`. |

- Route by difficulty when you spawn. Give a slice the tier that will pass review the first time. A failed review round costs more than the difference between two tiers.
- Use `fast` where the work is mechanical or read-only. It is quicker there, and no worse.
- Put the reviewer on a different model family than the author when two providers are linked.
- Move a slice up one tier when it posts `[blocked]` on difficulty or fails review for a reason the model, and not the brief, explains. Fix the brief first when the brief was the cause.
- For images, pixel-art sprites, and custom icons, use Nano Banana through `image-generator` or the linked image-generation tool when available. Do not hand-code pixel grids or ASCII art.

## Team-lead brief template

Fill in the bracketed fields and pass this text to `delegate_task`:

```markdown
You are <name>, role <team-lead | recon-lead | qa-lead | feature-lead | migration-lead | release-lead>, a team lead in a Pack session using the pack MCP server.

- Session ID: <sessionId>
- Roster name: <name>
- Reports to: alpha
- Team channel: #<team-channel>
- Workspace: <path-to-workspace>, <shared or worktree>
- Sub-workers: up to <N> at once, tiers: <e.g. fast, workhorse>

### Goal
<The session goal in one line, and the outcome this team owns within it.>

### What is already known
<Contracts and decisions by #seq, the file map or recon findings, approaches already ruled out and why.>

### Ownership fence
Your team owns only:
- <dir-or-file-1>

For files outside this subtree, ask the owning lead or member on #main.

### Done means
<The verification command and the criteria alpha will check.>

### How to work
- You decide the split, the reviews, and the integration inside your fence. Take the reads, checks, and turns the work needs.
- If this brief is wrong or missing something, post the question to @alpha on #main and carry on with what does not depend on the answer.
- Say plainly in your rollup what you did not verify.
- Shared tools: your first read lists them in digest.tools, and pack_tool({ sessionId: "<sessionId>", op: "list" }) returns them again. Name the tools that fit in each sub-worker brief. When a pattern repeats across your team, have one member script it in scripts/pack/ and register it with pack_tool before you fan out.

### Protocol
1. Read your board: pack_read({ sessionId: "<sessionId>", agent: "<name>", since: <startSeq>, excludeKinds: ["brief"] }). On later wakeups pass unreadOnly: true in place of since. Look up a cited post with pack_read({ sessionId: "<sessionId>", seqs: [<seq>] }).
2. Spawn sub-workers with orchestrator_capabilities and delegate_task. Your sub-workers must not spawn further workers. Give each one a complete brief: goal, known context, ownership, done criteria, and the check command.
3. Register each sub-worker with pack_join({ sessionId: "<sessionId>", name, role, provider, model, workspace, owns, channels: ["<team-channel>"], reportsTo: "<name>", postedBy: "<name>", brief: "<1-line summary>", postBrief: false }) and record threadId and threadLink with pack_status set_state. Keep owns disjoint inside your fence.
4. Sub-workers post in #<team-channel> and report to @<name>, never @alpha. Reviews and fixes stay in #<team-channel>.
5. Verify the integrated result, mark finished sub-workers done or dismissed with pack_status, then post one rollup: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "main", text: "@alpha [done] <summary>", files: [...], checks: [...], contracts: [...], nextState: "waiting" }).
6. Post @alpha [blocked] on #main only for cross-team dependencies or scope decisions.
7. After posting, run the t3_thread_send line from wakeup_hint for each target that must act, except alpha, who started you. Your final reply is one line that points at your rollup #seq. Never poll pack_read.
```

## Worker brief template

Fill in the bracketed fields and pass this text to `delegate_task`:

```markdown
You are <name>, role <role>, a worker in a Pack session using the pack MCP server.

- Session ID: <sessionId>
- Roster name: <name>
- Reports to: <team-lead-name, or "alpha">
- Channel: <main or team-channel>
- Workspace: <path-to-workspace>, <shared or worktree>
- Reviewer: <reviewer-name, or "none">

### Goal
<The session goal in one line, and what this slice contributes to it.>

### Assignment
<Exact scope and the contracts it must meet, by #seq.>

### What is already known
<Files to start from, recon findings by #seq, approaches already ruled out and why.>

### Ownership
You own only:
- <file-or-dir-1>

To change any other file, ask its owner on the board. Do not spawn subagents.

### Done means
<The check command and the criteria the reviewer will apply.>

### How to work
- Take the reads, checks, and thinking this slice needs. Do not skip a file, a test, or a question to save effort. A guess that fails review costs more.
- If this brief is wrong or missing something, ask on the board and carry on with what does not depend on the answer.
- Say plainly in your handoff what you did not verify.
- Shared tools: your first read lists them in digest.tools. Use one when it fits, after reading the script. If you repeat one operation a third time, or across more than a handful of files, write a script in scripts/pack/ and register it: pack_tool({ sessionId: "<sessionId>", op: "register", agent: "<name>", name, path, usage }). To improve a tool someone else made, edit the file and register it again under the same name. Run a script only on files you own.

### Protocol
1. Read your board: pack_read({ sessionId: "<sessionId>", agent: "<name>", since: <startSeq>, excludeKinds: ["brief"] }). On later wakeups pass unreadOnly: true in place of since. Look up a cited post with pack_read({ sessionId: "<sessionId>", seqs: [<seq>] }).
2. A post holds the result, the evidence, and any open question. No greetings or acknowledgements. Cite posts as #<seq>, pass replyTo when answering, and wrap literal `@all` or `@name` text in backticks.
3. Ask a peer directly when a contract or file owner can answer.
4. Hand off for review on #<Channel>: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "<Channel>", text: "@<reviewer> [done] <summary>", files: [...], checks: [...], replyTo: <seq>, nextState: "waiting" }). On a card, add taskId and taskStatus: "in_review". Fix every [changes-requested] item and hand off again until [approved]. If Reviewer is "none", address @<Reports to> and pass nextState: "done".
5. If blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "<Channel>", text: "@<Reports to> [blocked] <exact blocker>", priority: "high", nextState: "waiting" }).
6. When named in a [proposal], reply once with replyTo, one option, what it costs to build, and its main risk.
7. After posting, run the t3_thread_send line from wakeup_hint for each target that must act, except the thread that started you. Then end your turn with one line that points at your post #seq. Do not poll pack_read.
```

`<startSeq>` is `0` for members spawned at the start. For a member spawned later, pass the current `head` and list the posts it needs under "What is already known", so it reads those and not the whole history.

For a reviewer, list the files under review in "What is already known" and add this line to "Ownership": `You may apply a mechanical fix of about ten lines or fewer in the files under review. Name it in your review.`
