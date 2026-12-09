/* ==========================================================================
   T3 PACK — Live Pack Board Client
   Pure vanilla JS, zero external dependencies, crisp pixel-art wolves,
   strict XSS escaping
   ========================================================================== */

(() => {
  "use strict";

  // --------------------------------------------------------------------------
  // Pixel-Art Side-Profile Wolf Generator (24x16 crispEdges inline SVG)
  // --------------------------------------------------------------------------
  // Legend:
  //   . = transparent
  //   O = dark outline / nose   D = shadow fur          M = main coat fur
  //   L = light muzzle / belly  E = eye pixel           V = animated sound wave
  //   S = ridge shadow stone    H = ridge top stone (Alpha elevation ledge)
  const POSE_WORKING = [
    ".....................V..",
    ".................MO.V.V.",
    ".............O..MML..V.V",
    "............OM.MMLL...V.",
    "............OMMEML......",
    "...........OMMMMMLL.....",
    "..........ODMMMMMLL.....",
    ".........ODMMMMMMLL.....",
    "........ODMMMMMMML......",
    ".......ODMMMMMMMMD......",
    ".L....ODMMMMMMMMD.......",
    ".LM..ODMMMMD.MMMD.......",
    "..MMOODMMMMD..MMD.......",
    "...DDDDMMMD...MMD.......",
    "......ODDDMM..MML.......",
    "........................",
  ];

  const POSE_WAITING = [
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "...............O.O......",
    "........OOOOO..OMM......",
    "......OMMMMMMOOMMMEM....",
    "....OMMMMMMMMMMMMMMMMO..",
    "..OMMMMDMMMMMMMDMMMMLL..",
    ".LLMMMDMMMMMMMMDLLLLLLL.",
    ".LLDDDDDDDDDDDDDMMMMMMO.",
    "........................",
  ];

  const POSE_DONE = [
    "........................",
    "........................",
    "...............O.O......",
    "...............OMM......",
    "..............OMMMEMM...",
    ".............ODMMMMMMMO.",
    "............ODMMMMMMLL..",
    "......OO...OODMMMMMLL...",
    "....OMMMOOOOMMMMMMML....",
    "..OMMMMMMMMMMMMMMMML....",
    ".LLMMMD.ODMMDLLLLMMMD...",
    ".LLM....ODMMD....MDMD...",
    "........OD.MD...MD.MD...",
    ".......OD..MD...MD.MD...",
    ".......MO..MO...MO.MO...",
    "........................",
  ];

  const ALPHA_RIDGE_ROW = {
    working: ".....SHHHHHHHHHHHHS.....",
    waiting: ".SHHHHHHHHHHHHHHHHHHHHS.",
    done: ".....SHHHHHHHHHHHHHHHS..",
  };

  const ALPHA_PALETTE = {
    key: "timber-silver",
    M: "#aeb4bc",
    L: "#d8dde3",
    D: "#7b828c",
    O: "#2e333c",
    E: "#d9a452",
    V: "#d9a452",
    S: "#394252",
    H: "#556176",
  };

  const USER_PALETTE = {
    key: "frost-grey",
    M: "#b8c0c8",
    L: "#e2e7ec",
    D: "#828a94",
    O: "#31363f",
    E: "#d9a452",
    V: "#b8c0c8",
    S: "#394252",
    H: "#556176",
  };

  // 8 desaturated natural-grey worker wolf coats with subtle earthy/mineral tints
  const WORKER_PALETTES = [
    {
      key: "timber-ash",
      M: "#8f959c",
      L: "#c4c9cf",
      D: "#636970",
      O: "#2b2f36",
      E: "#d4c39a",
      V: "#c4c9cf",
    },
    {
      key: "russet-grey",
      M: "#9e7e78",
      L: "#cbb6b1",
      D: "#6f5550",
      O: "#302423",
      E: "#dec49b",
      V: "#cbb6b1",
    },
    {
      key: "arctic-blue-grey",
      M: "#7a8c9b",
      L: "#b5c3ce",
      D: "#526270",
      O: "#232c35",
      E: "#cfdbe3",
      V: "#b5c3ce",
    },
    {
      key: "moss-sage-grey",
      M: "#7f8f83",
      L: "#b8c4bb",
      D: "#56645a",
      O: "#242c27",
      E: "#d4cfa0",
      V: "#b8c4bb",
    },
    {
      key: "dusty-ochre-grey",
      M: "#9e907b",
      L: "#cdc3b3",
      D: "#6e6352",
      O: "#2f2a22",
      E: "#e0c896",
      V: "#cdc3b3",
    },
    {
      key: "dusk-mauve-grey",
      M: "#8d7f90",
      L: "#c2b7c5",
      D: "#615564",
      O: "#2a242c",
      E: "#d8cadc",
      V: "#c2b7c5",
    },
    {
      key: "charcoal-smoke",
      M: "#6b717a",
      L: "#a1a7b0",
      D: "#494e56",
      O: "#1f2228",
      E: "#d9b46c",
      V: "#a1a7b0",
    },
    {
      key: "warm-clay-grey",
      M: "#968073",
      L: "#c8b9af",
      D: "#68564c",
      O: "#2d2520",
      E: "#dcc194",
      V: "#c8b9af",
    },
  ];

  const wolfSvgCache = new Map();

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function isAlphaIdentity(name, role) {
    const n = String(name || "").trim().toLowerCase();
    const r = String(role || "").trim().toLowerCase();
    return (
      n === "coordinator" ||
      n === "alpha" ||
      n === "lead" ||
      r === "coordinator" ||
      r === "alpha" ||
      r === "lead"
    );
  }

  function getWolfPalette(name, role) {
    if (isAlphaIdentity(name, role)) {
      return { palette: ALPHA_PALETTE, isAlpha: true };
    }
    const cleanName = String(name || "").trim().toLowerCase();
    if (cleanName === "user" || cleanName === "human") {
      return { palette: USER_PALETTE, isAlpha: false };
    }
    const idx = hashString(cleanName || "pack") % WORKER_PALETTES.length;
    return { palette: WORKER_PALETTES[idx], isAlpha: false };
  }

  function resolvePoseKey(memberState) {
    const s = String(memberState || "done").toLowerCase();
    if (s === "working") return "working";
    if (s === "waiting" || s === "dismissed") return "waiting";
    return "done";
  }

  function buildPixelWolfSvg(palette, isAlpha, poseState, width, height) {
    const poseKey = resolvePoseKey(poseState);
    const cacheKey = `${palette.key}:${isAlpha ? "a" : "w"}:${poseKey}:${width}x${height}`;
    const cached = wolfSvgCache.get(cacheKey);
    if (cached) return cached;

    const baseGrid =
      poseKey === "working"
        ? POSE_WORKING
        : poseKey === "waiting"
          ? POSE_WAITING
          : POSE_DONE;

    const grid = isAlpha
      ? [...baseGrid.slice(0, 15), ALPHA_RIDGE_ROW[poseKey]]
      : baseGrid;

    const bodyRects = [];
    const waveRects = [];

    // Run-length merge contiguous horizontal pixels of the same tone
    for (let y = 0; y < grid.length; y += 1) {
      const row = grid[y];
      let x = 0;
      while (x < row.length) {
        const ch = row[x];
        if (ch === ".") {
          x += 1;
          continue;
        }
        let end = x + 1;
        while (end < row.length && row[end] === ch) {
          end += 1;
        }
        const fill = palette[ch];
        if (fill) {
          const rect = `<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${fill}"/>`;
          if (ch === "V") {
            waveRects.push(rect);
          } else {
            bodyRects.push(rect);
          }
        }
        x = end;
      }
    }

    const waveGroup = waveRects.length
      ? `<g class="wolf-waves">${waveRects.join("")}</g>`
      : "";
    const cls = `pixel-wolf ${isAlpha ? "pixel-wolf-alpha" : "pixel-wolf-worker"} pose-${poseKey}`;
    const svg = `<svg class="${cls}" viewBox="0 0 24 16" width="${width}" height="${height}" shape-rendering="crispEdges" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">${waveGroup}${bodyRects.join("")}</svg>`;
    wolfSvgCache.set(cacheKey, svg);
    return svg;
  }

  function renderWolfAvatarHtml(name, role, variant = "roster", memberState = "done") {
    const { palette, isAlpha } = getWolfPalette(name, role);
    const isDismissed = String(memberState || "").toLowerCase() === "dismissed";
    const dismissedCls = isDismissed ? " wolf-avatar-dismissed" : "";

    if (variant === "mini") {
      const w = isAlpha ? 24 : 21;
      const h = isAlpha ? 16 : 14;
      return `<span class="wolf-avatar-mini${dismissedCls}">${buildPixelWolfSvg(palette, isAlpha, memberState, w, h)}</span>`;
    }
    if (variant === "post") {
      const w = isAlpha ? 39 : 30;
      const h = isAlpha ? 26 : 20;
      const cls = isAlpha
        ? `wolf-avatar wolf-avatar-post wolf-avatar-alpha${dismissedCls}`
        : `wolf-avatar wolf-avatar-post${dismissedCls}`;
      return `<span class="${cls}" style="border-color:${palette.M}55;">${buildPixelWolfSvg(palette, isAlpha, memberState, w, h)}</span>`;
    }
    // roster variant: 54x36 for Alpha, 42x28 for workers
    const w = isAlpha ? 54 : 42;
    const h = isAlpha ? 36 : 28;
    const cls = isAlpha
      ? `wolf-avatar wolf-avatar-roster wolf-avatar-alpha${dismissedCls}`
      : `wolf-avatar wolf-avatar-roster${dismissedCls}`;
    return `<span class="${cls}" style="border-color:${palette.M}55;">${buildPixelWolfSvg(palette, isAlpha, memberState, w, h)}</span>`;
  }

  // --------------------------------------------------------------------------
  // State
  // --------------------------------------------------------------------------
  const state = {
    sessions: [],
    activeSessionId: null,
    selectedSessionId: null,
    session: null,
    selectedChannel: "all",
    memberFilter: null,
    unreadByChannel: new Map(),
    unseenInCurrentView: 0,
    isAtBottom: true,
    sending: false,
    sseConnected: false,
    hasConnectedOnce: false,
    eventSource: null,
    rosterOpen: true,
    planOpen: true,
  };

  // --------------------------------------------------------------------------
  // DOM References
  // --------------------------------------------------------------------------
  const dom = {
    sessionSelect: document.getElementById("session-select"),
    sseBadge: document.getElementById("sse-badge"),
    sseLabel: document.querySelector("#sse-badge .sse-label"),
    sessionTitle: document.getElementById("session-title"),
    sessionGoal: document.getElementById("session-goal"),
    sessionStatusPill: document.getElementById("session-status-pill"),
    sessionStats: document.getElementById("session-stats"),

    rosterCount: document.getElementById("roster-count"),
    rosterToggle: document.getElementById("roster-toggle"),
    rosterList: document.getElementById("roster-list"),

    planPanel: document.getElementById("plan-panel"),
    planCount: document.getElementById("plan-count"),
    planToggle: document.getElementById("plan-toggle"),
    planBody: document.getElementById("plan-body"),

    channelList: document.getElementById("channel-list"),
    activeFilters: document.getElementById("active-filters"),

    boardFeed: document.getElementById("board-feed"),
    emptyWolf: document.getElementById("empty-wolf"),
    jumpLatest: document.getElementById("jump-latest"),
    jumpLatestLabel: document.getElementById("jump-latest-label"),

    composerForm: document.getElementById("composer-form"),
    composerChannel: document.getElementById("composer-channel"),
    composerInput: document.getElementById("composer-input"),
    composerSend: document.getElementById("composer-send"),
    composerFeedback: document.getElementById("composer-feedback"),
    insertAllBtn: document.getElementById("insert-all-btn"),
  };

  // --------------------------------------------------------------------------
  // Escaping & Formatting Helpers (Strict XSS Prevention)
  // --------------------------------------------------------------------------
  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }

  function isSafeImageSrc(src) {
    if (typeof src !== "string") return false;
    const trimmed = src.trim();
    if (!trimmed) return false;
    return (
      trimmed.startsWith("https://") ||
      trimmed.startsWith("http://") ||
      trimmed.startsWith("/") ||
      trimmed.startsWith("data:image/")
    );
  }

  function formatMemberStateLabel(memberState) {
    switch (memberState) {
      case "working":
        return "Working";
      case "waiting":
        return "Waiting";
      case "done":
        return "Done";
      case "dismissed":
        return "Dismissed";
      default:
        return "Waiting";
    }
  }

  function normalizeMemberState(rawState) {
    const s = String(rawState || "waiting").toLowerCase();
    if (s === "working" || s === "waiting" || s === "done" || s === "dismissed") {
      return s;
    }
    return "waiting";
  }

  function getProviderMeta(provider, model, agentName) {
    const p = String(provider || "").toLowerCase();
    const m = String(model || "").toLowerCase();
    const combined = `${p} ${m}`;

    let cls = "provider-other";
    if (agentName === "user" || p === "user" || p === "human") {
      cls = "provider-user";
    } else if (
      combined.includes("claude") ||
      combined.includes("anthropic") ||
      combined.includes("sonnet") ||
      combined.includes("opus") ||
      combined.includes("haiku")
    ) {
      cls = "provider-claude";
    } else if (
      combined.includes("gemini") ||
      combined.includes("antigravity") ||
      combined.includes("google")
    ) {
      cls = "provider-gemini";
    } else if (
      combined.includes("codex") ||
      combined.includes("openai") ||
      combined.includes("gpt") ||
      /\bo[134]\b/.test(combined)
    ) {
      cls = "provider-codex";
    }

    const parts = [];
    if (provider) parts.push(provider);
    if (model) parts.push(model);
    const label = parts.join(" / ");

    return { cls, label };
  }

  function formatTime(rawTime) {
    if (!rawTime) return { short: "", full: "" };
    const raw = String(rawTime);
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) {
      const match = raw.match(/\b(\d{2}:\d{2}:\d{2})\b/);
      return { short: match ? match[1] : raw, full: raw };
    }
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    const ss = String(date.getSeconds()).padStart(2, "0");
    return {
      short: `${hh}:${mm}:${ss}`,
      full: date.toLocaleString(),
    };
  }

  // --------------------------------------------------------------------------
  // Safe Markdown-Lite Renderer
  // --------------------------------------------------------------------------
  function renderInlineSafe(escapedText) {
    let out = escapedText;

    // Inline status badges: [done], [blocked], [stall]
    out = out.replace(/\[(done|blocked|stall)\]/gi, (_m, tag) => {
      const lower = tag.toLowerCase();
      return `<span class="inline-status-badge inline-status-${lower}">[${lower}]</span>`;
    });

    // Bold **text**
    out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");

    // Italic *text*
    out = out.replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

    // Channel mentions @#channel
    out = out.replace(
      /(^|[\s(])@#([a-zA-Z0-9][a-zA-Z0-9_-]*)/g,
      (_m, prefix, chan) =>
        `${prefix}<span class="channel-mention-pill" data-channel="${chan}" title="Switch to #${chan}">@#${chan}</span>`
    );

    // Agent / broadcast mentions @name / @all
    out = out.replace(
      /(^|[\s(])@([a-zA-Z0-9][a-zA-Z0-9_-]*)/g,
      (_m, prefix, name) => {
        const isAll = name.toLowerCase() === "all";
        const cls = isAll ? "mention-pill mention-all" : "mention-pill";
        return `${prefix}<span class="${cls}" data-mention="${name}" title="Mention @${name}">@${name}</span>`;
      }
    );

    // Sequence references #12 (ignore HTML entities like &#39;)
    out = out.replace(
      /(^|[\s([,])#(\d+)\b/g,
      (_m, prefix, seq) =>
        `${prefix}<span class="seq-ref" data-seq="${seq}" title="Jump to #${seq}">#${seq}</span>`
    );

    return out;
  }

  function renderTextChunkWithInlineCode(chunk) {
    const parts = chunk.split(/(`[^`\n]+`)/g);
    let html = "";
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part) continue;
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        const inner = part.slice(1, -1);
        html += `<code class="inline-code">${escapeHtml(inner)}</code>`;
      } else {
        html += renderInlineSafe(escapeHtml(part));
      }
    }
    return html;
  }

  function renderProseBlock(rawProse) {
    const trimmed = rawProse.replace(/^\n+|\n+$/g, "");
    if (!trimmed) return "";
    const paragraphs = trimmed.split(/\n{2,}/);
    return paragraphs
      .map((para) => {
        const lines = para.split("\n").map(renderTextChunkWithInlineCode).join("<br>");
        return `<p>${lines}</p>`;
      })
      .join("");
  }

  function renderPostText(rawText) {
    const text = String(rawText ?? "").replace(/\r\n/g, "\n");
    if (!text.trim()) return "";

    const fenceRe = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
    let lastIndex = 0;
    let match;
    let html = "";

    while ((match = fenceRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        html += renderProseBlock(text.slice(lastIndex, match.index));
      }
      const lang = (match[1] || "").trim();
      const code = (match[2] || "").replace(/\n$/, "");
      const langHtml = lang
        ? `<div class="code-block-lang">${escapeHtml(lang)}</div>`
        : "";
      html += `<div class="code-block-wrap">${langHtml}<pre class="code-block"><code>${escapeHtml(code)}</code></pre></div>`;
      lastIndex = fenceRe.lastIndex;
    }

    if (lastIndex < text.length) {
      html += renderProseBlock(text.slice(lastIndex));
    }

    return html;
  }

  // --------------------------------------------------------------------------
  // Data Normalization Helpers
  // --------------------------------------------------------------------------
  function getMembersList(session) {
    if (!session || !session.members) return [];
    const list = Array.isArray(session.members)
      ? session.members.slice()
      : Object.values(session.members);

    const stateOrder = { working: 0, waiting: 1, done: 2, dismissed: 3 };
    return list.sort((a, b) => {
      const aAlpha = isAlphaIdentity(a.name, a.role);
      const bAlpha = isAlphaIdentity(b.name, b.role);
      if (aAlpha && !bAlpha) return -1;
      if (bAlpha && !aAlpha) return 1;
      const sa = stateOrder[normalizeMemberState(a.state)] ?? 9;
      const sb = stateOrder[normalizeMemberState(b.state)] ?? 9;
      if (sa !== sb) return sa - sb;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
  }

  function getMembersMap(session) {
    const map = new Map();
    for (const m of getMembersList(session)) {
      if (m && m.name) map.set(m.name, m);
    }
    return map;
  }

  function getChannelsList(session) {
    const byName = new Map();
    if (session && session.channels) {
      const raw = Array.isArray(session.channels)
        ? session.channels
        : Object.values(session.channels);
      for (const ch of raw) {
        if (ch && ch.name) byName.set(ch.name, ch);
      }
    }
    if (!byName.has("main")) {
      byName.set("main", { name: "main", topic: "Main pack board", archived: false, subscribers: [] });
    }
    const posts = Array.isArray(session?.posts) ? session.posts : [];
    for (const post of posts) {
      const ch = post?.channel || "main";
      if (!byName.has(ch)) {
        byName.set(ch, { name: ch, topic: "", archived: false, subscribers: [] });
      }
    }

    return Array.from(byName.values()).sort((a, b) => {
      if (a.name === "main") return -1;
      if (b.name === "main") return 1;
      if (Boolean(a.archived) !== Boolean(b.archived)) return a.archived ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }

  function getPostsList(session) {
    if (!session || !Array.isArray(session.posts)) return [];
    return session.posts.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
  }

  function upsertMemberInState(member) {
    if (!state.session || !member || !member.name) return;
    if (!state.session.members || Array.isArray(state.session.members)) {
      const record = {};
      if (Array.isArray(state.session.members)) {
        for (const m of state.session.members) {
          if (m && m.name) record[m.name] = m;
        }
      }
      state.session.members = record;
    }
    state.session.members[member.name] = member;
  }

  function upsertPostInState(post) {
    if (!state.session || !post || typeof post.seq !== "number") return false;
    if (!Array.isArray(state.session.posts)) state.session.posts = [];
    const idx = state.session.posts.findIndex((p) => p.seq === post.seq);
    let isNew = false;
    if (idx >= 0) {
      state.session.posts[idx] = post;
    } else {
      state.session.posts.push(post);
      state.session.posts.sort((a, b) => a.seq - b.seq);
      isNew = true;
    }
    if (typeof state.session.head !== "number" || post.seq > state.session.head) {
      state.session.head = post.seq;
    }
    const members = state.session.members;
    if (members && !Array.isArray(members) && post.agent && members[post.agent]) {
      const m = members[post.agent];
      if (!m.lastPostSeq || post.seq > m.lastPostSeq) {
        m.lastPostSeq = post.seq;
        m.lastPostTime = post.time || m.lastPostTime;
      }
    }
    return isNew;
  }

  function upsertChannelsInState(channelsPayload, singleChannel) {
    if (!state.session) return;
    if (!state.session.channels || Array.isArray(state.session.channels)) {
      state.session.channels = {};
    }
    if (Array.isArray(channelsPayload)) {
      const next = {};
      for (const ch of channelsPayload) {
        if (ch && ch.name) next[ch.name] = ch;
      }
      state.session.channels = next;
    } else if (channelsPayload && typeof channelsPayload === "object") {
      state.session.channels = { ...channelsPayload };
    }
    if (singleChannel && singleChannel.name) {
      state.session.channels[singleChannel.name] = singleChannel;
    }
  }

  function upsertSessionSummary(sessionOrSummary) {
    if (!sessionOrSummary || !sessionOrSummary.id) return;
    const membersCount = Array.isArray(sessionOrSummary.members)
      ? sessionOrSummary.members.length
      : sessionOrSummary.members && typeof sessionOrSummary.members === "object"
        ? Object.keys(sessionOrSummary.members).length
        : sessionOrSummary.memberCount ?? 0;

    const postCount = Array.isArray(sessionOrSummary.posts)
      ? sessionOrSummary.posts.length
      : sessionOrSummary.postCount ?? 0;

    const summary = {
      id: sessionOrSummary.id,
      title: sessionOrSummary.title || sessionOrSummary.id,
      status: sessionOrSummary.status || "active",
      createdAt: sessionOrSummary.createdAt || new Date().toISOString(),
      updatedAt: sessionOrSummary.updatedAt || new Date().toISOString(),
      head: sessionOrSummary.head ?? postCount,
      memberCount: membersCount,
      postCount,
      goalTitle: sessionOrSummary.goalTitle || sessionOrSummary.plan?.goalTitle,
      goalLine: sessionOrSummary.goalLine || sessionOrSummary.plan?.goalLine,
    };

    const idx = state.sessions.findIndex((s) => s.id === summary.id);
    if (idx >= 0) {
      state.sessions[idx] = { ...state.sessions[idx], ...summary };
    } else {
      state.sessions.unshift(summary);
    }
  }

  // --------------------------------------------------------------------------
  // API Client
  // --------------------------------------------------------------------------
  async function apiJson(url, options) {
    const res = await fetch(url, options);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && data.error) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  function getSessionIdFromQuery() {
    const params = new URLSearchParams(window.location.search);
    return params.get("session") || params.get("sessionId") || null;
  }

  function syncUrlSessionParam(sessionId) {
    if (!sessionId) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("session", sessionId);
      window.history.replaceState(null, "", url.toString());
    } catch {
      // Ignore if running in a restricted origin
    }
  }

  async function fetchSessionsList() {
    const data = await apiJson("/api/sessions");
    const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
    sessions.sort((a, b) => {
      const ta = Date.parse(a.updatedAt || a.createdAt || 0) || 0;
      const tb = Date.parse(b.updatedAt || b.createdAt || 0) || 0;
      return tb - ta;
    });
    state.sessions = sessions;
    state.activeSessionId = data?.activeSessionId || null;
    renderSessionSelector();
    return { sessions, activeSessionId: state.activeSessionId };
  }

  async function selectSession(sessionId, opts = {}) {
    if (!sessionId) {
      state.selectedSessionId = null;
      state.session = null;
      renderAll({ scrollToBottom: false });
      return;
    }

    const switching = state.selectedSessionId !== sessionId;
    state.selectedSessionId = sessionId;
    if (switching) {
      state.selectedChannel = "all";
      state.memberFilter = null;
      state.unreadByChannel.clear();
      state.unseenInCurrentView = 0;
    }

    try {
      const data = await apiJson(`/api/sessions/${encodeURIComponent(sessionId)}`);
      state.session = data?.session || data;
      upsertSessionSummary(state.session);
      if (opts.updateUrl !== false) {
        syncUrlSessionParam(sessionId);
      }
      renderAll({ scrollToBottom: switching || state.isAtBottom });
    } catch (err) {
      showComposerFeedback(`Failed to load session: ${err.message}`, "error");
    }
  }

  async function initialLoad() {
    if (dom.emptyWolf) {
      dom.emptyWolf.innerHTML = buildPixelWolfSvg(ALPHA_PALETTE, true, "working", 72, 48);
    }

    try {
      const { sessions, activeSessionId } = await fetchSessionsList();
      const querySessionId = getSessionIdFromQuery();
      let targetId = null;

      if (querySessionId) {
        targetId = querySessionId;
      } else if (activeSessionId && sessions.some((s) => s.id === activeSessionId)) {
        targetId = activeSessionId;
      } else if (activeSessionId) {
        targetId = activeSessionId;
      } else if (sessions.length > 0) {
        targetId = sessions[0].id;
      }

      if (targetId) {
        await selectSession(targetId, { updateUrl: Boolean(querySessionId) });
      } else {
        renderAll({ scrollToBottom: false });
      }
    } catch (err) {
      dom.sessionTitle.textContent = "Pack Hub unreachable";
      dom.sessionGoal.textContent = `Could not fetch /api/sessions (${err.message}). Retrying via live stream…`;
      renderSessionSelector();
    }
  }

  // --------------------------------------------------------------------------
  // Rendering
  // --------------------------------------------------------------------------
  function renderAll({ scrollToBottom = false } = {}) {
    renderSessionSelector();
    renderHeaderBanner();
    renderRoster();
    renderPlan();
    renderChannels();
    renderBoard({ scrollToBottom });
    syncComposerState();
  }

  function renderSessionSelector() {
    const select = dom.sessionSelect;
    if (!state.sessions.length) {
      select.innerHTML = `<option value="">No sessions yet</option>`;
      select.disabled = true;
      return;
    }

    select.disabled = false;
    const optionsHtml = state.sessions
      .map((s) => {
        const statusTag = s.status === "closed" ? " [closed]" : "";
        const activeStar = s.id === state.activeSessionId ? "★ " : "";
        const label = `${activeStar}${s.title || s.id}${statusTag}`;
        const selected = s.id === state.selectedSessionId ? " selected" : "";
        return `<option value="${escapeAttr(s.id)}"${selected}>${escapeHtml(label)}</option>`;
      })
      .join("");
    select.innerHTML = optionsHtml;
  }

  function renderHeaderBanner() {
    const session = state.session;
    if (!session) {
      dom.sessionTitle.textContent = "No active session";
      dom.sessionGoal.textContent = "Waiting for coordinator to start a session…";
      dom.sessionStatusPill.hidden = true;
      dom.sessionStats.innerHTML = "";
      return;
    }

    const title = session.title || session.plan?.goalTitle || session.id;
    const goal =
      session.plan?.goalLine ||
      (session.plan?.goalTitle && session.plan.goalTitle !== title ? session.plan.goalTitle : "") ||
      `Session ID: ${session.id}`;

    dom.sessionTitle.textContent = title;
    dom.sessionGoal.textContent = goal;

    const status = session.status === "closed" ? "closed" : "active";
    dom.sessionStatusPill.hidden = false;
    dom.sessionStatusPill.textContent = status;
    dom.sessionStatusPill.className = `status-pill status-${status}`;

    const members = getMembersList(session);
    const workingCount = members.filter((m) => normalizeMemberState(m.state) === "working").length;
    const posts = getPostsList(session);

    dom.sessionStats.innerHTML = `
      <span class="stat-chip${workingCount > 0 ? " stat-working" : ""}" title="Currently working members">
        <strong>${workingCount}</strong>/${members.length} working
      </span>
      <span class="stat-chip" title="Total board messages">
        <strong>${posts.length}</strong> messages
      </span>
    `;
  }

  function renderRoster() {
    const members = getMembersList(state.session);
    dom.rosterCount.textContent = String(members.length);

    if (!members.length) {
      dom.rosterList.innerHTML = `<div class="empty-inline">No pack members joined yet.</div>`;
      return;
    }

    dom.rosterList.innerHTML = members
      .map((m) => {
        const isAlpha = isAlphaIdentity(m.name, m.role);
        const memberState = normalizeMemberState(m.state);
        const wolfHtml = renderWolfAvatarHtml(m.name, m.role, "roster", memberState);
        const providerMeta = getProviderMeta(m.provider, m.model, m.name);
        const stateLabel = formatMemberStateLabel(memberState);
        const lastSeq = typeof m.lastPostSeq === "number" && m.lastPostSeq > 0 ? m.lastPostSeq : 0;
        const isFiltered = state.memberFilter === m.name;

        const roleLabel = m.role || (isAlpha ? "alpha" : "");
        const roleHtml = roleLabel
          ? `<span class="member-role${isAlpha ? " role-alpha" : ""}">${escapeHtml(roleLabel)}</span>`
          : "";

        const providerHtml = providerMeta.label
          ? `<span class="provider-badge ${providerMeta.cls}" title="${escapeAttr(providerMeta.label)}">${escapeHtml(providerMeta.label)}</span>`
          : "";

        const seqHtml = lastSeq
          ? `<button type="button" class="member-seq has-seq" data-jump-seq="${lastSeq}" title="Jump to last message #${lastSeq}">#${lastSeq}</button>`
          : `<span class="member-seq" title="No messages yet">—</span>`;

        return `
          <div class="member-card is-${escapeAttr(memberState)}${isAlpha ? " is-alpha" : ""}${isFiltered ? " is-filtered" : ""}"
               role="listitem"
               data-member-name="${escapeAttr(m.name)}"
               title="Click to @mention ${escapeAttr(m.name)}">
            <div class="member-top">
              <div class="member-ident">
                ${wolfHtml}
                <div class="member-name-wrap">
                  <span class="member-name">${escapeHtml(m.name)}</span>
                  ${roleHtml}
                </div>
              </div>
              <div class="member-actions">
                <button type="button"
                        class="filter-member-btn${isFiltered ? " active" : ""}"
                        data-filter-member="${escapeAttr(m.name)}"
                        title="${isFiltered ? "Clear filter" : `Filter board by ${escapeAttr(m.name)}`}"
                        aria-label="Filter board by ${escapeAttr(m.name)}">
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                    <path d="M2 3.5h12L9.5 8.5v4l-3 1.5v-5.5L2 3.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                  </svg>
                </button>
                ${seqHtml}
              </div>
            </div>
            <div class="member-bottom">
              <div class="member-badges">
                ${providerHtml}
              </div>
              <span class="state-pill state-${escapeAttr(memberState)}">
                <span class="state-dot" aria-hidden="true"></span>
                ${escapeHtml(stateLabel)}
              </span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderPlan() {
    const plan = state.session?.plan;
    const threads = Array.isArray(plan?.threads) ? plan.threads : [];
    const topTasks = plan?.tasks;
    const hasTopTasks =
      (Array.isArray(topTasks) && topTasks.length > 0) ||
      (topTasks && typeof topTasks === "object" && Object.keys(topTasks).length > 0);

    if (!plan || (threads.length === 0 && !hasTopTasks)) {
      dom.planPanel.hidden = true;
      return;
    }

    dom.planPanel.hidden = false;
    const count =
      threads.length > 0
        ? threads.length
        : Array.isArray(topTasks)
          ? topTasks.length
          : Object.keys(topTasks).length;
    dom.planCount.textContent = String(count);

    const membersMap = getMembersMap(state.session);
    const blocks = [];

    if (plan.goalTitle || plan.goalLine) {
      blocks.push(`
        <div class="plan-goal-box">
          ${plan.goalTitle ? `<div class="plan-goal-title">${escapeHtml(plan.goalTitle)}</div>` : ""}
          ${plan.goalLine ? `<div class="plan-goal-line">${escapeHtml(plan.goalLine)}</div>` : ""}
        </div>
      `);
    }

    for (const thread of threads) {
      const label = thread.title || thread.name || thread.id || "Thread";
      const goal = thread.goal || "";
      const assigned = [];
      if (Array.isArray(thread.members)) {
        for (const m of thread.members) assigned.push(m);
      }
      if (Array.isArray(thread.tasks)) {
        for (const t of thread.tasks) {
          if (!assigned.includes(t)) assigned.push(t);
        }
      }

      const statusBadge = thread.status
        ? `<span class="status-pill status-${thread.status === "done" || thread.status === "active" ? "active" : "closed"}">${escapeHtml(thread.status)}</span>`
        : "";

      const pillsHtml = assigned.length
        ? `<div class="plan-task-pills">${assigned
            .map((memberName) => {
              const member = membersMap.get(memberName);
              const miniWolf = renderWolfAvatarHtml(memberName, member?.role, "mini", member?.state || "done");
              return `<button type="button" class="plan-member-pill" data-mention="${escapeAttr(memberName)}" title="Mention @${escapeAttr(memberName)}">${miniWolf}<span>@${escapeHtml(memberName)}</span></button>`;
            })
            .join("")}</div>`
        : "";

      blocks.push(`
        <div class="plan-thread">
          <div class="plan-thread-head">
            <span class="plan-thread-name">${escapeHtml(label)}</span>
            ${statusBadge}
          </div>
          ${goal ? `<div class="plan-thread-goal">${escapeHtml(goal)}</div>` : ""}
          ${pillsHtml}
        </div>
      `);
    }

    if (threads.length === 0 && hasTopTasks) {
      if (Array.isArray(topTasks)) {
        blocks.push(`
          <div class="plan-thread">
            <div class="plan-thread-head"><span class="plan-thread-name">Tasks</span></div>
            <div class="plan-task-pills">
              ${topTasks.map((t) => `<span class="plan-member-pill">${escapeHtml(t)}</span>`).join("")}
            </div>
          </div>
        `);
      } else {
        for (const [owner, ownerTasks] of Object.entries(topTasks)) {
          const items = Array.isArray(ownerTasks) ? ownerTasks : [String(ownerTasks)];
          const member = membersMap.get(owner);
          const miniWolf = renderWolfAvatarHtml(owner, member?.role, "mini", member?.state || "done");
          blocks.push(`
            <div class="plan-thread">
              <div class="plan-thread-head">
                <button type="button" class="plan-member-pill" data-mention="${escapeAttr(owner)}">${miniWolf}<span>@${escapeHtml(owner)}</span></button>
              </div>
              <div class="plan-thread-goal">${items.map(escapeHtml).join(" · ")}</div>
            </div>
          `);
        }
      }
    }

    dom.planBody.innerHTML = blocks.join("");
  }

  function renderChannels() {
    const session = state.session;
    const channels = getChannelsList(session);
    const posts = getPostsList(session);

    const counts = new Map();
    for (const p of posts) {
      const ch = p.channel || "main";
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }

    if (
      state.selectedChannel !== "all" &&
      !channels.some((c) => c.name === state.selectedChannel)
    ) {
      state.selectedChannel = "all";
    }

    const tabs = [];
    tabs.push(`
      <button type="button"
              role="tab"
              aria-selected="${state.selectedChannel === "all"}"
              class="channel-tab${state.selectedChannel === "all" ? " active" : ""}"
              data-select-channel="all">
        <span>#all</span>
        <span class="channel-count">${posts.length}</span>
      </button>
    `);

    for (const ch of channels) {
      const count = counts.get(ch.name) || 0;
      const unread = state.unreadByChannel.get(ch.name) || 0;
      const isActive = state.selectedChannel === ch.name;
      const archivedClass = ch.archived ? " archived" : "";
      const title = ch.topic ? `#${ch.name} — ${ch.topic}` : `#${ch.name}`;

      tabs.push(`
        <button type="button"
                role="tab"
                aria-selected="${isActive}"
                class="channel-tab${isActive ? " active" : ""}${archivedClass}"
                data-select-channel="${escapeAttr(ch.name)}"
                title="${escapeAttr(title)}">
          <span>#${escapeHtml(ch.name)}</span>
          <span class="channel-count">${count}</span>
          ${unread > 0 && !isActive ? `<span class="channel-unread">+${unread}</span>` : ""}
          ${ch.archived ? `<span class="channel-archived-tag">archived</span>` : ""}
        </button>
      `);
    }

    dom.channelList.innerHTML = tabs.join("");

    if (state.memberFilter) {
      dom.activeFilters.hidden = false;
      dom.activeFilters.innerHTML = `
        <span class="filter-chip">
          Filtered: @${escapeHtml(state.memberFilter)}
          <button type="button" id="clear-member-filter" title="Clear member filter" aria-label="Clear member filter">&times;</button>
        </span>
      `;
    } else {
      dom.activeFilters.hidden = true;
      dom.activeFilters.innerHTML = "";
    }

    const currentComposerCh = dom.composerChannel.value || "main";
    const activeChannels = channels.filter((c) => !c.archived);
    const selectableChannels = activeChannels.length ? activeChannels : channels;
    dom.composerChannel.innerHTML = selectableChannels
      .map(
        (ch) =>
          `<option value="${escapeAttr(ch.name)}">#${escapeHtml(ch.name)}</option>`
      )
      .join("");

    if (
      state.selectedChannel !== "all" &&
      selectableChannels.some((c) => c.name === state.selectedChannel)
    ) {
      dom.composerChannel.value = state.selectedChannel;
    } else if (selectableChannels.some((c) => c.name === currentComposerCh)) {
      dom.composerChannel.value = currentComposerCh;
    } else if (selectableChannels.length) {
      dom.composerChannel.value = selectableChannels[0].name;
    }
  }

  function matchesFilters(post) {
    if (!post) return false;
    const ch = post.channel || "main";
    if (state.selectedChannel !== "all" && ch !== state.selectedChannel) {
      return false;
    }
    if (state.memberFilter) {
      const target = state.memberFilter;
      const isAuthor = post.agent === target;
      const isMentioned =
        Array.isArray(post.mentions) && post.mentions.includes(target);
      const textHasMention =
        typeof post.text === "string" &&
        new RegExp(`(^|[\\s(])@${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(
          post.text
        );
      if (!isAuthor && !isMentioned && !textHasMention) {
        return false;
      }
    }
    return true;
  }

  function renderScreenshotCard(screenshot) {
    if (!screenshot) return "";
    const rawPath =
      typeof screenshot === "string" ? screenshot : screenshot.path || "";
    const caption =
      typeof screenshot === "string" ? "" : screenshot.caption || "";
    if (!rawPath && !caption) return "";

    const imgHtml = isSafeImageSrc(rawPath)
      ? `<img class="screenshot-preview" src="${escapeAttr(rawPath)}" alt="${escapeAttr(caption || "Screenshot")}" loading="lazy" />`
      : "";

    return `
      <div class="screenshot-card">
        ${imgHtml}
        <div class="screenshot-meta">
          <svg class="screenshot-icon" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true">
            <rect x="2" y="3.5" width="14" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4" />
            <circle cx="6.5" cy="7.5" r="1.2" fill="currentColor" />
            <path d="M3.5 13l3.6-3.4 2.5 2.4 2.2-2.2 2.7 3.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <div class="screenshot-info">
            ${caption ? `<div class="screenshot-caption">${escapeHtml(caption)}</div>` : `<div class="screenshot-caption">Screenshot attached</div>`}
            ${rawPath ? `<div class="screenshot-path">${escapeHtml(rawPath)}</div>` : ""}
          </div>
        </div>
      </div>
    `;
  }

  function renderPostCardHtml(post, membersMap) {
    const agent = post.agent || "unknown";
    const member = membersMap.get(agent);
    const isAlpha = isAlphaIdentity(agent, member?.role);
    const postPose = member ? normalizeMemberState(member.state) : "done";
    const wolfHtml = renderWolfAvatarHtml(agent, member?.role, "post", postPose);
    const providerMeta = getProviderMeta(member?.provider, member?.model, agent);
    const kind = post.kind || "message";
    const channel = post.channel || "main";
    const time = formatTime(post.time);

    const kindBadgeHtml =
      kind && kind !== "message"
        ? `<span class="kind-badge kind-badge-${escapeAttr(kind)}">${escapeHtml(kind)}</span>`
        : "";

    const providerMiniHtml = providerMeta.label
      ? `<span class="provider-badge ${providerMeta.cls}" title="${escapeAttr(providerMeta.label)}">${escapeHtml(providerMeta.label)}</span>`
      : "";

    const broadcastClass = post.broadcast ? " is-broadcast" : "";

    return `
      <article class="post-card kind-${escapeAttr(kind)}${broadcastClass}" data-seq="${escapeAttr(post.seq)}" id="post-seq-${escapeAttr(post.seq)}">
        <div class="post-header">
          <div class="post-author-group">
            <button type="button" class="post-seq" data-insert-seq="${escapeAttr(post.seq)}" title="Insert #${escapeAttr(post.seq)} into composer">#${escapeHtml(post.seq)}</button>
            ${wolfHtml}
            <span class="post-agent${isAlpha ? " is-alpha" : ""}" data-mention="${escapeAttr(agent)}" title="Mention @${escapeAttr(agent)}">${escapeHtml(agent)}</span>
            ${providerMiniHtml}
          </div>
          <div class="post-meta-right">
            ${kindBadgeHtml}
            <button type="button" class="post-channel-pill" data-select-channel="${escapeAttr(channel)}" title="View #${escapeAttr(channel)}">#${escapeHtml(channel)}</button>
            ${time.short ? `<time class="post-time" title="${escapeAttr(time.full)}">${escapeHtml(time.short)}</time>` : ""}
          </div>
        </div>
        <div class="post-body">${renderPostText(post.text)}</div>
        ${renderScreenshotCard(post.screenshot)}
      </article>
    `;
  }

  function renderBoard({ scrollToBottom = false } = {}) {
    const feed = dom.boardFeed;
    const prevScrollTop = feed.scrollTop;
    const membersMap = getMembersMap(state.session);
    const allPosts = getPostsList(state.session);
    const filtered = allPosts.filter(matchesFilters);

    if (!filtered.length) {
      const reason = !state.session
        ? "Waiting for coordinator to start a session."
        : state.memberFilter
          ? `No messages matching @${state.memberFilter} in #${state.selectedChannel}.`
          : `No messages in #${state.selectedChannel} yet.`;
      feed.innerHTML = `
        <div class="empty-state">
          <div class="empty-wolf" aria-hidden="true">${buildPixelWolfSvg(ALPHA_PALETTE, true, "working", 72, 48)}</div>
          <p class="empty-title">No messages yet</p>
          <p class="empty-desc">${escapeHtml(reason)}</p>
        </div>
      `;
      hideJumpLatest();
      return;
    }

    feed.innerHTML = filtered
      .map((post) => renderPostCardHtml(post, membersMap))
      .join("");

    feed.querySelectorAll("img.screenshot-preview").forEach((img) => {
      img.addEventListener("error", () => {
        img.style.display = "none";
      });
    });

    if (scrollToBottom) {
      scrollBoardToBottom(false);
    } else {
      feed.scrollTop = prevScrollTop;
    }
  }

  function checkIsAtBottom() {
    const el = dom.boardFeed;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    return distance < 48;
  }

  function scrollBoardToBottom(smooth = true) {
    const el = dom.boardFeed;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    state.isAtBottom = true;
    state.unseenInCurrentView = 0;
    hideJumpLatest();
  }

  function showJumpLatest() {
    const n = state.unseenInCurrentView;
    dom.jumpLatestLabel.textContent = n > 1 ? `${n} new messages` : "New message";
    dom.jumpLatest.hidden = false;
  }

  function hideJumpLatest() {
    dom.jumpLatest.hidden = true;
  }

  function jumpToSeq(seq) {
    const targetId = `post-seq-${seq}`;
    let el = document.getElementById(targetId);

    if (!el && state.session) {
      const exists = getPostsList(state.session).some((p) => p.seq === Number(seq));
      if (exists) {
        state.selectedChannel = "all";
        state.memberFilter = null;
        renderChannels();
        renderRoster();
        renderBoard({ scrollToBottom: false });
        el = document.getElementById(targetId);
      }
    }

    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.remove("flash-highlight");
      void el.offsetWidth;
      el.classList.add("flash-highlight");
    }
  }

  // --------------------------------------------------------------------------
  // Composer
  // --------------------------------------------------------------------------
  function syncComposerState() {
    const hasSession = Boolean(state.session && state.session.id);
    const isClosed = state.session?.status === "closed";
    const disabled = !hasSession || state.sending;

    dom.composerInput.disabled = disabled;
    dom.composerChannel.disabled = !hasSession;
    dom.insertAllBtn.disabled = !hasSession;

    const ch = dom.composerChannel.value || "main";
    if (!hasSession) {
      dom.composerInput.placeholder = "Waiting for an active session…";
    } else if (isClosed) {
      dom.composerInput.placeholder = `Session is closed — post a follow-up to #${ch}…`;
    } else {
      dom.composerInput.placeholder = `Message #${ch}… (Enter to send, Shift+Enter for newline)`;
    }

    dom.composerSend.disabled = disabled || !dom.composerInput.value.trim();
  }

  function autoResizeTextarea() {
    const el = dom.composerInput;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  function insertIntoComposer(token) {
    if (dom.composerInput.disabled) return;
    const input = dom.composerInput;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const before = input.value.slice(0, start);
    const after = input.value.slice(end);
    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const insertion = `${needsLeadingSpace ? " " : ""}${token}`;

    input.value = before + insertion + after;
    const cursor = before.length + insertion.length;
    input.setSelectionRange(cursor, cursor);
    input.focus();
    autoResizeTextarea();
    syncComposerState();
  }

  let feedbackTimer = null;
  function showComposerFeedback(message, type = "info") {
    dom.composerFeedback.textContent = message;
    dom.composerFeedback.className = `composer-feedback${type === "error" ? " is-error" : type === "ok" ? " is-ok" : ""}`;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    if (message) {
      feedbackTimer = setTimeout(() => {
        dom.composerFeedback.textContent = "";
        dom.composerFeedback.className = "composer-feedback";
      }, 4000);
    }
  }

  async function submitMessage(event) {
    if (event) event.preventDefault();
    if (!state.session || !state.session.id || state.sending) return;

    const text = dom.composerInput.value.trim();
    if (!text) return;

    const channel = dom.composerChannel.value || "main";
    state.sending = true;
    syncComposerState();

    try {
      const res = await apiJson(
        `/api/sessions/${encodeURIComponent(state.session.id)}/posts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent: "user",
            channel,
            text,
            kind: "user",
          }),
        }
      );

      dom.composerInput.value = "";
      autoResizeTextarea();

      if (res && res.post) {
        handleIncomingPost(state.session.id, res.post, { forceScroll: true });
      }
      showComposerFeedback(`Sent #${res?.post?.seq ?? ""}`, "ok");
    } catch (err) {
      showComposerFeedback(`Send failed: ${err.message}`, "error");
    } finally {
      state.sending = false;
      syncComposerState();
      dom.composerInput.focus();
    }
  }

  // --------------------------------------------------------------------------
  // Live SSE Event Stream
  // --------------------------------------------------------------------------
  function setSseStatus(connected) {
    state.sseConnected = connected;
    if (connected) {
      dom.sseBadge.className = "sse-badge sse-live";
      dom.sseLabel.textContent = "LIVE";
    } else {
      dom.sseBadge.className = "sse-badge sse-reconnecting";
      dom.sseLabel.textContent = "RECONNECTING";
    }
  }

  function unwrapEventPayload(rawData) {
    let parsed = null;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;

    const inner =
      parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
    const sessionId =
      parsed.sessionId || inner.sessionId || inner.session?.id || inner.id || null;
    const type = parsed.type || null;

    return { type, sessionId, data: inner, raw: parsed };
  }

  function handleIncomingPost(sessionId, post, { forceScroll = false } = {}) {
    if (!post) return;

    if (state.session && sessionId === state.session.id) {
      const wasAtBottom = state.isAtBottom;
      const isNew = upsertPostInState(post);
      upsertSessionSummary(state.session);

      const postCh = post.channel || "main";
      if (isNew && state.selectedChannel !== "all" && state.selectedChannel !== postCh) {
        state.unreadByChannel.set(
          postCh,
          (state.unreadByChannel.get(postCh) || 0) + 1
        );
      }

      renderHeaderBanner();
      renderRoster();
      renderChannels();

      const visible = matchesFilters(post);
      if (visible) {
        const shouldScroll = forceScroll || wasAtBottom;
        renderBoard({ scrollToBottom: shouldScroll });
        if (isNew && !shouldScroll) {
          state.unseenInCurrentView += 1;
          showJumpLatest();
        }
      }
    } else if (sessionId) {
      const idx = state.sessions.findIndex((s) => s.id === sessionId);
      if (idx >= 0) {
        state.sessions[idx].postCount = (state.sessions[idx].postCount || 0) + 1;
        state.sessions[idx].updatedAt = post.time || new Date().toISOString();
      } else {
        fetchSessionsList().catch(() => {});
      }
    }
  }

  function handleSseEvent(eventType, rawData) {
    setSseStatus(true);
    const envelope = unwrapEventPayload(rawData);
    if (!envelope) return;

    const type = eventType || envelope.type;
    const { sessionId, data } = envelope;

    switch (type) {
      case "snapshot": {
        if (Array.isArray(data.sessions)) {
          state.sessions = data.sessions;
          state.activeSessionId = data.activeSessionId ?? state.activeSessionId;
          renderSessionSelector();
        }
        const snapSession = data.session;
        if (snapSession && snapSession.id) {
          if (!state.selectedSessionId || state.selectedSessionId === snapSession.id) {
            state.selectedSessionId = snapSession.id;
            state.session = snapSession;
            upsertSessionSummary(snapSession);
            renderAll({ scrollToBottom: state.isAtBottom });
          }
        }
        break;
      }

      case "session_updated": {
        if (data.activeSessionId !== undefined) {
          state.activeSessionId = data.activeSessionId;
        }
        const updatedSession = data.session || (data.id && data.members ? data : null);
        if (updatedSession && updatedSession.id) {
          upsertSessionSummary(updatedSession);
          if (!state.selectedSessionId) {
            state.selectedSessionId = updatedSession.id;
            state.session = updatedSession;
            renderAll({ scrollToBottom: true });
          } else if (state.selectedSessionId === updatedSession.id) {
            state.session = updatedSession;
            renderAll({ scrollToBottom: state.isAtBottom });
          } else {
            renderSessionSelector();
          }
        } else {
          fetchSessionsList().catch(() => {});
          if (sessionId && sessionId === state.selectedSessionId) {
            selectSession(sessionId, { updateUrl: false });
          }
        }
        break;
      }

      case "member_updated": {
        if (!state.session || (sessionId && sessionId !== state.session.id)) {
          if (sessionId && !state.sessions.some((s) => s.id === sessionId)) {
            fetchSessionsList().catch(() => {});
          }
          return;
        }
        if (data.session && data.session.id === state.session.id) {
          state.session = data.session;
          renderAll({ scrollToBottom: state.isAtBottom });
          return;
        }
        if (data.member) {
          upsertMemberInState(data.member);
        }
        if (data.briefPost) {
          handleIncomingPost(state.session.id, data.briefPost);
        } else {
          renderHeaderBanner();
          renderRoster();
        }
        break;
      }

      case "post_created": {
        const post = data.post || (typeof data.seq === "number" ? data : null);
        if (post) {
          handleIncomingPost(sessionId || state.selectedSessionId, post);
        }
        break;
      }

      case "channel_updated": {
        if (!state.session || (sessionId && sessionId !== state.session.id)) return;
        upsertChannelsInState(data.channels, data.channel);
        renderChannels();
        syncComposerState();
        break;
      }

      default:
        break;
    }
  }

  function connectSse() {
    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch {
        // Ignore
      }
    }

    const es = new EventSource("/api/events");
    state.eventSource = es;

    es.onopen = () => {
      const wasReconnect = state.hasConnectedOnce && !state.sseConnected;
      state.hasConnectedOnce = true;
      setSseStatus(true);

      if (wasReconnect) {
        fetchSessionsList()
          .then(() => {
            if (state.selectedSessionId) {
              return selectSession(state.selectedSessionId, { updateUrl: false });
            }
          })
          .catch(() => {});
      }
    };

    es.onerror = () => {
      setSseStatus(false);
    };

    const namedEvents = [
      "snapshot",
      "session_updated",
      "member_updated",
      "post_created",
      "channel_updated",
    ];
    for (const evtName of namedEvents) {
      es.addEventListener(evtName, (evt) => {
        handleSseEvent(evtName, evt.data);
      });
    }

    es.onmessage = (evt) => {
      handleSseEvent(null, evt.data);
    };
  }

  // --------------------------------------------------------------------------
  // Event Listeners & Interactions
  // --------------------------------------------------------------------------
  function bindEvents() {
    dom.sessionSelect.addEventListener("change", () => {
      const id = dom.sessionSelect.value;
      if (id && id !== state.selectedSessionId) {
        selectSession(id, { updateUrl: true });
      }
    });

    dom.rosterToggle.addEventListener("click", () => {
      state.rosterOpen = !state.rosterOpen;
      dom.rosterToggle.setAttribute("aria-expanded", String(state.rosterOpen));
      dom.rosterList.hidden = !state.rosterOpen;
    });

    dom.planToggle.addEventListener("click", () => {
      state.planOpen = !state.planOpen;
      dom.planToggle.setAttribute("aria-expanded", String(state.planOpen));
      dom.planBody.hidden = !state.planOpen;
    });

    dom.rosterList.addEventListener("click", (evt) => {
      const filterBtn = evt.target.closest("[data-filter-member]");
      if (filterBtn) {
        evt.stopPropagation();
        const name = filterBtn.getAttribute("data-filter-member");
        state.memberFilter = state.memberFilter === name ? null : name;
        renderRoster();
        renderChannels();
        renderBoard({ scrollToBottom: true });
        return;
      }

      const seqBtn = evt.target.closest("[data-jump-seq]");
      if (seqBtn) {
        evt.stopPropagation();
        const seq = Number(seqBtn.getAttribute("data-jump-seq"));
        if (seq > 0) jumpToSeq(seq);
        return;
      }

      const card = evt.target.closest("[data-member-name]");
      if (card) {
        const name = card.getAttribute("data-member-name");
        if (name) insertIntoComposer(`@${name} `);
      }
    });

    dom.planBody.addEventListener("click", (evt) => {
      const pill = evt.target.closest("[data-mention]");
      if (pill) {
        const name = pill.getAttribute("data-mention");
        if (name) insertIntoComposer(`@${name} `);
      }
    });

    dom.channelList.addEventListener("click", (evt) => {
      const tab = evt.target.closest("[data-select-channel]");
      if (!tab) return;
      const ch = tab.getAttribute("data-select-channel");
      if (!ch) return;
      state.selectedChannel = ch;
      if (ch === "all") {
        state.unreadByChannel.clear();
      } else {
        state.unreadByChannel.delete(ch);
      }
      renderChannels();
      renderBoard({ scrollToBottom: true });
      syncComposerState();
    });

    dom.activeFilters.addEventListener("click", (evt) => {
      if (evt.target.closest("#clear-member-filter")) {
        state.memberFilter = null;
        renderRoster();
        renderChannels();
        renderBoard({ scrollToBottom: true });
      }
    });

    dom.boardFeed.addEventListener("click", (evt) => {
      const seqRef = evt.target.closest("[data-seq].seq-ref");
      if (seqRef) {
        const seq = Number(seqRef.getAttribute("data-seq"));
        if (seq > 0) jumpToSeq(seq);
        return;
      }

      const insertSeqBtn = evt.target.closest("[data-insert-seq]");
      if (insertSeqBtn) {
        const seq = insertSeqBtn.getAttribute("data-insert-seq");
        if (seq) insertIntoComposer(`#${seq} `);
        return;
      }

      const mentionEl = evt.target.closest("[data-mention]");
      if (mentionEl) {
        const name = mentionEl.getAttribute("data-mention");
        if (name) insertIntoComposer(`@${name} `);
        return;
      }

      const chanEl = evt.target.closest("[data-channel], [data-select-channel]");
      if (chanEl) {
        const ch =
          chanEl.getAttribute("data-channel") ||
          chanEl.getAttribute("data-select-channel");
        if (ch) {
          state.selectedChannel = ch;
          state.unreadByChannel.delete(ch);
          renderChannels();
          renderBoard({ scrollToBottom: true });
          syncComposerState();
        }
      }
    });

    dom.boardFeed.addEventListener("scroll", () => {
      state.isAtBottom = checkIsAtBottom();
      if (state.isAtBottom) {
        state.unseenInCurrentView = 0;
        hideJumpLatest();
      }
    });

    dom.jumpLatest.addEventListener("click", () => {
      scrollBoardToBottom(true);
    });

    dom.composerForm.addEventListener("submit", submitMessage);

    dom.composerInput.addEventListener("input", () => {
      autoResizeTextarea();
      syncComposerState();
    });

    dom.composerInput.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" && !evt.shiftKey && !evt.isComposing) {
        evt.preventDefault();
        submitMessage();
      }
    });

    dom.composerChannel.addEventListener("change", () => {
      syncComposerState();
    });

    dom.insertAllBtn.addEventListener("click", () => {
      insertIntoComposer("@all ");
    });
  }

  // --------------------------------------------------------------------------
  // Bootstrap
  // --------------------------------------------------------------------------
  bindEvents();
  connectSse();
  initialLoad();
})();
