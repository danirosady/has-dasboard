/* Verifikasi isolasi status per panel:
     - routing source topic -> grup benar (tidak lintas panel)
     - status firmware tiap grup terpisah
     - ambang dikirim ke main topic grup target
     - Clear Alarm broadcast ke keempat panel

   Dijalankan: node tests/verify-panel-routing.js [baseUrl]
   Contoh:  node tests/verify-panel-routing.js http://localhost/dashboard-faperta/web/api/config.php */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const base = process.argv[2] ||
  "http://localhost/dashboard-faperta/web/api/config.php";
const root = process.argv[3] || process.cwd();

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log((ok ? "PASS  " : "FAIL  ") + label +
    (ok ? "" : " => " + JSON.stringify(actual) + " (expected " + JSON.stringify(expected) + ")"));
  if (!ok) failures += 1;
}

/* ── Sandbox ────────────────────────────────────────────────── */
const store = {};
const sandbox = {
  window: {},
  console,
  document: undefined,
  localStorage: store,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: async () => { throw new Error("offline"); },
};
sandbox.window.localStorage = store;
vm.createContext(sandbox);

function load(rel) {
  const code = fs.readFileSync(path.join(root, rel), "utf8");
  vm.runInContext(code, sandbox, { filename: rel });
}

load("js/config.js");
load("js/store.js");

const { AppConfig, Store } = sandbox.window;

const PANELS = ["PANEL1", "PANEL2", "PANEL3", "PANEL4"];
const MAIN = {
  PANEL1: "hydro/panel1/HYDROPANEL1",
  PANEL2: "hydro/panel2/HYDROPANEL2",
  PANEL3: "hydro/panel3/HYDROPANEL3",
  PANEL4: "hydro/panel4/HYDROPANEL4",
};

const settings = {
  simMode: false,
  groups: PANELS.slice(),
  collapsedGroups: [],
  groupTopics: Object.assign({}, MAIN),
  groupDescs: {
    PANEL1: "Hydro Panel 1",
    PANEL2: "Hydro Panel 2",
    PANEL3: "Hydro Panel 3",
    PANEL4: "Hydro Panel 4",
  },
};

/* ── 1. Routing topic -> grup ───────────────────────────────── */
PANELS.forEach(function (group) {
  const main = MAIN[group];
  check("routing " + group + " (status)",
    Store.groupOfTopic(settings, main + "/status"), group);
  check("routing " + group + " (telemetry)",
    Store.groupOfTopic(settings, main + "/telemetry"), group);
  check("routing " + group + " (availability)",
    Store.groupOfTopic(settings, main + "/availability"), group);
  check("routing " + group + " (main topic persis)",
    Store.groupOfTopic(settings, main), group);
  check("routing " + group + " (cmd pompa)",
    Store.groupOfTopic(settings, main + "/cmd/pump/nutrient_a"), group);
});

check("routing topic di luar panel",
  Store.groupOfTopic(settings, "hydro/hydro-test893h/HYDRO1_OECF/status"), "");
check("routing topic kosong",
  Store.groupOfTopic(settings, ""), "");
check("routing prefix mirip tidak cocok",
  Store.groupOfTopic(settings, "hydro/panel1/HYDROPANEL10/status"), "");

/* ── 2. Status firmware per grup (state map terpisah) ─────────
   Simulasikan logika app.js: firmwareStatusOf() membuat entri
   terpisah per grup, jadi status PANEL1 tidak pernah tersimpan di
   slot PANEL2. */
const firmwareStatusByGroup = new Map();
function firmwareStatusOf(group) {
  const key = group || "";
  if (!firmwareStatusByGroup.has(key)) {
    firmwareStatusByGroup.set(key, {
      mode: "AUTO",
      status: "NORMAL",
      alarm: false,
      alarmLatched: false,
      warningCount: 0,
      alarmReason: "",
      warningReason: "",
      uptime: 0,
      rssi: null,
      ssid: "",
      availability: "offline",
      lastSeen: 0,
    });
  }
  return firmwareStatusByGroup.get(key);
}

firmwareStatusOf("PANEL1").status = "ALARM";
firmwareStatusOf("PANEL1").alarm = true;
firmwareStatusOf("PANEL1").alarmReason = "WATER LEVEL LOW";
firmwareStatusOf("PANEL1").availability = "online";
firmwareStatusOf("PANEL2").status = "NORMAL";
firmwareStatusOf("PANEL2").availability = "online";
firmwareStatusOf("PANEL3").status = "WARNING";
firmwareStatusOf("PANEL3").warningCount = 1;

check("status PANEL1 alarm", firmwareStatusOf("PANEL1").status, "ALARM");
check("status PANEL2 tidak terpengaruh", firmwareStatusOf("PANEL2").status, "NORMAL");
check("status PANEL2 tidak alarm", firmwareStatusOf("PANEL2").alarm, false);
check("status PANEL3 warning", firmwareStatusOf("PANEL3").status, "WARNING");
check("availability PANEL1", firmwareStatusOf("PANEL1").availability, "online");
check("availability PANEL4 default", firmwareStatusOf("PANEL4").availability, "offline");
check("reason PANEL2 kosong", firmwareStatusOf("PANEL2").alarmReason, "");
check("jumlah entri status = 4", firmwareStatusByGroup.size, 4);

/* ── 3. Ambang per grup dikirim ke main topic grup target ────── */
const widgets = [];
PANELS.forEach(function (group) {
  const main = MAIN[group];
  [
    ["ph", "pH", { warn: 7, crit: 8, warnLow: 5.5, critLow: 5 }],
    ["tds", "TDS", { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 }],
    ["temperature", "Suhu", { warn: 30, crit: 40, warnLow: 18, critLow: 12 }],
    ["waterLevel", "Level Air", { warn: 85, crit: 95, warnLow: 30, critLow: 20 }],
  ].forEach(function (pair, i) {
    widgets.push(Store.normalizeWidget({
      id: "w_" + group + "_" + pair[0],
      type: "gauge",
      title: pair[1],
      group: group,
      path: pair[0],
      subTopic: "telemetry",
      topic: main + "/telemetry",
      groupTopic: true,
      zones: pair[2],
      index: i,
    }));
  });
});

const byGroup = Store.widgetsByGroup(widgets, settings);
PANELS.forEach(function (group) {
  check("widget ambang " + group + " ada",
    (byGroup.get(group) || []).length, 4);
});

/* Topic ambang = main topic grup + /cmd/thresholds */
PANELS.forEach(function (group) {
  const topic = Store.joinTopic(MAIN[group], AppConfig.GH_SUB_THRESHOLDS);
  check("topic ambang " + group, topic, MAIN[group] + "/cmd/thresholds");
});

/* Zona tiap panel terpisah: ubah zona PANEL2, PANEL1 tidak berubah. */
const p1Ph = (byGroup.get("PANEL1") || []).find((w) => w.path === "ph");
const p2Ph = (byGroup.get("PANEL2") || []).find((w) => w.path === "ph");
p2Ph.zones = { warn: 6.2, crit: 6.8, warnLow: 5.8, critLow: 5.5 };
check("zona PANEL1 tidak ikut berubah", p1Ph.zones.warn, 7);
check("zona PANEL2 berubah", p2Ph.zones.warn, 6.2);

/* ── 4. Clear Alarm broadcast ke keempat panel ───────────────── */
const clearTargets = (settings.groups || [])
  .map((g) => Store.groupMainTopic(settings, g))
  .filter(Boolean)
  .map((main) => Store.joinTopic(main, "cmd/alarm_clear"));

check("jumlah target clear alarm", clearTargets.length, 4);
check("target clear alarm PANEL1", clearTargets[0], MAIN.PANEL1 + "/cmd/alarm_clear");
check("target clear alarm PANEL2", clearTargets[1], MAIN.PANEL2 + "/cmd/alarm_clear");
check("target clear alarm PANEL3", clearTargets[2], MAIN.PANEL3 + "/cmd/alarm_clear");
check("target clear alarm PANEL4", clearTargets[3], MAIN.PANEL4 + "/cmd/alarm_clear");

/* ── 5. Simulator: sumber simulasi per panel memakai main topic sendiri */
const simSources = [];
PANELS.forEach(function (group, i) {
  const main = MAIN[group];
  [
    ["telemetry", AppConfig.GH_SUB_TELEMETRY],
    ["status", AppConfig.GH_SUB_STATUS],
    ["availability", AppConfig.GH_SUB_AVAILABILITY],
  ].forEach(function (pair) {
    simSources.push({
      topic: main + "/" + pair[1],
      kind: pair[0],
      group: group,
      index: i,
      label: group,
    });
  });
});
check("jumlah sumber simulasi", simSources.length, 12);
check("sumber simulasi unik",
  new Set(simSources.map((s) => s.topic)).size, 12);
PANELS.forEach(function (group) {
  const own = simSources.filter((s) => s.group === group).map((s) => s.topic);
  check("simulasi " + group + " 3 sumber", own.length, 3);
  own.forEach(function (topic) {
    check("simulasi " + group + " topic milik grup",
      Store.groupOfTopic(settings, topic), group);
  });
});

/* ── 6. Snapshot server (opsional, kalau server hidup) ───────── */
(async function verifyServer() {
  try {
    const res = await fetch(base, { headers: { Accept: "application/json" } });
    const payload = await res.json();
    if (!payload || !payload.ok || !payload.config) {
      console.log("INFO  server tidak punya config — lewati");
      finish();
      return;
    }
    const snap = payload.config;
    check("server groups", snap.groups, PANELS);
    check("server groupTopics", snap.groupTopics, MAIN);
    check("server jumlah widget", snap.widgets.length, 40);

    const snapGroups = {};
    snap.widgets.forEach(function (w) {
      const g = w.group || "";
      snapGroups[g] = (snapGroups[g] || 0) + 1;
    });
    check("server widget per panel", snapGroups, {
      PANEL1: 10, PANEL2: 10, PANEL3: 10, PANEL4: 10,
    });
  } catch (err) {
    console.log("INFO  server tidak bisa dihubungi — lewati: " + err.message);
  }
  finish();
})();

function finish() {
  console.log("");
  if (failures) {
    console.log(failures + " FAILURES");
    process.exit(1);
  }
  console.log("ALL PASS");
}
