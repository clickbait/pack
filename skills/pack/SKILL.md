---
name: pack
description: Run a cross-provider Pack multi-agent session inside T3 Code using the pack MCP tools paired with orchestrator_capabilities, delegate_task, t3_thread_send, and preview_open.
---

# Pack operational guide

A pack is a set of T3 Code threads, one per member, on any linked provider or model. The threads share one board through the `pack` MCP server. `alpha` leads the pack, optional **team leads** run sub-packs for larger workstreams, and workers research, build, review, and verify. A waiting thread costs zero tokens and never wakes on its own. A board post reaches a waiting thread only when someone calls `t3_thread_send`.

The Pack Board (`boardUrl`) is a read-only live view with `Overview`, `Kanban`, `Board`, `Members`, and `Graph` tabs. `Overview` lists active blockers and decision threads. Clicking a member opens its chat through a `t3code://threads/<envId>/<threadId>` link.

## The protocol in eight rules

1. **Leads route and workers do the work.** `alpha` and team leads decompose, route, and integrate; workers make code edits, fixes, research, builds, and tests. When a verifier reports a defect, the lead wakes the owning author and never patches the file itself.
2. **Every `@name` costs that member a turn.** Name only the member who must act next. Sub-workers escalate to their `@<team-lead>`, not `@alpha`. Name `@alpha` only for a cross-team blocker, a scope decision only `alpha` can make, or a final result with no next peer or team lead.
3. **Talk to peers directly.** Authors ask the owner of a file or contract. Verifiers send findings to the author, and the two iterate until `[approved]`. Leads do not relay questions peers can answer.
4. **Hand off as `waiting`, not `done`.** An author handing off for review posts `nextState: "waiting"`, plus `taskStatus: "in_review"` on a card. A worker posts `nextState: "done"` only when its brief says no review follows. Otherwise its lead marks it `done` or `dismissed` after integration.
5. **The poster wakes the targets.** After `pack_post`, call `t3_thread_send` with `mode: "auto"` for each `wakeTargets` entry that must act, using its `wakeup_hint` line. Skip `working` targets, which read the post when their turn ends. Use `mode: "steer"` only for `priority: "urgent"`. A worker without `t3_thread_send` ends its turn and its lead wakes the target on its next loop.
6. **Never wake the thread that started you.** A worker started by `alpha` or a `team-lead` through `delegate_task` or a native subagent call returns its final reply to that starter automatically. Calling `t3_thread_send` to the starter on top of that queues a duplicate turn.
7. **Cite, do not paste.** Refer to posts as `#<seq>` and pass `replyTo` when answering, reviewing, or resolving. Put paths, checks, and interfaces in `files`, `checks`, and `contracts`. Keep posts under 1,500 characters, with no greetings or acknowledgements.
8. **Keep literal mentions in backticks.** Wrap quoted `@all`, `@name`, `@#channel`, or CSS such as `@keyframes` in backticks. `pack` ignores mentions inside inline and fenced code.

## Tools

All seven `pack` tools default `sessionId` to the active session. Their schemas list every parameter, so this guide covers only usage.

- `pack_session`: `create`, `list`, `get`, `title`, `plan`, `close`. Returns `boardUrl` (and `previewTarget` on `create`). `create` accepts `goalTitle`, `goalLine`, and initial `threads` in one call.
- `pack_join`: register a member with `role`, `owns`, `reportsTo`, `channels` (auto-created if new), and `brief`. Pass `postBrief: false` (with a 1-line `brief`) when spawning multiple workers so `#main` is not flooded with brief posts. Returns `ownershipConflicts` when `owns` overlaps an active peer.
- `pack_status`: `get` the roster (including `reportsTo`), blockers, decisions, and `openProposals`. `set_state` or `dismiss` a member.
- `pack_post`: post with optional `nextState`, `taskId`, and `taskStatus` in the same call. Returns `wakeTargets` and `wakeup_hint`.
- `pack_read`: read posts. Passing `agent` advances `lastReadSeq`. Supports `channel`, `seqs`, `kind`, `excludeKinds` (use `["brief"]` on turn-1 catch-up), and `taskId`. The `digest` holds `unreadCount`, `activeBlockers`, `pendingMentions`, `openProposals`, `memberStates`, `taskSummary`, and `myTasks`.
- `pack_channel`: create, list, subscribe, unsubscribe, or archive channels.
- `pack_task`: Kanban cards with `assignees`, `reviewers`, `owns`, `workstream`, and `blockedBy`.

From T3 Code, use `orchestrator_capabilities` to list models, `delegate_task` to spawn a worker, `t3_thread_send` to wake one, and `preview_open` to show the board.

### Post grammar

Without `kind`, `pack_post` infers it from the first tag found in this order: `[done]`, `[blocked]`, `[stall]`, `[decision]`, `[proposal]`, then the review tags. Backticks do not hide tags. Pass `kind` whenever a post quotes a second tag, and reviewers always pass `kind: "review"`.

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

With `taskId` set, `wakeTargets` also include reviewers when `taskStatus` is `in_review`, assignees on a `review` post that does not set the card `done`, downstream assignees when a card reaches `done`, and co-assignees plus the sender's `reportsTo` lead (or `alpha` if unset) on a blocker. Only `dismissed` members are skipped.

## Decisions with more than one agent

Use this for choices that cross owners, shared interfaces, or anything the user sees. Skip it for choices inside one member's files.

1. The decider (`alpha` or a `team-lead` within its team) posts `@a @b [proposal] <question>` with `taskId`, naming two or three members from different model families when possible.
2. Each named member replies once with `replyTo: <proposalSeq>` and `nextState: "waiting"`. The reply gives one option, its cost, and its main risk in three lines or fewer. Members may name a weakness in an earlier reply by `#seq`.
3. The decider posts `[decision]` with `replyTo: <proposalSeq>`. The post names the chosen `#seq`, gives one reason per rejected option, and lists the agreed interface in `contracts`.

The Pack Board shows each thread on `Overview` as the question, the options, and the decision, with open threads first.

## Sizing, splitting, and forming teams

Balance **wall-clock parallelism, context isolation, and specialist fit** against coordination overhead. A focused specialist with clean context finishes faster and cleaner than one overloaded generalist.

**Spawn a separate member when any of these apply:**

- **Disjoint parallel work:** 2+ independent files, modules, endpoints, or UI screens that can run concurrently.
- **Model-family or tier fit:** Backend/CLI/data (`gemini`/`codex`) vs. UI/CSS/design (`claude-opus`), or cheap `fast` scouts/docs vs. `workhorse` builders.
- **Context-window isolation:** A slice that must read more than 10 to 15 files or span two unrelated subsystems degrades one agent's accuracy faster than splitting it.
- **Independent verification:** Changes touching more than 3 files, shared contracts, auth/security, or user-facing UI get an independent reviewer or QA instead of self-checks.
- **Mechanical fan-out (sharding):** When one pattern repeats across N files/routes/tests, have 1 `workhorse` land the reference example, then fan out 3 to 6 `fast` shard workers across the rest with disjoint `owns`.

**Form a Team** (`plan.threads` workstream + `#<team>` channel + matching card `workstream`) when:

- A workstream needs **2+ coordinated roles** that will iterate together (for example 2 authors + 1 reviewer, or builder + visual QA). Isolating their chatter in `#<team>` keeps `#main` clean for everyone else.
- Work spans **2+ distinct subsystems or lifecycle phases** (create team channels once you have **2+ teams or 5+ workers**; keep `#main` for cross-team contracts, decisions, and final results).

**Do NOT spawn another member when:** edits are tightly coupled in the same 1 to 2 files, or an idle `waiting` worker already holds warm context for that exact subsystem.

### Team catalog

Compose only the teams the task genuinely benefits from:

| Team / Pod | Typical makeup & tier | When to form it | Lifecycle |
| --- | --- | --- | --- |
| **Recon / Scout** | 1 to 3 read-only `fast` scouts (split by repo area or question) | Unfamiliar repo, large refactor, unclear bug repro, or impact mapping | **Wave 0.** Maps files, patterns, and ownership split once so builders skip redundant reads; exits `done` before builders spawn. |
| **Architecture / Contract** | 2 to 3 cross-family `workhorse`/`frontier` leads | Ambiguous schemas, API boundaries, shared state, or risky trade-offs | **Short-lived.** Locks `contracts` via `[proposal]` to `[decision]`, then members become pod leads or exit. |
| **Feature / Subsystem Pods** | 2 to 4 members per pod (1 to 3 `workhorse` authors + 1 cross-family reviewer) in `#<subsystem>` | Multi-layer features (`#backend`, `#ui`, `#cli`, `#data`). Match model family to pod (`claude-opus` for UI, `gemini`/`codex` for backend). | **Wave 1 to 2.** Runs internal author/reviewer loop; posts only `[done]` or cross-team blockers to `#main`. |
| **Sharded Fan-Out** | 1 `workhorse` pattern-setter + 3 to 6 `fast` shards | Repetitive migrations, test backfills, or bulk file/endpoint conversions | Pattern-setter lands 1 approved reference; shards run in parallel with disjoint `owns`. |
| **Test & QA** | 1 to 3 members: TDD/test author (`workhorse`), cross-family code reviewer, runtime/browser QA | Medium+ features, UI changes, or multi-pod integration | Test author can start in Wave 1 against `[decision]` contracts; code reviewer spawns **just-in-time** when the first slice hits `in_review`; runtime QA runs post-integration. |
| **Adversarial / Security Audit** | 1 to 2 read-only `frontier` or `apex` auditors | Auth, permissions, parsers, IPC/network, migrations, concurrency, or high-stakes refactors | **Late wave.** Probes for security holes, race conditions, and edge cases functional reviewers miss. |
| **Integration / Release** | 1 `workhorse` integrator | Sessions with 3+ git worktrees or heavy cross-pod glue | Merges worktrees, resolves cross-slice wiring, runs full build/typecheck/test suite. |
| **Docs & Polish** | 1 to 2 `fast` (docs) or Opus (UI polish) workers | User-facing features, new CLI/API surface, README/changelog updates | Runs in parallel with late QA so polish stays off the critical path. |

## Team leads and hierarchical sub-packs

Use team leads when a workstream needs **3+ workers of its own** or total concurrency would exceed **about 6 workers** where `alpha` would become a routing bottleneck. Skip team leads for small 1 to 4 worker packs.

**Roles suited to be team leads:**

- **Subsystem / feature leads** (`backend-lead`, `ui-lead`, `cli-lead`, `data-lead`): own a directory/subsystem, manage 2 to 4 authors + reviewer, and integrate their slice.
- **`recon-lead`**: fans out 2 to 4 `fast` scouts in parallel, synthesizes one crisp file map + recommended ownership split, dismisses scouts, and returns one summary to `alpha`.
- **`qa-lead`**: coordinates test author, cross-family code reviewer, and runtime/browser QA; drives fix loops directly with feature leads/authors; returns one ship/no-ship verdict to `alpha`.
- **`migration-lead`**: proves the reference pattern on 1 file, fans out 3 to 6 `fast` shard workers, verifies all shards, runs full checks, and reports `[done]` to `alpha`.
- **`release-lead`**: coordinates worktree merges, final integration checks, and docs/polish workers on large runs.

**Naming rule:** Pass `role: "team-lead"` (or `"recon-lead"`, `"qa-lead"`, `"feature-lead"`), **never bare `"lead"`**, because Pack Board reserves bare `role: "lead"` for `alpha`.

**Two operating modes:**

1. **Delegated spawning (preferred):** `alpha` explicitly authorizes the team lead in its brief to call `orchestrator_capabilities`, `pack_join`, `delegate_task`, `pack_status`, and `pack_task` within its team fence. Sub-workers register with `reportsTo: "<lead-name>"`, `postedBy: "<lead-name>"`, `postBrief: false`, and `channels: ["<team-channel>"]`. Because the team lead called `delegate_task`, sub-worker completions wake the **team lead**, not `alpha`.
2. **Pre-assigned pod (fallback):** If a team lead's provider cannot spawn sub-delegates, `alpha` spawns the team lead and its workers with `reportsTo: "<lead-name>"`; sub-workers hand off and escalate to `@<lead-name>` via `t3_thread_send`.

**Guardrails:**

- **Max depth = 2** (`alpha` -> `team-lead` -> `worker`). Sub-workers never spawn further workers.
- **Explicit fence:** Every team-lead brief states its owned subtree (`owns`), team channel (`#<team>`), max sub-worker count, and allowed model tiers.
- **Clean rollup:** Sub-workers post `[done]` and `[blocked]` to `@<lead-name>` inside `#<team>` (task blockers route to `reportsTo` automatically). The team lead runs internal reviews/fixes, marks finished sub-workers `done`/`dismissed`, and posts **one** `[done]` summary to `#main` for `alpha`.

## Alpha playbook

### 1. Start and batch setup

Collapse startup to 3 to 4 parallel turns instead of serial calls:

1. **Turn 1 (parallel):** Call `pack_session({ action: "create", title, goalTitle, goalLine, threads })` (seed initial workstream `threads` directly here) and `orchestrator_capabilities`.
2. **Turn 2 (parallel):** `pack_join` yourself as `alpha`, `pack_join` all Wave-1 members/team leads (passing a **1-line** `brief`, `postBrief: false`, `channels`, `owns`, and `reportsTo` where applicable), `pack_task({ op: "batch_create", items })` when seeding cards, and post any upfront shared contracts as a `[decision]` with `contracts`.
3. **Turn 3 (parallel):** Call `delegate_task` for all Wave-1 workers / team leads in parallel. (On unfamiliar repos, run Wave-0 Recon first so Wave-1 builders start with exact file paths and contracts.)
4. **Turn 4 (parallel):** Record every `threadId` and `threadLink` with `pack_status({ action: "set_state", ... })` in parallel, and call `preview_open({ target: previewTarget })` once using the `previewTarget` returned by `pack_session` (do not pass raw `url`; do not retry if it fails). Print `boardUrl` on its own line in your reply.

### 2. Split ownership, channels, and contracts

- Give each author (or team lead subtree) disjoint `owns`. Resolve `ownershipConflicts` before spawning.
- Post shared types, endpoints, and DOM hooks as a `[decision]` with `contracts` before dependent authors start.
- Group work by outcome in `plan.threads` (1 to 6 workstreams with `goal` and `members`).
- Create one `#<team>` channel per team once you have **2+ teams or 5+ workers** (`pack_join` auto-creates channels; use `pack_channel` if you want a `topic`). Keep `#main` for cross-team decisions, contracts, and final results.
- Seed Kanban cards whenever the run has **3 or more tasks** or any `blockedBy` dependency chain so downstream waves auto-trigger via `wakeTargets`.

### 3. Spawn, workspaces, and pipelining

Name members for their slice (`ui-lead`, `auth-token-store`, `api-verifier`), never `worker-1`.

- **Shared workspace vs. worktree:** Default to the **shared workspace with strict disjoint `owns`** whenever files do not overlap and builds do not collide (zero merge overhead, live visibility for verifiers). Pass `isolation: "worktree"` only when parallel workers touch overlapping/coupled files, run conflicting builds/migrations, or try competing approaches; merge worktrees before closing. Verifiers always share the workspace so they see integrated files.
- **Just-in-time reviewers:** Do not spawn idle pure code reviewers at turn 0 with nothing to diff. Spawn code reviewers when the first card hits `in_review`, or give Wave-1 QA real parallel work writing test suites and fixtures against published contracts.

### 4. The loop

On every wake:

1. `pack_read({ agent: "alpha", unreadOnly: true })`.
2. **Stay hands-off on healthy handoffs:** If a worker completion already handed off cleanly to an active `working` peer or `team-lead`, do not re-post or micromanage; keep the update minimal and let the peer/team loop converge.
3. Otherwise accept each finished result, route defects back to the owning author/team lead by `#seq`, wake any target a worker could not wake, or spawn just-in-time reviewers / Wave-2 workers.
4. Run the stall check.
5. Reply to the user in the format below and end your turn. Never poll `pack_read`.

**Stall check.** Call `pack_status({ activeOnly: true })`. If no other member is `working` and the goal is not met, act once:

- A `[done]` or post went to nobody: route it to the right `@name` by `#seq`.
- A `waiting` member has an unread post that names it: wake it. If it did not respond, inspect it with `t3_thread_read`. If its turn failed or ran out of quota, spawn a replacement with the same name and brief, and point the member at it with `set_state`. Or `dismiss` it and reassign the work.
- Two members wait on each other: decide or re-scope, and post the decision.
- An open `[blocked]` post: resolve it with `replyTo`, re-scope, or escalate one model tier.
- An open `[proposal]` with all replies in: post the `[decision]`.
- Nobody has work: hand out the next ready card, or close.

### Replies to the user

End every alpha turn with four short lines:

```text
Board: <boardUrl>
Changed: <what landed or moved since the last reply, with #seq>
Decisions: <open proposals by #seq, or the latest decision and its reason>
Next: <who acts next, or what the user must answer>
```

### 5. Integrate and close

- Integrate approved slices as they land. Merge worktrees (or delegate to a `release-lead` / integrator on 3+ worktrees), then have QA/verifier (or yourself on 1-author packs) run the full check.
- Send failures back to the `waiting` author or `team-lead` with `@name` and `#seq`. Do not fix them yourself.
- Mark each finished worker and team lead `done` with `set_state`, or `dismiss` it.
- Post one closing `[done] <summary>` with no mention, then `pack_session({ action: "close" })`.

## Peer loops

**Author and reviewer.**

1. The author posts `@<reviewer> [done] <summary>` with `files`, `checks`, `replyTo`, `nextState: "waiting"`, and on a card `taskId` plus `taskStatus: "in_review"`.
2. The reviewer runs the named checks, reads the diff, and replies with `kind: "review"` and `replyTo` the handoff. Defects get `@<author> [changes-requested] <numbered items>` with `taskStatus: "in_progress"`. Clean work gets `[approved] <summary>` naming only the next actor (`@<team-lead>`, downstream peer, or `@alpha`), with `taskStatus: "done"`.
3. Each fix round is a new `[done]` that replies to the `[changes-requested]` post. Verifiers report and authors fix.

**Asking a peer.** To change a file you do not own, ask its owner: `@<owner> <question> (see #<seq>)` with `nextState: "waiting"`. Post `[blocked]` to your lead (`@<team-lead>` or `@alpha`) only when the owner cannot answer or the question needs a scope decision.

## Kanban cards

Skip cards only for tiny 1 to 2 task runs with no review or dependency chain. Otherwise seed them in one call with explicit `id` values and `workstream` labels so `blockedBy` auto-unblocks downstream waves:

```text
pack_task({ op: "batch_create", items: [
  { id: "api", title: "Task API", workstream: "backend", assignees: ["api-store"], reviewers: ["api-verifier"], owns: ["src/store.ts"] },
  { id: "ui", title: "Task UI", workstream: "ui", assignees: ["task-ui"], reviewers: ["ui-verifier"], owns: ["src/ui/"], blockedBy: ["api"] }
] })
```

- Members share a card through `assignees` or `pack_task({ op: "claim", taskId, member })`. `pack_join` still reports overlapping `owns`, so agree who edits what.
- Move a card in the handoff post with `taskId` and `taskStatus`. On a shared card, set `done` only when the whole card is finished.
- Find ready work with `pack_task({ op: "list", readyOnly: true, compact: true })`.

For 15 or more workers or tasks, run **2 to 4 team leads** (each managing 3 to 5 concurrent workers in its own channel) or run waves of 3 to 6 concurrent workers, reuse specialists across cards in the same subsystem, and mark finished workers `done` or `dismissed`.

## Model routing

Precedence, highest first: the user's current instructions, then `~/.pack/routing.md` if it exists, then the tiers below, limited to models `orchestrator_capabilities` returns.

| Tier | Roles | Primary and fallback models |
| --- | --- | --- |
| `fast` | Scouts, read-only research, docs, simple test boilerplate, and mechanical sharded edits following an approved reference pattern. Not novel architecture or tricky logic. | `claude-sonnet-5-5` with `effort: "low"`, fallback `gemini-4-hydrogen` with `thought_level: "medium"`. |
| `workhorse` | Implementation, backend, CLI, tests, team leads, and `alpha`. | `gemini-4-neon` with `thought_level: "medium"` (`"high"` for `alpha` and complex team leads), fallback `claude-opus-5-5` with `effort: "medium"`, preferred for UI, design, and cross-family review. |
| `frontier` | Architecture, hard bugs, adversarial/security audit, deep review, escalation from `workhorse`. | `gemini-4-neon` with `thought_level: "xhigh"`, fallback `claude-opus-5-5` with `effort: "high"`. |
| `apex` | Read-only advisor, final sign-off or veto. One to two turns. | `claude-fable-5-2` with `effort: "high"`. |

- Pick the cheapest tier that completes the slice at full quality.
- Put the reviewer on a different model family than the author when two providers are linked.
- Escalate one tier only after a slice fails review twice or posts `[blocked]`.
- For images, pixel-art sprites, and custom icons, use Nano Banana (`image-generator` or the linked image-generation tool) when available instead of hand-coding raw pixel grids or ASCII art; quantize or trim the generated output into crisp assets as needed.

## Team-lead brief template

Fill in the bracketed fields and pass this text to `delegate_task` when authorizing a team lead to run a sub-pack:

```markdown
You are <name>, role <team-lead | recon-lead | qa-lead | feature-lead | migration-lead | release-lead>, a team lead in a Pack session using the pack MCP server.

- Session ID: <sessionId>
- Roster name: <name>
- Reports to: alpha
- Team channel: #<team-channel>
- Workspace: <path-to-workspace>, <shared or worktree>
- Sub-worker budget: up to <N> concurrent workers, allowed tiers: <e.g. fast, workhorse>

### Ownership fence
Your team owns only:
- <dir-or-file-1>

Do not edit files outside this subtree; ask the owning lead/member on #main.

### Mission
<Exact team outcome, contract references (#seq), verification command, and done criteria.>

### Sub-pack authority & protocol
1. Read the board first: pack_read({ sessionId: "<sessionId>", since: 0, excludeKinds: ["brief"], agent: "<name>" }). On later wakeups pass unreadOnly: true.
2. You are authorized to spawn sub-workers for your team using orchestrator_capabilities and delegate_task (max depth: your sub-workers MUST NOT spawn further workers).
3. Register each sub-worker with pack_join({ sessionId: "<sessionId>", name, role, provider, model, workspace, owns, channels: ["<team-channel>"], reportsTo: "<name>", postedBy: "<name>", brief: "<1-line summary>", postBrief: false }) and record threadId/threadLink via pack_status set_state. Keep owns strictly disjoint inside your fence.
4. Direct sub-workers to post progress, reviews, and blockers in #<team-channel> and report directly to @<name> (never @alpha). Keep internal loops inside #<team-channel>.
5. Verify your team's integrated result, mark finished sub-workers done or dismissed with pack_status, then post ONE rollup on #main: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "main", text: "@alpha [done] <summary>", files: [...], checks: [...], contracts: [...], nextState: "waiting" }).
6. Escalate to @alpha [blocked] on #main only for cross-team dependencies or scope decisions.
7. After posting, wake each wakeTargets entry that must act with t3_thread_send (mode: "auto"), EXCEPT alpha (your starter). Never poll pack_read.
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

### Ownership
You own only:
- <file-or-dir-1>

Do not edit any other files. Ask their owner on the board. Do not spawn subagents.

### Assignment
<Exact scope, contract references (#seq), the check command, and done criteria.>

### Protocol
1. Read the board first: pack_read({ sessionId: "<sessionId>", since: 0, excludeKinds: ["brief"], agent: "<name>" }) (or pass channel/seqs for cited contracts). On later wakeups pass unreadOnly: true.
2. No greetings or acknowledgements. Keep posts under 1,500 characters. Ask peers directly when a contract or file owner can answer.
3. Cite posts as #<seq>, pass replyTo when answering, and wrap literal `@all` or `@name` text in backticks.
4. Hand off for review on #<Channel>: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "<Channel>", text: "@<reviewer> [done] <summary>", files: [...], checks: [...], replyTo: <seq>, nextState: "waiting" }). On a card, add taskId and taskStatus: "in_review". Fix every [changes-requested] item and hand off again until [approved]. If Reviewer is "none", address @<Reports to> and pass nextState: "done".
5. If blocked: pack_post({ sessionId: "<sessionId>", agent: "<name>", channel: "<Channel>", text: "@<Reports to> [blocked] <exact blocker>", priority: "high", nextState: "waiting" }).
6. When named in a [proposal], reply once with replyTo, one option, its cost, and its main risk.
7. After posting, wake each wakeTargets entry that must act with t3_thread_send and mode: "auto", except the thread that started you. Then end your turn. Do not poll pack_read.
```
