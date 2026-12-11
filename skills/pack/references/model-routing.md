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
| Complex integration, hard debugging, architecture | `gpt-6.3-astra`, high | `gemini-4-neon`, xhigh |
| Fast. Scouting, documentation, repetitive edits | `claude-sonnet-5-5`, low | `gemini-4-hydrogen`, medium |
| Workhorse. Routine implementation, tests, team leads | `gemini-4-neon`, medium | `claude-opus-5-5`, medium |
| Frontier. Deep review, security, concurrency | `gpt-6.3-astra`, high | `claude-opus-5-5`, high or `gemini-4-neon`, xhigh |
| Apex. Independent final assessment | `claude-fable-5-2`, high | `gpt-6.3-astra`, xhigh |

For image work, target Neon in T3. Ask Neon to use Nano Banana 3 through its image tool and report if unavailable.
Do not search for Nano Banana 3 as a separate delegation target.

Check the provider, exact model ID, options, available tools and any known context limits against the live catalog and task needs.
Use `reasoningEffort` for Astra, `effort` for Claude and `thought_level` for Gemini only when the provider advertises those options and values.
If a requested provider or model is unavailable, report it. Never silently substitute one. Use alternate preferences only when allowed by the user and host.
For review, prefer a different model family from the author within these constraints.

Read the session's reported role, model, verdict and usage history in `pack_reconcile` before escalating.
Check for missing context, an incorrect brief or unavailable tools first. Narrow an oversized assignment or pass a file map.
A repeated substantive failure warrants a fresh assessment. Record the evidence for a future developer preference change. Keep the table stable during a run.
