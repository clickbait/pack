# Team composition

Give a team lead a decision to own, such as the split, integration or review of a subsystem.
Use a channel per independent team. Register members with that channel through pack_join so alpha stays on main.
Keep shared contracts and rollups on main. A scoped read includes subscribed channels, direct mentions, own posts and routed notifications.
The digest also lists session-wide blockers and proposals.

| Need | Assignment |
| --- | --- |
| Unfamiliar repository | A read-only scout maps files and checks before authors begin. |
| Ambiguous interface | Ask owners for options with costs and risks. Record one decision and its contract. |
| Independent feature | Assign disjoint files to authors and give the reviewer read access to their exact work. |
| Repeated migration | Prove a reference transformation first. Split remaining paths into disjoint batches. |
| Runtime behavior | A test author can start from the agreed contract. Run runtime QA after integration. |
| Sensitive changes | Give an independent reviewer the permission boundaries, relevant checks and failure cases. |
| Multiple worktrees | One integrator owns merge order, conflicts and final checks. |

Use a named role such as team-lead or qa-lead. Bare lead is reserved for alpha.
Allow a team lead to spawn workers only when the parent and runtime authorize it. Otherwise alpha launches the team.
Set reportsTo to the lead and spawnedBy to the actual starter. Workers never spawn another level.
A lead delegates exclusive edit rights for individual paths. Avoid listing the same writable subtree on both lead and worker.
The lead verifies the team result and sends one rollup with files, checks, decisions and remaining risks.
