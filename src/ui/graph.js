/* T3 Pack Graph tab: window.PackGraph.renderGraph(container, ctx). CSP-safe: DOM/SVG built with createElement(NS) only. */
(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SANS = "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  const MONO = "ui-monospace, Cascadia Code, Fira Code, Consolas, Menlo, monospace";
  // Presentation-attribute fallbacks; styles.css overrides them through the same class names.
  const C = {
    sent: "#58a6ff", wait: "#e2a94b", blocked: "#f87171", done: "#34d399", mention: "#9fb4d6", all: "#64748b",
    text: "#f4f4f5", soft: "#d2d5dc", muted: "#8e8e96", faint: "#52525b",
    card: "#11141b", alphaCard: "#13161e", sub: "#0c0e13", line: "rgba(255,255,255,0.14)", gold: "#d9a452",
  };
  const STATE_COLOR = { working: C.wait, waiting: C.muted, done: C.done, blocked: C.blocked, dismissed: C.faint };
  const ZOOM_MIN = 0.4;
  const ZOOM_MAX = 2.5;
  // Small graphs keep 1:1 scale instead of stretching to the full frame width.
  const MIN_VB_W = 960;

  // Latest render; module-level listeners read it so re-renders never stack handlers.
  const live = { ctx: null, container: null, drag: null, dragMoved: false };

  const s = (tag, attrs, text) => {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    if (text != null) n.textContent = String(text);
    return n;
  };
  const h = (tag, cls, text, attrs) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    return n;
  };
  const clip = (str, n) => {
    const v = String(str || "");
    return v.length > n ? `${v.slice(0, n - 1)}…` : v;
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const f1 = (v) => Number(v.toFixed(1));
  const shortModel = (m) => (m ? clip(String(m).replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2"), 14) : "");
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const isDoneKind = (p) => p.kind === "done" || /\[done\]/i.test(p.text || "");
  const isBlockKind = (p) => p.kind === "blocker" || p.kind === "stall" || /\[(blocked|stall)\]/i.test(p.text || "");

  function blockerNames(ctx, postsUpTo) {
    let raw;
    try { raw = ctx.helpers.getActiveBlockerMembers?.(ctx.session, postsUpTo); } catch { raw = null; }
    const out = new Set();
    if (raw) for (const x of raw) { const n = typeof x === "string" ? x : x?.name || x?.agent; if (n) out.add(n); }
    return out;
  }

  function wolf(name, role, pose, w, hgt, title) {
    const api = window.PackWolves;
    if (api?.createWolfSvg) return api.createWolfSvg(name, role, pose, w, hgt, title ? { title } : undefined);
    return s("svg", { width: w, height: hgt, viewBox: "0 0 32 24" });
  }

  function timeline(ctx) {
    const st = ctx.state;
    const all = ctx.helpers.getPosts(ctx.session);
    const maxSeq = all.length ? all[all.length - 1].seq : 0;
    const minSeq = all.length ? all[0].seq : 0;
    const currentSeq = st.scrubSeq == null || st.scrubSeq > maxSeq ? maxSeq : Math.max(minSeq, st.scrubSeq);
    const isAtHead = st.scrubSeq == null || currentSeq >= maxSeq;
    const postsUpTo = all.filter((p) => p.seq <= currentSeq);
    return { all, maxSeq, minSeq, currentSeq, isAtHead, postsUpTo };
  }

  function seekTo(ctx, seq) {
    const { maxSeq } = timeline(ctx);
    ctx.state.scrubSeq = seq == null || seq >= maxSeq ? null : seq;
  }

  function step(ctx, dir) {
    const tl = timeline(ctx);
    const target = dir < 0 ? [...tl.all].reverse().find((p) => p.seq < tl.currentSeq) : tl.all.find((p) => p.seq > tl.currentSeq);
    if (!target) return false;
    ctx.actions.stopPlayback();
    seekTo(ctx, target.seq);
    return true;
  }

  function togglePlay(ctx) {
    if (ctx.state.playing) { ctx.actions.stopPlayback(); ctx.actions.renderView(); } else ctx.actions.startPlayback();
  }

  // Global listeners, bound once.
  let bound = false;
  function bindGlobal() {
    if (bound) return;
    bound = true;
    document.addEventListener("keydown", (e) => {
      const ctx = live.ctx;
      if (!ctx || !live.container?.isConnected || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      if (t?.closest?.("input, select, textarea, [contenteditable='true'], [contenteditable='']")) return;
      if (e.key === " " || e.code === "Space") {
        if (t?.closest?.("button, a")) return;
        e.preventDefault();
        togglePlay(ctx);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        if (step(ctx, e.key === "ArrowLeft" ? -1 : 1)) ctx.actions.renderView();
      }
    });
    window.addEventListener("pointermove", (e) => {
      const d = live.drag;
      if (!d) return;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      if (!live.dragMoved && Math.hypot(dx, dy) < 4) return;
      live.dragMoved = true;
      d.frame.classList.add("is-panning");
      const st = live.ctx.state;
      st.panX = d.panX0 + dx * d.unit;
      st.panY = d.panY0 + dy * d.unit;
      d.apply();
    });
    const end = () => {
      if (!live.drag) return;
      live.drag.frame.classList.remove("is-panning");
      live.drag = null;
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  // Scrubber, replay banner, toolbar
  function buildScrubber(ctx, onSeek) {
    const st = ctx.state;
    const bar = h("div", "scrubber-bar", null, { role: "group", "aria-label": "Timeline replay" });
    const first = h("button", "scrub-btn", "|<", { type: "button", title: "First post", "aria-label": "First post" });
    const prev = h("button", "scrub-btn", "<", { type: "button", title: "Previous post (←)", "aria-label": "Previous post" });
    const play = h("button", "scrub-btn is-primary", null, { type: "button" });
    const next = h("button", "scrub-btn", ">", { type: "button", title: "Next post (→)", "aria-label": "Next post" });
    const range = h("input", "scrub-range", null, { type: "range", step: 1, "aria-label": "Timeline scrubber" });
    const liveBtn = h("button", "live-btn", null, { type: "button", title: "Jump to live head" });
    const liveDot = h("span", "sse-dot");
    const liveText = document.createTextNode("");
    liveBtn.append(liveDot, liveText);
    const speed = h("select", "speed-select", null, { "aria-label": "Replay speed" });
    for (const v of [0.5, 1, 2]) speed.appendChild(h("option", "", `${v}x`, { value: String(v) }));
    speed.value = String(st.playSpeed || 1);

    const refresh = () => {
      const tl = timeline(ctx);
      const empty = tl.maxSeq === 0;
      first.disabled = empty || tl.currentSeq <= tl.minSeq;
      prev.disabled = empty || tl.currentSeq <= tl.minSeq;
      next.disabled = empty || tl.isAtHead;
      play.disabled = tl.all.length < 2;
      play.textContent = st.playing ? "❚❚" : "▶";
      play.title = st.playing ? "Pause (Space)" : "Replay (Space)";
      play.setAttribute("aria-label", st.playing ? "Pause replay" : "Start replay");
      range.min = String(tl.minSeq);
      range.max = String(tl.maxSeq);
      range.value = String(tl.currentSeq);
      range.disabled = empty;
      liveBtn.classList.toggle("is-at-head", tl.isAtHead);
      liveText.textContent = tl.isAtHead ? "Live" : `#${tl.currentSeq}`;
    };

    first.addEventListener("click", () => { ctx.actions.stopPlayback(); seekTo(ctx, timeline(ctx).minSeq); ctx.actions.renderView(); });
    prev.addEventListener("click", () => { if (step(ctx, -1)) ctx.actions.renderView(); });
    next.addEventListener("click", () => { if (step(ctx, 1)) ctx.actions.renderView(); });
    play.addEventListener("click", () => togglePlay(ctx));
    liveBtn.addEventListener("click", () => { ctx.actions.stopPlayback(); st.scrubSeq = null; ctx.actions.renderView(); });
    // Dragging the slider repaints only the canvas so the range input is not replaced mid-drag.
    range.addEventListener("input", () => {
      if (st.playing) ctx.actions.stopPlayback();
      const v = Number(range.value);
      const tl = timeline(ctx);
      const snap = [...tl.all].reverse().find((p) => p.seq <= v);
      seekTo(ctx, snap ? snap.seq : tl.minSeq);
      refresh();
      onSeek();
    });
    speed.addEventListener("change", () => {
      st.playSpeed = Number(speed.value) || 1;
      if (st.playing) ctx.actions.startPlayback();
    });

    bar.append(first, prev, play, next, range, liveBtn, speed);
    refresh();
    return bar;
  }

  function buildBanner(ctx, tl) {
    const H = ctx.helpers;
    const post = tl.postsUpTo[tl.postsUpTo.length - 1];
    if (!post) {
      const b = h("div", "replay-banner is-empty", null, { role: "status" });
      b.appendChild(h("span", "replay-banner-text", "Waiting for first board message…"));
      return b;
    }
    const members = H.getMembersMap(ctx.session);
    const label = (n) => `@${H.displayName(n, members.get(n)?.role)}`;
    const kind = String(post.kind || "message");
    const b = h("div", "replay-banner", null, { role: "status", "aria-live": "polite" });
    const meta = h("span", "replay-banner-meta");
    meta.append(
      h("span", "replay-seq", `#${post.seq}`),
      h("span", `replay-kind-pill is-${kind}`, kind),
      h("span", "replay-channel", `#${post.channel || "main"}`),
      h("span", "replay-time", H.formatClock(post.time)),
    );
    const targets = post.broadcast ? ["@all"] : (Array.isArray(post.mentions) ? post.mentions : []).map(label);
    const route = h("span", "replay-banner-route", `${label(post.agent)}${targets.length ? ` → ${clip(targets.join(" "), 60)}` : ""}`);
    const text = h("span", "replay-banner-text", clip(oneLine(post.text), 220), { title: clip(oneLine(post.text), 600) });
    const jump = h("button", "replay-banner-jump", "Jump to Board", { type: "button", title: `Open #${post.seq} on the Board` });
    jump.addEventListener("click", () => ctx.actions.jumpToPost(post.seq));
    b.append(meta, route, text, jump);
    return b;
  }

  function buildToolbar(ctx, tl, zoomUi) {
    const st = ctx.state;
    const H = ctx.helpers;
    const bar = h("div", "graph-toolbar");
    const stats = h("div", "graph-stats");
    const spanMs = tl.postsUpTo.length >= 2 ? Date.parse(tl.postsUpTo[tl.postsUpTo.length - 1].time) - Date.parse(tl.postsUpTo[0].time) : 0;
    const active = H.getMembers(ctx.session).filter((m) => !H.isRetired(H.getStateAtSeq(m, tl.postsUpTo, tl.isAtHead))).length;
    stats.append(
      h("strong", "", `${tl.postsUpTo.length} ${tl.postsUpTo.length === 1 ? "post" : "posts"}`),
      document.createTextNode(`${spanMs > 0 ? ` over ${H.formatDuration(spanMs)}` : ""} · `),
      h("strong", "", String(active)),
      document.createTextNode(` active ${active === 1 ? "wolf" : "wolves"}`),
    );

    const controls = h("div", "graph-controls");
    const seg = h("div", "seg-group", null, { role: "group", "aria-label": "Graph mode" });
    for (const [id, lbl] of [["pack", "Pack"], ["mentions", "Mentions"]]) {
      const b = h("button", `seg-btn${st.graphView === id ? " is-active" : ""}`, lbl, { type: "button", "aria-pressed": String(st.graphView === id) });
      b.addEventListener("click", () => { if (st.graphView !== id) { st.graphView = id; ctx.actions.renderView(); } });
      seg.appendChild(b);
    }
    controls.appendChild(seg);

    if (st.graphView === "mentions") {
      const toggle = (label, on, flip) => {
        const b = h("button", `toggle-btn${on ? " is-on" : ""}`, null, { type: "button", "aria-pressed": String(on) });
        const track = h("span", "toggle-track");
        track.appendChild(h("span", "toggle-thumb"));
        b.append(track, document.createTextNode(label));
        b.addEventListener("click", () => { flip(); ctx.actions.renderView(); });
        return b;
      };
      controls.append(
        toggle("Hide inactive", Boolean(st.hideInactive), () => { st.hideInactive = !st.hideInactive; }),
        toggle("Expand @all", Boolean(st.expandAll), () => { st.expandAll = !st.expandAll; }),
      );
      const pills = h("div", "filter-pills", null, { role: "group", "aria-label": "Edge filter" });
      for (const [id, lbl, cls] of [["all", "All", ""], ["handoffs", "Handoffs", " is-done"], ["blockers", "Blockers", " is-blocker"]]) {
        const on = (st.graphFilter || "all") === id;
        const b = h("button", `kind-pill filter-pill${cls}${on ? " is-active" : ""}`, lbl, { type: "button", "aria-pressed": String(on) });
        b.addEventListener("click", () => { st.graphFilter = id; ctx.actions.renderView(); });
        pills.appendChild(b);
      }
      controls.appendChild(pills);
    }
    controls.appendChild(zoomUi);
    bar.append(stats, controls);
    return bar;
  }

  // Zoom / pan: a transform attribute on <g class="graph-viewport">; never re-renders.
  function buildZoom(ctx) {
    const st = ctx.state;
    const box = h("div", "zoom-controls", null, { role: "group", "aria-label": "Zoom" });
    const out = h("button", "zoom-btn", "−", { type: "button", title: "Zoom out", "aria-label": "Zoom out" });
    const readout = h("span", "zoom-readout", null, { "aria-live": "polite" });
    const inn = h("button", "zoom-btn", "+", { type: "button", title: "Zoom in", "aria-label": "Zoom in" });
    const fit = h("button", "zoom-btn is-fit", "Fit", { type: "button", title: "Fit graph to view" });
    box.append(out, readout, inn, fit);
    const ui = { box, target: null };
    const apply = () => {
      readout.textContent = `${Math.round(st.zoom * 100)}%`;
      ui.target?.viewport.setAttribute("transform", `translate(${f1(st.panX)} ${f1(st.panY)}) scale(${Number(st.zoom.toFixed(3))})`);
    };
    const zoomAt = (z, px, py) => {
      const nz = clamp(z, ZOOM_MIN, ZOOM_MAX);
      st.panX = px - (px - st.panX) * (nz / st.zoom);
      st.panY = py - (py - st.panY) * (nz / st.zoom);
      st.zoom = nz;
      apply();
    };
    const center = () => (ui.target ? [ui.target.vbW / 2, ui.target.vbH / 2] : [0, 0]);
    out.addEventListener("click", () => zoomAt(st.zoom / 1.2, ...center()));
    inn.addEventListener("click", () => zoomAt(st.zoom * 1.2, ...center()));
    fit.addEventListener("click", () => { st.zoom = 1; st.panX = 0; st.panY = 0; apply(); });

    // Wire a freshly built canvas to the zoom state.
    ui.attach = (frame, svg, viewport, vbW, vbH) => {
      ui.target = { viewport, vbW, vbH };
      apply();
      const toVb = (e) => {
        const r = svg.getBoundingClientRect();
        const k = r.width > 0 ? vbW / r.width : 1;
        return [(e.clientX - r.left) * k, (e.clientY - r.top) * k, k];
      };
      frame.addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const [px, py] = toVb(e);
        zoomAt(st.zoom * Math.exp(-clamp(e.deltaY, -120, 120) * 0.0022), px, py);
      }, { passive: false });
      frame.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        live.dragMoved = false;
        live.drag = { frame, x0: e.clientX, y0: e.clientY, panX0: st.panX, panY0: st.panY, unit: toVb(e)[2], apply };
      });
      // A drag that started on a card must not also select it.
      frame.addEventListener("click", (e) => { if (live.dragMoved) { e.stopPropagation(); e.preventDefault(); live.dragMoved = false; } }, true);
    };
    return ui;
  }

  function buildCanvas(vbW, vbH, label, zoomUi) {
    const frame = h("div", "graph-canvas-frame");
    const svg = s("svg", { class: "graph-svg", viewBox: `0 0 ${f1(vbW)} ${f1(vbH)}`, role: "img", "aria-label": label, "font-family": SANS });
    const defs = s("defs");
    const viewport = s("g", { class: "graph-viewport" });
    svg.append(defs, viewport);
    frame.appendChild(svg);
    zoomUi.attach(frame, svg, viewport, vbW, vbH);
    return { frame, svg, defs, viewport };
  }

  function addMarker(defs, id, color, size = 9) {
    const m = s("marker", { id, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: size, markerHeight: size, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" });
    m.appendChild(s("path", { d: "M0,1 L9,5 L0,9 Z", fill: color }));
    defs.appendChild(m);
  }

  function legendSwatch(color, dash, glow) {
    const sv = s("svg", { class: "legend-swatch", width: 26, height: 10, viewBox: "0 0 26 10", "aria-hidden": "true" });
    if (glow) sv.appendChild(s("line", { x1: 1, y1: 5, x2: 25, y2: 5, stroke: color, "stroke-opacity": 0.2, "stroke-width": 6, "stroke-linecap": "round" }));
    sv.appendChild(s("line", { x1: 1, y1: 5, x2: 25, y2: 5, stroke: color, "stroke-width": 2, "stroke-dasharray": dash || null, "stroke-linecap": "round" }));
    return sv;
  }

  function buildLegend(items, hint) {
    const lg = h("div", "graph-legend");
    for (const [node, text] of items) {
      const it = h("span", "legend-item");
      it.append(node, document.createTextNode(text));
      lg.appendChild(it);
    }
    if (hint) lg.appendChild(h("span", "graph-hint", hint));
    return lg;
  }

  // Focus: dim everything not incident to the focused node via class + opacity toggles.
  function makeFocus(nodes, edges) {
    const neighbors = (id) => {
      const set = new Set([id]);
      for (const e of edges) if (e.a === id || e.b === id) { set.add(e.a); set.add(e.b); }
      return set;
    };
    return (id) => {
      const keep = id ? neighbors(id) : null;
      for (const [nid, g] of nodes) {
        const dim = Boolean(keep && !keep.has(nid));
        g.classList.toggle("is-dimmed", dim);
        g.classList.toggle("is-focused", Boolean(id && nid === id));
        // styles.css dims the child card via .is-dimmed > rect too, so the group stays at 0.5 to avoid compounding to invisible.
        if (dim) g.setAttribute("opacity", "0.5"); else g.removeAttribute("opacity");
        g.querySelector(":scope > .m-pill, :scope > .territory-card")?.classList.toggle("is-focused", Boolean(id && nid === id));
      }
      for (const e of edges) {
        const on = Boolean(id && (e.a === id || e.b === id));
        const dim = Boolean(id && !on);
        for (const el of e.els) { el.classList.toggle("is-focused", on); el.classList.toggle("is-dimmed", dim); }
        if (dim) e.g.setAttribute("opacity", "0.12"); else e.g.removeAttribute("opacity");
      }
    };
  }

  // Pack topology
  const CARD_W = 264;
  const SUB_W = 116;
  const SUB_H = 78;
  const SUB_GAP = 10;
  const HEAD_H = 70;
  const MAX_SHOWN = 6;
  const ALPHA_W = 344;
  const ALPHA_H = 150;
  const GAP_X = 44;
  const BAND = 78;
  const PAD = 36;

  const cardHeight = (n) => {
    if (n === 0) return HEAD_H + 30;
    const rows = Math.ceil(Math.min(n, MAX_SHOWN) / 2);
    return HEAD_H + rows * (SUB_H + SUB_GAP) - SUB_GAP + 14 + (n > MAX_SHOWN ? 18 : 0);
  };

  function layoutPack(threads) {
    const n = threads.length;
    const topCount = n <= 3 ? 0 : Math.min(3, Math.ceil(n / 2));
    const rowSets = [];
    if (topCount) rowSets.push({ items: threads.slice(0, topCount), top: true });
    rowSets.push({ alpha: true });
    for (let i = topCount; i < n; i += 3) rowSets.push({ items: threads.slice(i, i + 3) });

    const rowW = (k) => k * CARD_W + (k - 1) * GAP_X;
    const contentW = Math.max(ALPHA_W, ...rowSets.filter((r) => r.items).map((r) => rowW(r.items.length)));
    const vbW = Math.max(MIN_VB_W, contentW + PAD * 2);
    const cx = vbW / 2;
    const boxes = new Map();
    const rows = [];
    let y = PAD;
    rowSets.forEach((rs, idx) => {
      const row = { index: idx, top: y, boxes: [] };
      if (rs.alpha) {
        const b = { id: "__alpha__", x: cx - ALPHA_W / 2, y, w: ALPHA_W, h: ALPHA_H, row: idx };
        boxes.set(b.id, b);
        row.boxes.push(b);
        row.bottom = y + ALPHA_H;
      } else {
        const hgt = Math.max(...rs.items.map((t) => cardHeight(t.items.length)));
        let x = cx - rowW(rs.items.length) / 2;
        for (const t of rs.items) {
          const b = { id: t.id, x, y, w: CARD_W, h: hgt, row: idx, thread: t };
          boxes.set(b.id, b);
          row.boxes.push(b);
          x += CARD_W + GAP_X;
        }
        row.bottom = y + hgt;
      }
      rows.push(row);
      y = row.bottom + BAND;
    });
    for (const b of boxes.values()) { b.cx = b.x + b.w / 2; b.cy = b.y + b.h / 2; }
    return { boxes, rows, vbW, vbH: y - BAND + PAD, alphaRow: rows.findIndex((r) => r.boxes[0]?.id === "__alpha__") };
  }

  // Orthogonal-ish cubic routing through the free bands between rows (and column gutters when rows must be crossed).
  function routePack(lay, a, b, offA, offB) {
    const { rows, alphaRow } = lay;
    const portX = (box, other, off) => {
      if (box.id !== "__alpha__") return box.cx + off;
      const spread = ((other.cx - box.cx) / Math.max(1, lay.vbW / 2)) * (box.w / 2 - 28);
      return clamp(box.cx + spread + off, box.x + 18, box.x + box.w - 18);
    };
    const x0 = portX(a, b, offA);
    const x3 = portX(b, a, offB);
    if (a.row === b.row) {
      const down = a.row < alphaRow;
      const y0 = down ? a.y + a.h : a.y;
      const y3 = (down ? b.y + b.h : b.y) + (down ? 3 : -3);
      const d = (down ? 1 : -1) * BAND * 0.62;
      return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(y0 + d)} ${f1(x3)} ${f1(y3 + d)} ${f1(x3)} ${f1(y3)}`;
    }
    const down = a.row < b.row;
    const y0 = down ? a.y + a.h : a.y;
    const y3 = (down ? b.y : b.y + b.h) + (down ? -3 : 3);
    const lo = Math.min(a.row, b.row);
    const hi = Math.max(a.row, b.row);
    const between = rows.slice(lo + 1, hi);
    if (!between.length) {
      const m = (y0 + y3) / 2;
      return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(m)} ${f1(x3)} ${f1(m)} ${f1(x3)} ${f1(y3)}`;
    }
    const free = (gx) => between.every((r) => r.boxes.every((bx) => gx < bx.x - 12 || gx > bx.x + bx.w + 12));
    const cands = [];
    for (const r of between) {
      const bs = r.boxes;
      cands.push(bs[0].x - GAP_X / 2, bs[bs.length - 1].x + bs[bs.length - 1].w + GAP_X / 2);
      for (let i = 1; i < bs.length; i += 1) cands.push((bs[i - 1].x + bs[i - 1].w + bs[i].x) / 2);
    }
    const want = (x0 + x3) / 2;
    const gx = cands.filter(free).sort((p, q) => Math.abs(p - want) - Math.abs(q - want))[0] ?? PAD / 2;
    const bandMid = (rowIdx, goingDown) => (goingDown ? (rows[rowIdx].bottom + rows[rowIdx + 1].top) / 2 : (rows[rowIdx].top + rows[rowIdx - 1].bottom) / 2);
    const yA = bandMid(a.row, down);
    const yB = bandMid(b.row, !down);
    const mA = (y0 + yA) / 2;
    const mB = (yB + y3) / 2;
    return `M ${f1(x0)} ${f1(y0)} C ${f1(x0)} ${f1(mA)} ${f1(gx)} ${f1(mA)} ${f1(gx)} ${f1(yA)} L ${f1(gx)} ${f1(yB)} C ${f1(gx)} ${f1(mB)} ${f1(x3)} ${f1(mB)} ${f1(x3)} ${f1(y3)}`;
  }

  function statusBadge(parent, x, y, label, color, cls) {
    const w = label.length * 6.3 + 16;
    parent.append(
      s("rect", { class: `territory-badge-bg status-badge-bg ${cls}`, x: f1(x), y: f1(y - 8), width: f1(w), height: 16, rx: 8, fill: `${color}1f`, stroke: color, "stroke-opacity": 0.55 }),
      s("text", { class: `territory-badge-text status-badge-text ${cls}`, x: f1(x + w / 2), y: f1(y + 3.4), "text-anchor": "middle", fill: color, "font-family": MONO, "font-size": 9.5, "font-weight": 600 }, label),
    );
    return w;
  }

  function renderPack(ctx, tl, stageHost, zoomUi) {
    const H = ctx.helpers;
    const st = ctx.state;
    const session = ctx.session;
    const model = H.buildThreadsModel(session, tl.postsUpTo, tl.isAtHead);
    const blocked = blockerNames(ctx, tl.postsUpTo);
    const poseOf = (name, base) => (blocked.has(name) ? "blocked" : base);

    const threads = model.threads.map((t) => {
      const items = t.items.map((it) => ({ ...it, pose: poseOf(it.name, it.state) }));
      const anyBlocked = items.some((i) => i.pose === "blocked");
      const status = t.allDone ? "done" : anyBlocked ? "blocked" : t.anyWorking ? "active" : "idle";
      return { ...t, items, status };
    });
    const lay = layoutPack(threads);
    const canvas = buildCanvas(lay.vbW, lay.vbH, "Pack topology: alpha and workstream territories", zoomUi);
    const { defs, viewport } = canvas;
    addMarker(defs, "pg-arr-sent", C.sent);
    addMarker(defs, "pg-arr-wait", C.wait);
    addMarker(defs, "pg-arr-blocked", C.blocked);
    addMarker(defs, "pg-arr-done", C.done, 7);

    const alphaMember = model.alpha || { name: "alpha", role: "alpha", state: "working" };
    const memberBox = new Map([[alphaMember.name, "__alpha__"]]);
    for (const t of threads) for (const it of t.items) memberBox.set(it.name, t.id);

    // Edges
    const edgeSpecs = [];
    for (const t of threads) {
      if (t.status === "blocked") edgeSpecs.push({ type: "blocked", from: t.id, to: "__alpha__" });
      else if (t.status === "active") edgeSpecs.push({ type: "wait", from: "__alpha__", to: t.id });
      else if (t.status === "done") edgeSpecs.push({ type: "done", from: t.id, to: "__alpha__" });
    }
    const last = tl.postsUpTo[tl.postsUpTo.length - 1];
    if (last) {
      const fromId = memberBox.get(last.agent) || "__alpha__";
      const targets = last.broadcast ? [...lay.boxes.keys()] : (last.mentions || []).map((n) => memberBox.get(n)).filter(Boolean);
      for (const toId of new Set(targets)) if (toId !== fromId && lay.boxes.has(fromId)) edgeSpecs.push({ type: "sent", from: fromId, to: toId });
    }
    const OFF = { sent: -14, wait: 0, blocked: 14, done: 14 };
    const edgesG = s("g", { class: "pg-edges" });
    const edges = [];
    for (const e of edgeSpecs) {
      const a = lay.boxes.get(e.from);
      const b = lay.boxes.get(e.to);
      if (!a || !b) continue;
      const d = routePack(lay, a, b, OFF[e.type], OFF[e.type]);
      const g = s("g", { class: `pg-edge is-${e.type}`, "data-from": e.from, "data-to": e.to });
      const els = [];
      if (e.type === "sent") {
        g.appendChild(s("path", { class: "edge-sent-glow", d, fill: "none", stroke: C.sent, "stroke-width": 7, "stroke-opacity": 0.16, "stroke-linecap": "round" }));
        const p = s("path", { class: "edge-sent", d, fill: "none", stroke: C.sent, "stroke-width": 2, "stroke-dasharray": "7 5", "marker-end": "url(#pg-arr-sent)" });
        p.appendChild(s("animate", { attributeName: "stroke-dashoffset", from: 24, to: 0, dur: "0.9s", repeatCount: "indefinite" }));
        els.push(p);
      } else if (e.type === "wait") {
        const p = s("path", { class: "edge-wait", d, fill: "none", stroke: C.wait, "stroke-width": 1.6, "stroke-dasharray": "5 4", "marker-end": "url(#pg-arr-wait)" });
        p.appendChild(s("animate", { attributeName: "stroke-dashoffset", from: 18, to: 0, dur: "1.6s", repeatCount: "indefinite" }));
        els.push(p);
      } else if (e.type === "blocked") {
        const p = s("path", { class: "edge-blocked", d, fill: "none", stroke: C.blocked, "stroke-width": 1.8, "stroke-dasharray": "3 4", "marker-end": "url(#pg-arr-blocked)" });
        p.appendChild(s("animate", { attributeName: "stroke-opacity", values: "1;0.35;1", dur: "1.4s", repeatCount: "indefinite" }));
        els.push(p);
      } else {
        els.push(s("path", { class: "edge-done", d, fill: "none", stroke: C.done, "stroke-width": 1.3, "stroke-opacity": 0.55, "marker-end": "url(#pg-arr-done)" }));
      }
      for (const p of els) g.appendChild(p);
      g.appendChild(s("title", null, e.type === "sent" ? "Message just sent" : e.type === "wait" ? "Alpha waiting on this workstream" : e.type === "blocked" ? "Blocked: escalated to alpha" : "Done / handed off"));
      edgesG.appendChild(g);
      edges.push({ a: e.from, b: e.to, g, els });
    }

    const nodes = new Map();
    const nodesG = s("g", { class: "pg-nodes" });
    const memberCards = [];
    let applyFocus = () => {};
    const baseFocus = () => {
      const m = st.selectedMember || st.hoveredMember;
      return m ? memberBox.get(m) || null : null;
    };

    // Alpha command card
    {
      const b = lay.boxes.get("__alpha__");
      const alphaSt = model.alpha ? H.getStateAtSeq(model.alpha, tl.postsUpTo, tl.isAtHead) : "working";
      const allDone = model.totalTasks > 0 && model.doneTasks === model.totalTasks;
      const anyBlocked = threads.some((t) => t.status === "blocked");
      const g = s("g", { class: "territory is-alpha", "data-node": "__alpha__", role: "button", tabindex: 0, cursor: "pointer", "aria-label": "Alpha command card" });
      g.appendChild(s("rect", {
        class: `territory-card is-alpha${anyBlocked ? " is-blocked" : allDone ? " is-done" : alphaSt === "working" ? " is-working" : ""}`,
        x: b.x, y: b.y, width: b.w, height: b.h, rx: 16, fill: C.alphaCard, stroke: C.gold, "stroke-opacity": 0.55, "stroke-width": 1.4,
      }));
      g.appendChild(s("rect", { x: b.x + 1, y: b.y + 1, width: b.w - 2, height: 3, rx: 1.5, fill: C.gold, "fill-opacity": 0.45 }));
      const sprite = wolf(alphaMember.name, "alpha", alphaSt, 64, 48);
      sprite.setAttribute("x", String(b.x + 18));
      sprite.setAttribute("y", String(b.y + 20));
      g.appendChild(sprite);
      const tx = b.x + 96;
      const am = shortModel(alphaMember.model);
      g.append(
        s("text", { class: "alpha-kicker", x: tx, y: b.y + 34, fill: C.gold, "font-family": MONO, "font-size": 9.5, "letter-spacing": 1.2 }, "ALPHA · COMMAND"),
        s("text", { class: "alpha-name", x: tx, y: b.y + 55, fill: C.text, "font-size": 15, "font-weight": 700 }, `@${clip(H.displayName(alphaMember.name, "alpha"), 16)}`),
        s("text", { class: "alpha-sub", x: tx, y: b.y + 73, fill: C.muted, "font-family": MONO, "font-size": 10 }, [am, alphaSt].filter(Boolean).join(" · ")),
      );
      // Progress ring
      const rcx = b.x + b.w - 52;
      const rcy = b.y + 54;
      const r = 24;
      const len = 2 * Math.PI * r;
      const pct = model.totalTasks > 0 ? model.doneTasks / model.totalTasks : 0;
      g.append(
        s("circle", { class: "alpha-ring-track", cx: rcx, cy: rcy, r, fill: "none", stroke: "rgba(255,255,255,0.08)", "stroke-width": 6 }),
        s("circle", { class: "alpha-ring", cx: rcx, cy: rcy, r, fill: "none", stroke: allDone ? C.done : C.gold, "stroke-width": 6, "stroke-linecap": "round", "stroke-dasharray": `${f1(len * pct)} ${f1(len)}`, transform: `rotate(-90 ${rcx} ${rcy})` }),
        s("text", { class: "alpha-ring-pct", x: rcx, y: rcy + 2, "text-anchor": "middle", fill: C.text, "font-size": 12.5, "font-weight": 700 }, `${Math.round(pct * 100)}%`),
        s("text", { class: "alpha-ring-sub", x: rcx, y: rcy + 13, "text-anchor": "middle", fill: C.muted, "font-family": MONO, "font-size": 8.5 }, `${model.doneTasks}/${model.totalTasks}`),
      );
      // Live counters
      const count = { working: 0, waiting: 0, done: 0, blocked: 0 };
      for (const t of threads) for (const it of t.items) {
        if (it.pose === "blocked") count.blocked += 1;
        else if (it.pose === "working") count.working += 1;
        else if (it.pose === "done" || it.pose === "dismissed") count.done += 1;
        else count.waiting += 1;
      }
      const chipW = (b.w - 32 - 18) / 4;
      ["working", "waiting", "done", "blocked"].forEach((k, i) => {
        const x = b.x + 16 + i * (chipW + 6);
        const y = b.y + 102;
        const chip = s("g", { class: `alpha-counter is-${k}` });
        chip.append(
          s("rect", { x: f1(x), y, width: f1(chipW), height: 34, rx: 8, fill: C.sub, stroke: "rgba(255,255,255,0.06)" }),
          s("circle", { cx: f1(x + 12), cy: y + 13, r: 3.5, fill: STATE_COLOR[k] }),
          s("text", { x: f1(x + 21), y: y + 17, fill: count[k] > 0 && k === "blocked" ? C.blocked : C.text, "font-size": 13, "font-weight": 700 }, String(count[k])),
          s("text", { x: f1(x + 10), y: y + 29, fill: C.muted, "font-family": MONO, "font-size": 8.5 }, k),
        );
        g.appendChild(chip);
      });
      g.appendChild(s("title", null, `Alpha: ${model.doneTasks} of ${model.totalTasks} tasks done`));
      if (model.alpha) {
        const pick = () => ctx.actions.selectMember(st.selectedMember === model.alpha.name ? null : model.alpha.name);
        g.addEventListener("click", pick);
        g.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      }
      g.addEventListener("mouseenter", () => applyFocus("__alpha__"));
      nodes.set("__alpha__", g);
      nodesG.appendChild(g);
    }

    // Workstream territory cards
    for (const t of threads) {
      const b = lay.boxes.get(t.id);
      const color = t.status === "done" ? C.done : t.status === "blocked" ? C.blocked : t.status === "active" ? C.wait : C.muted;
      const g = s("g", { class: `territory is-${t.status}`, "data-node": t.id });
      g.appendChild(s("rect", {
        class: `territory-card${t.status === "done" ? " is-done" : t.status === "blocked" ? " is-blocked" : t.status === "active" ? " is-working" : ""}`,
        x: b.x, y: b.y, width: b.w, height: b.h, rx: 14, fill: C.card, stroke: t.status === "idle" ? C.line : color, "stroke-opacity": t.status === "idle" ? 1 : 0.7, "stroke-width": 1.4,
      }));
      const title = s("text", { class: "territory-title", x: b.cx, y: b.y + 25, "text-anchor": "middle", fill: C.text, "font-size": 12.5, "font-weight": 650 }, clip(t.title, 34));
      title.appendChild(s("title", null, t.goal ? `${t.title}: ${t.goal}` : t.title));
      g.appendChild(title);

      // Status pill + progress bar + counter, centered as one row.
      const label = { active: "ACTIVE", done: "DONE", blocked: "BLOCKED", idle: "IDLE" }[t.status];
      const badgeW = label.length * 6.3 + 16;
      const counter = `${t.doneCount}/${t.total}`;
      const counterW = counter.length * 6.6;
      const barW = 84;
      let x = b.cx - (badgeW + 10 + barW + 10 + counterW) / 2;
      const rowY = b.y + 47;
      statusBadge(g, x, rowY, label, color, `is-${t.status}`);
      x += badgeW + 10;
      const pct = t.total > 0 ? t.doneCount / t.total : 0;
      g.append(
        s("rect", { class: "territory-progress-track", x: f1(x), y: rowY - 2.5, width: barW, height: 5, rx: 2.5, fill: "rgba(255,255,255,0.08)" }),
        s("rect", { class: "territory-progress", x: f1(x), y: rowY - 2.5, width: f1(Math.max(pct > 0 ? 5 : 0, barW * pct)), height: 5, rx: 2.5, fill: t.allDone ? C.done : color }),
        s("text", { class: "territory-sub", x: f1(x + barW + 10 + counterW / 2), y: rowY + 3.8, "text-anchor": "middle", fill: C.muted, "font-family": MONO, "font-size": 11 }, counter),
        s("line", { x1: b.x + 14, y1: b.y + HEAD_H - 8, x2: b.x + b.w - 14, y2: b.y + HEAD_H - 8, stroke: "rgba(255,255,255,0.05)" }),
      );

      const shown = t.items.slice(0, MAX_SHOWN);
      if (!shown.length) g.appendChild(s("text", { class: "territory-sub", x: b.cx, y: b.y + HEAD_H + 12, "text-anchor": "middle", fill: C.faint, "font-size": 11 }, "No members yet"));
      shown.forEach((it, idx) => {
        const rowI = Math.floor(idx / 2);
        const inRow = Math.min(2, shown.length - rowI * 2);
        const col = idx % 2;
        const sx = b.cx - (inRow * SUB_W + (inRow - 1) * SUB_GAP) / 2 + col * (SUB_W + SUB_GAP);
        const sy = b.y + HEAD_H + rowI * (SUB_H + SUB_GAP);
        const full = H.displayName(it.name, it.member.role);
        const mg = s("g", { class: `territory-wolf is-${it.pose}`, "data-member": it.name, role: "button", tabindex: 0, cursor: "pointer", "aria-label": `${full}, ${it.pose}` });
        mg.appendChild(s("title", null, `${full} · ${it.pose}${it.member.model ? ` · ${it.member.model}` : ""}`));
        const sel = st.selectedMember === it.name;
        const card = s("rect", {
          class: `territory-wolf-card${sel ? " is-selected" : ""}${it.pose === "blocked" ? " is-blocked" : it.pose === "working" ? " is-active" : ""}`,
          x: f1(sx), y: f1(sy), width: SUB_W, height: SUB_H, rx: 10,
          fill: sel ? "rgba(88,166,255,0.08)" : C.sub, stroke: sel ? C.sent : it.pose === "blocked" ? C.blocked : "rgba(255,255,255,0.06)",
        });
        mg.appendChild(card);
        const sprite = wolf(it.name, it.member.role, it.pose, 48, 36);
        sprite.setAttribute("x", String(f1(sx + (SUB_W - 48) / 2)));
        sprite.setAttribute("y", String(f1(sy + 7)));
        mg.append(
          sprite,
          s("circle", { class: `status-dot is-${it.pose}`, cx: f1(sx + 11), cy: f1(sy + 11), r: 3.5, fill: STATE_COLOR[it.pose] || C.muted }),
          s("text", { class: `territory-wolf-label${it.pose === "working" ? " is-active" : ""}`, x: f1(sx + SUB_W / 2), y: f1(sy + 57), "text-anchor": "middle", fill: C.soft, "font-size": 10.5, "font-weight": 600 }, clip(full, 18)),
          s("text", { class: "territory-wolf-model", x: f1(sx + SUB_W / 2), y: f1(sy + 70), "text-anchor": "middle", fill: C.faint, "font-family": MONO, "font-size": 8.5 }, clip([shortModel(it.member.model), it.pose].filter(Boolean).join(" · "), 22)),
        );
        const pick = () => ctx.actions.selectMember(st.selectedMember === it.name ? null : it.name);
        mg.addEventListener("click", pick);
        mg.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
        mg.addEventListener("mouseenter", () => { st.hoveredMember = it.name; applyFocus(t.id); card.classList.add("is-focused"); });
        mg.addEventListener("mouseleave", () => { card.classList.remove("is-focused"); });
        memberCards.push(mg);
        g.appendChild(mg);
      });
      if (t.items.length > MAX_SHOWN) {
        g.appendChild(s("text", { class: "territory-sub", x: b.cx, y: b.y + b.h - 10, "text-anchor": "middle", fill: C.muted, "font-family": MONO, "font-size": 10 }, `+${t.items.length - MAX_SHOWN} more`));
      }
      g.addEventListener("mouseenter", () => applyFocus(t.id));
      nodes.set(t.id, g);
      nodesG.appendChild(g);
    }

    viewport.append(edgesG, nodesG);
    applyFocus = makeFocus(nodes, edges);
    canvas.svg.addEventListener("mouseleave", () => { st.hoveredMember = null; applyFocus(baseFocus()); });
    applyFocus(baseFocus());
    stageHost.appendChild(canvas.frame);

    stageHost.appendChild(buildLegend([
      [legendSwatch(C.sent, null, true), "Message just sent"],
      [legendSwatch(C.wait, "5 4"), "Waiting on"],
      [legendSwatch(C.blocked, "3 3"), "Blocked"],
      [legendSwatch(C.done), "Done / handed off"],
    ], "Drag to pan · Ctrl/⌘ + wheel to zoom · Space / ← → to replay"));
  }

  // Mentions network
  const PILL_W = 172;
  const PILL_H = 38;
  const ALPHA_PILL_W = 196;
  const ALPHA_PILL_H = 44;
  const NODE_STEP = 212;
  const TIER_CAP = 5;
  const TIER_GAP = 132;
  const ARC_DEPTH = 56;

  function rectAnchor(box, tx, ty, pad) {
    const dx = tx - box.x;
    const dy = ty - box.y;
    const dist = Math.hypot(dx, dy) || 1;
    const scale = 1 / Math.max(Math.abs(dx) / (box.w / 2), Math.abs(dy) / (box.h / 2), 1e-6);
    return { x: box.x + dx * scale + (dx / dist) * pad, y: box.y + dy * scale + (dy / dist) * pad };
  }

  function layoutMentions(focal, workers) {
    const n = workers.length;
    const tiers = Math.max(1, Math.ceil(n / TIER_CAP));
    const counts = Array.from({ length: tiers }, (_, k) => Math.floor(n / tiers) + (k < n % tiers ? 1 : 0));
    const widest = Math.max(1, ...counts);
    const shiftAny = counts.some((c, k) => k % 2 === 1 && c === counts[k - 1]);
    const contentW = Math.max(ALPHA_PILL_W, (widest - 1) * NODE_STEP + PILL_W + (shiftAny ? NODE_STEP / 2 : 0));
    const vbW = Math.max(MIN_VB_W, contentW + 96);
    const cx = vbW / 2;
    const pos = new Map();
    const alphaY = 54;
    if (focal) pos.set(focal.name, { x: cx, y: alphaY, w: ALPHA_PILL_W, h: ALPHA_PILL_H, member: focal, alpha: true });
    let idx = 0;
    let maxY = alphaY + ALPHA_PILL_H;
    counts.forEach((m, k) => {
      const base = alphaY + 112 + k * TIER_GAP;
      const shift = k % 2 === 1 && m === counts[k - 1] ? NODE_STEP / 2 : 0;
      const half = ((m - 1) * NODE_STEP) / 2 + NODE_STEP / 2;
      for (let i = 0; i < m; i += 1) {
        const dx = (i - (m - 1) / 2) * NODE_STEP;
        const y = base + ARC_DEPTH * (1 - (dx / half) ** 2);
        pos.set(workers[idx].name, { x: cx + dx + shift, y, w: PILL_W, h: PILL_H, member: workers[idx], alpha: false });
        maxY = Math.max(maxY, y + PILL_H / 2);
        idx += 1;
      }
    });
    return { pos, vbW, vbH: maxY + 48 };
  }

  function renderMentions(ctx, tl, stageHost, zoomUi) {
    const H = ctx.helpers;
    const st = ctx.state;
    const members = H.getMembers(ctx.session);
    const blocked = blockerNames(ctx, tl.postsUpTo);
    const poseOf = (m) => (blocked.has(m.name) ? "blocked" : H.getStateAtSeq(m, tl.postsUpTo, tl.isAtHead));
    const focal = members.find((m) => H.isAlpha(m.name, m.role)) || members[0] || null;
    const workers = members.filter((m) => m !== focal && (!st.hideInactive || !H.isRetired(poseOf(m))));
    const lay = layoutMentions(focal, workers);
    const filter = st.graphFilter || "all";

    // Aggregate edges per (from, to, type); @all is drawn only when expanded.
    const broadcastsBy = new Map();
    const edgeMap = new Map();
    const bump = (from, to, type) => {
      if (from === to || !lay.pos.has(from) || !lay.pos.has(to)) return;
      const k = `${from}\u0000${to}\u0000${type}`;
      const e = edgeMap.get(k) || { from, to, type, count: 0 };
      e.count += 1;
      edgeMap.set(k, e);
    };
    for (const p of tl.postsUpTo) {
      const type = isBlockKind(p) ? "blocked" : isDoneKind(p) ? "done" : "direct";
      if (p.broadcast) {
        broadcastsBy.set(p.agent, (broadcastsBy.get(p.agent) || 0) + 1);
        if (st.expandAll && filter === "all") for (const name of lay.pos.keys()) bump(p.agent, name, "all");
      }
      for (const t of Array.isArray(p.mentions) ? p.mentions : []) bump(p.agent, t, type);
    }
    const keepType = (t) => filter === "all" || (filter === "handoffs" ? t === "done" : t === "blocked");
    const drawn = [...edgeMap.values()].filter((e) => e.type === "all" || keepType(e.type));
    const dense = drawn.length > 14;

    const canvas = buildCanvas(lay.vbW, lay.vbH, "Mentions network: who messaged whom", zoomUi);
    const { defs, viewport } = canvas;
    const TYPE_COLOR = { direct: C.mention, done: C.done, blocked: C.blocked, all: C.all };
    for (const [k, col] of Object.entries(TYPE_COLOR)) addMarker(defs, `pg-m-arr-${k}`, col, 8);

    const edgesG = s("g", { class: "m-edges" });
    const badgesG = s("g", { class: "m-badges" });
    const edges = [];
    const pairTypes = new Map();
    for (const e of drawn) {
      const k = `${e.from}\u0000${e.to}`;
      pairTypes.set(k, [...(pairTypes.get(k) || []), e.type]);
    }
    for (const e of drawn) {
      const a = lay.pos.get(e.from);
      const b = lay.pos.get(e.to);
      const reverse = pairTypes.has(`${e.to}\u0000${e.from}`);
      const lane = (pairTypes.get(`${e.from}\u0000${e.to}`) || []).indexOf(e.type);
      const bend = (reverse ? 26 : 16) + lane * 12;
      const p1 = rectAnchor(a, b.x, b.y, 2);
      const p2 = rectAnchor(b, a.x, a.y, 4);
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.hypot(dx, dy) || 1;
      const mx = (p1.x + p2.x) / 2 - (dy / dist) * bend;
      const my = (p1.y + p2.y) / 2 + (dx / dist) * bend;
      const d = `M ${f1(p1.x)} ${f1(p1.y)} Q ${f1(mx)} ${f1(my)} ${f1(p2.x)} ${f1(p2.y)}`;
      const isAll = e.type === "all";
      const g = s("g", { class: `pg-edge m-edge-group is-${e.type}` });
      const path = s("path", {
        class: `m-edge${e.type === "direct" ? "" : ` is-${e.type}`}`,
        d, fill: "none", stroke: TYPE_COLOR[e.type], "stroke-opacity": isAll ? 0.55 : 0.85,
        "stroke-width": isAll ? 1 : f1(1.2 + Math.min(e.count, 8) * 0.4),
        "stroke-dasharray": isAll ? "4 3" : e.type === "blocked" ? "4 3" : null,
        "marker-end": `url(#pg-m-arr-${e.type})`,
      });
      path.appendChild(s("title", null, `${e.from} → ${e.to}: ${e.count} ${isAll ? "@all" : e.type === "direct" ? "mention" : e.type}${e.count === 1 ? "" : "s"}`));
      g.appendChild(path);
      edgesG.appendChild(g);
      const els = [path];
      if (!isAll && (dense ? e.count >= 2 : e.count >= 1)) {
        const lx = 0.25 * p1.x + 0.5 * mx + 0.25 * p2.x;
        const ly = 0.25 * p1.y + 0.5 * my + 0.25 * p2.y;
        const txt = String(e.count);
        const w = 10 + txt.length * 6.2;
        const bg = s("g", { class: "m-edge-badge" });
        bg.append(
          s("rect", { class: "m-edge-bg", x: f1(lx - w / 2), y: f1(ly - 7.5), width: f1(w), height: 15, rx: 7.5, fill: "#09090b", stroke: TYPE_COLOR[e.type], "stroke-opacity": 0.5 }),
          s("text", { class: "m-edge-count", x: f1(lx), y: f1(ly + 3.5), "text-anchor": "middle", fill: C.soft, "font-family": MONO, "font-size": 10 }, txt),
        );
        badgesG.appendChild(bg);
        edges.push({ a: e.from, b: e.to, g, els, badge: bg });
      } else edges.push({ a: e.from, b: e.to, g, els });
    }

    // Nodes
    const nodes = new Map();
    const nodesG = s("g", { class: "m-nodes" });
    const egoBar = h("div", "graph-ego-bar", null, { role: "status", "aria-live": "polite" });
    const ego = (name) => {
      egoBar.replaceChildren();
      if (!name) { egoBar.appendChild(h("span", "graph-hint", "Hover or click a wolf to focus its network")); return; }
      let sent = 0;
      let received = 0;
      let handoffs = 0;
      for (const p of tl.postsUpTo) {
        if (p.agent === name) { sent += 1; if (isDoneKind(p)) handoffs += 1; } else if (p.broadcast || (Array.isArray(p.mentions) && p.mentions.includes(name))) received += 1;
      }
      const m = lay.pos.get(name)?.member;
      egoBar.append(h("strong", "", `@${H.displayName(name, m?.role)}`), document.createTextNode(` · ${sent} sent · ${received} received · ${handoffs} ${handoffs === 1 ? "handoff" : "handoffs"}`));
    };
    let applyFocus = () => {};
    const focusOn = (name) => { applyFocus(name); ego(name); };
    const baseFocus = () => {
      const m = st.selectedMember || st.hoveredMember;
      return m && lay.pos.has(m) ? m : null;
    };

    for (const [name, n] of lay.pos) {
      const m = n.member;
      const pose = poseOf(m);
      const inactive = !n.alpha && H.isRetired(pose);
      const full = H.displayName(m.name, m.role);
      const x0 = n.x - n.w / 2;
      const y0 = n.y - n.h / 2;
      const g = s("g", { class: "m-node", "data-node": name, role: "button", tabindex: 0, cursor: "pointer", "aria-label": `${full}, ${pose}` });
      g.appendChild(s("title", null, `${full} · ${pose}${m.model ? ` · ${m.model}` : ""}`));
      const stateCls = pose === "working" ? " is-working" : pose === "done" ? " is-done" : pose === "blocked" ? " is-blocked" : "";
      g.appendChild(s("rect", {
        class: `m-pill${n.alpha ? " is-alpha" : ""}${inactive ? " is-inactive" : ""}${stateCls}${st.selectedMember === name ? " is-focused" : ""}`,
        x: f1(x0), y: f1(y0), width: n.w, height: n.h, rx: n.h / 2,
        fill: n.alpha ? C.alphaCard : "#0f1117", stroke: n.alpha ? C.gold : pose === "blocked" ? C.blocked : "rgba(255,255,255,0.18)", "stroke-opacity": n.alpha ? 0.6 : 1, "stroke-width": n.alpha ? 1.3 : 1,
        opacity: inactive ? 0.5 : null,
      }));
      const ww = n.alpha ? 34 : 28;
      const wh = n.alpha ? 25.5 : 21;
      const sprite = wolf(m.name, m.role, pose, ww, wh);
      sprite.setAttribute("x", String(f1(x0 + 12)));
      sprite.setAttribute("y", String(f1(n.y - wh / 2 - 1)));
      const tx = x0 + 12 + ww + 8;
      g.append(
        sprite,
        s("text", { class: `m-pill-text${inactive ? " is-inactive" : ""}`, x: f1(tx), y: f1(n.y - 1.5), fill: inactive ? C.muted : C.text, "font-size": n.alpha ? 12 : 11, "font-weight": 600 }, clip(full, 16)),
        s("text", { class: "m-pill-sub", x: f1(tx), y: f1(n.y + 10.5), fill: C.faint, "font-family": MONO, "font-size": 9 }, clip([shortModel(m.model) || m.role, pose].filter(Boolean).join(" · "), 20)),
        s("circle", { class: `status-dot is-${pose}`, cx: f1(x0 + n.w - 14), cy: f1(n.y), r: 3.5, fill: STATE_COLOR[pose] || C.muted }),
      );
      const bCount = broadcastsBy.get(name) || 0;
      if (bCount > 0) {
        const label = `@all ${bCount}`;
        const bw = label.length * 6 + 12;
        const bx = x0 + n.w - bw / 2 - 18;
        const by = y0 - 4;
        g.append(
          s("rect", { class: "m-badge-bg", x: f1(bx - bw / 2), y: f1(by - 8), width: f1(bw), height: 16, rx: 8, fill: "#17181d", stroke: "rgba(255,255,255,0.22)" }),
          s("text", { class: "m-badge-text", x: f1(bx), y: f1(by + 3.4), "text-anchor": "middle", fill: C.soft, "font-family": MONO, "font-size": 9.5 }, label),
        );
      }
      const pick = () => ctx.actions.selectMember(st.selectedMember === name ? null : name);
      g.addEventListener("click", pick);
      g.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      g.addEventListener("mouseenter", () => { st.hoveredMember = name; focusOn(name); });
      g.addEventListener("focus", () => focusOn(name));
      nodes.set(name, g);
      nodesG.appendChild(g);
    }

    viewport.append(edgesG, badgesG, nodesG);
    const baseApply = makeFocus(nodes, edges);
    applyFocus = (id) => {
      baseApply(id);
      for (const e of edges) if (e.badge) { if (id && e.a !== id && e.b !== id) e.badge.setAttribute("opacity", "0.12"); else e.badge.removeAttribute("opacity"); }
    };
    canvas.svg.addEventListener("mouseleave", () => { st.hoveredMember = null; focusOn(baseFocus()); });

    stageHost.appendChild(egoBar);
    stageHost.appendChild(canvas.frame);
    focusOn(baseFocus());
    if (!lay.pos.size) canvas.viewport.appendChild(s("text", { x: lay.vbW / 2, y: lay.vbH / 2, "text-anchor": "middle", fill: C.muted, "font-size": 12 }, "No wolves have joined yet"));

    const totalAll = [...broadcastsBy.values()].reduce((a, b) => a + b, 0);
    const badge = h("span", "legend-badge", `@all ${totalAll}`);
    stageHost.appendChild(buildLegend([
      [legendSwatch(C.mention), "Direct @mention (width = count)"],
      [legendSwatch(C.done), "[done] handoff"],
      [legendSwatch(C.blocked, "4 3"), "[blocked] / [stall] escalation"],
      [legendSwatch(C.all, "4 3"), "via @all (Expand @all)"],
      [badge, "broadcasts sent"],
    ], "Hover a wolf for its ego network · Drag to pan · Ctrl/⌘ + wheel to zoom"));
  }

  function renderGraph(container, ctx) {
    const st = ctx.state;
    if (st.zoom === undefined || !Number.isFinite(st.zoom)) st.zoom = 1;
    if (st.panX === undefined || !Number.isFinite(st.panX)) st.panX = 0;
    if (st.panY === undefined || !Number.isFinite(st.panY)) st.panY = 0;
    if (st.graphFilter === undefined) st.graphFilter = "all";
    if (st.graphView !== "mentions") st.graphView = "pack";
    live.ctx = ctx;
    live.container = container;
    bindGlobal();

    const shell = h("div", "graph-shell");
    const body = h("div", "graph-body");
    const paint = () => {
      const tl = timeline(ctx);
      const zoomUi = buildZoom(ctx);
      const stage = h("div", "graph-stage");
      body.replaceChildren(buildBanner(ctx, tl), buildToolbar(ctx, tl, zoomUi.box), stage);
      if (st.graphView === "mentions") renderMentions(ctx, tl, stage, zoomUi);
      else renderPack(ctx, tl, stage, zoomUi);
    };
    shell.append(buildScrubber(ctx, paint), body);
    paint();
    container.appendChild(shell);
  }

  window.PackGraph = Object.freeze({ renderGraph });
})();
