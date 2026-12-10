/* Verifikasi snapshot server yang tersimpan: applying snapshot ke store
   harus menghasilkan tepat 4 grup dengan 10 widget per grup (40 total),
   tanpa sisa grup legacy.
   Dijalankan: node tests/verify-server-snapshot.js [baseUrl] */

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

/* ── Muat store.js + config.js di sandbox ───────────────────── */
const store = {};
const sandbox = { window: {}, console, document: undefined, localStorage: store };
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

(async function run() {
  const res = await fetch(base, { headers: { Accept: "application/json" } });
  const payload = await res.json();

  check("server ok", payload && payload.ok, true);
  check("server punya config", payload && payload.config ? true : false, true);
  if (!payload || !payload.config) {
    console.log("");
    console.log(failures + " FAILURES");
    process.exit(1);
  }

  const applied = Store.applyServerSnapshot(payload.config);

  check("grup hasil apply", applied.settings.groups, PANELS);
  check("main topic hasil apply", applied.settings.groupTopics, MAIN);

  /* Render memakai groupOrder + widgetsByGroup, jadi dihitung di sini
     supaya hasilnya sama dengan yang dirender DOM. */
  const order = Store.groupOrder(applied.widgets, applied.settings)
    .filter((name) => name !== "");
  const byGroup = Store.widgetsByGroup(applied.widgets, applied.settings);

  check("urutan grup render", order, PANELS);
  PANELS.forEach(function (group) {
    check("widget " + group, (byGroup.get(group) || []).length, 10);
  });

  const total = order.reduce(
    (sum, g) => sum + (byGroup.get(g) || []).length, 0);
  check("total widget", total, 40);
  check("tidak ada grup legacy",
    order.filter((g) => ["GH2", "GH3", "GH4", "HYDRO1"].indexOf(g) >= 0), []);

  /* Tiap grup punya topic sendiri. */
  PANELS.forEach(function (group) {
    const list = byGroup.get(group) || [];
    const wrong = list.filter((w) =>
      w.groupTopic && String(w.topic || "").indexOf(MAIN[group] + "/") !== 0);
    check("semua topic " + group + " pakai main topic grup", wrong.length, 0);
  });

  console.log("");
  if (failures) {
    console.log(failures + " FAILURES");
    process.exit(1);
  }
  console.log("ALL PASS");
})().catch(function (err) {
  console.log("ERROR: " + (err && err.message ? err.message : String(err)));
  process.exit(1);
});
