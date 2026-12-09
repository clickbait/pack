/* T3 Pack pixel-art wolves: window.PackWolves. CSP-safe: every node is built with createElementNS, never HTML strings. */
(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  // 64x48 side-profile chibi timber wolf poses facing right (run-length encoded per row).
  // Tokens: O outline/nose/mouth, S deep shadow, D dark fur, M base coat, L light ruff/rim, W bright highlight, E eye, I warm inner ear.
  // Rows 45-47 stay free for the ground shadow or Alpha pedestal.
  const decode = (packed) => packed.split("|").map((row) => row.replace(/(\d+)(.)/g, (_, n, ch) => ch.repeat(Number(n))));

  const POSES = {
    working_a: decode("64.|64.|64.|49.3O12.|48.5O11.|39.8ODMW3O11.|34.5O3DW4ML3W2O11.|34.OS2O2MDL2WLM5W2O11.|33.3OD3M2L2OD5W3O11.|29.3OS5D2MWO7W3O12.|8.2O19.5DM4D2M7W5O11.|7.OWL19.DM3I2S3DM9WMWLO11.|6.O2WL20.DL3ID2MDL11WMO11.|5.OM2WL20.2ODL2I3M11WDO12.|5.OM3WO21.2O2SD2M8WLM2O13.|5.O4WO22.O2S2ML7W2M2O14.|4.2O4WLO20.O3S4M5W3MO15.|4.OM2WMWLO19.O4SOMSMLMLWL3MO15.|4.OM2W2MDO18.2O2SM2S2OD3MWL3MO15.|4.O4MD2MO16.2O2SDMD3SOSL3W3MO15.|4.O7MDO7.8O5S4DM2D4WLMWM15.|5.2MLD3MDSO4.2O14S3D3ML6W2O14.|5.O2ML3M2D3S2OD2SD7S2D2S5DMDM6WO15.|5.O5M2DMD3S4DM2DSD3S2D3SMS2DL2M6WO15.|6.O4M2D3SO12DS2DSDM2S2DL2WL4WLO15.|7.2O6MS20D2SDM7W2O15.|9.2O3M2O23DML6WOM15.|10.6O24DM5WLO16.|14.OS8DS14DLMWL2WLMO16.|14.OSM7DS14DL3MWMDO17.|14.OSM6DMS2M5DS6DL5MO18.|14.O2S6DLD2ML10DML4M2O18.|15.O7DL8MDM4DMD3MS2O18.|15.O3D2MDL2OS2O4M5DMD2M2OSO19.|15.O4DMLD3SDS2O2MOLD2MD3O3DO19.|14.O2M3D2LOD3S2O.3OML2MDO.S2DMO19.|13.OD3M2DSOSD3SO5.OWM2DO.O2DMO19.|13.OML2WO2.O2DMO7.OLMDMO.OD2MO19.|13.OLWLO3.OS2MO8.ML2MO.OD2MO19.|13.OW2L5.O2MO8.M3WO.O3MO19.|13.O2WL5.O4MO6.M3WO.O3M2O18.|13.OL2W2O4.D4MO5.ML2W2O.5MO17.|13.OWLWLD4.6O5.OL4W2O4MO17.|13.O3MOD15.OMLDWLO.5O17.|14.4O17.6O23.|64.|64.|64."),
    working_b: decode("64.|64.|49.3O12.|48.5O11.|39.8ODMW3O11.|34.5O3DW4ML3W2O11.|34.OS2O2MDL2WLM5W2O11.|34.2OD3M2L2OD5W3O11.|33.O4D2MWO7W3O12.|8.2O19.3OSDM4D2M7W5O11.|7.OWL19.5D2S3DM9WMWLO11.|6.O2WL19.DM4ID2MDL11WMO11.|5.OM2WL20.DL4I3M11WDO12.|5.OM3WO19.2ODL2SD2M8WLM2O13.|5.O4WO21.2O2S2ML7W2M2O14.|4.2O4WLO21.O2S4M5W3MO15.|4.OM2WMWLO20.O3SOMSMLMLWL3MO15.|4.OM2W2MDO19.O2SM2S2OD3MWL3MO15.|4.O4MD2MO17.2O2SMD3SOSL3W3MO15.|4.O7MDO15.2O2S5DM2D4WLMWM15.|5.2MLD3MDSO6.8O6S3D3ML6W2O14.|5.O2ML3M2D3S2.2O13S5DMDM6WO15.|5.O5M2DMD2S2OD2SD7S2D2S5DMDM6WO15.|6.O4M2D3SOS4DM2DSD3S2D3SMS2DL2M6WO15.|7.2O6MS13DS2DSDM2S2DL2WL4WLO15.|9.2O3M2O20D2SDM7W2O15.|10.6O23DML6WOM15.|10.6O24DM5WLO16.|14.OS8DS14DLMWL2WLMO16.|14.OSM7DS14DL3MWMDO17.|14.OSM6DMS2M5DS6DL5MO18.|14.O2S6DLD2ML10DML4M2O18.|15.O7DL8MDM4DMD3MS2O18.|15.O3D2MDL2OS2O4M5DMD2M2OSO19.|15.O4DMLD3SDS2O2MOLD2MD3O3DO19.|14.O2M3D2LOD3S2O.3OML2MDO.S2DMO19.|13.OD3M2DSOSD3SO5.OWM2DO.O2DMO19.|13.OML2WO2.O2DMO7.OLMDMO.OD2MO19.|13.OLWLO3.OS2MO8.ML2MO.OD2MO19.|13.OW2L5.O2MO8.M3WO.O3MO19.|13.O2WL5.O4MO6.M3WO.O3M2O18.|13.OL2W2O4.D4MO5.ML2W2O.5MO17.|13.OWLWLD4.6O5.OL4W2O4MO17.|13.O3MOD15.OMLDWLO.5O17.|14.4O17.6O23.|64.|64.|64."),
    waiting: decode("64.|64.|64.|64.|40.2O9.2O11.|40.SDO7.ODO11.|39.OSIDO5.OSID11.|39.SDIWSO3.O2SIM11.|38.OD3ID4O2S2IM11.|38.OD3IM2DM3DOIM11.|38.OMISI2M4D2MIO11.|38.SD2IDM3D2MD2MO11.|38.2SI4D2ML3D2M11.|37.O2S3M2DL2WLDM2LO10.|37.OS2DM2DM3OL2ML2O10.|36.O2S3DMDO2EOL3MEO10.|35.O3S4DML3EOMDMOMO9.|35.O2SO2ML3WL2E5M2O9.|35.O2SD2M11WM3O8.|34.2OS2OD13W3O8.|34.O4S3M11W3O8.|33.2O2SD3SML5WMD3WL2O8.|25.7O5S2D2SO2M6WM2OMO9.|21.3O10SD2S4DSM2W3MOM4O10.|20.3O4D6S2D2S4D2M2WL4MO13.|18.2OSO9D2S2D3S3D3M2WL3MO13.|17.DO2S14DM2D2SM2WM3WM2WO13.|17.O2SO20DM7WMO13.|16.O3S22DL6WO14.|15.OS2DOS22DL4WLO14.|14.O2SDSOS22DM3WL2O14.|7.OS4O3DMDSOS6DMSM5DSM4DL3MWM2O15.|7.O4LMDM3DMDS5DMW2MLM2DMSO3DMLD4MO16.|7.OL3WL2D5MS5DMO7M5D6M2O16.|8.2MLWLWD4MOS2D2MDLO2S2O3MO2DM2DO2M2ODO16.|8.O9M2O4DMWO5S2OMO4MD3O3D17.|9.3O4M2O.SDM2DWLOD3SO3.2OW2MD.O4D17.|11.5O2.O4M2O.O2DSO5.OWDMD2.SD2M17.|18.OM2WO3.2DMO6.OWL2M2.O3M17.|18.O2WO4.O2MO6.OL2WL2.O3M17.|18.O2WO4.O3M2O5.M2WL2.O3M17.|18.OLWLO4.O4MO4.M2WLO.O4MS15.|18.O3WMO4.O2MSO4.O4W2O4MO15.|18.O2MLMO13.OL2WLD.OM3O15.|19.4O15.5O21.|64.|64.|64."),
    done_a: decode("64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|41.2O21.|40.2ODO20.|39.2ODSDO10.2O7.|35.O3.ODWLSO8.2OSO7.|17.12O2.OS6OSM2I2DO5.2O2SIO7.|14.3O5DMD5S3O6SOD3ILD6O3S2IO7.|12.2O8DM2D13SOD2ILW2DO2MDO2SO2IO7.|11.O13D6S2D4SODL2IML2DM5DO2DIO7.|9.2O6DMD2M4D2M3S3D4SODLI2S2D2M5DMS2IO7.|9.O8D2L8DS3D2S2DSOSLI8DSDM2D2IO7.|8.OS8DMLWO5D2S3D2S2DSOSM10DS4DO8.|7.O2S10DMLO4DM7DM3S11DM4DO8.|7.O2S11DML12DSO9DML2M3DM2DO7.|6.O2S13DLOM10D2SM2D4MWL3WM2DM2LMO7.|6.O3S12DMOS13DMD2MDM5WMD2MLWMO7.|5.O4S12DMOS9DS2O7ML4WL3M2LMO7.|4.2O5S11DLO2S7DMDO3ML5W3O2LM2DSOLMO6.|4.O2SM4S9DMLO2SDSD2S3DSD4M8WOM3DOMWLO6.|4.O2SM2O3S3D2S2DML2O7S2DMDO2SM11WM4DLMO6.|4.OS3D3O4S9O4SOS2DM2SO3M11WM2DMOMO6.|4.O2S5D4OM6DM3O2SOSDM2D2S2O2ML10WM4O7.|4.O2S4DM4DM5DL4WL2OS2M2DS3O3ML3W2L5W4O7.|4.O3S2M11DM7WLS7DMD4O2MLDL4W4O7.|4.2O2S10D2ML9WO6D5ML2WMOLML3WMOM2O6.|5.O4S9D3ML8W2S3D5ML5W2OM6OMLM5.|6.O6SM6DM2WL2ML4WO3S2D2M3L4W2LM2O3MO4M5.|7.O7S2D3S10MWL10OMW3LWLW4OMD2MO5.|8.O12SD9MLO9.O6M2O3.5O5.|9.4O8SD11O10.7O14.|13.9O42.|64.|64.|64."),
    done_b: decode("64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|41.2O21.|40.2ODO20.|39.2ODSDO10.2O7.|17.12O2.OSO.O3.ODWLSO8.2OSO7.|14.3O5DMD5S3O2S5OSM2I2DO5.2O2SIO7.|12.2O8DM2D13SOD3ILD6O3S2IO7.|11.O13D6S2D5SOD2ILW2DO2MDO2SO2IO7.|9.2O6DMD2M4D2M3S3D4SODL2IML2DM5DO2DIO7.|9.O8D2L8DS3D5SODLI2S2D2M5DMS2IO7.|8.OS8DMLWO5D2S3D2S2DSOSLI8DSDM2D2IO7.|7.O2S10DMLO4DM8DSOSM10DS4DO8.|7.O2S11DML12DM3S11DM4DO8.|6.O2S13DLOM10DSO9DML2M3DM2DO7.|6.O3S12DMOS10D2SM2D4MWL3WM2DM2LMO7.|5.O4S12DMOS13DMD2MDM5WMD2MLWMO7.|5.O4S12DMOS9DS2O7ML4WL3M2LMO7.|4.2O5S11DLO2S7DMDO3ML5W3O2LM2DSOLMO6.|4.O2SM4S9DMLO2SDSD2S3DSD4M8WOM3DOMWLO6.|4.O2SM2O3S3D2S2DML2O7S2DMDO2SM11WM4DLMO6.|4.OS3D3O4S9O4SOS2DM2SO3M11WM2DMOMO6.|4.O2S5D4OM6DM3O2SOSDM2D2S2O2ML10WM4O7.|4.O2S4DM4DM5DL4WL2OS2M2DS3O3ML3W2L5W4O7.|4.O3S2M11DM7WLS7DMD4O2MLDL4W4O7.|4.2O2S10D2ML9WO6D5ML2WMOLML3WMOM2O6.|5.O4S9D3ML8W2S3D5ML5W2OM6OMLM5.|6.O6SM6DM2WL2ML4WO3S2D2M3L4W2LM2O3MO4M5.|7.O7S2D3S10MWL10OMW3LWLW4OMD2MO5.|8.O12SD9MLO9.O6M2O3.5O5.|9.4O8SD11O10.7O14.|13.9O42.|64.|64.|64."),
    blocked: decode("64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|64.|40.2O2.O5.2O12.|35.6OSD3O4.OSO11.|36.O3SDS2DSD2O2.O2SO10.|33.2OS8DMSDS4O2SO9.|24.9O3S2D8O6DMOSO8.|20.2O13S2D3S2DM2DM9DSO7.|18.3O3SD9S3DSO2I15DO7.|16.2OSODS2DS2D6S3D3SO2IO3S10DMO6.|16.OSO11D3S3D4SL4I13D6.|15.O2SO12D2S6D2SO2I14DO5.|14.O2SO13DS8DS2O7DM2L4DLO5.|13.O2SO20DM2DSO5DS2OSM2W2DMLO5.|13.O2SO23DO7DO2E3O2S2OE5.|12.O3SOS22DSO2D2MW2MD3ESDSD2EO4.|11.O2SDSOS22DO3M4W2M2ES5D2O4.|10.OSM2DSOS21DSOS2ML6W2L2WL3D2O3.|8.OS2D2MDMOS7DMDM6DS4DMDOSML12W4O3.|3.5O6MDMOS6DMLDM2L3MDS3D3MSOL2M11W4O3.|3.O5WL6MOS7DL4MLMDO3D3M2D3OM5WMOL4W2OD3.|3.OL4WMW4M2OS6DL5O3MOD4M2D3MD4M3L2WO3L2O4.|4.O9M3O6DLMO3S2OMO5M2DS7M4OM2L2OSOS4.|5.4O3MOM2O2M4DM3O5S3O4MDO5MOM2SO3.5O6.|7.O2M3O.OD3M3D2O.O4SO.2O4MD2OM4O3SO14.|14.O2M2D3O2.O2S2MO4.O5MO2.2O5SO13.|14.OMWLO5.OD2MO5.2OL3MO4.O2SD2MO12.|14.O3WO6.D3MO5.OM2WMDO4.OS4MO11.|14.O3WO7.O3M3O3.O4WS5.O5M3O8.|13.OM2WL2O7.O4MO4.O4W2O4.O7MO7.|13.OMWLWMWO6.6O4.OM5W2O4.O4MSO7.|14.MLOLOWO17.OLWLW2LO5.5O8.|14.6O19.OMOM3O18.|64.|64.|64."),
  };
  // Dismissed reuses the sleeping silhouette in the muted slate coat.
  POSES.dismissed = POSES.done_a;

  // Dedicated 20x20 side-profile wolf head for the topbar emblem.
  const EMBLEM_HEAD = decode("20.|7.2O5.2O4.|6.OMD4.OSO4.|6.DILO2.OSIO4.|5.OM2IDS2DSIO4.|5.OLI2M2D3MO4.|5.SDI3D2MDMO4.|5.OSM2DMWLDML4.|4.OS4DEOL2M2O3.|3.O2S3DL2EOMD2O3.|4.2SML3WEML2MO3.|3.OSOM8W3O2.|2.O3SDM8W2O2.|.O2S2DSOM4WL2MO3.|.SD2S2DSMW5MO4.|.SD2S3DM2W3M6.|.4DSDM5WL6.|.7D5WO6.|.7DM3WLO6.|20.");

  // Overlay pixels per pose: alpha crown, done glint, blocked beacon, working signal arcs.
  const CROWN_ROWS = [
    "G..G..G",
    "G.GGG.G",
    "GGGGGGG",
    "AAAAAAA",
  ];
  const ALPHA_CROWN = {
    working: [38, 1],
    waiting: [43, 4],
    done: [45, 16],
    blocked: [44, 12],
    dismissed: [45, 16],
  };
  const PEDESTAL = [
    [45, "........PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP........"],
    [46, ".....QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ....."],
  ];
  const WAVES = [
    ["wave-1", [[57, 3], [57, 4], [58, 4], [58, 5]], "0.95;0", "0;0.25"],
    ["wave-2", [[60, 2], [60, 3], [60, 4], [60, 5]], "0;0.85;0", "0;0.25;0.55"],
    ["wave-3", [[62, 1], [62, 2], [62, 3], [62, 4], [62, 5], [62, 6]], "0;0.7;0", "0;0.55;0.85"],
  ];
  const GLINT = [[58, 10], [58, 11], [56, 12], [57, 12], [59, 12], [60, 12], [58, 13], [58, 14]];
  const GLINT_CORE = [58, 12];
  const ALERT = [
    [54, 3], [55, 3], [56, 3],
    [54, 4], [55, 4], [56, 4],
    [54, 5], [55, 5], [56, 5],
    [54, 6], [55, 6], [56, 6],
    [54, 7], [55, 7], [56, 7],
    [54, 8], [55, 8], [56, 8],
    [54, 10], [55, 10], [56, 10],
    [54, 11], [55, 11], [56, 11],
  ];

  const coat = (O, S, D, M, L, W, N, E, I, V, A) => ({ O, S, D, M, L, W, N, E, I, V, A });
  const ALPHA_COAT = { ...coat("#1a1e26", "#3d4450", "#616a78", "#8f98a6", "#c4ccd6", "#eef2f7", "#14171d", "#f5c249", "#e4a846", "#f7cf6b", "#d4932a"), G: "#fde047", P: "#556176", Q: "#2a313d" };
  const USER_COAT = coat("#1c2028", "#464d59", "#6c7482", "#9ba3b0", "#ced5de", "#f2f5f8", "#16191f", "#fcd34d", "#e3aa46", "#cbd5e1", "#94a3b8");
  const DISMISSED_COAT = { ...coat("#181b21", "#2c313a", "#3d4450", "#515966", "#6b7482", "#86909e", "#14171c", "#88919e", "#5b6370", "#656d7a", "#656d7a"), G: "#86909e" };
  const WORKER_COATS = [
    ["Arctic Ash", coat("#1c2028", "#4c5460", "#76808e", "#acb5c2", "#d8dfe7", "#f6f8fa", "#16191f", "#7dd3fc", "#e2b25c", "#bae6fd", "#93c5fd")],
    ["Slate Obsidian", coat("#0e1016", "#272d38", "#414a5c", "#606b80", "#9ba7bc", "#d6dfeb", "#090b0f", "#fbbf24", "#d99c3c", "#94a3b8", "#64748b")],
    ["Copper Pine", coat("#20130c", "#54311e", "#824c2e", "#b56f43", "#deaa80", "#f7e3cf", "#160d08", "#fde047", "#f0b452", "#fdba74", "#f59e0b")],
    ["Frost Steel", coat("#111922", "#2f4357", "#4d6884", "#7494b4", "#b4cbe0", "#e6f0fa", "#0c1219", "#7dd3fc", "#e0ae56", "#7dd3fc", "#38bdf8")],
    ["Misty Cedar", coat("#1d1613", "#4c3d35", "#715b4e", "#9b816f", "#cbb6a5", "#ede0d4", "#15100e", "#fcd34d", "#dfa34d", "#d6bfae", "#c08457")],
    ["Birch Sand", coat("#1f1d16", "#595240", "#857b62", "#b6ab8c", "#ded5bc", "#f6f1e4", "#171510", "#f59e0b", "#e3aa49", "#e7dcc0", "#d4a24c")],
    ["Twilight Indigo", coat("#141226", "#312d59", "#4c4782", "#706aaf", "#a6a2d6", "#dcdaf5", "#0e0c1c", "#fde047", "#e0ab52", "#a5b4fc", "#818cf8")],
    ["Moss Wolf", coat("#141b14", "#324331", "#4e674c", "#73906f", "#adc4a8", "#dfeade", "#0e140e", "#fbbf24", "#deb050", "#bbf7d0", "#86efac")],
    ["Ember Fox", coat("#1f0e0a", "#5c271b", "#8a3b26", "#bd5938", "#e49674", "#f8d8c4", "#160a07", "#fde047", "#f4b856", "#fca5a5", "#f87171")],
    ["Storm Gray", coat("#15171a", "#363a40", "#535861", "#787e88", "#b0b5be", "#e0e3e8", "#0f1114", "#e2e8f0", "#d9a44a", "#cbd5e1", "#94a3b8")],
    ["Tundra Cream", coat("#201d19", "#5c564b", "#8a8272", "#bdb3a0", "#e3dac8", "#f9f5ec", "#171512", "#a3e635", "#e2ad54", "#e9e2d0", "#bef264")],
    ["Timber Brown", coat("#1a120d", "#453225", "#6a4d39", "#926d51", "#c4a386", "#e8d6c5", "#120c09", "#facc15", "#e3a849", "#d6b896", "#b45309")],
    ["Dusk Plum", coat("#1a101c", "#452c4a", "#6a4571", "#92669a", "#c3a1ca", "#e8d8ec", "#120b14", "#fbbf24", "#e0ab54", "#e9d5ff", "#c084fc")],
    ["Glacier Teal", coat("#0e1b18", "#26433e", "#3d675f", "#5b8f85", "#97c2b9", "#d4ebe6", "#091210", "#fde68a", "#e2b258", "#99f6e4", "#2dd4bf")],
    ["Smoke Silver", coat("#1a1c1f", "#43464d", "#666a73", "#9196a0", "#c5c9d1", "#eff0f3", "#121417", "#38bdf8", "#dfa646", "#e5e7eb", "#9ca3af")],
    ["Rust Ridge", coat("#1c0e09", "#522b1b", "#7c422a", "#ab613f", "#d69471", "#f2d2be", "#140a06", "#a3e635", "#ebae4e", "#fdba74", "#ea580c")],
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
  function appendRows(parent, rows, y0, palette, x0 = 0) {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      for (let x = 0; x < row.length;) {
        const ch = row[x];
        let end = x + 1;
        while (end < row.length && row[end] === ch) end += 1;
        if (palette[ch]) parent.appendChild(svgEl("rect", { x: x0 + x, y: y0 + i, width: end - x, height: 1, fill: palette[ch] }));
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
      class: `pixel-wolf wolf-${pose}${alpha ? " is-alpha" : ""}`,
      viewBox: "0 0 64 48",
      "shape-rendering": "crispEdges",
      "aria-hidden": "true",
      focusable: "false",
    });
    if (alpha) for (const [y, row] of PEDESTAL) appendRows(svg, [row], y, palette);
    else svg.appendChild(svgEl("rect", { class: "wolf-shadow", x: 10, y: 45, width: 44, height: 2, fill: "#000", "fill-opacity": 0.35 }));

    if (pose === "working" || pose === "done") {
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
      const [cx, cy] = ALPHA_CROWN[pose];
      const crown = svgEl("g", { class: "wolf-crown" });
      appendRows(crown, CROWN_ROWS, cy, palette, cx);
      svg.appendChild(crown);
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

  // Topbar brand crest: obsidian badge with side-profile silver chibi wolf head, golden inner ears, and amber eye.
  function createEmblemSvg(size = 24) {
    const svg = svgEl("svg", { class: "pack-emblem", viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true", focusable: "false" });
    svg.append(
      svgEl("rect", { x: 0.5, y: 0.5, width: 23, height: 23, rx: 5, fill: "#0d0f13", stroke: "#d9a452", "stroke-opacity": 0.5, "stroke-width": 1 }),
      svgEl("path", { d: "M3 20 L12 11 L21 20 Z", fill: "#161a21" }),
    );
    const head = svgEl("g", { "shape-rendering": "crispEdges", transform: "translate(2 2)" });
    appendRows(head, EMBLEM_HEAD, 0, { ...ALPHA_COAT, E: "#f5c249" });
    svg.appendChild(head);
    return svg;
  }

  window.PackWolves = Object.freeze({ isAlpha, getCoat, createWolfSvg, createEmblemSvg, ALPHA_COAT, USER_COAT });
})();
