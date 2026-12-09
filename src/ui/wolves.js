/* T3 Pack pixel-art wolves: window.PackWolves. CSP-safe: every node is built with createElementNS, never HTML strings. */
(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  // 32x24 side-profile poses facing right. Tokens: O outline, S deep shadow, D shadow, M base coat,
  // L highlight, W bright ruff/tip, N nose, E eye. Rows 22-23 stay free for the Alpha pedestal.
  const POSES = {
    working_a: [
      "...........................ON...",
      "..........................OMNO..",
      "...................O.....OMMLO..",
      "..................OLO...OMMLO...",
      "..................OLMO.OMMLSO...",
      "...OO..............OMMOMMMLSO...",
      "..OWWO.............OMMMMEMLWO...",
      "..OWLMO...........OMMMMMMLWO....",
      "...OLMMO..........ODMMMMMLWO....",
      "....OMMMO........OLDMMMMWWO.....",
      ".....OMMDOOOOOOOOOLWWDMMWO......",
      "......ODDSSSSSSDDDLWWWLMMO......",
      "......ODDDDDDDDDDMMLWWWLMMO.....",
      "......OMMMMMMMMMMMMMLWWWLMO.....",
      ".......OMMMMMMMMMMMMLLWWLMO.....",
      ".......OMMLLLLLLLLMMMLLLMO......",
      "......OSDOOODMOOOOSDOOOMMO......",
      "......OSDO.ODMO...OSDO.OMMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OOOOOOOOOO..OOOOOOOOOO....",
      "................................",
      "................................",
    ],
    working_b: [
      "................................",
      ".....................O...O......",
      "....................OLO.OWO.....",
      "....................OLMOMWMO....",
      "...................OMMMMMMMMO...",
      "...OO.............OMMMMMMEMMMOO.",
      "..OWWO............ODMMMMMMMMMMNO",
      "..OWLMO...........ODMMMMMLLLLOO.",
      "...OLMMO.........OLDMMMMLWWSO...",
      "....OMMMO........OLWDMMMWWO.....",
      ".....OMMDOOOOOOOOOLWWDMMWO......",
      "......ODDSSSSSSDDDLWWWLMMO......",
      "......ODDDDDDDDDDMMLWWWLMMO.....",
      "......OMMMMMMMMMMMMMLWWWLMO.....",
      ".......OMMMMMMMMMMMMLLWWLMO.....",
      ".......OMMLLLLLLLLMMMLLLMO......",
      "......OSDOOODMOOOOSDOOOMMO......",
      "......OSDO.ODMO...OSDO.OMMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OOOOOOOOOO..OOOOOOOOOO....",
      "................................",
      "................................",
    ],
    waiting_a: [
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "......................O..O......",
      ".....................OLOOWO.....",
      ".....................OLMMWMO....",
      "....................OMMMMMMMO...",
      ".........OOOOO.....OMMMMMEMMMOO.",
      ".......OODDDDDOO...ODMMMMMMMMMNO",
      "......ODDSSSSDDDOO.ODMMMMLLLLOO.",
      ".....ODDDDDDDDDDDDOOLDMMLWWSO...",
      "....ODMMMMMMMMMMMMMDLWWDMWO.....",
      "...ODMMMMMMMMMMMMMMMLWWWLMO.....",
      "..OWDMMMDDMMMMMMMMMMMLWWLMO.....",
      ".OWLODMMMDDMMMLLLLMMMMLLMMOOOOO.",
      ".OWLLODDDDDLLLLLLLLLLLLLLLLLLLLO",
      "..OOOOOOOOOOOOOOOOOOOOOOOOOOOOO.",
      "................................",
      "................................",
    ],
    waiting_b: [
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "......................O..O......",
      ".....................OLOOWO.....",
      ".....................OLMMWMO....",
      ".........OOOOO......OMMMMMMMO...",
      ".......OODDDDDOO...OMMMMMEMMMOO.",
      "......ODDSSSSDDDOO.ODMMMMMMMMMNO",
      ".....ODDDDDDDDDDDDOODMMMMLLLLOO.",
      "....ODMMMMMMMMMMMMMOLDMMLWWSO...",
      "....ODMMMMMMMMMMMMMDLWWDMWO.....",
      "...ODMMMMMMMMMMMMMMMLWWWLMO.....",
      "..OWDMMMDDMMMMMMMMMMMLWWLMO.....",
      ".OWLODMMMDDMMMLLLLMMMMLLMMOOOOO.",
      ".OWLLODDDDDLLLLLLLLLLLLLLLLLLLLO",
      "..OOOOOOOOOOOOOOOOOOOOOOOOOOOOO.",
      "................................",
      "................................",
    ],
    done: [
      "................................",
      ".....................O...O......",
      "....................OLO.OWO.....",
      "....................OLMOMWMO....",
      "...................OMMMMMMMMO...",
      "...OO.............OMMMMMMEMMMOO.",
      "..OWWO............ODMMMMMMMMMMNO",
      "..OWLMO...........ODMMMMMLLLLOO.",
      "...OLMMO.........OLDMMMMLWWSO...",
      "....OMMMO........OLWDMMMWWO.....",
      ".....OMMDOOOOOOOOOLWWDMMWO......",
      "......ODDSSSSSSDDDLWWWLMMO......",
      "......ODDDDDDDDDDMMLWWWLMMO.....",
      "......OMMMMMMMMMMMMMLWWWLMO.....",
      ".......OMMMMMMMMMMMMLLWWLMO.....",
      ".......OMMLLLLLLLLMMMLLLMO......",
      "......OSDOOODMOOOOSDOOOMMO......",
      "......OSDO.ODMO...OSDO.OMMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OSDO.ODMO...OSDO.ODMO.....",
      "......OOOOOOOOOO..OOOOOOOOOO....",
      "................................",
      "................................",
    ],
    blocked: [
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "..OO............................",
      ".OWWO..............OO.O.........",
      ".OWLMO.............OLOWO........",
      "..OLMMO...........OLMMWMOO......",
      "...OLMMO.........OMMMMMMMMOOO...",
      "....OMMDOOOOOOOOOMMMMMMEMMMMMO..",
      ".....ODDSSSSSSDDDMMMMMMMMMMMMMNO",
      ".....ODDDDDDDDDDDLWWDMMMLLLLLOO.",
      ".....OMMMMMMMMMMMLWWWLMMWWSOO...",
      "......OMMMMMMMMMMLLWWWLMMO......",
      "......OMMLLLLLLLMMMLLWWLMO......",
      "......OSDOOODMOOOOSDOOOMMO......",
      "......OSDO.ODMO..OSDO..OMMO.....",
      "......OSDO.ODMO..OSDO..ODMO.....",
      ".....OSDO..ODMO.OSDO...ODMO.....",
      ".....OSDO..ODMO.OSDO...ODMO.....",
      ".....OOOOOOOOOO.OOOOO..OOOOOO...",
      "................................",
      "................................",
    ],
    dismissed: [
      "................................",
      "................................",
      "................................",
      ".....................O...O......",
      "....................OLO.OWO.....",
      "....................OLMOMWMO....",
      "...................OMMMMMMMMO...",
      "..................OMMMMMMEMMMOO.",
      "..................ODMMMMMMMMMMNO",
      "..................ODMMMMMLLLLOO.",
      ".................OLDMMMMLWWSO...",
      ".................OLWDMMMWWO.....",
      "...............OOOLWWDMMWWO.....",
      ".............OODDDLWWWLMMMO.....",
      "............ODDDDDLWWWLMMO......",
      "...........ODMMMMMDLWWLMMO......",
      "..........ODMMMMMMMDLLLMMO......",
      "..........ODMMMMMMMMDOOMMO......",
      ".........ODMMMMLLMMMMDOSMO......",
      "..OOO....ODMMMLLLLMMMDOSMO......",
      ".OWLLOOOOODDMLLLLLMMDDOSMO......",
      "..OOOOOOOOOOOOOOOOOOOOOOOOO.....",
      "................................",
      "................................",
    ],
  };

  // Overlay pixels per pose: alpha gold collar, done glint, blocked beacon, working signal arcs.
  const ALPHA_COLLAR = {
    working: [[18, 9], [19, 10], [20, 11], [21, 11]],
    waiting: [[20, 15], [21, 16], [22, 16]],
    done: [[18, 9], [19, 10], [20, 11], [21, 11]],
    blocked: [[17, 11], [17, 12], [18, 13], [19, 13]],
    dismissed: [[18, 11], [19, 12], [20, 13], [21, 13]],
  };
  const PEDESTAL = [
    [22, ".....PPPPPPPPPPPPPPPPPPPPPP....."],
    [23, "...QQQQQQQQQQQQQQQQQQQQQQQQQ...."],
  ];
  const WAVES = [
    ["wave-1", [[29, 3], [29, 4]], "0.95;0", "0;0.25"],
    ["wave-2", [[30, 2], [30, 3], [30, 4]], "0;0.85;0", "0;0.25;0.55"],
    ["wave-3", [[31, 1], [31, 2], [31, 3], [31, 4]], "0;0.7;0", "0;0.55;0.85"],
  ];
  const GLINT = [[29, 1], [28, 2], [30, 2], [29, 3]];
  const GLINT_CORE = [29, 2];
  const ALERT = [[21, 0], [22, 0], [21, 1], [22, 1], [21, 2], [22, 2], [21, 4], [22, 4]];

  const coat = (O, S, D, M, L, W, N, E, V, A) => ({ O, S, D, M, L, W, N, E, V, A });
  const ALPHA_COAT = { ...coat("#1f242c", "#3a414c", "#6b737e", "#a3abb5", "#cdd3da", "#eef1f4", "#15181d", "#f5b942", "#f5c860", "#e0a93b"), P: "#556176", Q: "#2a313d" };
  const USER_COAT = coat("#2b2f36", "#4b515b", "#7b828c", "#aeb5be", "#d4d9df", "#f1f3f5", "#1a1d22", "#fcd34d", "#cbd5e1", "#94a3b8");
  const DISMISSED_COAT = coat("#22262d", "#30353e", "#3d434d", "#4c535e", "#5d6570", "#6f7782", "#1a1d22", "#8a929c", "#5d6570", "#5d6570");
  const WORKER_COATS = [
    ["Arctic Ash", coat("#252a31", "#4a525c", "#7d8691", "#b3bbc4", "#d7dde3", "#f4f6f8", "#1a1d22", "#7dd3fc", "#bae6fd", "#93c5fd")],
    ["Slate Obsidian", coat("#0b0d10", "#1e2229", "#2f353e", "#454c57", "#6b7380", "#a3abb6", "#08090b", "#fbbf24", "#94a3b8", "#64748b")],
    ["Copper Pine", coat("#2a1a12", "#4a2c1c", "#7a4a2c", "#a8683e", "#cf9468", "#ecd2b8", "#1a0f0a", "#fde68a", "#fdba74", "#f59e0b")],
    ["Frost Steel", coat("#1b2430", "#2f3e50", "#4c5f75", "#6f87a0", "#9fb4c9", "#dbe6f0", "#111820", "#a5f3fc", "#7dd3fc", "#38bdf8")],
    ["Misty Cedar", coat("#2a2220", "#45372f", "#6b574a", "#8f7766", "#b7a08f", "#e3d5c8", "#1a1412", "#fcd34d", "#d6bfae", "#c08457")],
    ["Birch Sand", coat("#2d2a22", "#4f4a3c", "#827a62", "#b1a688", "#d6ccb0", "#f3eedf", "#1c1a14", "#f59e0b", "#e7dcc0", "#d4a24c")],
    ["Twilight Indigo", coat("#1a1830", "#2b2850", "#433f75", "#615c9a", "#8f8ac2", "#cfccef", "#100e1f", "#fde047", "#a5b4fc", "#818cf8")],
    ["Moss Wolf", coat("#1c241c", "#2e3b2e", "#4a5c48", "#6c8268", "#9cb096", "#d6e2d0", "#111711", "#fbbf24", "#bbf7d0", "#86efac")],
    ["Ember Fox", coat("#2b1410", "#4d2218", "#7a3522", "#a64d30", "#d07a55", "#f0c8b0", "#1a0c09", "#fde047", "#fca5a5", "#f87171")],
    ["Storm Gray", coat("#1e2023", "#33363b", "#4f535a", "#71767e", "#9ca1a8", "#d3d6da", "#121416", "#e2e8f0", "#cbd5e1", "#94a3b8")],
    ["Tundra Cream", coat("#2e2b26", "#524d44", "#8a8273", "#bab09d", "#ddd4c2", "#f7f3ea", "#1d1b17", "#84cc16", "#e9e2d0", "#bef264")],
    ["Timber Brown", coat("#231a14", "#3b2c21", "#5e4634", "#83634a", "#ad8d72", "#dccab9", "#150f0b", "#facc15", "#d6b896", "#b45309")],
    ["Dusk Plum", coat("#221624", "#3a253d", "#5a3c5e", "#7e5883", "#a886ac", "#dccbe0", "#140c15", "#fbbf24", "#e9d5ff", "#c084fc")],
    ["Glacier Teal", coat("#13221f", "#223a35", "#365a53", "#4f7d74", "#7fa9a0", "#c6e0da", "#0b1513", "#fde68a", "#99f6e4", "#2dd4bf")],
    ["Smoke Silver", coat("#26272a", "#404247", "#62656c", "#8a8d94", "#b5b8be", "#e8e9ec", "#18191b", "#38bdf8", "#e5e7eb", "#9ca3af")],
    ["Rust Ridge", coat("#26150e", "#432519", "#6b3a26", "#955437", "#c07d5b", "#e8c3ad", "#170c08", "#a3e635", "#fdba74", "#ea580c")],
  ];
  const EMERALD = "#34d399";
  const CRIMSON = "#f87171";

  const svgEl = (tag, attrs) => {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
    return n;
  };
  const fnv1a = (str) => {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const isAlpha = (name, role) => /^(alpha|coordinator)$/.test(String(name || "").trim().toLowerCase()) || /^(alpha|coordinator|lead)$/.test(String(role || "").trim().toLowerCase());
  const normPose = (raw) => (/^(working|waiting|done|blocked|dismissed)$/.test(String(raw || "").toLowerCase()) ? String(raw).toLowerCase() : "waiting");
  const reducedMotion = () => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
  };

  function getCoat(name, role) {
    if (isAlpha(name, role)) return { coat: ALPHA_COAT, alpha: true, paletteName: "Timber Silver" };
    const clean = String(name || "").trim().toLowerCase();
    if (clean === "user" || clean === "human") return { coat: USER_COAT, alpha: false, paletteName: "Human" };
    const [paletteName, c] = WORKER_COATS[fnv1a(clean || "pack") % WORKER_COATS.length];
    return { coat: c, alpha: false, paletteName };
  }

  // Run-length encode each row into 1px-tall rects.
  function appendRows(parent, rows, y0, palette) {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      for (let x = 0; x < row.length;) {
        const ch = row[x];
        let end = x + 1;
        while (end < row.length && row[end] === ch) end += 1;
        if (palette[ch]) parent.appendChild(svgEl("rect", { x, y: y0 + i, width: end - x, height: 1, fill: palette[ch] }));
        x = end;
      }
    }
  }
  const appendPixels = (parent, pts, fill) => { for (const [x, y] of pts) parent.appendChild(svgEl("rect", { x, y, width: 1, height: 1, fill })); };
  // SMIL keeps the sprite animated even before the stylesheet's keyframes load; CSS animations on the same class win when present.
  function animateOpacity(g, values, keyTimes, dur, discrete = true) {
    g.appendChild(svgEl("animate", { attributeName: "opacity", values, keyTimes, dur, calcMode: discrete ? "discrete" : "linear", repeatCount: "indefinite" }));
  }

  function poseGroup(rows, cls, palette) {
    const g = svgEl("g", { class: cls });
    appendRows(g, rows, 0, palette);
    return g;
  }

  function buildWolf(pose, palette, alpha, motion) {
    const svg = svgEl("svg", {
      class: `pixel-wolf wolf-${pose}${alpha ? " is-alpha" : ""}${pose === "dismissed" ? " wolf-dismissed" : ""}`,
      viewBox: "0 0 32 24",
      "shape-rendering": "crispEdges",
      "aria-hidden": "true",
      focusable: "false",
    });
    if (alpha) for (const [y, row] of PEDESTAL) appendRows(svg, [row], y, palette);
    else svg.appendChild(svgEl("rect", { class: "wolf-shadow", x: 6, y: 22, width: 21, height: 1, fill: "#000", "fill-opacity": 0.35 }));

    if (pose === "working" || pose === "waiting") {
      const pair = pose === "working" ? ["wolf-frame-a", "wolf-frame-b", "1.2s"] : ["wolf-breath-a", "wolf-breath-b", "3.2s"];
      const a = poseGroup(POSES[`${pose}_a`], pair[0], palette);
      const b = poseGroup(POSES[`${pose}_b`], pair[1], palette);
      b.setAttribute("opacity", "0");
      if (motion) { animateOpacity(a, "1;0", "0;0.5", pair[2]); animateOpacity(b, "0;1", "0;0.5", pair[2]); }
      svg.append(a, b);
    } else {
      svg.appendChild(poseGroup(POSES[pose], `wolf-body wolf-${pose}-body`, palette));
    }

    if (alpha) {
      const collar = svgEl("g", { class: "wolf-collar" });
      appendPixels(collar, ALPHA_COLLAR[pose], palette.A);
      svg.appendChild(collar);
    }
    if (pose === "working") {
      WAVES.forEach(([cls, pts, values, keyTimes], idx) => {
        const g = svgEl("g", { class: cls, opacity: idx === 0 ? 0.95 : 0 });
        appendPixels(g, pts, palette.V);
        if (motion) animateOpacity(g, values, keyTimes, "1.2s");
        svg.appendChild(g);
      });
    } else if (pose === "done") {
      const g = svgEl("g", { class: "wolf-crest-glint", opacity: motion ? 0 : 1 });
      appendPixels(g, GLINT, EMERALD);
      g.appendChild(svgEl("rect", { x: GLINT_CORE[0], y: GLINT_CORE[1], width: 1, height: 1, fill: "#d1fae5" }));
      if (motion) animateOpacity(g, "0;1;0.35;0", "0;0.12;0.3;0.5", "2.8s", false);
      svg.appendChild(g);
    } else if (pose === "blocked") {
      const g = svgEl("g", { class: "wolf-alert-pulse" });
      appendPixels(g, ALERT, CRIMSON);
      if (motion) animateOpacity(g, "1;0.3;1", "0;0.5;1", "1s", false);
      svg.appendChild(g);
    }
    return svg;
  }

  const cache = new Map();

  /**
   * Build a crisp animated wolf sprite.
   * memberState: working | waiting | done | blocked | dismissed (anything else renders waiting).
   * opts: { title?: string, className?: string }
   */
  function createWolfSvg(name, role, memberState, width = 32, height = 24, opts) {
    opts = opts || {};
    const pose = normPose(memberState);
    const { coat: base, alpha, paletteName } = getCoat(name, role);
    const palette = pose === "dismissed" ? { ...DISMISSED_COAT, P: ALPHA_COAT.P, Q: ALPHA_COAT.Q } : base;
    const motion = !reducedMotion();
    const key = `${paletteName}|${pose}|${alpha}|${motion}`;
    if (!cache.has(key)) cache.set(key, buildWolf(pose, palette, alpha, motion));
    const svg = cache.get(key).cloneNode(true);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("data-palette", paletteName);
    if (opts.className) svg.setAttribute("class", `${svg.getAttribute("class")} ${opts.className}`);
    if (opts.title) {
      svg.removeAttribute("aria-hidden");
      svg.setAttribute("role", "img");
      const t = svgEl("title");
      t.textContent = String(opts.title);
      svg.insertBefore(t, svg.firstChild);
    }
    return svg;
  }

  // Topbar brand crest: obsidian badge, silver wolf head profile cropped from the proud pose, amber eye.
  function createEmblemSvg(size = 24) {
    const svg = svgEl("svg", { class: "pack-emblem", viewBox: "0 0 20 20", width: size, height: size, "aria-hidden": "true", focusable: "false" });
    svg.append(
      svgEl("rect", { x: 0.5, y: 0.5, width: 19, height: 19, rx: 4.5, fill: "#0d0f13", stroke: "#d9a452", "stroke-opacity": 0.5, "stroke-width": 1 }),
      svgEl("path", { d: "M2.5 16.5 L10 9 L17.5 16.5 Z", fill: "#161a21" }),
    );
    const head = svgEl("g", { "shape-rendering": "crispEdges", transform: "translate(2 4)" });
    appendRows(head, POSES.done.slice(1, 13).map((r) => r.slice(15, 31)), 0, { ...ALPHA_COAT, E: "#f5b942" });
    svg.appendChild(head);
    return svg;
  }

  window.PackWolves = Object.freeze({ isAlpha, getCoat, createWolfSvg, createEmblemSvg, ALPHA_COAT, USER_COAT });
})();
