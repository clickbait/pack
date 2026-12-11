(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const T3_THREAD_RE = /^t3-thread:\/\/v2\/([A-Za-z0-9._-]+)\/((?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)$/;
  const T3_CODE_RE = /^t3code:\/\/threads\/([A-Za-z0-9._-]+)\/((?:[A-Za-z0-9:._-]|%[0-9A-Fa-f]{2})+)$/;
  const UNSAFE_PCT_RE = /%(?:00|2e|2f|5c)/i;

  // 24x16 fallback side-profile pixel-art wolf poses (D=dark, M=coat, L=light, W=white, N=nose/paws, E=eye, I=inner ear, S/H=alpha ridge)
  const POSES = {
    workingA: {
      y0: 1,
      rows: "...................MN...|.............D.D..MWN...|............DIIDIMMW....|.............DIMNEML....|............DMMMLLL.....|.....DDDDDDDMMWWLLL.....|...DDMMMMMMMMMWWLLM.....|..DMMMDMMMMMMMWWLL......|.DMMLD.DMMMMMMLLL.......|.WLLD..DMMDS.SDMD.......|.......DM.DS.S.DM.......|.......DM..S.S..M.......|.......DM..S.S..M.......|.......NN..N.N..NN......".split("|"),
    },
    workingB: {
      y0: 0,
      rows: "...................MN...|.............D.D..MWN...|............DIIDIMMW....|.............DIMNEML....|............DMMMLLL.....|.....DDDDDDDMMWWLLL.....|...DDMMMMMMMMMWWLLM.....|..DMMMDMMMMMMMWWLL......|.DMMLD.DMMMMMMLLL.......|.WLLD..DMMDS.SDMD.......|.......DM.DS.S.DM.......|.......DM..S.S..M.......|.......DM..S.S..M.......|.......DM..S.S..M.......|.......NN..N.N..NN......".split("|"),
    },
    waiting: {
      y0: 2,
      rows: "..............D.D.......|.............DIIDD......|.............DMMMMD.....|............DMMNEMMMN...|............DMLMMWWWN...|.....DDDDDDDDMLLLLWW....|...DDMMMMMMMMWWLLLM.....|..DMMMDMMMMMMWWLLD......|.DMMLD.DMMMMMLLLD.......|.WLLD..DMMDS.SDMD.......|.......DM.DS.S.DM.......|.......DM..S.S.DM.......|.......NN..N.N.NN.......".split("|"),
    },
    done: {
      y0: 8,
      rows: "..............D.D.......|.............DIIDD......|.....DDDDD..DMMMMD......|...DDMMMMMDDMMNNMMMMN...|..DMMMMMMMMMLMMWWWWWN...|.DMMLDMMLLWWWWLLLLMMD...|..DDDLLLLLLLLDDDMMNNN...".split("|"),
    },
  };

  const ALPHA_RIDGE = {
    working: ".....SHHHHHHHHHHHHS.....",
    waiting: ".....SHHHHHHHHHHHHHHHS..",
    done: ".SHHHHHHHHHHHHHHHHHHHHS.",
  };

  const WAVE_GROUPS = [
    ["wave-1", [[21, 0], [21, 1]]],
    ["wave-2", [[22, 0], [22, 1], [22, 2]]],
    ["wave-3", [[23, 0], [23, 1], [23, 2], [23, 3]]],
  ];

  const ALPHA_COAT = { M: "#9098a4", L: "#cdd3dc", W: "#f1f4f8", D: "#646b77", N: "#1c2026", E: "#f5c249", I: "#e0a23a", V: "#f7cf6b", S: "#434954", H: "#556176" };
  const USER_COAT = { M: "#9aa2ae", L: "#d4dae2", W: "#f4f6f8", D: "#6d7582", N: "#1c2026", E: "#fcd34d", I: "#e3aa46", V: "#cbd5e1", S: "#4b525e" };
  const DISMISSED_COAT = { M: "#4c535f", L: "#656d7a", W: "#7e8794", D: "#3a404a", N: "#1b1e24", E: "#88919e", I: "#58606c", V: "#656d7a", S: "#2b3038", H: "#4c535f" };
  const WORKER_COATS = [
    { M: "#adb6c2", L: "#dae0e8", W: "#f6f8fa", D: "#788290", N: "#1c2026", E: "#7dd3fc", I: "#e0b058", V: "#bae6fd", S: "#525a66" },
    { M: "#b87145", L: "#e0ac82", W: "#f7e3cf", D: "#864e2f", N: "#1e120c", E: "#fde047", I: "#f0b452", V: "#fdba74", S: "#5c3520" },
    { M: "#7695b5", L: "#b7cde2", W: "#e7f1fa", D: "#4f6985", N: "#131b24", E: "#7dd3fc", I: "#dfae58", V: "#7dd3fc", S: "#324559" },
    { M: "#749170", L: "#adc4a8", W: "#dfeade", D: "#50694e", N: "#141b14", E: "#fbbf24", I: "#deb050", V: "#bbf7d0", S: "#344533" },
    { M: "#b8ad8e", L: "#ded5bc", W: "#f6f1e4", D: "#877d64", N: "#1f1d16", E: "#f59e0b", I: "#e3aa49", V: "#e7dcc0", S: "#5c5543" },
    { M: "#716cb0", L: "#a6a2d6", W: "#dcdaf5", D: "#4e4985", N: "#141226", E: "#fde047", I: "#e0ab52", V: "#a5b4fc", S: "#332f5c" },
    { M: "#5b6578", L: "#98a4b8", W: "#d6dee8", D: "#3c4454", N: "#101218", E: "#fbbf24", I: "#d99b38", V: "#94a3b8", S: "#262b35" },
    { M: "#9c8270", L: "#cbb6a5", W: "#ede0d4", D: "#735d50", N: "#1d1613", E: "#fcd34d", I: "#dfa34d", V: "#d6bfae", S: "#4e3f37" },
  ];

  const state = {
    sessions: [],
    activeSessionId: null,
    selectedSessionId: null,
    session: null,
    tab: "overview",
    graphView: "pack",
    scrubSeq: null,
    playing: false,
    playTimer: null,
    playSpeed: 1,
    hideInactive: false,
    expandedTerritories: new Set(),
    boardVisibleLimit: 80,
    expandAll: false,
    tasksOpen: true,
    decisionsOpen: true,
    showAllTasks: false,
    openThreads: new Set(),
    threadsInitFor: null,
    retiredOpen: true,
    boardQuery: "",
    boardChannel: "all",
    boardKind: "all",
    memberQuery: "",
    selectedMember: null,
    flashSeq: null,
    kanbanQuery: "",
    kanbanMember: "all",
    kanbanWorkstream: "all",
    kanbanReadyOnly: false,
    flashTaskId: null,
    selectedTaskId: null,
    boardTaskFilter: null,
    overviewTaskFilter: "all",
    zoom: 1,
    panX: 0,
    panY: 0,
    graphFilter: "all",
    hoveredMember: null,
    sseConnected: false,
    hasConnectedOnce: false,
  };

  const dom = {
    brandEmblem: document.getElementById("brand-emblem"),
    sessionTitle: document.getElementById("session-title"),
    sessionStatus: document.getElementById("session-status-pill"),
    sessionSelect: document.getElementById("session-select"),
    telemetry: document.getElementById("topbar-telemetry"),
    sseStatus: document.getElementById("sse-status"),
    sseLabel: document.getElementById("sse-label"),
    boardCount: document.getElementById("tab-board-count"),
    boardAlert: document.getElementById("tab-board-alert"),
    membersCount: document.getElementById("tab-members-count"),
    kanbanCount: document.getElementById("tab-kanban-count"),
    toolsCount: document.getElementById("tab-tools-count"),
    kanbanAlert: document.getElementById("tab-kanban-alert"),
    tabs: Array.from(document.querySelectorAll(".tab")),
    view: document.getElementById("view"),
    drawerRoot: document.getElementById("drawer-root"),
  };

  // DOM & formatting utilities
  const el = (tag, cls, text, attrs) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    return n;
  };
  const svgEl = (tag, attrs = {}) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    return n;
  };
  const hashStr = (str) => {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const isAlpha = (name, role) => /^(alpha|coordinator)$/.test(String(name || "").trim().toLowerCase()) || /^(alpha|coordinator|lead)$/.test(String(role || "").trim().toLowerCase());
  const displayName = (name, role) => {
    const n = String(name || "").trim();
    return n.toLowerCase() === "coordinator" ? "alpha" : (n || (isAlpha(name, role) ? "alpha" : "member"));
  };
  function toT3CodeDeepLink(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    const fromThread = T3_THREAD_RE.exec(trimmed);
    const m = fromThread || T3_CODE_RE.exec(trimmed);
    if (!m) return null;
    const [, envId, threadId] = m;
    if (envId.includes("..") || envId.includes("\0")) return null;
    let cur = threadId;
    let safe = false;
    for (let i = 0; i < 4; i += 1) {
      if (cur.includes("..") || cur.includes("\0") || cur.includes("/") || cur.includes("\\") || UNSAFE_PCT_RE.test(cur)) return null;
      let next;
      try { next = decodeURIComponent(cur); } catch { return null; }
      if (next === cur) { safe = true; break; }
      cur = next;
    }
    if (!safe) return null;
    const encodedThreadId = fromThread || threadId.includes(":") ? encodeURIComponent(threadId) : threadId;
    return `t3code://threads/${envId}/${encodedThreadId}`;
  }
  // CSP img-src is 'self' data: and the hub serves no screenshot files, so only data:image URLs can render.
  const safeImageSrc = (raw) => (typeof raw === "string" && /^data:image\//.test(raw.trim()) ? raw.trim() : null);
  const normState = (raw) => (/^(working|waiting|done|dismissed)$/.test(String(raw || "").toLowerCase()) ? String(raw).toLowerCase() : "waiting");
  const isRetired = (st) => st === "done" || st === "dismissed";
  const truncate = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

  const getCoat = (name, role) => {
    if (isAlpha(name, role)) return { coat: ALPHA_COAT, alpha: true };
    const clean = String(name || "").trim().toLowerCase();
    return clean === "user" || clean === "human"
      ? { coat: USER_COAT, alpha: false }
      : { coat: WORKER_COATS[hashStr(clean || "pack") % WORKER_COATS.length], alpha: false };
  };

  function copyText(text, btn) {
    const done = () => {
      const prev = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("is-copied");
      setTimeout(() => { btn.textContent = prev; btn.classList.remove("is-copied"); }, 1800);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {});
    } else {
      const ta = el("textarea", "sr-only", text);
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); done(); } catch {}
      ta.remove();
    }
  }

  function appendRows(parent, rows, y0, coat) {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      for (let x = 0; x < row.length; ) {
        const ch = row[x];
        if (ch === ".") { x += 1; continue; }
        let end = x + 1;
        while (end < row.length && row[end] === ch) end += 1;
        if (coat[ch]) parent.appendChild(svgEl("rect", { x, y: y0 + i, width: end - x, height: 1, fill: coat[ch] }));
        x = end;
      }
    }
  }

  // Prefer the shared wolves.js sprites; the local 24x16 renderer is the fallback if that module failed to load.
  function createWolfSvg(name, role, memberState, width, height, opts) {
    const api = window.PackWolves;
    if (api && typeof api.createWolfSvg === "function") {
      try { return api.createWolfSvg(name, role, memberState, width, height, opts || {}); } catch {}
    }
    return fallbackWolfSvg(name, role, memberState === "blocked" ? "waiting" : memberState, width, height);
  }

  function createEmblemSvg(size) {
    const api = window.PackWolves;
    if (api && typeof api.createEmblemSvg === "function") {
      try { return api.createEmblemSvg(size); } catch {}
    }
    const svg = fallbackWolfSvg("alpha", "alpha", "waiting", size, Math.round(size * 0.67));
    svg.classList.add("wolf-emblem");
    return svg;
  }

  function fallbackWolfSvg(name, role, memberState, width, height) {
    const { coat: baseCoat, alpha } = getCoat(name, role);
    const st = normState(memberState);
    const coat = st === "dismissed" ? DISMISSED_COAT : baseCoat;
    const poseKey = st === "working" ? "working" : (st === "done" || st === "dismissed") ? "done" : "waiting";
    const svg = svgEl("svg", {
      class: st === "dismissed" ? "pixel-wolf wolf-dismissed" : "pixel-wolf",
      viewBox: "0 0 24 16",
      width,
      height,
      "shape-rendering": "crispEdges",
      "aria-hidden": "true",
    });

    if (st === "working") {
      for (const [cls, pose] of [["wolf-frame-a", POSES.workingA], ["wolf-frame-b", POSES.workingB]]) {
        const g = svgEl("g", { class: cls });
        appendRows(g, pose.rows, pose.y0, coat);
        svg.appendChild(g);
      }
      for (const [cls, pts] of WAVE_GROUPS) {
        const gw = svgEl("g", { class: cls });
        for (const [wx, wy] of pts) gw.appendChild(svgEl("rect", { x: wx, y: wy, width: 1, height: 1, fill: coat.V }));
        svg.appendChild(gw);
      }
    } else {
      const pose = poseKey === "done" ? POSES.done : POSES.waiting;
      appendRows(svg, pose.rows, pose.y0, coat);
    }
    if (alpha) appendRows(svg, [ALPHA_RIDGE[poseKey]], 15, coat);
    return svg;
  }

  function createStatusSlot(st, useDotOnly = false) {
    const slot = el("span", "status-slot", null, { "aria-hidden": "true" });
    if (st === "blocked") {
      const s = svgEl("svg", { class: "status-icon is-blocked", viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" });
      s.append(
        svgEl("circle", { cx: 8, cy: 8, r: 6.5, fill: "rgba(239,68,68,0.14)", stroke: "#ef4444", "stroke-width": 1.2 }),
        svgEl("path", { d: "M8 4.6V8.8M8 11.1V11.2", fill: "none", stroke: "#ef4444", "stroke-width": 1.6, "stroke-linecap": "round" }),
      );
      slot.appendChild(s);
    } else if (!useDotOnly && (st === "done" || st === "dismissed")) {
      const s = svgEl("svg", { class: "status-icon", viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" });
      s.append(
        svgEl("circle", { cx: 8, cy: 8, r: 6.5, fill: "rgba(52,211,153,0.14)", stroke: "#34d399", "stroke-width": 1.2 }),
        svgEl("path", { d: "M5.2 8.2L7.1 10.1L11 6", fill: "none", stroke: "#34d399", "stroke-width": 1.4, "stroke-linecap": "round", "stroke-linejoin": "round" }),
      );
      slot.appendChild(s);
    } else {
      slot.appendChild(el("span", `status-dot${st === "done" ? " is-done" : st === "working" ? " is-working" : ""}`));
    }
    return slot;
  }

  function createSearchSvg() {
    const s = svgEl("svg", { class: "search-icon", viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true" });
    s.append(
      svgEl("circle", { cx: 7, cy: 7, r: 4.5, fill: "none", stroke: "currentColor", "stroke-width": 1.4 }),
      svgEl("path", { d: "M10.5 10.5L13.5 13.5", stroke: "currentColor", "stroke-width": 1.4, "stroke-linecap": "round" }),
    );
    return s;
  }

  function createProgressSvg(done, total) {
    const pct = total > 0 ? Math.round((done / total) * 44) : 0;
    const s = svgEl("svg", { class: "progress-svg", viewBox: "0 0 44 4", width: 44, height: 4, "aria-hidden": "true" });
    s.append(
      svgEl("rect", { x: 0, y: 0, width: 44, height: 4, rx: 2, fill: "rgba(255,255,255,0.08)" }),
      svgEl("rect", { x: 0, y: 0, width: pct, height: 4, rx: 2, fill: done === total && total > 0 ? "#34d399" : "#d4a052" }),
    );
    return s;
  }

  function formatClock(raw) {
    if (!raw) return "";
    const d = new Date(String(raw));
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "0m";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m`;
    const h = Math.floor(min / 60);
    const rem = min % 60;
    return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  }

  // Session data helpers
  function getMembers(session) {
    if (!session?.members) return [];
    const list = Array.isArray(session.members) ? session.members.slice() : Object.values(session.members);
    const order = { working: 0, waiting: 1, done: 2, dismissed: 3 };
    return list.sort((a, b) => {
      const aa = isAlpha(a.name, a.role);
      const ba = isAlpha(b.name, b.role);
      if (aa !== ba) return aa ? -1 : 1;
      const diff = (order[normState(a.state)] ?? 9) - (order[normState(b.state)] ?? 9);
      return diff !== 0 ? diff : String(a.name || "").localeCompare(String(b.name || ""));
    });
  }

  const getMembersMap = (s) => new Map(getMembers(s).filter((m) => m?.name).map((m) => [m.name, m]));
  const getPosts = (s) => (Array.isArray(s?.posts) ? s.posts.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)) : []);

  function getChannels(session) {
    const map = new Map();
    const raw = session?.channels ? (Array.isArray(session.channels) ? session.channels : Object.values(session.channels)) : [];
    for (const ch of raw) if (ch?.name) map.set(ch.name, ch);
    if (!map.has("main")) map.set("main", { name: "main", archived: false });
    for (const p of getPosts(session)) if (!map.has(p.channel || "main")) map.set(p.channel || "main", { name: p.channel || "main", archived: false });
    return Array.from(map.values()).sort((a, b) => (a.name === "main" ? -1 : b.name === "main" ? 1 : a.name.localeCompare(b.name)));
  }

  function getMemberTaskTitle(session, member) {
    const tasks = session?.plan?.tasks;
    if (tasks && !Array.isArray(tasks) && tasks[member.name]) {
      const val = tasks[member.name];
      return Array.isArray(val) ? String(val[0] || "Task") : String(val);
    }
    if (member.brief) {
      const first = String(member.brief).split(/\r?\n/)[0].replace(/^@[a-z0-9_-]+\s+/i, "").trim();
      if (first) return truncate(first, 84);
    }
    return member.role || "Task";
  }

  function getLatestPostBy(posts, agentName) {
    for (let i = posts.length - 1; i >= 0; i -= 1) if (posts[i].agent === agentName) return posts[i];
    return null;
  }

  // A blocker/stall stays active until a later post replies to it (replyTo) or its author posts done.
  function getActiveBlockers(session, postsUpTo) {
    const posts = postsUpTo || getPosts(session);
    const open = [];
    for (const p of posts) {
      if (p.kind === "blocker" || p.kind === "stall") open.push(p);
      if (open.length === 0) continue;
      for (let i = open.length - 1; i >= 0; i -= 1) {
        const b = open[i];
        if (p.seq > b.seq && (p.replyTo === b.seq || (p.agent === b.agent && p.kind === "done"))) open.splice(i, 1);
      }
    }
    return open;
  }
  const getActiveBlockerMembers = (session, postsUpTo) => new Set(getActiveBlockers(session, postsUpTo).map((p) => p.agent));

  const KIND_LABELS = { done: "DONE", blocker: "BLOCKED", stall: "STALL", proposal: "PROPOSAL", decision: "DECISION", review: "REVIEW", brief: "BRIEF" };
  const KIND_FILTERS = [["all", "All"], ["brief", "Briefs"], ["done", "Done"], ["blocker", "Blockers"], ["decision", "Decisions"], ["review", "Reviews"]];
  const kindMatches = (p, filter) => filter === "all" || p.kind === filter || (filter === "blocker" && p.kind === "stall") || (filter === "decision" && p.kind === "proposal");

  // Decision threads: a [proposal] opens one, replies are options, a [decision] reply closes it.
  // Standalone [decision] posts (or amendments replying to another [decision]) stand as their own entry.
  function getDecisionThreads(posts) {
    const bySeq = new Map(posts.map((p) => [p.seq, p]));
    const roots = new Set();
    const standalone = [];
    for (const p of posts) {
      if (p.kind === "proposal") roots.add(p.seq);
      else if (p.kind === "decision") {
        const parent = bySeq.get(p.replyTo);
        if (parent && parent.kind !== "decision") roots.add(parent.seq);
        else standalone.push(p);
      }
    }
    const threads = [];
    for (const seq of roots) {
      const replies = posts.filter((p) => p.replyTo === seq);
      const decision = replies.find((p) => p.kind === "decision") || null;
      threads.push({ root: bySeq.get(seq), options: replies.filter((p) => p !== decision && p.kind !== "decision"), decision });
    }
    for (const d of standalone) threads.push({ root: d, options: [], decision: d });
    return threads.sort((a, b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || (b.decision || b.root).seq - (a.decision || a.root).seq);
  }
  const oneLine = (s, n) => truncate(String(s || "").replace(/\s+/g, " ").trim(), n);
  const cleanDecisionSummary = (raw) => {
    const first = String(raw || "").split(/\r?\n/)[0].replace(/^(?:@[a-zA-Z0-9_-]+\s+|\[(?:proposal|decision)\]\s*)+/gi, "").trim();
    return oneLine(first || raw, 120);
  };

  function formatRelative(raw) {
    const t = Date.parse(String(raw || ""));
    if (!Number.isFinite(t)) return "";
    const diff = Date.now() - t;
    return diff < 45000 ? "just now" : `${formatDuration(diff)} ago`;
  }

  // Navigation away from the drawer (inspect, jump) closes it so the target is not hidden behind the backdrop.
  function selectMember(name) {
    state.selectedMember = name || null;
    if (name) state.selectedTaskId = null;
    renderView();
  }
  const toggleMember = (name) => selectMember(state.selectedMember === name ? null : name);

  function openTask(taskId) {
    state.selectedTaskId = String(taskId);
    renderView();
  }

  function closeTask() {
    state.selectedTaskId = null;
    renderView();
  }

  function filterBoardByTask(taskId) {
    state.boardTaskFilter = String(taskId);
    state.boardQuery = "";
    state.boardChannel = "all";
    state.boardKind = "all";
    state.selectedTaskId = null;
    setTab("board");
  }

  function locateTaskInKanban(taskId) {
    state.selectedTaskId = null;
    jumpToTask(taskId);
  }

  function jumpToPost(seq) {
    state.selectedTaskId = null;
    // Keep a task filter only while the target post belongs to that task.
    const target = getPosts(state.session).find((p) => p.seq === Number(seq));
    if (state.boardTaskFilter && String(target?.taskId || "").toLowerCase() !== state.boardTaskFilter.toLowerCase()) state.boardTaskFilter = null;
    state.boardQuery = "";
    state.boardChannel = "all";
    state.boardKind = "all";
    state.flashSeq = Number(seq);
    setTab("board");
  }

  function jumpToTask(taskId) {
    state.selectedTaskId = null;
    state.flashTaskId = String(taskId);
    setTab("kanban");
  }

  // Kanban summary from kanban.js; null when the session has no cards or the module failed to load.
  function getTaskSummary(session) {
    const tasks = Array.isArray(session?.tasks) ? session.tasks : [];
    const api = window.PackKanban;
    if (tasks.length === 0 || !api || typeof api.summarizeTasks !== "function") return null;
    try { return api.summarizeTasks(tasks); } catch { return null; }
  }

  // Stat cell: muted label over a tabular value. Clickable when onClick is given.
  function statCell(label, value, cls, onClick, title = "Open Kanban") {
    const n = el(onClick ? "button" : "div", `stat-cell${cls ? ` ${cls}` : ""}`, null, onClick ? { type: "button", title } : null);
    n.append(el("span", "stat-label", label), el("span", "stat-value", value));
    if (onClick) n.addEventListener("click", onClick);
    return n;
  }

  function getStateAtSeq(member, postsUpTo, isAtHead) {
    if (isAtHead) return normState(member.state);
    let lastSelf = null;
    let lastMention = 0;
    for (const p of postsUpTo) {
      if (p.agent === member.name) lastSelf = p;
      if ((Array.isArray(p.mentions) && p.mentions.includes(member.name)) || p.broadcast) lastMention = p.seq;
    }
    if (lastSelf && (lastSelf.kind === "done" || /\[done\]/i.test(lastSelf.text || ""))) return "done";
    if (lastMention > (lastSelf?.seq || 0)) return "working";
    return lastSelf ? "waiting" : "waiting";
  }

  function buildThreadsModel(session, postsUpTo, isAtHead) {
    const members = getMembers(session);
    const membersMap = getMembersMap(session);
    const workers = members.filter((m) => !isAlpha(m.name, m.role));
    const blockedSet = getActiveBlockerMembers(session, postsUpTo);

    const taskItems = workers.map((m) => {
      const st = getStateAtSeq(m, postsUpTo, isAtHead);
      const last = getLatestPostBy(postsUpTo, m.name);
      return {
        member: m,
        name: m.name,
        title: getMemberTaskTitle(session, m),
        preview: last ? oneLine(last.text, 110) : "",
        last,
        state: st,
        blocked: blockedSet.has(m.name),
        done: isRetired(st),
      };
    });
    const itemByName = new Map(taskItems.map((t) => [t.name, t]));

    const threads = [];
    const assigned = new Set();
    const rawThreads = Array.isArray(session?.plan?.threads) ? session.plan.threads : [];

    for (const rt of rawThreads) {
      const names = [...new Set([...(rt.members || []), ...(rt.tasks || [])])].filter((n) => itemByName.has(n));
      names.forEach((n) => assigned.add(n));
      const items = names.map((n) => itemByName.get(n));
      const doneCount = items.filter((i) => i.done).length;
      threads.push({
        id: rt.id || rt.name || rt.title || `thread-${threads.length}`,
        name: rt.name || "",
        title: rt.title || rt.name || rt.id || "Thread",
        goal: rt.goal || "",
        items,
        doneCount,
        total: items.length,
        allDone: items.length > 0 && doneCount === items.length,
        anyWorking: items.some((i) => i.state === "working"),
        anyBlocked: items.some((i) => i.blocked),
      });
    }

    const leftovers = taskItems.filter((t) => !assigned.has(t.name));
    if (leftovers.length > 0) {
      const doneCount = leftovers.filter((i) => i.done).length;
      threads.push({
        id: "__other__",
        title: threads.length > 0 ? "Other" : "Tasks",
        goal: "",
        items: leftovers,
        doneCount,
        total: leftovers.length,
        allDone: doneCount === leftovers.length,
        anyWorking: leftovers.some((i) => i.state === "working"),
        anyBlocked: leftovers.some((i) => i.blocked),
      });
    }

    return {
      alpha: members.find((m) => isAlpha(m.name, m.role)) || null,
      members,
      membersMap,
      taskItems,
      blockedSet,
      doneTasks: taskItems.filter((t) => t.done).length,
      totalTasks: taskItems.length,
      threads,
    };
  }

  // Safe DOM markdown-lite renderer; @member and #seq tokens become buttons when interactive.
  let memberNameSet = new Set();
  let taskIdMap = new Map();
  let taskTokenRe = null;

  // Exact-case known task IDs (longest first) become drawer buttons in plain text; paths like a/T1 or T1.ts stay text.
  function buildTaskTokenRe(tasks) {
    const ids = tasks.map((t) => String(t.id)).sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return ids.length ? new RegExp(`(?<![\\w/@#.-])(?:${ids.join("|")})(?![\\w-]|\\.\\w)`, "g") : null;
  }

  function appendPlain(parent, text, interactive) {
    let last = 0;
    if (interactive && taskTokenRe) {
      taskTokenRe.lastIndex = 0;
      let m;
      while ((m = taskTokenRe.exec(text)) !== null) {
        const t = taskIdMap.get(m[0].toLowerCase());
        if (!t) continue;
        if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
        const b = el("button", "task-token", m[0], { type: "button", title: `Open ${t.id}: ${t.title || ""}` });
        b.addEventListener("click", () => openTask(t.id));
        parent.appendChild(b);
        last = taskTokenRe.lastIndex;
      }
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function appendInlineTokens(parent, text, interactive) {
    const re = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\[(?:done|blocked|stall|proposal|decision|review|approved|changes-requested)\]|@#[a-zA-Z0-9][a-zA-Z0-9_-]*|@[a-zA-Z0-9][a-zA-Z0-9_-]*|(?<![\w/&])#\d+\b)/gi;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) appendPlain(parent, text.slice(last, m.index), interactive);
      const tok = m[0];
      if (tok.startsWith("`")) parent.appendChild(el("code", "inline-code", tok.slice(1, -1)));
      else if (tok.startsWith("**")) parent.appendChild(el("strong", "", tok.slice(2, -2)));
      else if (tok.startsWith("[")) parent.appendChild(el("span", `status-token is-${tok.slice(1, -1).toLowerCase()}`, tok.toLowerCase()));
      else if (tok.startsWith("@#")) parent.appendChild(el("span", "channel-token", tok));
      else if (tok.startsWith("#")) {
        const seq = Number(tok.slice(1));
        if (interactive) {
          const b = el("button", "seq-token", tok, { type: "button", title: `Jump to post ${tok}` });
          b.addEventListener("click", () => jumpToPost(seq));
          parent.appendChild(b);
        } else parent.appendChild(el("span", "seq-token", tok));
      } else if (interactive && memberNameSet.has(tok.slice(1))) {
        const b = el("button", "mention-token is-link", tok, { type: "button", title: `Inspect ${tok}` });
        b.addEventListener("click", () => selectMember(tok.slice(1)));
        parent.appendChild(b);
      } else parent.appendChild(el("span", "mention-token", tok));
      last = re.lastIndex;
    }
    if (last < text.length) appendPlain(parent, text.slice(last), interactive);
  }

  function buildMessageBody(rawText, interactive) {
    const body = el("div", "msg-body");
    const text = String(rawText || "").replace(/\r\n/g, "\n");
    const fenceRe = /```[a-zA-Z0-9_+-]*\n?([\s\S]*?)```/g;
    let last = 0;
    let m;

    const addProse = (chunk) => {
      const trimmed = chunk.replace(/^\n+|\n+$/g, "");
      if (!trimmed) return;
      for (const block of trimmed.split(/\n{2,}/)) {
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          const ul = el("ul");
          for (const l of lines) {
            const li = el("li");
            appendInlineTokens(li, l.replace(/^\s*[-*]\s+/, ""), interactive);
            ul.appendChild(li);
          }
          body.appendChild(ul);
        } else {
          const p = el("p");
          lines.forEach((line, idx) => {
            appendInlineTokens(p, line, interactive);
            if (idx < lines.length - 1) p.appendChild(document.createElement("br"));
          });
          body.appendChild(p);
        }
      }
    };

    while ((m = fenceRe.exec(text)) !== null) {
      if (m.index > last) addProse(text.slice(last, m.index));
      body.appendChild(el("pre", "code-block", (m[1] || "").replace(/\n$/, "")));
      last = fenceRe.lastIndex;
    }
    if (last < text.length) addProse(text.slice(last));
    return body;
  }

  function memberStateLabel(member, blockedSet) {
    const st = normState(member.state);
    return blockedSet.has(member.name) && !isRetired(st) ? "blocked" : st;
  }

  function stateBadge(st) {
    return el("span", `state-badge is-${st}`, st);
  }

  // One quiet line: role / model, full provider in the tooltip.
  function memberSubline(member, role) {
    const model = [member.provider, member.model].filter(Boolean).join(" / ");
    const text = [role, member.model || member.provider].filter(Boolean).join(" / ");
    return text ? el("span", "member-subline", text, { title: model || null }) : null;
  }

  // Kanban cards where the member is an assignee (or else a reviewer).
  function getMemberTasks(name) {
    const out = [];
    for (const t of taskIdMap.values()) {
      if (Array.isArray(t.assignees) && t.assignees.includes(name)) out.push({ t, role: "assignee" });
      else if (Array.isArray(t.reviewers) && t.reviewers.includes(name)) out.push({ t, role: "reviewer" });
    }
    return out;
  }

  function buildMemberInspector(member) {
    const session = state.session;
    const posts = getPosts(session);
    const blockedSet = getActiveBlockerMembers(session, posts);
    const st = memberStateLabel(member, blockedSet);
    const label = displayName(member.name, member.role);
    const box = el("section", `member-inspector is-${st}`, null, { "aria-label": `${label} inspector` });

    const top = el("div", "inspector-top");
    const ident = el("div", "inspector-ident");
    const tile = el("div", `inspector-wolf is-${st}`);
    tile.appendChild(createWolfSvg(member.name, member.role, st, 56, 42));
    ident.appendChild(tile);
    const info = el("div", "inspector-info");
    const line = el("div", "inspector-line");
    line.append(el("strong", "inspector-handle", `@${label}`), stateBadge(st));
    const sub = memberSubline(member, member.role);
    if (sub) line.appendChild(sub);
    info.appendChild(line);

    const meta = el("div", "inspector-sub");
    const chans = Array.isArray(member.channels) && member.channels.length ? member.channels : ["main"];
    for (const c of chans) meta.appendChild(el("span", "member-chan", `#${c}`));
    if (member.lastPostSeq > 0) meta.appendChild(el("span", "meta-mono", `last #${member.lastPostSeq}`));
    info.appendChild(meta);
    ident.appendChild(info);
    top.appendChild(ident);
    box.appendChild(top);

    const allMembers = getMembers(session);
    const reportsToName = typeof member.reportsTo === "string" && member.reportsTo.trim() ? member.reportsTo.trim() : null;
    if (reportsToName) {
      const rf = el("div", "inspector-field");
      rf.appendChild(el("span", "field-label", "Reports to"));
      const leadBtn = el("button", "btn-chip is-small", `@${reportsToName}`, { type: "button", title: `Inspect @${reportsToName}` });
      leadBtn.addEventListener("click", () => selectMember(reportsToName));
      rf.appendChild(leadBtn);
      box.appendChild(rf);
    }
    const directReports = allMembers.filter((m) => typeof m.reportsTo === "string" && m.reportsTo.toLowerCase() === String(member.name || "").toLowerCase());
    if (directReports.length) {
      const df = el("div", "inspector-field is-wrap");
      df.appendChild(el("span", "field-label", `Reports ${directReports.length}`));
      const chips = el("div", "chip-row");
      for (const dr of directReports) {
        const b = el("button", "btn-chip is-small", `@${dr.name}`, { type: "button", title: `Inspect @${dr.name}` });
        b.addEventListener("click", () => selectMember(dr.name));
        chips.appendChild(b);
      }
      df.appendChild(chips);
      box.appendChild(df);
    }

    if (typeof member.workspace === "string" && member.workspace.trim()) {
      const ws = el("div", "inspector-field");
      ws.appendChild(el("span", "field-label", "Workspace"));
      ws.appendChild(el("code", "field-path", member.workspace.trim(), { title: member.workspace.trim() }));
      const copyWs = el("button", "btn-chip is-small", "Copy", { type: "button", title: "Copy workspace path" });
      copyWs.addEventListener("click", () => copyText(member.workspace.trim(), copyWs));
      ws.appendChild(copyWs);
      box.appendChild(ws);
    }
    if (Array.isArray(member.owns) && member.owns.length) {
      const ow = el("div", "inspector-field is-wrap");
      ow.appendChild(el("span", "field-label", `Owns ${member.owns.length}`));
      const chips = el("div", "chip-row");
      for (const f of member.owns) chips.appendChild(el("code", "meta-chip is-file", f, { title: f }));
      ow.appendChild(chips);
      box.appendChild(ow);
    }
    const mine = getMemberTasks(member.name);
    if (mine.length) {
      const tf = el("div", "inspector-field is-wrap");
      tf.appendChild(el("span", "field-label", `Tasks ${mine.length}`));
      const rows = el("div", "inspector-tasks");
      for (const { t, role } of mine) {
        const r = el("button", "inspector-task", null, { type: "button", title: `Open card ${t.id}` });
        r.append(el("span", `task-dot is-${t.status}`, null, { "aria-hidden": "true" }), el("span", "kb-id", t.id), el("span", "inspector-task-title", t.title || t.id), el("span", "meta-mono", role));
        r.addEventListener("click", () => openTask(t.id));
        rows.appendChild(r);
      }
      tf.appendChild(rows);
      box.appendChild(tf);
    }

    const actions = el("div", "inspector-actions");
    const deepLink = toT3CodeDeepLink(member.threadLink);
    if (deepLink) {
      actions.appendChild(el("a", "btn-chip is-open-chat", "Open chat", { href: deepLink, title: `Open ${label} chat in T3 Code` }));
    }
    const copyVal = deepLink || (typeof member.threadId === "string" && member.threadId.trim() ? member.threadId.trim() : null);
    if (copyVal) {
      const copyBtn = el("button", "btn-chip", "Copy link", { type: "button", title: deepLink ? "Copy t3code deep link" : "Copy thread ID" });
      copyBtn.addEventListener("click", () => copyText(copyVal, copyBtn));
      actions.appendChild(copyBtn);
    }
    const focusBtn = el("button", "btn-chip", "Focus in Graph", { type: "button" });
    focusBtn.addEventListener("click", () => { state.graphView = "pack"; state.hoveredMember = member.name; setTab("graph"); });
    const mentionsBtn = el("button", "btn-chip", "View mentions", { type: "button" });
    mentionsBtn.addEventListener("click", () => { state.graphView = "mentions"; setTab("graph"); });
    const closeBtn = el("button", "btn-chip is-ghost", "Close", { type: "button" });
    closeBtn.addEventListener("click", () => selectMember(null));
    actions.append(focusBtn, mentionsBtn, closeBtn);
    box.appendChild(actions);

    const recent = posts
      .filter((p) => p.agent === member.name || (Array.isArray(p.mentions) && p.mentions.includes(member.name)))
      .slice(-5)
      .reverse();
    if (recent.length > 0) {
      const list = el("div", "inspector-recent");
      for (const p of recent) {
        const item = el("div", "inspector-item");
        const seqBtn = el("button", "seq-btn", `#${p.seq}`, { type: "button", title: "Jump to post in Board" });
        seqBtn.addEventListener("click", () => jumpToPost(p.seq));
        item.append(seqBtn);
        if (KIND_LABELS[p.kind]) item.appendChild(el("span", `kind-badge is-${p.kind}`, KIND_LABELS[p.kind]));
        item.append(el("span", "inspector-snippet", oneLine(p.text, 140)), el("span", "meta-mono", formatClock(p.time)));
        list.appendChild(item);
      }
      box.appendChild(list);
    }
    return box;
  }

  function makeWolfPill(member, st) {
    const label = displayName(member.name, member.role);
    const model = [member.provider, member.model].filter(Boolean).join(" / ");
    const deepLink = toT3CodeDeepLink(member.threadLink);
    const tip = model ? `${label} (${model})` : label;
    if (deepLink) {
      const link = el("a", `wolf-pill is-linked is-${st}`, null, { href: deepLink, title: `Open ${tip} chat in T3 Code` });
      link.append(createWolfSvg(member.name, member.role, st, 28, 21), el("span", "wolf-pill-name", label), el("span", "pill-arrow", "↗"));
      return link;
    }
    const btn = el("button", `wolf-pill is-${st}${state.selectedMember === member.name ? " is-selected" : ""}`, null, { type: "button", title: `Inspect ${tip}` });
    btn.append(createWolfSvg(member.name, member.role, st, 28, 21), el("span", "wolf-pill-name", label));
    btn.addEventListener("click", () => toggleMember(member.name));
    return btn;
  }

  function createBarSvg(done, total, cls) {
    const pct = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
    const s = svgEl("svg", { class: cls || "progress-bar", viewBox: "0 0 100 4", preserveAspectRatio: "none", "aria-hidden": "true" });
    s.append(
      svgEl("rect", { class: "bar-track", x: 0, y: 0, width: 100, height: 4, rx: 2 }),
      svgEl("rect", { class: `bar-fill${pct >= 1 ? " is-done" : ""}`, x: 0, y: 0, width: (pct * 100).toFixed(2), height: 4, rx: 2 }),
    );
    return s;
  }

  function metaChipRow(label, items, cls) {
    const row = el("div", "handoff-row");
    row.appendChild(el("span", "handoff-label", label));
    const chips = el("div", "chip-row");
    for (const it of items) chips.appendChild(el("code", `meta-chip ${cls}`, it, { title: it }));
    row.appendChild(chips);
    return row;
  }

  function buildHandoffCard(p) {
    const files = Array.isArray(p.files) ? p.files : [];
    const checks = Array.isArray(p.checks) ? p.checks : [];
    const contracts = Array.isArray(p.contracts) ? p.contracts : [];
    if (!files.length && !checks.length && !contracts.length) return null;
    const card = el("div", "handoff-card");
    if (files.length) card.appendChild(metaChipRow(`Files ${files.length}`, files, "is-file"));
    if (checks.length) card.appendChild(metaChipRow(`Checks ${checks.length}`, checks, "is-check"));
    if (contracts.length) card.appendChild(metaChipRow(`Contracts ${contracts.length}`, contracts, "is-contract"));
    return card;
  }

  function sessionElapsedMs(session) {
    const start = Date.parse(session?.createdAt || "");
    if (!Number.isFinite(start)) return 0;
    const end = session.status === "closed" ? Date.parse(session.closedAt || session.updatedAt || "") : Date.now();
    return (Number.isFinite(end) ? end : Date.now()) - start;
  }

  // Enter/Space activate a div[role=button]; keys bubbling up from nested buttons and links are ignored.
  function activatable(node, fn) {
    node.addEventListener("click", fn);
    node.addEventListener("keydown", (e) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      fn();
    });
  }

  const TASK_RANK = { blocked: 0, in_progress: 1, in_review: 2, done: 5 };

  // Compact clickable Kanban row for Overview lists; opens the card drawer.
  function buildTaskRow(t, ctx, compact) {
    const s = ctx.summary;
    const deps = t.status === "done" ? [] : s.unresolved.get(t.id) || [];
    const isBlocked = s.blockedIds.includes(t.id);
    const slot = t.status === "done" ? "done" : isBlocked ? "blocked" : t.status === "in_progress" || t.status === "in_review" ? "working" : "waiting";
    const row = el("div", `task-row is-clickable${compact ? " is-compact" : ""}${slot === "blocked" ? " is-blocked" : ""}`, null, { role: "button", tabindex: "0", "aria-label": `Open card ${t.id} ${t.title || ""}` });
    activatable(row, () => openTask(t.id));

    const left = el("div", "task-left");
    const line = el("div", "task-line");
    const cue = deps.length > 0 ? [`Blocked (${deps.length})`, "is-blocked"]
      : s.readyIds.includes(t.id) ? ["Ready", "is-ready"]
      : [window.PackKanban?.STATUS_LABELS?.[t.status] || t.status, `is-${isBlocked ? "blocked" : t.status}`];
    line.append(el("span", "kb-id", t.id), el("span", `task-title${compact ? " is-muted" : ""}`, t.title || t.id, { title: t.title || t.id }), el("span", `task-cue ${cue[1]}`, cue[0]));
    left.append(createStatusSlot(slot), line);
    row.appendChild(left);

    const right = el("div", "task-right");
    const pc = ctx.postCounts.get(String(t.id).toLowerCase());
    if (pc) right.appendChild(el("span", "meta-mono", pc.n === 1 ? `#${pc.last}` : `${pc.n} posts`));
    if (!compact) {
      const names = Array.isArray(t.assignees) ? t.assignees : [];
      for (const n of names.slice(0, 2)) {
        const m = ctx.membersMap.get(n);
        const pill = m ? makeWolfPill(m, memberStateLabel(m, ctx.blockedSet)) : el("span", "meta-mono", `@${n}`);
        pill.addEventListener("click", (e) => e.stopPropagation());
        right.appendChild(pill);
      }
      if (names.length > 2) right.appendChild(el("span", "meta-mono", `+${names.length - 2}`, { title: names.slice(2).map((n) => `@${n}`).join("\n") }));
    }
    if (right.children.length) row.appendChild(right);
    return row;
  }

  // Tab 1: Overview
  function renderOverview(container) {
    const session = state.session;
    const posts = getPosts(session);
    const model = buildThreadsModel(session, posts, true);
    const blockers = getActiveBlockers(session, posts);

    if (state.threadsInitFor !== session.id) {
      state.threadsInitFor = session.id;
      state.openThreads.clear();
      if (model.threads[0]) state.openThreads.add(model.threads[0].id);
    }

    // Goal & telemetry card
    const goalCard = el("section", "card goal-card");
    const title = session.plan?.goalTitle || session.title || session.id;
    goalCard.appendChild(el("h2", "goal-title", title));
    const sub = session.plan?.goalLine || (session.title && session.title !== title ? session.title : "");
    if (sub) goalCard.appendChild(el("p", "goal-sub", sub));

    const taskSummary = getTaskSummary(session);
    const tasks = taskSummary ? session.tasks.filter((t) => t?.id) : [];
    // Kanban cards are the real unit of progress when they exist; members otherwise.
    const progDone = taskSummary ? taskSummary.counts.done : model.doneTasks;
    const progTotal = taskSummary ? taskSummary.total : model.totalTasks;
    const pct = progTotal > 0 ? Math.round((progDone / progTotal) * 100) : 0;
    const progress = el("div", "goal-progress");
    progress.append(createBarSvg(progDone, progTotal), el("span", "goal-pct", `${pct}%`));
    goalCard.appendChild(progress);

    const counts = { working: 0, waiting: 0, done: 0 };
    for (const m of model.members) {
      const st = normState(m.state);
      if (st === "working") counts.working += 1;
      else if (st === "waiting") counts.waiting += 1;
      else counts.done += 1;
    }
    const stats = el("div", "stat-strip");
    if (taskSummary) {
      const c = taskSummary.counts;
      stats.append(
        statCell("Tasks", `${c.done}/${taskSummary.total}`, "is-tasks", () => setTab("kanban")),
        statCell("Ready", taskSummary.readyIds.length, "is-ready"),
        statCell("In Progress", c.in_progress, "is-working"),
        statCell("In Review", c.in_review, "is-review"),
      );
      if (taskSummary.blockedIds.length > 0) stats.appendChild(statCell("Blocked", taskSummary.blockedIds.length, "is-blocked"));
      stats.appendChild(statCell("Working", counts.working, "is-working"));
    } else {
      stats.append(statCell("Working", counts.working, "is-working"), statCell("Waiting", counts.waiting, "is-waiting"), statCell("Done", counts.done, "is-done"));
      if (blockers.length > 0) stats.appendChild(statCell("Blocked", blockers.length, "is-blocked"));
    }
    stats.append(statCell("Posts", posts.length), statCell("Elapsed", formatDuration(sessionElapsedMs(session))));
    goalCard.appendChild(stats);
    container.appendChild(goalCard);

    // Active blockers callout
    if (blockers.length > 0) {
      const banner = el("section", "card blocker-banner", null, { role: "alert" });
      const bh = el("div", "blocker-head");
      bh.append(createStatusSlot("blocked"), el("span", "blocker-title", `${blockers.length} active ${blockers.length === 1 ? "blocker" : "blockers"}`));
      banner.appendChild(bh);
      for (const b of blockers) {
        const row = el("div", "blocker-row", null, { role: "button", tabindex: "0", title: `Jump to #${b.seq} in Board` });
        row.append(
          el("span", "meta-mono", `#${b.seq}`),
          el("span", `kind-badge is-${b.kind}`, KIND_LABELS[b.kind]),
          el("span", "blocker-agent", `@${displayName(b.agent, model.membersMap.get(b.agent)?.role)}`),
        );
        if (typeof b.taskId === "string" && b.taskId) {
          const chip = el("button", "task-chip", b.taskId, { type: "button", title: `Open card ${b.taskId}` });
          chip.addEventListener("click", (e) => { e.stopPropagation(); openTask(b.taskId); });
          row.appendChild(chip);
        }
        row.append(el("span", "blocker-text", oneLine(b.text, 140)), el("span", "pill-arrow", "→"));
        activatable(row, () => jumpToPost(b.seq));
        banner.appendChild(row);
      }
      container.appendChild(banner);
    }

    const postCounts = new Map();
    for (const p of posts) {
      if (typeof p.taskId !== "string" || !p.taskId) continue;
      const k = p.taskId.toLowerCase();
      const c = postCounts.get(k) || { n: 0, last: 0 };
      c.n += 1;
      c.last = p.seq;
      postCounts.set(k, c);
    }
    const rowCtx = { summary: taskSummary, postCounts, membersMap: model.membersMap, blockedSet: model.blockedSet };

    // Task list: Kanban cards when present, per-worker rows otherwise
    if (tasks.length > 0) {
      const s = taskSummary;
      const taskCard = el("section", "card");
      const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(state.tasksOpen) });
      const left = el("div", "collapse-left");
      const headText = el("span", "collapse-label-group");
      headText.append(el("span", "collapse-title", `${s.counts.done} of ${s.total}`), el("span", "collapse-sub", "tasks done"));
      left.append(createStatusSlot(s.blockedIds.length > 0 ? "blocked" : s.counts.done === s.total ? "done" : s.counts.in_progress + s.counts.in_review > 0 ? "working" : "waiting"), headText);
      head.append(left, el("span", "chevron", state.tasksOpen ? "⌃" : "⌄"));
      head.addEventListener("click", () => { state.tasksOpen = !state.tasksOpen; renderView(); });
      taskCard.appendChild(head);

      if (state.tasksOpen) {
        const FILTERS = [
          ["all", "All", () => true],
          ["active", "Active", (t) => t.status === "in_progress" || t.status === "in_review"],
          ["ready", "Ready", (t) => s.readyIds.includes(t.id)],
          ["blocked", "Blocked", (t) => s.blockedIds.includes(t.id)],
          ["done", "Done", (t) => t.status === "done"],
        ];
        if (!FILTERS.some(([id]) => id === state.overviewTaskFilter)) state.overviewTaskFilter = "all";
        const bar = el("div", "task-filters", null, { role: "group", "aria-label": "Filter tasks" });
        for (const [id, label, fn] of FILTERS) {
          const on = state.overviewTaskFilter === id;
          const b = el("button", `chan-pill${on ? " is-active" : ""}`, `${label} ${tasks.filter(fn).length}`, { type: "button", "aria-pressed": String(on) });
          b.addEventListener("click", () => { state.overviewTaskFilter = id; state.showAllTasks = false; renderView(); });
          bar.appendChild(b);
        }
        const openKanban = el("button", "btn-chip is-small task-filters-open", "Open Kanban", { type: "button" });
        openKanban.addEventListener("click", () => setTab("kanban"));
        bar.appendChild(openKanban);
        taskCard.appendChild(bar);

        const pick = FILTERS.find(([id]) => id === state.overviewTaskFilter)[2];
        const rank = (t) => (t.status === "todo" ? (s.readyIds.includes(t.id) ? 3 : 4) : TASK_RANK[t.status] ?? 6);
        const shown = tasks.filter(pick).sort((a, b) => rank(a) - rank(b));
        const list = el("div", "task-list");
        if (shown.length === 0) list.appendChild(el("div", "task-empty", "No cards in this filter."));
        const limit = state.showAllTasks ? shown.length : 10;
        for (const t of shown.slice(0, limit)) list.appendChild(buildTaskRow(t, rowCtx, false));
        if (shown.length > 10) {
          const more = el("button", "more-btn", state.showAllTasks ? "Show fewer" : `+${shown.length - 10} more`, { type: "button" });
          more.addEventListener("click", () => { state.showAllTasks = !state.showAllTasks; renderView(); });
          list.appendChild(more);
        }
        taskCard.appendChild(list);
      }
      container.appendChild(taskCard);
    } else if (model.totalTasks > 0) {
      const taskCard = el("section", "card");
      const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(state.tasksOpen) });
      const left = el("div", "collapse-left");
      const allDone = model.doneTasks === model.totalTasks;
      const anyWork = model.taskItems.some((t) => t.state === "working");
      const headText = el("span", "collapse-label-group");
      headText.append(el("span", "collapse-title", `${model.doneTasks} of ${model.totalTasks}`), el("span", "collapse-sub", "tasks done"));
      left.append(createStatusSlot(blockers.length > 0 ? "blocked" : allDone ? "done" : anyWork ? "working" : "waiting"), headText);
      head.append(left, el("span", "chevron", state.tasksOpen ? "⌃" : "⌄"));
      head.addEventListener("click", () => { state.tasksOpen = !state.tasksOpen; renderView(); });
      taskCard.appendChild(head);

      if (state.tasksOpen) {
        const list = el("div", "task-list");
        const limit = state.showAllTasks ? model.taskItems.length : 8;
        for (const item of model.taskItems.slice(0, limit)) {
          const row = el("div", `task-row${item.blocked ? " is-blocked" : ""}`);
          const tLeft = el("div", "task-left");
          const tText = el("div", "task-text");
          tText.appendChild(el("div", "task-title", item.title));
          if (item.preview) tText.appendChild(el("div", "task-preview", item.preview));
          const lastFiles = Array.isArray(item.last?.files) ? item.last.files.length : 0;
          const lastChecks = Array.isArray(item.last?.checks) ? item.last.checks.length : 0;
          const handoff = [
            lastFiles ? `${lastFiles} ${lastFiles === 1 ? "file" : "files"}` : "",
            lastChecks ? `${lastChecks} ${lastChecks === 1 ? "check" : "checks"}` : "",
          ].filter(Boolean).join(", ");
          if (handoff) tText.appendChild(el("div", "meta-mono", handoff));
          tLeft.append(createStatusSlot(item.blocked && !item.done ? "blocked" : item.state), tText);
          row.append(tLeft, makeWolfPill(item.member, item.blocked && !item.done ? "blocked" : item.state));
          list.appendChild(row);
        }
        if (model.taskItems.length > 8) {
          const rem = model.taskItems.length - 8;
          const more = el("button", "more-btn", state.showAllTasks ? "Show fewer" : `+${rem} more`, { type: "button" });
          more.addEventListener("click", () => { state.showAllTasks = !state.showAllTasks; renderView(); });
          list.appendChild(more);
        }
        taskCard.appendChild(list);
      }
      container.appendChild(taskCard);
    }

    const decisionThreads = getDecisionThreads(posts).slice(0, 5);
    if (decisionThreads.length > 0) container.appendChild(buildDecisionsCard(decisionThreads, model));

    // Workstreams: plan threads joined with Kanban cards by workstream name or assigned thread members.
    const lc = (v) => String(v || "").toLowerCase();
    const planKeys = new Set();
    const workstreams = [];
    let other = null;
    for (const th of model.threads) {
      if (th.id === "__other__") { other = th; continue; }
      const keys = [th.id, th.name, th.title].filter(Boolean).map(lc);
      keys.forEach((k) => planKeys.add(k));
      const names = new Set(th.items.map((i) => i.name));
      workstreams.push({ ...th, tasks: tasks.filter((t) => keys.includes(lc(t.workstream)) || (Array.isArray(t.assignees) && t.assignees.some((n) => names.has(n)))) });
    }
    const extra = new Map();
    for (const t of tasks) if (t.workstream && !planKeys.has(lc(t.workstream))) extra.set(lc(t.workstream), [...(extra.get(lc(t.workstream)) || []), t]);
    for (const [k, wsTasks] of extra) {
      const names = new Set(wsTasks.flatMap((t) => (Array.isArray(t.assignees) ? t.assignees : [])));
      workstreams.push({ id: `ws:${k}`, title: wsTasks[0].workstream, goal: "", items: model.taskItems.filter((i) => names.has(i.name)), tasks: wsTasks });
    }
    if (other) {
      // Leftover workers keep only cards no named workstream already shows.
      const names = new Set(other.items.map((i) => i.name));
      workstreams.push({ ...other, tasks: tasks.filter((t) => !t.workstream && Array.isArray(t.assignees) && t.assignees.some((n) => names.has(n))) });
    }

    if (workstreams.length > 0) {
      container.appendChild(el("h3", "section-heading", "Threads"));
      for (const th of workstreams) {
        const hasTasks = th.tasks.length > 0;
        const doneCount = hasTasks ? th.tasks.filter((t) => t.status === "done").length : th.doneCount;
        const total = hasTasks ? th.tasks.length : th.total;
        const allDone = total > 0 && doneCount === total;
        const anyBlocked = hasTasks ? th.tasks.some((t) => taskSummary.blockedIds.includes(t.id)) : th.anyBlocked;
        const anyWorking = hasTasks ? th.tasks.some((t) => t.status === "in_progress" || t.status === "in_review") : th.anyWorking;
        const isOpen = state.openThreads.has(th.id);
        const card = el("section", `card thread-card is-${allDone ? "done" : anyBlocked ? "blocked" : "active"}`);
        const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(isOpen) });
        const left = el("div", "collapse-left");
        const tLabel = el("span", "collapse-label-group");
        tLabel.appendChild(el("span", "collapse-title", th.title));
        left.append(createStatusSlot(allDone ? "done" : anyBlocked ? "blocked" : anyWorking ? "working" : "waiting", true), tLabel);
        const right = el("div", "collapse-right");
        right.append(createProgressSvg(doneCount, total), el("span", "", `${doneCount}/${total}`), el("span", "chevron", isOpen ? "⌃" : "⌄"));
        head.append(left, right);
        head.addEventListener("click", () => {
          if (state.openThreads.has(th.id)) state.openThreads.delete(th.id);
          else state.openThreads.add(th.id);
          renderView();
        });
        card.appendChild(head);

        if (isOpen) {
          if (th.goal) card.appendChild(el("div", "thread-goal", th.goal));
          const list = el("div", "task-list");
          if (hasTasks) {
            for (const t of th.tasks) list.appendChild(buildTaskRow(t, rowCtx, true));
            if (th.items.length > 0) {
              const pills = el("div", "chip-row thread-members");
              for (const item of th.items) pills.appendChild(makeWolfPill(item.member, item.blocked && !item.done ? "blocked" : item.state));
              list.appendChild(pills);
            }
          } else {
            for (const item of th.items) {
              const st = item.blocked && !item.done ? "blocked" : item.state;
              const row = el("div", "task-row is-compact");
              const tLeft = el("div", "task-left");
              tLeft.append(createStatusSlot(st), el("div", "task-title is-muted", item.title));
              row.append(tLeft, makeWolfPill(item.member, st));
              list.appendChild(row);
            }
          }
          card.appendChild(list);
        }
        container.appendChild(card);
      }
    }

    const inspected = state.selectedMember ? model.membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  function buildDecisionsCard(threads, model) {
    const card = el("section", "card");
    const open = threads.filter((t) => !t.decision).length;
    const head = el("button", "collapse-head", null, { type: "button", "aria-expanded": String(state.decisionsOpen) });
    const left = el("div", "collapse-left");
    const headText = el("span", "collapse-label-group");
    headText.append(
      el("span", "collapse-title", "Decisions"),
      el("span", "collapse-sub", open > 0 ? `${open} open` : `${threads.length} decided`),
    );
    left.append(createStatusSlot(open > 0 ? "working" : "done"), headText);
    head.append(left, el("span", "chevron", state.decisionsOpen ? "⌃" : "⌄"));
    head.addEventListener("click", () => { state.decisionsOpen = !state.decisionsOpen; renderView(); });
    card.appendChild(head);

    if (state.decisionsOpen) {
      const list = el("div", "task-list");
      for (const t of threads) {
        const lead = t.decision || t.root;
        const decided = Boolean(t.decision);
        const summary = cleanDecisionSummary(lead.text);
        const row = el("div", "task-row is-clickable", null, { role: "button", tabindex: "0", title: `Jump to #${lead.seq} in Board` });
        activatable(row, () => jumpToPost(lead.seq));

        const rLeft = el("div", "task-left");
        const line = el("div", "task-line");
        line.append(
          el("span", "kb-id", `#${lead.seq}`),
          el("span", "task-title", summary, { title: summary }),
          el("span", `task-cue ${decided ? "is-done" : "is-in_progress"}`, decided ? "Decided" : "Open"),
        );
        rLeft.append(createStatusSlot(decided ? "done" : "working"), line);
        row.appendChild(rLeft);

        const right = el("div", "task-right");
        if (t.options.length > 0) {
          const tip = t.options.map((o) => `#${o.seq} @${o.agent}`).join("\n");
          right.appendChild(el("span", "meta-mono", `${t.options.length} ${t.options.length === 1 ? "option" : "options"}`, { title: tip }));
        }
        const m = model.membersMap.get(lead.agent);
        const pill = m ? makeWolfPill(m, memberStateLabel(m, model.blockedSet)) : el("span", "meta-mono", `@${lead.agent}`);
        pill.addEventListener("click", (e) => e.stopPropagation());
        right.appendChild(pill);
        row.appendChild(right);
        list.appendChild(row);
      }
      card.appendChild(list);
    }
    return card;
  }

  function buildScreenshot(p) {
    const rawPath = typeof p.screenshot === "string" ? p.screenshot : p.screenshot.path || "";
    const caption = typeof p.screenshot === "string" ? "" : p.screenshot.caption || "";
    if (!rawPath && !caption) return null;
    const sBox = el("div", "screenshot-box");
    const src = safeImageSrc(rawPath);
    if (src) {
      const img = el("img", "screenshot-img", null, { src, alt: caption || "Screenshot", loading: "lazy" });
      img.addEventListener("error", () => img.remove());
      sBox.appendChild(img);
    }
    const sm = el("div", "screenshot-meta");
    sm.appendChild(el("div", "", caption || "Screenshot"));
    if (rawPath) sm.appendChild(el("div", "screenshot-path", rawPath));
    sBox.appendChild(sm);
    return sBox;
  }

  // Tab 2: Board
  function renderBoard(container) {
    const session = state.session;
    const channels = getChannels(session);
    const sessionPosts = getPosts(session);
    const taskFilter = state.boardTaskFilter ? state.boardTaskFilter.toLowerCase() : null;
    const allPosts = taskFilter ? sessionPosts.filter((p) => String(p.taskId || "").toLowerCase() === taskFilter) : sessionPosts;
    const membersMap = getMembersMap(session);
    const blockedSet = getActiveBlockerMembers(session, sessionPosts);

    const chCounts = new Map();
    for (const p of allPosts) chCounts.set(p.channel || "main", (chCounts.get(p.channel || "main") || 0) + 1);
    if (state.boardChannel !== "all" && !channels.some((c) => c.name === state.boardChannel)) state.boardChannel = "all";

    const bar = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search messages, agents, channels", value: state.boardQuery, "aria-label": "Search messages" });
    wrap.append(createSearchSvg(), input);
    bar.appendChild(wrap);
    container.appendChild(bar);

    const filters = el("div", "board-filters");
    const pillsHost = el("div", "channel-pills", null, { role: "tablist", "aria-label": "Channels" });
    const kindHost = el("div", "kind-pills", null, { role: "group", "aria-label": "Message kinds" });
    filters.append(pillsHost, kindHost);
    container.appendChild(filters);

    if (taskFilter) {
      const ft = taskIdMap.get(taskFilter);
      const fid = ft ? ft.id : state.boardTaskFilter;
      const fbar = el("div", "task-filter-bar");
      fbar.appendChild(el("span", "task-filter-text", `Filtered by task ${fid}${ft?.title ? `: ${ft.title}` : ""}`));
      if (ft) {
        const view = el("button", "btn-chip is-small", "View card", { type: "button" });
        view.addEventListener("click", () => openTask(ft.id));
        fbar.appendChild(view);
      }
      const clear = el("button", "btn-chip is-small is-ghost", "Clear", { type: "button" });
      clear.addEventListener("click", () => { state.boardTaskFilter = null; renderView(); });
      fbar.appendChild(clear);
      container.appendChild(fbar);
    }

    const listHost = el("div", "board-list");
    container.appendChild(listHost);

    const renderPills = () => {
      pillsHost.replaceChildren();
      const defs = [
        ["all", `all ${allPosts.length}`, false],
        ...channels.map((c) => [c.name, `#${c.name} ${chCounts.get(c.name) || 0}${c.archived ? " archived" : ""}`, Boolean(c.archived)]),
      ];
      for (const [id, lbl, archived] of defs) {
        const cls = `chan-pill${state.boardChannel === id ? " is-active" : ""}${archived ? " is-archived" : ""}`;
        const b = el("button", cls, lbl, { type: "button", role: "tab", "aria-selected": String(state.boardChannel === id) });
        b.addEventListener("click", () => { state.boardChannel = id; renderPills(); fillList(); });
        pillsHost.appendChild(b);
      }
      kindHost.replaceChildren();
      for (const [id, lbl] of KIND_FILTERS) {
        const n = id === "all" ? allPosts.length : allPosts.filter((p) => kindMatches(p, id)).length;
        if (id !== "all" && n === 0 && state.boardKind !== id) continue;
        const b = el("button", `kind-pill is-${id}${state.boardKind === id ? " is-active" : ""}`, `${lbl} ${n}`, { type: "button", "aria-pressed": String(state.boardKind === id) });
        b.addEventListener("click", () => { state.boardKind = id; renderPills(); fillList(); });
        kindHost.appendChild(b);
      }
    };

    const fillList = () => {
      listHost.replaceChildren();
      const q = state.boardQuery.trim().toLowerCase();
      const posts = allPosts.filter((p) => {
        if (state.boardChannel !== "all" && (p.channel || "main") !== state.boardChannel) return false;
        if (!kindMatches(p, state.boardKind)) return false;
        if (!q) return true;
        const task = p.taskId ? taskIdMap.get(String(p.taskId).toLowerCase()) : null;
        return [p.text, p.agent, p.channel || "main", p.taskId, task?.title].some((v) => String(v || "").toLowerCase().includes(q));
      });
      if (posts.length === 0) { listHost.appendChild(el("div", "empty", "No matching messages.")); return; }

      // Search and #seq jumps see every match; plain browsing shows the newest page.
      const paged = !q && !state.flashSeq && posts.length > state.boardVisibleLimit;
      const visible = paged ? posts.slice(-state.boardVisibleLimit) : posts;
      if (paged) {
        const moreBar = el("div", "board-more-bar");
        const earlier = el("button", "more-btn", "Load earlier", { type: "button" });
        earlier.addEventListener("click", () => { state.boardVisibleLimit += 80; fillList(); });
        const all = el("button", "more-btn", "Show all", { type: "button" });
        all.addEventListener("click", () => { state.boardVisibleLimit = Infinity; fillList(); });
        moreBar.append(el("span", "meta-mono", `Showing ${visible.length} of ${posts.length} messages`), earlier, all);
        listHost.appendChild(moreBar);
      }

      let flashNode = null;
      for (const p of visible) {
        const m = membersMap.get(p.agent);
        const alpha = isAlpha(p.agent, m?.role);
        const isBlockPost = p.kind === "blocker" || p.kind === "stall";
        const st = isBlockPost || (m && blockedSet.has(p.agent) && !isRetired(normState(m.state))) ? "blocked" : m ? normState(m.state) : "waiting";
        const chName = p.channel || "main";
        const isFlash = state.flashSeq === p.seq;
        const row = el("article", `msg-row is-kind-${p.kind || "message"}${isFlash ? " is-flash" : ""}`, null, { id: `post-${p.seq}` });
        if (isFlash) flashNode = row;

        const tile = el("div", `avatar-tile is-${st}${alpha ? " is-alpha" : ""}`);
        tile.appendChild(createWolfSvg(p.agent, m?.role, st, alpha ? 40 : 34, alpha ? 30 : 25));

        const main = el("div", "msg-main");
        const head = el("div", "msg-head");
        const who = el("div", "msg-who");
        const sender = el("button", "msg-sender", `@${displayName(p.agent, m?.role)}`, { type: "button", title: `Inspect @${p.agent}` });
        sender.addEventListener("click", () => toggleMember(p.agent));
        who.appendChild(sender);
        if (m?.model) who.appendChild(el("span", "msg-model", m.model, { title: [m.provider, m.model].filter(Boolean).join(" / ") }));
        const targets = p.broadcast ? ["@all"] : (p.mentions || []).map((t) => `@${displayName(t, membersMap.get(t)?.role)}`);
        if (targets.length > 0) who.appendChild(el("span", "msg-route", `-> ${targets.join(" ")}`));
        if (KIND_LABELS[p.kind]) who.appendChild(el("span", `kind-badge is-${p.kind}`, KIND_LABELS[p.kind]));
        if (p.priority === "high" || p.priority === "urgent") who.appendChild(el("span", `kind-badge is-${p.priority}`, p.priority.toUpperCase()));
        if (typeof p.taskId === "string" && p.taskId) {
          const taskChip = el("button", "task-chip", p.taskStatus ? `${p.taskId} -> ${p.taskStatus}` : p.taskId, { type: "button", title: `Open card ${p.taskId}` });
          taskChip.addEventListener("click", () => openTask(p.taskId));
          who.appendChild(taskChip);
        }
        if (typeof p.replyTo === "number" && p.replyTo > 0) {
          const reply = el("button", "reply-pill", `Re #${p.replyTo}`,{ type: "button", title: `Jump to #${p.replyTo}` });
          reply.addEventListener("click", () => jumpToPost(p.replyTo));
          who.appendChild(reply);
        }

        const meta = el("div", "msg-meta-group");
        const chTag = el("button", "msg-chan-pill", `#${chName}`, { type: "button", title: `Filter by #${chName}` });
        chTag.addEventListener("click", () => { state.boardChannel = chName; renderPills(); fillList(); });
        const seqBtn = el("button", "seq-btn", `#${p.seq}`, { type: "button", title: `Highlight #${p.seq}` });
        seqBtn.addEventListener("click", () => jumpToPost(p.seq));
        meta.append(chTag, seqBtn);
        const tStr = formatClock(p.time);
        if (tStr) meta.appendChild(el("span", "msg-meta", tStr, { title: String(p.time || "") }));
        head.append(who, meta);

        main.append(head, buildMessageBody(p.text, true));
        const handoff = buildHandoffCard(p);
        if (handoff) main.appendChild(handoff);
        if (p.screenshot) {
          const shot = buildScreenshot(p);
          if (shot) main.appendChild(shot);
        }
        row.append(tile, main);
        listHost.appendChild(row);
      }
      if (flashNode) { flashNode.scrollIntoView({ behavior: "smooth", block: "center" }); state.flashSeq = null; }
    };

    input.addEventListener("input", () => { state.boardQuery = input.value; fillList(); });
    renderPills();
    fillList();

    const inspected = state.selectedMember ? membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Tab 3: Members
  function renderMembers(container) {
    const session = state.session;
    const posts = getPosts(session);
    const membersMap = getMembersMap(session);
    const blockedSet = getActiveBlockerMembers(session, posts);

    const bar = el("div", "search-bar");
    const wrap = el("div", "search-wrap");
    const input = el("input", "search-input", null, { type: "search", placeholder: "Search members", value: state.memberQuery, "aria-label": "Search members" });
    wrap.append(createSearchSvg(), input);
    bar.appendChild(wrap);
    container.appendChild(bar);

    const host = el("div", "member-list");
    container.appendChild(host);

    const makeRow = (m, retired) => {
      const alpha = isAlpha(m.name, m.role);
      const st = memberStateLabel(m, blockedSet);
      const label = displayName(m.name, m.role);
      const deepLink = toT3CodeDeepLink(m.threadLink);
      const selected = state.selectedMember === m.name;
      const row = el("div", `member-row is-${st}${retired ? " is-retired" : ""}${selected ? " is-selected" : ""}`);

      const tile = el("button", `avatar-tile is-${st}${alpha ? " is-alpha" : ""}${retired ? " is-retired" : ""}`, null, { type: "button", title: `Inspect ${label}` });
      tile.appendChild(createWolfSvg(m.name, m.role, st, alpha ? 40 : 34, alpha ? 30 : 25));
      tile.addEventListener("click", () => toggleMember(m.name));

      const body = el("div", "member-body");
      const top = el("div", "member-top");
      const ident = el("div", "member-ident");
      const handle = el("button", "member-handle", `@${label}`, { type: "button", title: `Inspect ${label}` });
      handle.addEventListener("click", () => toggleMember(m.name));
      ident.append(handle, stateBadge(st), memberSubline(m, alpha ? "Alpha" : m.role || "worker")); // role is always set, so never null
      top.appendChild(ident);

      const metaRow = el("div", "member-meta-row");
      const chans = Array.isArray(m.channels) && m.channels.length ? m.channels : ["main"];
      for (const ch of chans.slice(0, 4)) metaRow.appendChild(el("span", "member-chan", `#${ch}`));
      if (typeof m.reportsTo === "string" && m.reportsTo.trim()) {
        metaRow.appendChild(el("span", "meta-chip", `-> @${m.reportsTo.trim()}`, { title: `Reports to @${m.reportsTo.trim()}` }));
      }
      const reportCount = getMembers(session).filter((x) => typeof x.reportsTo === "string" && x.reportsTo.toLowerCase() === String(m.name || "").toLowerCase()).length;
      if (reportCount > 0) {
        metaRow.appendChild(el("span", "meta-chip", `${reportCount} ${reportCount === 1 ? "report" : "reports"}`, { title: `${reportCount} direct ${reportCount === 1 ? "report" : "reports"}` }));
      }
      const mine = getMemberTasks(m.name);
      if (mine.length) {
        const active = mine.filter((x) => x.t.status !== "done").length;
        metaRow.appendChild(el("span", "meta-chip is-tasks", active ? `${active} active` : `${mine.length} ${mine.length === 1 ? "task" : "tasks"}`, { title: mine.map((x) => `${x.t.id} ${x.t.title || ""} (${x.role})`).join("\n") }));
      }
      if (Array.isArray(m.owns) && m.owns.length) metaRow.appendChild(el("span", "meta-chip is-file", `${m.owns.length} ${m.owns.length === 1 ? "file" : "files"}`, { title: m.owns.join("\n") }));
      if (m.lastPostSeq > 0) {
        const seqBtn = el("button", "seq-btn", `#${m.lastPostSeq}`, { type: "button", title: "Jump to latest post" });
        seqBtn.addEventListener("click", () => jumpToPost(m.lastPostSeq));
        metaRow.appendChild(seqBtn);
      }
      const when = m.lastPostTime || getLatestPostBy(posts, m.name)?.time;
      if (when) metaRow.appendChild(el("span", "meta-mono", formatRelative(when), { title: formatClock(when) }));
      body.append(top, metaRow);

      const last = getLatestPostBy(posts, m.name);
      if (last) body.appendChild(el("div", "member-preview", oneLine(last.text, 240)));

      const actions = el("div", "member-actions");
      if (deepLink) actions.appendChild(el("a", "btn-chip is-open-chat", "Open chat", { href: deepLink, title: `Open ${label} chat in T3 Code` }));
      const inspectBtn = el("button", `btn-chip${selected ? " is-active" : ""}`, "Inspect", { type: "button", "aria-pressed": String(selected) });
      inspectBtn.addEventListener("click", () => toggleMember(m.name));
      actions.appendChild(inspectBtn);

      row.append(tile, body, actions);
      return row;
    };

    const fillMembers = () => {
      host.replaceChildren();
      const q = state.memberQuery.trim().toLowerCase();
      const all = getMembers(session).filter((m) => !q || String(m.name || "").toLowerCase().includes(q) || String(m.model || "").toLowerCase().includes(q) || String(m.role || "").toLowerCase().includes(q) || String(m.reportsTo || "").toLowerCase().includes(q));
      const active = all.filter((m) => !isRetired(normState(m.state)));
      const retired = all.filter((m) => isRetired(normState(m.state)));

      if (active.length > 0) host.appendChild(el("div", "list-heading", `ACTIVE ${active.length}`));
      for (const m of active) host.appendChild(makeRow(m, false));
      if (retired.length > 0) {
        const rHead = el("button", "retired-head", null, { type: "button", "aria-expanded": String(state.retiredOpen) });
        rHead.append(el("span", "", `RETIRED ${retired.length}`), el("span", "chevron", state.retiredOpen ? "⌃" : "⌄"));
        rHead.addEventListener("click", () => { state.retiredOpen = !state.retiredOpen; fillMembers(); });
        host.appendChild(rHead);
        if (state.retiredOpen) for (const m of retired) host.appendChild(makeRow(m, true));
      }
      if (active.length === 0 && retired.length === 0) host.appendChild(el("div", "empty", "No matching members."));
    };

    input.addEventListener("input", () => { state.memberQuery = input.value; fillMembers(); });
    fillMembers();

    const inspected = state.selectedMember ? membersMap.get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Tab 4: Graph (Timeline Scrubber + Pack Territory View + Mentions Graph View)
  function stopPlayback() {
    state.playing = false;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; }
  }

  // Replays from the current scrub position (or the first post when live) and returns to live at the head.
  function startPlayback() {
    stopPlayback();
    const posts = getPosts(state.session);
    if (posts.length < 2) return;
    if (state.scrubSeq == null || state.scrubSeq >= posts[posts.length - 1].seq) state.scrubSeq = posts[0].seq;
    state.playing = true;
    renderView();
    const ms = state.playSpeed === 0.5 ? 1300 : state.playSpeed === 2 ? 320 : 700;
    state.playTimer = setInterval(() => {
      const all = getPosts(state.session);
      const maxSeq = all.length > 0 ? all[all.length - 1].seq : 0;
      const next = all.find((p) => p.seq > (state.scrubSeq ?? maxSeq));
      if (!next || next.seq >= maxSeq) { stopPlayback(); state.scrubSeq = null; } else state.scrubSeq = next.seq;
      renderView();
    }, ms);
  }

  function rectAnchor(box, target, pad = 2) {
    const dx = target.cx - box.cx;
    const dy = target.cy - box.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const scale = 1 / Math.max(Math.abs(dx) / (box.w / 2), Math.abs(dy) / (box.h / 2));
    return {
      x: box.cx + dx * scale + (dx / dist) * pad,
      y: box.cy + dy * scale + (dy / dist) * pad,
    };
  }

  function curvePath(a, b, offset) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const mx = (a.x + b.x) / 2 - (dy / dist) * offset;
    const my = (a.y + b.y) / 2 + (dx / dist) * offset;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }

  function renderPackSubView(stage, session, postsUpTo, isAtHead) {
    const model = buildThreadsModel(session, postsUpTo, isAtHead);
    const threads = model.threads;
    const svgW = 760;
    const cardW = 316;
    const gapX = 68;
    const gapY = 74;
    const alphaW = 224;
    const alphaH = 128;

    const cardHeight = (th) => (th.items.length > 3 ? 204 : 152);
    const topThreads = threads.slice(0, 2);
    const bottomThreads = threads.slice(2);
    const topRowH = topThreads.length > 0 ? Math.max(...topThreads.map(cardHeight)) : 0;
    const topY = 20;
    const alphaY = topThreads.length > 0 ? topY + topRowH + gapY : 28;

    const boxes = new Map();
    const alphaBox = { id: "__alpha__", x: (svgW - alphaW) / 2, y: alphaY, w: alphaW, h: alphaH, cx: svgW / 2, cy: alphaY + alphaH / 2 };
    boxes.set("__alpha__", alphaBox);

    const placeRow = (rowThreads, startY) => {
      const n = rowThreads.length;
      const totalW = n * cardW + (n - 1) * gapX;
      const startX = (svgW - totalW) / 2;
      let maxH = 0;
      rowThreads.forEach((th, idx) => {
        const h = cardHeight(th);
        if (h > maxH) maxH = h;
        const x = startX + idx * (cardW + gapX);
        boxes.set(th.id, { id: th.id, x, y: startY, w: cardW, h, cx: x + cardW / 2, cy: startY + h / 2 });
      });
      return maxH;
    };

    if (topThreads.length > 0) placeRow(topThreads, topY);
    let bottomY = alphaY + alphaH + 24;
    if (bottomThreads.length > 0) {
      let curY = alphaY + alphaH + gapY;
      for (let i = 0; i < bottomThreads.length; i += 2) {
        const rowH = placeRow(bottomThreads.slice(i, i + 2), curY);
        curY += rowH + 36;
      }
      bottomY = curY - 12;
    }

    const svgH = Math.max(360, bottomY);
    const svg = svgEl("svg", { class: "graph-svg", viewBox: `0 0 ${svgW} ${svgH}`, role: "img", "aria-label": "Pack territory graph" });

    const defs = svgEl("defs");
    const waitMk = svgEl("marker", { id: "wait-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: "auto" });
    waitMk.appendChild(svgEl("path", { d: "M0,1 L7,4 L0,7 Z", fill: "#d9a452" }));
    defs.appendChild(waitMk);
    svg.appendChild(defs);

    const memberBoxId = new Map();
    if (model.alpha) memberBoxId.set(model.alpha.name, "__alpha__");
    for (const th of threads) for (const it of th.items) memberBoxId.set(it.name, th.id);

    // Collect "Message just sent" edges and "Waiting on" edges; curve apart if both share a pair
    const sentPairs = [];
    const waitPairs = [];
    const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const sentKeys = new Set();
    const waitKeys = new Set();

    const lastPost = postsUpTo[postsUpTo.length - 1];
    if (lastPost) {
      const fromId = memberBoxId.get(lastPost.agent) || "__alpha__";
      const targetIds = lastPost.broadcast
        ? threads.map((t) => t.id)
        : [...new Set((lastPost.mentions || []).map((n) => memberBoxId.get(n)).filter(Boolean))];
      for (const toId of targetIds) {
        if (toId && toId !== fromId && boxes.has(fromId) && boxes.has(toId)) {
          sentPairs.push([fromId, toId]);
          sentKeys.add(pairKey(fromId, toId));
        }
      }
    }
    for (const th of threads) {
      if (th.anyWorking) {
        waitPairs.push(["__alpha__", th.id]);
        waitKeys.add(pairKey("__alpha__", th.id));
      }
    }

    const edgesG = svgEl("g");
    for (const [fromId, toId] of sentPairs) {
      const a = boxes.get(fromId);
      const b = boxes.get(toId);
      const shared = waitKeys.has(pairKey(fromId, toId));
      const p1 = rectAnchor(a, b, 2);
      const p2 = rectAnchor(b, a, 2);
      edgesG.appendChild(svgEl("path", { class: "edge-sent", d: curvePath(p1, p2, shared ? -12 : 0) }));
    }
    for (const [fromId, toId] of waitPairs) {
      const a = boxes.get(fromId);
      const b = boxes.get(toId);
      const shared = sentKeys.has(pairKey(fromId, toId));
      const p1 = rectAnchor(a, b, 2);
      const p2 = rectAnchor(b, a, 7);
      edgesG.appendChild(svgEl("path", { class: "edge-wait", d: curvePath(p1, p2, shared ? 12 : 0), "marker-end": "url(#wait-arrow)" }));
    }
    svg.appendChild(edgesG);

    // Draw Thread territory rounded cards
    for (const th of threads) {
      const b = boxes.get(th.id);
      const g = svgEl("g");
      const cardCls = `territory-card${th.allDone ? " is-done" : th.anyWorking ? " is-working" : ""}`;
      g.appendChild(svgEl("rect", { class: cardCls, x: b.x, y: b.y, width: b.w, height: b.h, rx: 14 }));

      const tTitle = svgEl("text", { class: "territory-title", x: b.cx, y: b.y + 26 });
      tTitle.textContent = truncate(th.title, 30);
      const titleTip = svgEl("title");
      titleTip.textContent = th.title;
      tTitle.appendChild(titleTip);

      const tSub = svgEl("text", { class: "territory-sub", x: b.cx, y: b.y + 44 });
      tSub.textContent = `${th.doneCount}/${th.total}`;
      g.append(tTitle, tSub);

      const shown = th.items.slice(0, 6);
      const colStep = 94;
      shown.forEach((it, idx) => {
        const row = idx < 3 ? 0 : 1;
        const colsInRow = row === 0 ? Math.min(shown.length, 3) : shown.length - 3;
        const col = row === 0 ? idx : idx - 3;
        const wx = b.cx + (col - (colsInRow - 1) / 2) * colStep;
        const wy = b.y + 82 + row * 56;
        const fullName = displayName(it.name, it.member.role);

        const clickG = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
        const tip = svgEl("title");
        tip.textContent = `${fullName} (${it.state})`;
        clickG.appendChild(tip);
        const sprite = createWolfSvg(it.name, it.member.role, it.state, 42, 28);
        sprite.setAttribute("x", String(wx - 21));
        sprite.setAttribute("y", String(wy - 16));
        const lbl = svgEl("text", { class: `territory-wolf-label${it.state === "working" ? " is-active" : ""}`, x: wx, y: wy + 25 });
        lbl.textContent = truncate(fullName, 11);
        clickG.append(sprite, lbl);
        clickG.addEventListener("click", () => { state.selectedMember = it.name; renderView(); });
        g.appendChild(clickG);
      });
      if (th.items.length > 6) {
        const more = svgEl("text", { class: "territory-sub", x: b.x + b.w - 22, y: b.y + b.h - 12 });
        more.textContent = `+${th.items.length - 6}`;
        g.appendChild(more);
      }
      svg.appendChild(g);
    }

    // Draw central Alpha rounded territory card
    const ag = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
    const allDone = model.totalTasks > 0 && model.doneTasks === model.totalTasks;
    const alphaSt = model.alpha ? getStateAtSeq(model.alpha, postsUpTo, isAtHead) : "working";
    ag.appendChild(svgEl("rect", {
      class: `territory-card is-alpha${allDone ? " is-done" : alphaSt === "working" ? " is-working" : ""}`,
      x: alphaBox.x,
      y: alphaBox.y,
      width: alphaBox.w,
      height: alphaBox.h,
      rx: 14,
    }));
    const alphaSprite = createWolfSvg(model.alpha?.name || "alpha", "alpha", alphaSt, 60, 40);
    alphaSprite.setAttribute("x", String(alphaBox.cx - 30));
    alphaSprite.setAttribute("y", String(alphaBox.y + 18));
    const aTitle = svgEl("text", { class: "territory-title", x: alphaBox.cx, y: alphaBox.y + 82 });
    aTitle.textContent = "Alpha";
    const aSub = svgEl("text", { class: "territory-sub", x: alphaBox.cx, y: alphaBox.y + 100 });
    aSub.textContent = `${model.doneTasks} of ${model.totalTasks} done`;
    ag.append(alphaSprite, aTitle, aSub);
    if (model.alpha) ag.addEventListener("click", () => { state.selectedMember = model.alpha.name; renderView(); });
    svg.appendChild(ag);
    stage.appendChild(svg);

    const legend = el("div", "graph-legend");
    for (const [cls, txt] of [["is-done", "Tasks done"], ["is-sent", "Message just sent"], ["is-wait", "Waiting on"]]) {
      const it = el("span", "legend-item");
      it.append(el("span", `legend-line ${cls}`), document.createTextNode(txt));
      legend.appendChild(it);
    }
    stage.appendChild(legend);
  }

  function renderMentionsSubView(stage, session, postsUpTo, isAtHead) {
    const members = getMembers(session);
    const alpha = members.find((m) => isAlpha(m.name, m.role)) || members[0];
    const allWorkers = members.filter((m) => m !== alpha);

    // Count broadcasts, direct mentions, and posts without mentions
    const broadcastsBy = new Map();
    const postedNoMention = new Set();
    const directEdges = new Map();
    const allEdges = new Map();

    for (const p of postsUpTo) {
      if (p.broadcast) {
        broadcastsBy.set(p.agent, (broadcastsBy.get(p.agent) || 0) + 1);
        for (const m of members) {
          if (m.name !== p.agent) {
            const k = `${p.agent}->${m.name}`;
            allEdges.set(k, (allEdges.get(k) || 0) + 1);
          }
        }
      } else if (Array.isArray(p.mentions) && p.mentions.length > 0) {
        for (const t of p.mentions) {
          if (t !== p.agent) {
            const k = `${p.agent}->${t}`;
            directEdges.set(k, (directEdges.get(k) || 0) + 1);
          }
        }
      } else {
        postedNoMention.add(p.agent);
      }
    }

    const visibleWorkers = allWorkers.filter((m) => !state.hideInactive || !isRetired(getStateAtSeq(m, postsUpTo, isAtHead)));
    const cols = Math.min(Math.max(visibleWorkers.length, 1), 4);
    const rowsCount = Math.ceil(visibleWorkers.length / cols);
    const svgW = 760;
    const svgH = Math.max(270, 146 + rowsCount * 82);
    const svg = svgEl("svg", { class: "graph-svg", viewBox: `0 0 ${svgW} ${svgH}`, role: "img", "aria-label": "Mentions communication graph" });

    const defs = svgEl("defs");
    const mk = svgEl("marker", { id: "m-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 5, markerHeight: 5, orient: "auto" });
    mk.appendChild(svgEl("path", { d: "M0,1 L7,4 L0,7 Z", fill: "rgba(255,255,255,0.45)" }));
    defs.appendChild(mk);
    svg.appendChild(defs);

    const pillW = 142;
    const pillH = 30;
    const pos = new Map();
    if (alpha) pos.set(alpha.name, { x: svgW / 2, y: 44, w: 146, h: 34, member: alpha, alpha: true });

    const colGap = 180;
    visibleWorkers.forEach((w, idx) => {
      const rIdx = Math.floor(idx / cols);
      const cIdx = idx % cols;
      const countInRow = Math.min(cols, visibleWorkers.length - rIdx * cols);
      const startX = svgW / 2 - ((countInRow - 1) * colGap) / 2;
      const stagger = cIdx % 2 === 1 ? 14 : 0;
      pos.set(w.name, { x: startX + cIdx * colGap, y: 132 + rIdx * 80 + stagger, w: pillW, h: pillH, member: w, alpha: false });
    });

    // Draw edges
    const edgesLayer = svgEl("g");
    const drawEdges = (map, isAll) => {
      for (const [key, count] of map.entries()) {
        const [from, to] = key.split("->");
        const a = pos.get(from);
        const b = pos.get(to);
        if (!a || !b) continue;
        const p1 = rectAnchor({ cx: a.x, cy: a.y, w: a.w, h: a.h }, { cx: b.x, cy: b.y }, 2);
        const p2 = rectAnchor({ cx: b.x, cy: b.y, w: b.w, h: b.h }, { cx: a.x, cy: a.y }, 5);
        const bend = map.has(`${to}->${from}`) ? 24 : 14;
        const d = curvePath(p1, p2, bend);
        edgesLayer.appendChild(svgEl("path", {
          class: isAll ? "m-edge is-all" : "m-edge",
          d,
          "stroke-width": isAll ? 1 : (1 + Math.min(count, 6) * 0.45).toFixed(2),
          "marker-end": "url(#m-arrow)",
        }));
        if (!isAll && count >= 2) {
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const dist = Math.hypot(dx, dy) || 1;
          const mx = (p1.x + p2.x) / 2 - (dy / dist) * bend;
          const my = (p1.y + p2.y) / 2 + (dx / dist) * bend;
          const lx = 0.25 * p1.x + 0.5 * mx + 0.25 * p2.x;
          const ly = 0.25 * p1.y + 0.5 * my + 0.25 * p2.y;
          edgesLayer.appendChild(svgEl("rect", { class: "m-edge-bg", x: (lx - 9).toFixed(1), y: (ly - 7).toFixed(1), width: 18, height: 14, rx: 4 }));
          const lbl = svgEl("text", { class: "m-edge-count", x: lx.toFixed(1), y: (ly + 3.5).toFixed(1) });
          lbl.textContent = String(count);
          edgesLayer.appendChild(lbl);
        }
      }
    };
    if (state.expandAll) drawEdges(allEdges, true);
    drawEdges(directEdges, false);
    svg.appendChild(edgesLayer);

    // Draw member pill nodes
    const nodesLayer = svgEl("g");
    for (const [mName, n] of pos.entries()) {
      const m = n.member;
      const st = getStateAtSeq(m, postsUpTo, isAtHead);
      const inactive = isRetired(st);
      const unmentioned = postedNoMention.has(mName);
      const fullName = displayName(m.name, m.role);
      const g = svgEl("g", { class: "hex-click", role: "button", tabindex: "0" });
      const tip = svgEl("title");
      tip.textContent = `${fullName} (${st})`;
      g.appendChild(tip);
      g.appendChild(svgEl("rect", {
        class: `m-pill${n.alpha ? " is-alpha" : ""}${unmentioned ? " is-unmentioned" : ""}${inactive && !n.alpha ? " is-inactive" : ""}`,
        x: (n.x - n.w / 2).toFixed(1),
        y: (n.y - n.h / 2).toFixed(1),
        width: n.w,
        height: n.h,
        rx: n.h / 2,
      }));
      const sprite = createWolfSvg(m.name, m.role, st, n.alpha ? 27 : 21, n.alpha ? 18 : 14);
      sprite.setAttribute("x", String(n.x - n.w / 2 + 10));
      sprite.setAttribute("y", String(n.y - (n.alpha ? 9 : 7)));
      const txt = svgEl("text", { class: `m-pill-text${inactive && !n.alpha ? " is-inactive" : ""}`, x: n.x - n.w / 2 + (n.alpha ? 44 : 38), y: n.y + 4 });
      txt.textContent = truncate(fullName, 12);
      g.append(sprite, txt);

      const bCount = broadcastsBy.get(mName) || 0;
      if (bCount > 0) {
        const bx = n.x + n.w / 2 - 14;
        const by = n.y - n.h / 2 - 4;
        g.appendChild(svgEl("rect", { class: "m-badge-bg", x: bx - 18, y: by - 8, width: 36, height: 15, rx: 7.5 }));
        const bt = svgEl("text", { class: "m-badge-text", x: bx, y: by + 2.5 });
        bt.textContent = `@all ${bCount}`;
        g.appendChild(bt);
      }
      g.addEventListener("click", () => { state.selectedMember = mName; renderView(); });
      nodesLayer.appendChild(g);
    }
    svg.appendChild(nodesLayer);
    stage.appendChild(svg);

    const totalBroadcasts = Array.from(broadcastsBy.values()).reduce((a, b) => a + b, 0);
    const legend = el("div", "graph-legend");
    const addLeg = (iconNode, text) => { const it = el("span", "legend-item"); it.append(iconNode, document.createTextNode(text)); legend.appendChild(it); };
    addLeg(el("span", "legend-line is-mention"), "@mention, width = count");
    addLeg(el("span", "legend-line is-all"), "via @all");
    addLeg(el("span", "legend-dotted"), "posted with no mention");
    addLeg(el("span", "legend-badge", `@all ${totalBroadcasts}`), "@all posts, drawn by Expand @all");
    stage.appendChild(legend);
  }

  function buildGraphCtx() {
    return {
      session: state.session,
      state,
      helpers: {
        el, svgEl, displayName, isAlpha, normState, isRetired, truncate, formatClock, formatDuration,
        getMembers, getMembersMap, getPosts, getStateAtSeq, buildThreadsModel, toT3CodeDeepLink,
        buildMemberInspector, getActiveBlockerMembers, getActiveBlockers, createWolfSvg,
      },
      actions: { renderView, stopPlayback, startPlayback, selectMember, jumpToPost, setTab },
    };
  }

  function buildKanbanCtx() {
    const session = state.session;
    return {
      session,
      state,
      el, svgEl, createWolfSvg, createSearchSvg, displayName, normState, isRetired, truncate, formatRelative,
      membersMap: getMembersMap(session),
      blockedSet: getActiveBlockerMembers(session),
      toggleMember, selectMember, jumpToPost, jumpToTask, renderView,
      posts: getPosts(session),
      openTask, closeTask, locateTaskInKanban, filterBoardByTask, toT3CodeDeepLink,
      buildMessageBody, buildHandoffCard, buildScreenshot, formatClock, memberStateLabel, stateBadge, memberSubline, KIND_LABELS,
    };
  }

  function renderTools(container) {
    const tools = Array.isArray(state.session.tools) ? state.session.tools : [];
    container.appendChild(el("h3", "section-heading", "Shared tools"));
    if (tools.length === 0) {
      container.appendChild(el("div", "empty", "No shared tools yet. Members register scripts here with pack_tool."));
      return;
    }
    const list = el("div", "tool-list");
    for (const t of tools) {
      const row = el("section", "card tool-row");
      const head = el("div", "tool-head");
      head.append(el("span", "tool-name", t.name), el("code", "tool-path", t.path));
      const by = t.updatedBy && t.updatedBy !== t.createdBy ? `Made by ${t.createdBy}, updated by ${t.updatedBy}` : `Made by ${t.createdBy}`;
      row.append(head, el("p", "tool-usage", t.usage), el("div", "tool-by", `${by} (#${t.seq})`));
      list.appendChild(row);
    }
    container.appendChild(list);
  }

  function renderKanbanTab(container) {
    const inspected = state.selectedMember ? getMembersMap(state.session).get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
    const api = window.PackKanban;
    if (!api || typeof api.renderKanban !== "function") {
      container.appendChild(el("div", "empty", "Kanban view failed to load. Reload the page."));
      return;
    }
    try {
      api.renderKanban(container, buildKanbanCtx());
    } catch (err) {
      console.error("PackKanban.renderKanban failed", err);
      container.appendChild(el("div", "empty", "Kanban view failed to render."));
    }
  }

  function renderGraph(container) {
    const api = window.PackGraph;
    if (api && typeof api.renderGraph === "function") {
      try {
        api.renderGraph(container, buildGraphCtx());
        const inspected = state.selectedMember ? getMembersMap(state.session).get(state.selectedMember) : null;
        if (inspected) container.appendChild(buildMemberInspector(inspected));
        return;
      } catch (err) {
        container.replaceChildren();
        console.error("PackGraph.renderGraph failed; using built-in graph", err);
      }
    }
    renderGraphFallback(container);
  }

  // Built-in graph used when graph.js is unavailable.
  function renderGraphFallback(container) {
    const session = state.session;
    const allPosts = getPosts(session);
    const maxSeq = allPosts.length > 0 ? allPosts[allPosts.length - 1].seq : 0;
    const minSeq = allPosts.length > 0 ? allPosts[0].seq : 0;
    const currentSeq = state.scrubSeq == null || state.scrubSeq > maxSeq ? maxSeq : Math.max(minSeq, state.scrubSeq);
    const isAtHead = state.scrubSeq == null || currentSeq >= maxSeq;
    const postsUpTo = allPosts.filter((p) => p.seq <= currentSeq);

    // Scrubber bar
    const scrub = el("div", "scrubber-bar");
    const startBtn = el("button", "scrub-btn", "|<", { type: "button", title: "First post", disabled: maxSeq === 0 ? "" : null });
    const prevBtn = el("button", "scrub-btn", "<", { type: "button", title: "Previous post", disabled: currentSeq <= minSeq ? "" : null });
    const playBtn = el("button", "scrub-btn is-primary", state.playing ? "||" : "\u25B6", { type: "button", title: state.playing ? "Pause" : "Replay", disabled: maxSeq === 0 ? "" : null });
    const nextBtn = el("button", "scrub-btn", ">", { type: "button", title: "Next post", disabled: currentSeq >= maxSeq ? "" : null });
    const slider = el("input", "scrub-range", null, { type: "range", min: minSeq || 0, max: maxSeq || 0, value: currentSeq || 0, "aria-label": "Timeline scrubber" });
    if (maxSeq === 0) slider.disabled = true;
    const liveBtn = el("button", `live-btn${isAtHead ? " is-at-head" : ""}`, null, { type: "button", title: "Jump to live" });
    liveBtn.append(el("span", "sse-dot"), document.createTextNode(isAtHead ? "Live" : `#${currentSeq}`));

    startBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = minSeq; renderView(); });
    prevBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = Math.max(minSeq, currentSeq - 1); renderView(); });
    nextBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = currentSeq + 1 >= maxSeq ? null : currentSeq + 1; renderView(); });
    liveBtn.addEventListener("click", () => { stopPlayback(); state.scrubSeq = null; renderView(); });
    slider.addEventListener("input", () => {
      stopPlayback();
      const v = Number(slider.value);
      state.scrubSeq = v >= maxSeq ? null : v;
      renderView();
    });
    playBtn.addEventListener("click", () => {
      if (state.playing) { stopPlayback(); renderView(); return; }
      startPlayback();
    });
    scrub.append(startBtn, prevBtn, playBtn, nextBtn, slider, liveBtn);
    container.appendChild(scrub);

    // Toolbar row
    const toolbar = el("div", "graph-toolbar");
    const stats = el("div", "graph-stats");
    const spanMs = postsUpTo.length >= 2 ? (Date.parse(postsUpTo[postsUpTo.length - 1].time) - Date.parse(postsUpTo[0].time)) : 0;
    stats.append(el("strong", "", `${postsUpTo.length} ${postsUpTo.length === 1 ? "post" : "posts"}`), document.createTextNode(spanMs > 0 ? ` over ${formatDuration(spanMs)}` : ""));

    const controls = el("div", "graph-controls");
    const seg = el("div", "seg-group", null, { role: "group", "aria-label": "Graph mode" });
    for (const [id, lbl] of [["pack", "Pack"], ["mentions", "Mentions"]]) {
      const b = el("button", `seg-btn${state.graphView === id ? " is-active" : ""}`, lbl, { type: "button" });
      b.addEventListener("click", () => { state.graphView = id; renderView(); });
      seg.appendChild(b);
    }
    controls.appendChild(seg);

    if (state.graphView === "mentions") {
      const makeToggle = (label, on, onClick) => {
        const btn = el("button", `toggle-btn${on ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(on) });
        const track = el("span", "toggle-track");
        track.appendChild(el("span", "toggle-thumb"));
        btn.append(track, document.createTextNode(label));
        btn.addEventListener("click", onClick);
        return btn;
      };
      controls.append(
        makeToggle("Hide inactive", state.hideInactive, () => { state.hideInactive = !state.hideInactive; renderView(); }),
        makeToggle("Expand @all", state.expandAll, () => { state.expandAll = !state.expandAll; renderView(); }),
      );
    }

    const speed = el("select", "speed-select", null, { "aria-label": "Replay speed" });
    speed.append(el("option", "", "0.5x", { value: "0.5" }), el("option", "", "1x", { value: "1" }), el("option", "", "2x", { value: "2" }));
    speed.value = String(state.playSpeed);
    speed.addEventListener("change", () => { state.playSpeed = Number(speed.value) || 1; if (state.playing) startPlayback(); });
    controls.appendChild(speed);

    toolbar.append(stats, controls);
    container.appendChild(toolbar);

    const stage = el("div", "graph-stage");
    if (state.graphView === "pack") renderPackSubView(stage, session, postsUpTo, isAtHead);
    else renderMentionsSubView(stage, session, postsUpTo, isAtHead);
    container.appendChild(stage);

    const inspected = state.selectedMember ? getMembersMap(session).get(state.selectedMember) : null;
    if (inspected) container.appendChild(buildMemberInspector(inspected));
  }

  // Header & shell rendering
  function renderHeader() {
    const s = state.session;
    dom.sessionTitle.textContent = s ? (s.title || s.id) : "Pack";
    document.title = s ? `${s.title || s.id} - Pack` : "Pack";

    dom.sessionSelect.replaceChildren();
    dom.sessionSelect.hidden = state.sessions.length <= 1;
    for (const item of state.sessions) {
      const opt = el("option", "", item.title || item.id, { value: item.id });
      opt.selected = item.id === state.selectedSessionId;
      dom.sessionSelect.appendChild(opt);
    }

    if (dom.brandEmblem && !dom.brandEmblem.firstChild) dom.brandEmblem.appendChild(createEmblemSvg(22));
    if (dom.sessionStatus) {
      dom.sessionStatus.hidden = !s;
      const closed = s?.status === "closed";
      dom.sessionStatus.textContent = closed ? "Closed" : "Active";
      dom.sessionStatus.className = `session-status-pill is-${closed ? "closed" : "active"}`;
    }

    const posts = getPosts(s);
    const activeMembers = getMembers(s).filter((m) => !isRetired(normState(m.state)));
    dom.boardCount.textContent = posts.length > 0 ? String(posts.length) : "";
    dom.membersCount.textContent = activeMembers.length > 0 ? String(activeMembers.length) : "";
    if (dom.boardAlert) dom.boardAlert.hidden = !s || getActiveBlockers(s, posts).length === 0;
    const taskSummary = getTaskSummary(s);
    if (dom.kanbanCount) dom.kanbanCount.textContent = taskSummary ? `${taskSummary.counts.done}/${taskSummary.total}` : "";
    if (dom.toolsCount) dom.toolsCount.textContent = s?.tools?.length ? String(s.tools.length) : "";
    if (dom.kanbanAlert) dom.kanbanAlert.hidden = !taskSummary || taskSummary.blockedIds.length === 0;
    renderTelemetry();
  }

  function renderTelemetry() {
    if (!dom.telemetry) return;
    const s = state.session;
    dom.telemetry.replaceChildren();
    if (!s) return;
    const members = getMembers(s);
    const working = members.filter((m) => normState(m.state) === "working").length;
    const postCount = getPosts(s).length;
    const item = (value, label, cls) => {
      const n = el("span", `telemetry-item${cls ? ` ${cls}` : ""}`);
      n.append(el("strong", "", value), document.createTextNode(label ? ` ${label}` : ""));
      return n;
    };
    dom.telemetry.append(
      item(String(working), "working", working > 0 ? "is-working" : ""),
      item(String(postCount), postCount === 1 ? "post" : "posts"),
      item(formatDuration(sessionElapsedMs(s)), ""),
    );
    const taskSummary = getTaskSummary(s);
    if (taskSummary) {
      const b = el("button", "telemetry-item is-tasks", `Tasks ${taskSummary.counts.done}/${taskSummary.total}`, { type: "button", title: "Open Kanban" });
      b.addEventListener("click", () => setTab("kanban"));
      dom.telemetry.appendChild(b);
    }
  }

  let drawerFor = null;
  function renderDrawer() {
    const prev = dom.drawerRoot.querySelector(".task-drawer");
    const prevScroll = prev ? prev.scrollTop : 0;
    dom.drawerRoot.replaceChildren();
    if (state.session && state.selectedTaskId) {
      try {
        window.PackKanban?.renderTaskDetail?.(dom.drawerRoot, buildKanbanCtx());
      } catch (err) {
        console.error("PackKanban.renderTaskDetail failed", err);
      }
    }
    const drawer = dom.drawerRoot.querySelector(".task-drawer");
    if (!drawer) state.selectedTaskId = null; // the card was deleted or never existed
    else if (drawerFor === state.selectedTaskId) { drawer.classList.add("is-static"); drawer.scrollTop = prevScroll; }
    else drawer.querySelector(".drawer-close")?.focus();
    drawerFor = state.selectedTaskId;
  }

  let healthRequest = 0;
  async function renderHealth(root, session) {
    const request = ++healthRequest;
    const panel = el("div", "health-grid");
    let data;
    try {
      data = await apiGet("/api/sessions/" + encodeURIComponent(session.id) + "/report");
    } catch {
      if (request === healthRequest && root.isConnected) root.replaceChildren(el("p", "", "Could not load session health."));
      return;
    }
    if (request !== healthRequest || !root.isConnected || state.session?.id !== data.sessionId) return;
    const taskButton = id => {
      const chip = el("button", "task-chip", id, { type: "button", title: "Open card " + id });
      chip.addEventListener("click", () => openTask(id));
      return chip;
    };
    const section = (title, rows, empty) => {
      const box = el("section", "card health-section");
      const heading = el("h3", "collapse-title", title);
      heading.append(el("span", "collapse-sub", " " + rows.length));
      box.append(heading);
      if (!rows.length) box.append(el("p", "task-empty", empty));
      for (const [label, detail, seq, taskId] of rows) {
        const row = el("div", "health-row");
        const key = taskId ? taskButton(taskId) : el("span", "meta-mono", label);
        if (seq) {
          const jump = el("button", "seq-btn", label, { type: "button" });
          jump.addEventListener("click", () => jumpToPost(seq));
          row.append(jump);
        } else row.append(key);
        row.append(el("span", "health-detail", detail));
        box.append(row);
      }
      panel.append(box);
    };
    const money = value => "$" + value.toFixed(2);
    const budget = data.checkpoint?.budgetUsd;
    const costs = data.history.some(p => p.costUsd != null);
    const stats = el("div", "stat-strip");
    stats.append(
      statCell("Open checks", data.issues.length, data.readyToClose ? "is-done" : "is-waiting"),
      statCell("Workers running", data.running, "is-working", () => setTab("members"), "Open Members"),
      statCell("In review", data.reviews.length, "is-review", () => setTab("kanban")),
      statCell("Unread handoffs", data.outstanding.length, "is-tasks", () => setTab("board"), "Open Board"),
      statCell("Reported cost", (costs ? money(data.spent) : "Unknown") + (budget == null ? "" : " / " + money(budget))),
    );
    panel.append(stats);
    section("Needs attention", [
      ...data.warnings.map(w => ["Check", w]),
      ...data.issues.map(i => {
        const match = /^(.+) is (in_review|in_progress|todo|blocked)$/.exec(i);
        return match ? [match[1], { in_review: "In review", in_progress: "In progress", todo: "Pending", blocked: "Blocked" }[match[2]], null, match[1]] : ["Check", i];
      }),
    ], "No open checks.");
    section("Review queue", data.reviews.map(r => [r.id, (r.reviewers?.join(", ") || "Unassigned") + " \u00b7 " + (r.revision || "Missing revision"), null, r.id]), "No pending reviews.");
    const path = el("section", "card health-section health-path");
    path.append(el("h3", "collapse-title", "Critical path", { title: "Longest chain by remaining card count" }));
    const chain = el("div", "health-chain");
    for (const id of data.criticalPath) {
      if (chain.childElementCount) chain.append(el("span", "meta-mono", "\u2192"));
      chain.append(taskButton(id));
    }
    if (!data.criticalPath.length) chain.append(el("span", "", "No remaining cards."));
    path.append(chain);
    panel.append(path);
    section("Dependencies", data.dependencies.map(t => [t.id, t.waitingFor.length ? "Waits for " + t.waitingFor.join(", ") : "No pending dependencies", null, t.id]), "No open cards.");
    section("Unread handoffs", data.outstanding.map(a => ["#" + a.seq + " \u00b7 " + a.agent, a.state + (a.taskId ? " \u00b7 " + a.taskId : ""), a.seq]), "All notifications read.");
    section("Reported usage and reviews", data.history.slice().reverse().map(p => [
      "#" + p.seq + " \u00b7 " + p.agent, [p.model, p.role, p.verdict, p.tokens != null && p.tokens.toLocaleString() + " tokens",
        p.costUsd != null && money(p.costUsd), p.durationMs != null && (p.durationMs / 1000).toFixed(1) + " s"].filter(Boolean).join(" \u00b7 "), p.seq,
    ]), "No usage or reviews reported.");
    const events = getMembers(session).map(m => [m.joinedAt || "", m.name, "Joined"]);
    for (const p of getPosts(session)) events.push([p.time || "", p.agent, "#" + p.seq + " \u00b7 " + (p.evidence?.verdict || p.taskStatus || p.kind) + (p.taskId ? " \u00b7 " + p.taskId : "")]);
    events.sort((a,b) => String(b[0]).localeCompare(String(a[0])));
    section("Recent activity", events.slice(0, 30).map(([time, name, action]) => [Number.isFinite(Date.parse(time)) ? new Date(time).toLocaleTimeString() : "Unknown", name + " \u00b7 " + action]), "No activity yet.");
    root.replaceChildren(panel);
  }

  function renderView() {
    memberNameSet = new Set(getMembers(state.session).map((m) => m.name));
    const tasks = Array.isArray(state.session?.tasks) ? state.session.tasks.filter((t) => t?.id) : [];
    taskIdMap = new Map(tasks.map((t) => [String(t.id).toLowerCase(), t]));
    taskTokenRe = buildTaskTokenRe(tasks);
    renderHeader();
    const prevScroll = dom.view.scrollTop;
    const inner = el("div", state.tab === "kanban" ? "view-inner is-wide" : "view-inner");
    if (!state.session) {
      const empty = el("div", "empty");
      empty.append(createWolfSvg("alpha", "alpha", "waiting", 64, 48), el("div", "", "No active session. Waiting for alpha to start one."));
      inner.appendChild(empty);
    } else if (state.tab === "overview") renderOverview(inner);
    else if (state.tab === "board") renderBoard(inner);
    else if (state.tab === "members") renderMembers(inner);
    else if (state.tab === "kanban") renderKanbanTab(inner);
    else if (state.tab === "health") {
      // Keep the current report and scroll position until the latest response is ready.
      const current = dom.view.firstElementChild;
      if (current?.dataset.healthSession === state.session.id) {
        renderHealth(current, state.session);
        renderDrawer();
        return;
      }
      inner.dataset.healthSession = state.session.id;
      renderHealth(inner, state.session);
    }
    else if (state.tab === "tools") renderTools(inner);
    else renderGraph(inner);
    dom.view.replaceChildren(inner);
    dom.view.scrollTop = prevScroll;
    renderDrawer();
  }

  function setTab(nextTab) {
    if (nextTab !== "graph") stopPlayback();
    state.tab = nextTab;
    for (const btn of dom.tabs) {
      const active = btn.dataset.tab === nextTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    dom.view.scrollTop = 0;
    renderView();
  }

  // Read-only API & SSE
  const apiGet = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  async function loadSessions() {
    const data = await apiGet("/api/sessions");
    state.sessions = (Array.isArray(data?.sessions) ? data.sessions : []).sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || 0) || 0) - (Date.parse(a.updatedAt || a.createdAt || 0) || 0));
    state.activeSessionId = data?.activeSessionId || null;
    renderHeader();
    return state.sessions;
  }

  async function selectSession(id, updateUrl = true) {
    stopPlayback();
    state.scrubSeq = null;
    state.selectedMember = null;
    state.selectedTaskId = null;
    state.boardTaskFilter = null;
    if (id !== state.selectedSessionId) { state.expandedTerritories = new Set(); state.boardVisibleLimit = 80; }
    state.selectedSessionId = id || null;
    if (!id) { state.session = null; renderView(); return; }
    const data = await apiGet(`/api/sessions/${encodeURIComponent(id)}`);
    state.session = data?.session || data;
    if (updateUrl) {
      try { const u = new URL(window.location.href); u.searchParams.set("session", id); window.history.replaceState(null, "", u.toString()); } catch {}
    }
    renderView();
  }

  const setSseState = (live) => {
    state.sseConnected = live;
    dom.sseStatus.className = `sse-status ${live ? "is-live" : "is-reconnecting"}`;
    dom.sseLabel.textContent = live ? "Live" : "Reconnecting";
  };

  // Coalesce SSE bursts into at most one render per frame.
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderView(); });
  }

  function handleSse(eventType, raw) {
    setSseState(true);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return; }
    if (!parsed || typeof parsed !== "object") return;
    const data = parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
    const sid = parsed.sessionId || data.sessionId || data.session?.id || null;
    const type = eventType || parsed.type;

    if (type === "snapshot") {
      if (Array.isArray(data.sessions)) { state.sessions = data.sessions; state.activeSessionId = data.activeSessionId ?? state.activeSessionId; }
      if (data.session?.id && (!state.selectedSessionId || state.selectedSessionId === data.session.id)) {
        state.selectedSessionId = data.session.id;
        state.session = data.session;
        scheduleRender();
      } else renderHeader();
      return;
    }
    if (type === "session_updated") {
      if (data.activeSessionId !== undefined) state.activeSessionId = data.activeSessionId;
      if (data.session?.id) {
        const summary = { id: data.session.id, title: data.session.title, status: data.session.status, updatedAt: data.session.updatedAt };
        const idx = state.sessions.findIndex((s) => s.id === summary.id);
        if (idx >= 0) state.sessions[idx] = { ...state.sessions[idx], ...summary }; else state.sessions.unshift(summary);
        if (!state.selectedSessionId || state.selectedSessionId === summary.id) {
          state.selectedSessionId = summary.id;
          state.session = data.session;
          scheduleRender();
        } else renderHeader();
      }
      return;
    }
    if (!state.session || (sid && sid !== state.session.id)) return;
    if (type === "member_updated" && data.member?.name) {
      if (!state.session.members || Array.isArray(state.session.members)) state.session.members = {};
      state.session.members[data.member.name] = data.member;
      scheduleRender();
    } else if (type === "post_created" && data.post && typeof data.post.seq === "number") {
      if (!Array.isArray(state.session.posts)) state.session.posts = [];
      const idx = state.session.posts.findIndex((p) => p.seq === data.post.seq);
      if (idx >= 0) state.session.posts[idx] = data.post; else state.session.posts.push(data.post);
      if (state.session.members?.[data.post.agent]) state.session.members[data.post.agent].lastPostSeq = data.post.seq;
      scheduleRender();
    } else if (type === "task_updated") {
      let tasks = Array.isArray(state.session.tasks) ? state.session.tasks.slice() : [];
      if (Array.isArray(data.tasks)) tasks = data.tasks.slice();
      else {
        if (data.task?.id) {
          const idx = tasks.findIndex((t) => t.id === data.task.id);
          if (idx >= 0) tasks[idx] = data.task; else tasks.push(data.task);
        }
        if (typeof data.deletedId === "string") tasks = tasks.filter((t) => t.id !== data.deletedId);
      }
      state.session.tasks = tasks;
      scheduleRender();
    } else if (type === "tools_updated" && Array.isArray(data.tools)) {
      state.session.tools = data.tools;
      scheduleRender();
    } else if (type === "channel_updated" && data.channels) {
      const next = {};
      for (const ch of Array.isArray(data.channels) ? data.channels : Object.values(data.channels)) if (ch?.name) next[ch.name] = ch;
      state.session.channels = next;
      scheduleRender();
    }
  }

  function connectSse() {
    const es = new EventSource("/api/events");
    es.onopen = () => {
      const reconnected = state.hasConnectedOnce && !state.sseConnected;
      state.hasConnectedOnce = true;
      setSseState(true);
      if (reconnected) loadSessions().then(() => (state.selectedSessionId ? selectSession(state.selectedSessionId, false) : null)).catch(() => {});
    };
    es.onerror = () => setSseState(false);
    for (const evt of ["snapshot", "session_updated", "member_updated", "post_created", "channel_updated", "task_updated", "tools_updated"]) {
      es.addEventListener(evt, (e) => handleSse(evt, e.data));
    }
    es.onmessage = (e) => handleSse(null, e.data);
  }

  async function init() {
    for (const btn of dom.tabs) btn.addEventListener("click", () => setTab(btn.dataset.tab));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.selectedTaskId) closeTask(); });
    dom.sessionSelect.addEventListener("change", () => { if (dom.sessionSelect.value) selectSession(dom.sessionSelect.value, true).catch(() => {}); });
    // Open the never-ending SSE stream after the load event so previews that wait for load finish.
    if (document.readyState === "complete") connectSse(); else window.addEventListener("load", connectSse, { once: true });
    setInterval(() => {
      renderTelemetry();
      if (state.tab === "health") renderView();
    }, 30000);
    try {
      const list = await loadSessions();
      const params = new URLSearchParams(window.location.search);
      const qId = params.get("session") || params.get("sessionId");
      await selectSession(qId || state.activeSessionId || list[0]?.id || null, Boolean(qId));
    } catch {
      renderView();
    }
  }

  init();
})();
