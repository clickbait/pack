(() => {
  "use strict";

  // Read-only Kanban view. Every node is built with createElement / createElementNS via ctx.el.
  const COLUMNS = [
    ["todo", "To Do"],
    ["in_progress", "In Progress"],
    ["in_review", "In Review"],
    ["blocked", "Blocked"],
    ["done", "Done"],
  ];
  const STATUS_LABELS = Object.fromEntries(COLUMNS);

  const getTasks = (session) => (Array.isArray(session?.tasks) ? session.tasks.filter((t) => t && t.id) : []);
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);

  // Mirrors the store's TaskBoardSummary: ready = todo with no unresolved deps; blocked = blocked status or unfinished with unresolved deps.
  function summarizeTasks(tasks) {
    const byId = new Map(tasks.map((t) => [String(t.id).toLowerCase(), t]));
    const unresolved = new Map();
    const counts = { todo: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0 };
    const readyIds = [];
    const blockedIds = [];
    for (const t of tasks) {
      const deps = list(t.blockedBy).filter((d) => {
        const dep = byId.get(d.toLowerCase());
        return dep && (dep.status !== "done" || ((dep.reviewers?.length || dep.revision) && !dep.verified));
      });
      unresolved.set(t.id, deps);
      if (counts[t.status] != null) counts[t.status] += 1;
      if (t.status === "todo" && deps.length === 0) readyIds.push(t.id);
      if (t.status === "blocked" || (t.status !== "done" && deps.length > 0)) blockedIds.push(t.id);
    }
    return { total: tasks.length, counts, readyIds, blockedIds, byId, unresolved };
  }

  function matches(task, ctx, summary) {
    const s = ctx.state;
    const people = [...list(task.assignees), ...list(task.reviewers)];
    if (s.kanbanMember !== "all" && !people.includes(s.kanbanMember)) return false;
    if (s.kanbanWorkstream !== "all" && task.workstream !== s.kanbanWorkstream) return false;
    if (s.kanbanReadyOnly && !summary.readyIds.includes(task.id)) return false;
    const q = s.kanbanQuery.trim().toLowerCase();
    if (!q) return true;
    const hay = [task.id, task.title, task.description, task.workstream, ...list(task.owns), ...people];
    return hay.some((v) => String(v || "").toLowerCase().includes(q));
  }

  const lower = (v) => String(v || "").toLowerCase();
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  // Posts grouped by lowercase taskId, oldest first.
  function postsByTask(ctx) {
    const raw = Array.isArray(ctx.posts) ? ctx.posts : Array.isArray(ctx.session?.posts) ? ctx.session.posts : [];
    const map = new Map();
    for (const p of raw) {
      if (!p || typeof p.taskId !== "string" || !p.taskId) continue;
      const k = lower(p.taskId);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(p);
    }
    for (const arr of map.values()) arr.sort((a, b) => (a.seq || 0) - (b.seq || 0));
    return map;
  }

  function memberState(ctx, name) {
    const m = ctx.membersMap.get(name);
    if (!m) return "waiting";
    const st = ctx.normState(m.state);
    return ctx.blockedSet.has(name) && !ctx.isRetired(st) ? "blocked" : st;
  }

  // Enter/Space activate a div[role=button]; ignore keys bubbling up from nested buttons and links.
  function makeActivatable(node, fn) {
    node.addEventListener("click", fn);
    node.addEventListener("keydown", (e) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      fn();
    });
  }

  function miniWolf(ctx, name) {
    const m = ctx.membersMap.get(name);
    const st = memberState(ctx, name);
    const label = ctx.displayName(name, m?.role);
    const btn = ctx.el("button", `kb-mini-wolf is-${st}`, null, { type: "button", title: `@${label} (${m ? st : "not in roster"})`, "aria-label": `Inspect @${label}` });
    btn.append(ctx.createWolfSvg(name, m?.role, st, 22, 17), ctx.el("span", `kb-state-dot is-${st}`, null, { "aria-hidden": "true" }));
    btn.addEventListener("click", (e) => { e.stopPropagation(); ctx.toggleMember(name); });
    return btn;
  }

  function buildCard(task, ctx, summary, linked) {
    const { el } = ctx;
    const unresolved = task.status === "done" ? [] : summary.unresolved.get(task.id) || [];
    const isFlash = ctx.state.flashTaskId && lower(ctx.state.flashTaskId) === lower(task.id);
    const isSelected = ctx.state.selectedTaskId && lower(ctx.state.selectedTaskId) === lower(task.id);
    const card = el("article", `kb-card is-${task.status}${task.priority === "urgent" ? " is-urgent" : ""}${isFlash ? " is-flash" : ""}${isSelected ? " is-selected" : ""}`, null, {
      id: `task-${task.id}`, role: "button", tabindex: "0", "aria-label": `${task.id} ${task.title || ""}`,
    });
    makeActivatable(card, () => ctx.openTask?.(task.id));

    const head = el("div", "kb-card-head");
    head.appendChild(el("span", "kb-id", task.id));
    if (task.priority === "high" || task.priority === "urgent") head.appendChild(el("span", `kb-priority is-${task.priority}`, task.priority));
    if (task.workstream) head.appendChild(el("span", "kb-workstream", task.workstream, { title: `Workstream ${task.workstream}` }));
    if (unresolved.length > 0) head.appendChild(el("span", "kb-ready kb-blocked-pill", `Blocked (${unresolved.length})`, { title: `Waiting on ${unresolved.join(", ")}` }));
    else if (task.status === "todo") head.appendChild(el("span", "kb-ready is-ready", "Ready"));
    card.appendChild(head);

    card.appendChild(el("h4", "kb-title", task.title || task.id, { title: task.title || task.id }));

    const foot = el("div", "kb-card-foot");
    const assignees = list(task.assignees);
    const stack = el("div", "kb-wolf-stack", null, { "aria-label": "Assignees" });
    if (assignees.length === 0) stack.appendChild(el("span", "kb-unassigned", "Unassigned"));
    for (const name of assignees.slice(0, 3)) stack.appendChild(miniWolf(ctx, name));
    if (assignees.length > 3) stack.appendChild(el("span", "kb-more", `+${assignees.length - 3}`, { title: assignees.slice(3).map((n) => `@${n}`).join("\n") }));
    foot.appendChild(stack);

    const meta = el("div", "kb-card-meta");
    const reviewers = list(task.reviewers);
    const owns = list(task.owns);
    if (reviewers.length > 0) meta.appendChild(el("span", "meta-mono", `${reviewers.length} rev`, { title: `Reviewers: ${reviewers.map((n) => `@${n}`).join(", ")}` }));
    if (owns.length > 0) meta.appendChild(el("span", "meta-mono", plural(owns.length, "file"), { title: owns.join("\n") }));
    if (linked.length > 0) meta.appendChild(el("span", "meta-mono", plural(linked.length, "post"), { title: `Linked posts ${linked.map((p) => `#${p.seq}`).join(" ")}` }));
    else if (typeof task.lastPostSeq === "number" && task.lastPostSeq > 0) meta.appendChild(el("span", "meta-mono", `#${task.lastPostSeq}`, { title: "Latest linked post" }));
    foot.appendChild(meta);
    card.appendChild(foot);
    return card;
  }

  function depButton(ctx, id, dep) {
    const st = dep ? dep.status : "todo";
    const btn = ctx.el("button", `drawer-dep is-${st}`, null, { type: "button", title: dep ? `${dep.id}: ${dep.title || ""} (${STATUS_LABELS[st] || st})` : `${id} not found` });
    btn.append(ctx.el("span", `task-dot is-${st}`, null, { "aria-hidden": "true" }), ctx.el("span", "kb-id", dep ? dep.id : id), ctx.el("span", "drawer-dep-title", dep ? dep.title || "" : "not found"));
    if (dep) btn.addEventListener("click", () => ctx.openTask(dep.id));
    return btn;
  }

  function personCard(ctx, name) {
    const { el } = ctx;
    const m = ctx.membersMap.get(name);
    const st = memberState(ctx, name);
    const label = ctx.displayName(name, m?.role);
    const row = el("div", `drawer-person is-${st}`);
    const main = el("button", "drawer-person-main", null, { type: "button", title: `Inspect @${label}` });
    const info = el("span", "drawer-person-info");
    info.appendChild(el("span", "drawer-person-name", `@${label}`));
    const sub = m ? ctx.memberSubline?.(m, m.role) : null;
    if (sub) info.appendChild(sub);
    else if (!m) info.appendChild(el("span", "member-subline", "not in roster"));
    main.append(ctx.createWolfSvg(name, m?.role, st, 32, 24), info, ctx.stateBadge ? ctx.stateBadge(st) : el("span", `state-badge is-${st}`, st));
    main.addEventListener("click", () => (ctx.selectMember || ctx.toggleMember)(name));
    row.appendChild(main);
    const deepLink = m ? ctx.toT3CodeDeepLink?.(m.threadLink) : null;
    if (deepLink) row.appendChild(el("a", "btn-chip is-small is-open-chat", "Open chat", { href: deepLink, title: `Open ${label} chat in T3 Code` }));
    return row;
  }

  function drawerSection(ctx, title, count) {
    const sec = ctx.el("section", "drawer-section");
    sec.appendChild(ctx.el("h3", "drawer-label", count == null ? title : `${title} ${count}`));
    return sec;
  }

  // Slide-over card detail; rebuilt on every render so it stays live with SSE updates.
  function renderTaskDetail(drawerRoot, ctx) {
    drawerRoot.replaceChildren();
    const id = ctx.state.selectedTaskId;
    if (!id) return;
    const tasks = getTasks(ctx.session);
    const task = tasks.find((t) => lower(t.id) === lower(id));
    if (!task) return;
    const { el } = ctx;
    const summary = summarizeTasks(tasks);
    const linked = postsByTask(ctx).get(lower(task.id)) || [];

    const backdrop = el("div", "task-drawer-backdrop");
    backdrop.addEventListener("click", () => ctx.closeTask());
    const drawer = el("aside", "task-drawer", null, { role: "dialog", "aria-modal": "true", "aria-labelledby": "task-drawer-title" });
    drawer.addEventListener("click", (e) => e.stopPropagation());

    const head = el("header", "drawer-head");
    const badges = el("div", "drawer-badges");
    badges.append(el("span", "kb-id", task.id), el("span", `kb-status-pill is-${task.status}`, STATUS_LABELS[task.status] || task.status));
    if (task.priority === "high" || task.priority === "urgent") badges.appendChild(el("span", `kb-priority is-${task.priority}`, task.priority));
    if (task.workstream) badges.appendChild(el("span", "kb-workstream", task.workstream));
    const actions = el("div", "drawer-actions");
    if (ctx.state.tab !== "kanban") {
      const locate = el("button", "btn-chip is-small", "Locate in Kanban", { type: "button" });
      locate.addEventListener("click", () => ctx.locateTaskInKanban(task.id));
      actions.appendChild(locate);
    }
    if (linked.length > 0) {
      const filter = el("button", "btn-chip is-small", "Filter Board", { type: "button", title: `Show only posts linked to ${task.id}` });
      filter.addEventListener("click", () => ctx.filterBoardByTask(task.id));
      actions.appendChild(filter);
    }
    const close = el("button", "btn-chip is-small is-ghost drawer-close", "x", { type: "button", "aria-label": "Close card details" });
    close.addEventListener("click", () => ctx.closeTask());
    actions.appendChild(close);
    head.append(badges, actions);
    drawer.appendChild(head);

    const body = el("div", "drawer-body");
    body.appendChild(el("h2", "drawer-title", task.title || task.id, { id: "task-drawer-title" }));
    const metaBits = [];
    if (task.createdBy) metaBits.push(`created by @${ctx.displayName(task.createdBy)}`);
    const rel = ctx.formatRelative(task.updatedAt || task.createdAt);
    if (rel) metaBits.push(`updated ${rel}`);
    if (metaBits.length) body.appendChild(el("div", "meta-mono drawer-meta", metaBits.join(" | ")));

    if (task.description) body.appendChild(ctx.buildMessageBody(task.description, true));
    else body.appendChild(el("p", "drawer-empty", "No description."));

    const assignees = list(task.assignees);
    const reviewers = list(task.reviewers);
    const people = drawerSection(ctx, "Assignees", assignees.length);
    if (assignees.length === 0) people.appendChild(el("p", "drawer-empty", "Unassigned"));
    for (const n of assignees) people.appendChild(personCard(ctx, n));
    body.appendChild(people);
    if (reviewers.length > 0) {
      const rev = drawerSection(ctx, "Reviewers", reviewers.length);
      for (const n of reviewers) rev.appendChild(personCard(ctx, n));
      body.appendChild(rev);
    }

    const blockedBy = list(task.blockedBy);
    const unblocks = tasks.filter((t) => list(t.blockedBy).some((d) => lower(d) === lower(task.id)));
    if (blockedBy.length > 0 || unblocks.length > 0) {
      const deps = drawerSection(ctx, "Dependencies");
      if (blockedBy.length > 0) {
        deps.appendChild(el("div", "drawer-sublabel", "Blocked by"));
        const row = el("div", "drawer-deps");
        for (const d of blockedBy) row.appendChild(depButton(ctx, d, summary.byId.get(lower(d))));
        deps.appendChild(row);
      }
      if (unblocks.length > 0) {
        deps.appendChild(el("div", "drawer-sublabel", "Blocks"));
        const row = el("div", "drawer-deps");
        for (const t of unblocks) row.appendChild(depButton(ctx, t.id, t));
        deps.appendChild(row);
      }
      body.appendChild(deps);
    }

    const owns = list(task.owns);
    if (owns.length > 0) {
      const sec = drawerSection(ctx, "Owned files", owns.length);
      const chips = el("div", "chip-row");
      for (const f of owns) chips.appendChild(el("code", "meta-chip is-file", f, { title: f }));
      sec.appendChild(chips);
      body.appendChild(sec);
    }

    const union = (key) => [...new Set(linked.flatMap((p) => list(p[key])))];
    const handoff = ctx.buildHandoffCard?.({ files: union("files"), checks: union("checks"), contracts: union("contracts") });
    if (handoff) {
      const sec = drawerSection(ctx, "Handoff artifacts");
      sec.appendChild(handoff);
      body.appendChild(sec);
    }

    const activity = drawerSection(ctx, "Posts", linked.length);
    if (linked.length === 0) activity.appendChild(el("p", "drawer-empty", `No board posts linked to ${task.id} yet.`));
    for (const p of linked) {
      const m = ctx.membersMap.get(p.agent);
      const st = m ? memberState(ctx, p.agent) : "waiting";
      const item = el("article", `drawer-post is-kind-${p.kind || "message"}`);
      const ph = el("div", "drawer-post-head");
      ph.append(ctx.createWolfSvg(p.agent, m?.role, st, 28, 21), el("span", "drawer-post-agent", `@${ctx.displayName(p.agent, m?.role)}`));
      if (ctx.KIND_LABELS?.[p.kind]) ph.appendChild(el("span", `kind-badge is-${p.kind}`, ctx.KIND_LABELS[p.kind]));
      if (p.taskStatus) ph.appendChild(el("span", `kb-status-pill is-${p.taskStatus}`, STATUS_LABELS[p.taskStatus] || p.taskStatus));
      const time = ctx.formatClock ? ctx.formatClock(p.time) : "";
      if (time) ph.appendChild(el("span", "meta-mono drawer-post-time", time, { title: String(p.time || "") }));
      const seq = el("button", "seq-btn", `#${p.seq}`, { type: "button", title: `Jump to #${p.seq} in Board` });
      seq.addEventListener("click", () => ctx.jumpToPost(p.seq));
      ph.appendChild(seq);
      item.append(ph, ctx.buildMessageBody(p.text, true));
      const shot = p.screenshot && ctx.buildScreenshot ? ctx.buildScreenshot(p) : null;
      if (shot) item.appendChild(shot);
      activity.appendChild(item);
    }
    body.appendChild(activity);

    drawer.appendChild(body);
    backdrop.appendChild(drawer);
    drawerRoot.appendChild(backdrop);
  }

  function buildSelect(ctx, label, value, options, onChange) {
    const sel = ctx.el("select", "speed-select kb-select", null, { "aria-label": label });
    for (const [v, text] of options) sel.appendChild(ctx.el("option", "", text, { value: v }));
    sel.value = value;
    sel.addEventListener("change", () => onChange(sel.value));
    return sel;
  }

  function renderKanban(container, ctx) {
    const { el, state } = ctx;
    const tasks = getTasks(ctx.session);
    const summary = summarizeTasks(tasks);

    if (tasks.length === 0) {
      state.flashTaskId = null;
      const empty = el("div", "empty kb-empty");
      empty.appendChild(ctx.createWolfSvg("alpha", "alpha", "waiting", 64, 48));
      const msg = el("div", "");
      msg.append(document.createTextNode("No Kanban cards yet. alpha or any worker can add cards with "), el("code", "meta-chip", "pack_task"), document.createTextNode("."));
      empty.appendChild(msg);
      container.appendChild(empty);
      return;
    }

    // Make sure a jump target is visible even if the current filters hide it.
    const flashId = state.flashTaskId ? String(state.flashTaskId).toLowerCase() : null;
    const target = flashId ? summary.byId.get(flashId) : null;
    if (target && !matches(target, ctx, summary)) {
      state.kanbanQuery = "";
      state.kanbanMember = "all";
      state.kanbanWorkstream = "all";
      state.kanbanReadyOnly = false;
    }

    const people = new Set(ctx.membersMap.keys());
    const streams = new Set();
    for (const t of tasks) {
      for (const n of [...list(t.assignees), ...list(t.reviewers)]) people.add(n);
      if (t.workstream) streams.add(t.workstream);
    }
    if (state.kanbanMember !== "all" && !people.has(state.kanbanMember)) state.kanbanMember = "all";
    if (state.kanbanWorkstream !== "all" && !streams.has(state.kanbanWorkstream)) state.kanbanWorkstream = "all";

    // Toolbar
    const toolbar = el("div", "kb-toolbar");
    const searchRow = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search cards, files, members", value: state.kanbanQuery, "aria-label": "Search Kanban cards" });
    wrap.append(ctx.createSearchSvg(), input);
    searchRow.appendChild(wrap);
    toolbar.appendChild(searchRow);

    const controls = el("div", "kb-controls");
    const memberOpts = [["all", "All members"], ...Array.from(people).sort().map((n) => [n, `@${ctx.displayName(n, ctx.membersMap.get(n)?.role)}`])];
    const streamOpts = [["all", "All workstreams"], ...Array.from(streams).sort().map((w) => [w, w])];
    controls.append(
      buildSelect(ctx, "Filter by member", state.kanbanMember, memberOpts, (v) => { state.kanbanMember = v; fill(); }),
      buildSelect(ctx, "Filter by workstream", state.kanbanWorkstream, streamOpts, (v) => { state.kanbanWorkstream = v; fill(); }),
    );
    const readyBtn = el("button", `toggle-btn${state.kanbanReadyOnly ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(state.kanbanReadyOnly) });
    const track = el("span", "toggle-track");
    track.appendChild(el("span", "toggle-thumb"));
    readyBtn.append(track, document.createTextNode("Ready only"));
    readyBtn.addEventListener("click", () => {
      state.kanbanReadyOnly = !state.kanbanReadyOnly;
      readyBtn.classList.toggle("is-on", state.kanbanReadyOnly);
      readyBtn.setAttribute("aria-pressed", String(state.kanbanReadyOnly));
      fill();
    });
    controls.appendChild(readyBtn);

    const chips = el("div", "kb-summary");
    const blockedN = summary.blockedIds.length;
    // Zero counts are noise; Done always shows as the progress anchor.
    for (const [n, text, cls] of [
      [summary.readyIds.length, `${summary.readyIds.length} ready`, "is-ready"],
      [summary.counts.in_progress, `${summary.counts.in_progress} in progress`, "is-working"],
      [summary.counts.in_review, `${summary.counts.in_review} in review`, "is-review"],
      [blockedN, `${blockedN} blocked`, "is-blocked"],
      [summary.total, `${summary.counts.done}/${summary.total} done`, "is-done"],
    ]) if (n > 0) chips.appendChild(el("span", `kb-stat ${cls}`, text));
    controls.appendChild(chips);
    toolbar.appendChild(controls);
    container.appendChild(toolbar);

    const board = el("div", "kb-board");
    container.appendChild(board);

    const linkedByTask = postsByTask(ctx);
    function fill() {
      board.replaceChildren();
      const visible = tasks.filter((t) => matches(t, ctx, summary));
      let flashNode = null;
      for (const [status, label] of COLUMNS) {
        const cards = visible.filter((t) => t.status === status);
        const col = el("section", `kb-col is-${status}`, null, { "aria-label": `${label} column` });
        const head = el("header", "kb-col-head");
        head.append(el("span", "kb-col-accent", null, { "aria-hidden": "true" }), el("span", "kb-col-title", label), el("span", "tab-count kb-col-count", String(cards.length)));
        col.appendChild(head);
        const body = el("div", "kb-col-body");
        if (cards.length === 0) body.appendChild(el("div", "kb-col-empty", "No cards"));
        for (const t of cards) {
          const node = buildCard(t, ctx, summary, linkedByTask.get(lower(t.id)) || []);
          if (node.classList.contains("is-flash")) flashNode = node;
          body.appendChild(node);
        }
        col.appendChild(body);
        board.appendChild(col);
      }
      if (visible.length === 0) board.appendChild(el("div", "empty kb-nomatch", "No cards match these filters."));
      state.flashTaskId = null; // unknown or deleted ids must not fire later
      if (flashNode) {
        requestAnimationFrame(() => flashNode.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" }));
      }
    }

    input.addEventListener("input", () => { state.kanbanQuery = input.value; fill(); });
    fill();
  }

  window.PackKanban = { renderKanban, renderTaskDetail, summarizeTasks, STATUS_LABELS };
})();
