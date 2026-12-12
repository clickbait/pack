# Developer routing preferences

Follow the user's current instructions first, then their optional `~/.pack/routing.md`, then this table.
These are curated defaults. Do not ask a model to rank its peers or infer capabilities from model names.
Select the row for the work itself before considering a general tier.

| Work | First choice | Next preference if permitted |
| --- | --- | --- |
| Creative UI, visual direction, original interaction design | `gpt-6.3-astra`, high | `claude-opus-5-5`, high |
| Systems UI, dashboards, settings, existing component libraries | `claude-opus-5-5`, high | `gpt-6.3-astra`, high |
| 3D modelling, geometry and materials | `gpt-6.3-astra`, high | `gemini-4-neon`, high |
| Photo manipulation and pixel art | `gemini-4-neon` with Nano Banana 3 | Ask before substituting a different image workflow |
| Complex integration, hard debugging, architecture, plans | `gpt-6.3-astra`, high | `gemini-4-neon`, xhigh |
| Research. Web sources, external documentation, comparisons | `gemini-4-neon`, high | `gpt-6.3-astra`, high |
| Fast. Scouting, documentation, repetitive edits | `claude-sonnet-5-5`, low | `gemini-4-hydrogen`, medium |
| Workhorse. Routine implementation, tests, team leads | `gpt-6.3-astra`, medium | `gemini-4-neon`, medium |
| Frontier. Deep review, concurrency | `claude-opus-5-5`, high | `gpt-6.3-astra`, high for work Astra did not author |
| Security review | `gemini-4-neon`, xhigh | `gpt-6.3-astra`, high |
| Apex. Independent final assessment | `claude-fable-5-2`, high | `gpt-6.3-astra`, xhigh |

For image work, target Neon in T3. Ask Neon to use Nano Banana 3 through its image tool and report if unavailable.
Do not search for Nano Banana 3 as a separate delegation target.

Check the provider, exact model ID, options, available tools and any known context limits against the live catalog and task needs.
Use `reasoningEffort` for Astra, `effort` for Claude and `thought_level` for Gemini only when the provider advertises those options and values.
If a requested provider or model is unavailable, report it. Never silently substitute one. Use alternate preferences only when allowed by the user and host.
For review, prefer a different model family from the author within these constraints.
For security review, use a Claude or Codex security tier instead of Neon when the live catalog offers one. Other tiers can refuse security analysis.
Give research to a member with a web search tool. A research result cites a source for each claim.

The listed effort is the ceiling for a first attempt. When an automated check verifies the result, start one level lower.
Keep the listed effort for work that is costly to verify, such as architecture, hard debugging and security review.

Read the session's reported role, model, verdict and usage history in `pack_reconcile` before escalating.
Check for missing context, an incorrect brief or unavailable tools first. Narrow an oversized assignment or pass a file map.
A repeated substantive failure warrants a fresh assessment. Record the evidence for a future developer preference change. Keep the table stable during a run.
