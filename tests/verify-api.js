/* Test API konfigurasi server: GET / POST / DELETE.
   Dijalankan: node tests/verify-api.js [baseUrl]
   Contoh:  node tests/verify-api.js http://localhost/dashboard-faperta/web/api/config.php */

const base = process.argv[2] ||
  "http://localhost/dashboard-faperta/web/api/config.php";

let failures = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log((ok ? "PASS  " : "FAIL  ") + label +
    (ok ? "" : " => " + JSON.stringify(actual) + " (expected " + JSON.stringify(expected) + ")"));
  if (!ok) failures += 1;
}

function sample() {
  return {
    widgets: [
      {
        id: "w_test_1",
        type: "gauge",
        title: "pH Level",
        group: "PANEL1",
        path: "ph",
        topic: "hydro/panel1/HYDROPANEL1/telemetry",
      },
    ],
    groups: ["PANEL1", "PANEL2", "PANEL3", "PANEL4"],
    groupTopics: {
      PANEL1: "hydro/panel1/HYDROPANEL1",
      PANEL2: "hydro/panel2/HYDROPANEL2",
      PANEL3: "hydro/panel3/HYDROPANEL3",
      PANEL4: "hydro/panel4/HYDROPANEL4",
    },
    groupDescs: {
      PANEL1: "Hydro Panel 1",
      PANEL2: "Hydro Panel 2",
      PANEL3: "Hydro Panel 3",
      PANEL4: "Hydro Panel 4",
    },
    broker: { host: "broker.avisha.id", port: 8084 },
    simMode: false,
    collapsedGroups: [],
    settings: { groups: ["PANEL1", "PANEL2", "PANEL3", "PANEL4"] },
    migrations: { multiPanelGroupsAdded: true },
  };
}

async function req(method, body) {
  const opt = { method, headers: { Accept: "application/json" } };
  if (body !== undefined) {
    opt.headers["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(base, opt);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text };
}

(async function run() {
  /* Backup snapshot aktif supaya test destruktif tidak mengosongkan
     konfigurasi server yang sedang dipakai dashboard. */
  const g0 = await req("GET");
  const backup = g0.json && g0.json.config ? g0.json.config : null;

  try {
    /* 1. GET pada state kosong / tersimpan. */
    const g1 = await req("GET");
  check("GET status 200", g1.status, 200);
    check("GET ok=true", g1.json && g1.json.ok, true);
    check("GET punya field config", g1.json && Object.prototype.hasOwnProperty.call(g1.json, "config"), true);

    /* 2. POST snapshot valid. */
    const p1 = await req("POST", sample());
    check("POST status 200", p1.status, 200);
    check("POST ok=true", p1.json && p1.json.ok, true);
    check("POST ada storedAt", typeof (p1.json && p1.json.storedAt), "string");

    /* 3. GET mengembalikan snapshot yang sama. */
    const g2 = await req("GET");
    check("GET setelah POST status 200", g2.status, 200);
    check("GET mengembalikan config", g2.json && g2.json.config ? true : false, true);
    check("GET jumlah widget", g2.json && g2.json.config && g2.json.config.widgets.length, 1);
    check("GET grup tersimpan", g2.json && g2.json.config && g2.json.config.groups,
      ["PANEL1", "PANEL2", "PANEL3", "PANEL4"]);
    check("GET main topic tersimpan", g2.json && g2.json.config && g2.json.config.groupTopics.PANEL3,
      "hydro/panel3/HYDROPANEL3");

    /* 4. POST menimpa snapshot lama. */
    const p2 = await req("POST", Object.assign(sample(), { simMode: true }));
    check("POST kedua status 200", p2.status, 200);
    const g3 = await req("GET");
    check("GET simMode terbaru", g3.json && g3.json.config && g3.json.config.simMode, true);

    /* 5. Payload tidak valid ditolak. */
    const bad = await req("POST", { broker: { host: "x" } });
    check("POST tanpa widget ditolak", bad.status, 422);
    check("POST tanpa widget ok=false", bad.json && bad.json.ok, false);

    const broken = await req("POST", "bukan json");
    check("POST bukan JSON ditolak", broken.status, 400);

    /* 6. Metode tidak didukung. */
    const m = await req("PUT", {});
    check("PUT ditolak", m.status, 405);

    /* 7. DELETE menghapus snapshot. */
    const d = await req("DELETE");
    check("DELETE status 200", d.status, 200);
    const g4 = await req("GET");
    check("GET setelah DELETE config=null", g4.json && g4.json.config, null);
  } finally {
    /* Restore snapshot aktif. */
    if (backup) {
      const r = await req("POST", backup);
      if (r.status !== 200) {
        console.log("WARN  restore snapshot gagal: " + r.status);
        failures += 1;
      } else {
        console.log("INFO  snapshot aktif dipulihkan");
      }
    } else {
      console.log("INFO  tidak ada snapshot aktif untuk dipulihkan");
    }
  }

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
