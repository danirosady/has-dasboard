/* Layer persistensi localStorage. Semua akses dibungkus try/catch agar
   dashboard tetap berjalan di mode privat / storage disabled. */
window.Store = (function () {
  const {
    STORAGE, DEFAULT_BROKER, DEFAULT_SETTINGS, DEFAULT_WIDGETS,
    DEFAULT_GROUPS, DEFAULT_GROUP_TOPICS, DEFAULT_GROUP_DESCS,
    LEGACY_DEFAULT_WIDGETS, LEGACY_GROUPS,
  } = window.AppConfig;

  let persistWarned = false;

  function warnNoPersist() {
    if (persistWarned) return;
    persistWarned = true;
    console.warn("[store] localStorage tidak tersedia — konfigurasi hanya disimpan di memori.");
    if (window.App && App.toast) {
      App.toast("Penyimpanan browser tidak aktif: konfigurasi tidak akan tersimpan.", "warn");
    }
  }

  function readRaw(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (err) {
      warnNoPersist();
      return null;
    }
  }

  function writeRaw(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (err) {
      warnNoPersist();
      return false;
    }
  }

  function readJSON(key, fallback) {
    const raw = readRaw(key);
    if (raw === null) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (err) {
      // Simpan salinan data rusak sebelum menimpa, supaya bisa diperiksa manual.
      try {
        window.localStorage.setItem(STORAGE.corrupt, raw);
      } catch (e) { /* ignore */ }
      console.warn(`[store] "${key}" rusak, memakai default.`);
      return fallback;
    }
  }

  function writeJSON(key, value) {
    return writeRaw(key, JSON.stringify(value));
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /* ── Widgets ──────────────────────────────────────────────── */

  function loadWidgets() {
    const stored = readJSON(STORAGE.widgets, null);
    // null = belum pernah disimpan -> pakai default.
    // Array kosong = pengguna sengaja menghapus semua widget -> tetap kosong.
    if (!Array.isArray(stored)) {
      return clone(DEFAULT_WIDGETS).map(normalizeWidget);
    }
    return stored.map(normalizeWidget);
  }

  function saveWidgets(widgets) {
    return writeJSON(STORAGE.widgets, widgets);
  }

  function resetWidgets() {
    const fresh = clone(DEFAULT_WIDGETS).map(normalizeWidget);
    saveWidgets(fresh);
    return fresh;
  }

  /* ── Broker ───────────────────────────────────────────────── */

  function loadBroker() {
    const stored = readJSON(STORAGE.broker, null);
    // Broker lama yang masih memakai default lokal otomatis diganti ke
    // broker firmware (host yang sama dengan config.h, lewat WebSocket).
    const useStored = stored && !isLegacyBroker(stored);
    const broker = Object.assign({}, DEFAULT_BROKER, useStored ? stored : {});
    broker.port = Number(broker.port) || DEFAULT_BROKER.port;
    broker.host = broker.host || DEFAULT_BROKER.host;
    broker.path = broker.path || DEFAULT_BROKER.path;
    broker.secure = Boolean(broker.secure);
    // Konfigurasi tersimpan lama (sebelum kredensial ada) untuk broker
    // firmware belum punya username/password — lengkapi dari bawaan.
    if (!broker.username && broker.host === DEFAULT_BROKER.host) {
      broker.username = DEFAULT_BROKER.username || "";
      broker.password = DEFAULT_BROKER.password || "";
    }
    /* Kredensial & endpoint broker firmware dikunci ke config.h. Konfigurasi
       tersimpan lama (port 8083 non-TLS, user "predictive") ditolak broker
       lewat ACL, jadi diselaraskan otomatis ke wss://...:8084 + hydro. */
    if (broker.host === DEFAULT_BROKER.host) {
      broker.port = DEFAULT_BROKER.port;
      broker.path = DEFAULT_BROKER.path;
      broker.secure = DEFAULT_BROKER.secure;
      broker.username = DEFAULT_BROKER.username;
      broker.password = DEFAULT_BROKER.password;
    }
    broker.preset = matchPreset(broker);
    return broker;
  }

  /* Default broker lama (Mosquitto lokal) — bukan broker firmware. */
  function isLegacyBroker(stored) {
    return (
      String(stored.host || "") === "localhost" &&
      Number(stored.port) === 9001 &&
      String(stored.path || "/mqtt") === "/mqtt"
    );
  }

  /* Cocokkan konfigurasi tersimpan dengan salah satu preset bawaan. */
  function matchPreset(broker) {
    const presets = window.AppConfig.BROKER_PRESETS || {};
    for (const name of Object.keys(presets)) {
      const p = presets[name];
      if (p.host === broker.host && p.port === broker.port && p.path === broker.path) {
        return name;
      }
    }
    return "custom";
  }

  function saveBroker(broker) {
    return writeJSON(STORAGE.broker, broker);
  }

  /* ── Settings ─────────────────────────────────────────────── */

  function loadSettings() {
    const stored = readJSON(STORAGE.settings, null);
    const settings = Object.assign({}, DEFAULT_SETTINGS, stored || {});
    settings.version = window.AppConfig.SETTINGS_VERSION;
    settings.simMode = Boolean(settings.simMode);
    settings.switchAdded = Boolean(settings.switchAdded);
    settings.lowerZonesAdded = Boolean(settings.lowerZonesAdded);
    settings.waterAdded = Boolean(settings.waterAdded);
    settings.groupsAdded = Boolean(settings.groupsAdded);
    settings.groupTopicsAdded = Boolean(settings.groupTopicsAdded);
    settings.groupDescsAdded = Boolean(settings.groupDescsAdded);
    settings.ghTemplateAdded = Boolean(settings.ghTemplateAdded);
    settings.ghTankAdded = Boolean(settings.ghTankAdded);
    settings.ghContractAdded = Boolean(settings.ghContractAdded);
    settings.firmwareContractAdded = Boolean(settings.firmwareContractAdded);
    settings.headerStatusContractAdded = Boolean(settings.headerStatusContractAdded);
    settings.multiPanelGroupsAdded = Boolean(settings.multiPanelGroupsAdded);
    settings.groups = Array.isArray(settings.groups)
      ? settings.groups.map((g) => String(g).trim()).filter((g) => g !== "")
      : [];
    settings.collapsedGroups = Array.isArray(settings.collapsedGroups)
      ? settings.collapsedGroups.map((g) => String(g))
      : [];
    settings.groupTopics = normalizeGroupTopics(settings.groupTopics);
    settings.groupDescs = normalizeGroupDescs(settings.groupDescs);
    return settings;
  }

  function saveSettings(settings) {
    return writeJSON(STORAGE.settings, settings);
  }

  /* ── Main topic per grup ───────────────────────────────────────
     settings.groupTopics = { "GH1": "hydro/GH1", ... }.
     Widget yang punya groupTopic=true memakai main topic grupnya dan
     hanya menyimpan sub topic-nya, jadi main topic cukup diedit di
     satu tempat (header grup) tanpa menyentuh tiap widget. */

  function normalizeGroupTopics(raw) {
    const map = {};
    if (!raw || typeof raw !== "object") return map;
    Object.keys(raw).forEach((key) => {
      map[String(key)] = String(raw[key] || "").trim();
    });
    return map;
  }

  /* Main topic sebuah grup ("" = grup ini belum punya main topic). */
  function groupMainTopic(settings, group) {
    if (!group) return "";
    const map = (settings && settings.groupTopics) || {};
    return String(map[group] || "").trim();
  }

  /* Grup asal sebuah topic: main topic grup yang paling panjang cocok
     dengan awal topic. Dipakai untuk mengarahkan status firmware ke
     grup yang benar — tanpa ini, status PANEL1 bisa menimpa PANEL2.
     Fungsi murni (tidak menyentuh DOM) supaya bisa diuji terpisah. */
  function groupOfTopic(settings, topic) {
    const full = String(topic || "").trim();
    if (!full) return "";

    let best = "";
    let bestLen = 0;
    (settings.groups || []).forEach(function (group) {
      const main = groupMainTopic(settings, group);
      if (!main) return;
      if (full === main || full.indexOf(main + "/") === 0) {
        if (main.length > bestLen) {
          best = group;
          bestLen = main.length;
        }
      }
    });

    return best;
  }

  /* Rakit topic lengkap dari main topic grup + sub topic. */
  function joinTopic(main, sub) {
    const head = String(main || "").trim().replace(/\/+$/, "");
    const tail = String(sub || "").trim().replace(/^\/+/, "");
    if (!head) return tail;
    if (!tail) return head;
    return head + "/" + tail;
  }

  /* Hitung ulang topic efektif semua widget yang terikat ke main topic
     grup. Dipanggil setiap kali main topic grup atau sub topic berubah. */
  function resolveGroupTopics(widgets, settings) {
    widgets.forEach((w) => {
      if (!w.groupTopic) return;
      const main = groupMainTopic(settings, w.group);
      w.topic = joinTopic(main, w.subTopic);
      if (w.type === "system") {
        w.availabilitySubTopic = w.availabilitySubTopic || window.AppConfig.GH_SUB_AVAILABILITY;
        w.availabilityTopic = joinTopic(main, w.availabilitySubTopic);
      }
      if (w.type === "button" || w.type === "switch") {
        w.pubTopic = joinTopic(main, w.pubSubTopic || "cmd");
      }
      /* Topic state pompa juga mengikuti main topic grup. */
      if (w.stateSub) {
        w.stateTopic = joinTopic(main, w.stateSub);
      }
    });
    return widgets;
  }

  /* Ubah main topic satu grup. Semua widget di grup itu ikut berubah
     begitu resolveGroupTopics() dijalankan. */
  function setGroupTopic(settings, group, main) {
    if (!group) return false;
    if (!settings.groupTopics) settings.groupTopics = {};
    settings.groupTopics[group] = String(main || "").trim().replace(/\/+$/, "");
    saveSettings(settings);
    return true;
  }

  /* Isi main topic bawaan untuk grup yang belum punya. */
  function migrateGroupTopics(settings) {
    if (settings.groupTopicsAdded) return settings;
    const map = Object.assign({}, settings.groupTopics || {});
    (settings.groups || []).forEach((group) => {
      if (map[group] === undefined) {
        map[group] = DEFAULT_GROUP_TOPICS[group] !== undefined ? DEFAULT_GROUP_TOPICS[group] : "";
      }
    });
    settings.groupTopics = map;
    settings.groupTopicsAdded = true;
    saveSettings(settings);
    return settings;
  }

  /* ── Deskripsi per grup ────────────────────────────────────────
     settings.groupDescs = { "GH1": "Greenhouse 1 — Blok A", ... }.
     Deskripsi (nama tempat/posisi) tampil kecil di bawah nama grup pada
     header/tab grup — bukan pengganti nama grup. */

  function normalizeGroupDescs(raw) {
    const map = {};
    if (!raw || typeof raw !== "object") return map;
    Object.keys(raw).forEach((key) => {
      map[String(key)] = String(raw[key] || "").trim();
    });
    return map;
  }

  /* Deskripsi sebuah grup ("" = belum diisi, tidak tampil). */
  function groupDesc(settings, group) {
    if (!group) return "";
    const map = (settings && settings.groupDescs) || {};
    return String(map[group] || "").trim();
  }

  /* Ubah deskripsi satu grup. */
  function setGroupDesc(settings, group, desc) {
    if (!group) return false;
    if (!settings.groupDescs) settings.groupDescs = {};
    settings.groupDescs[group] = String(desc || "").trim();
    saveSettings(settings);
    return true;
  }

  /* Isi deskripsi bawaan untuk grup yang belum punya. */
  function migrateGroupDescs(settings) {
    if (settings.groupDescsAdded) return settings;
    const map = Object.assign({}, settings.groupDescs || {});
    (settings.groups || []).forEach((group) => {
      if (map[group] === undefined) {
        map[group] = DEFAULT_GROUP_DESCS[group] !== undefined ? DEFAULT_GROUP_DESCS[group] : "";
      }
    });
    settings.groupDescs = map;
    settings.groupDescsAdded = true;
    saveSettings(settings);
    return settings;
  }

  /* ── Migrasi layout lama ───────────────────────────────────────
     Instalasi lama (5 grup: Kondisi Air/Nutrisi/Tangki/Kontrol/Device)
     dilacak lewat flag supaya widget/grup/zona yang dihapus pengguna
     tidak muncul lagi di reload berikutnya. */

  /* Widget switch belum ada di layout lama — tambahkan sekali saja,
     lalu tandai supaya tidak muncul lagi setelah pengguna menghapusnya.
     Hanya untuk layout lama; template GH sudah punya switch. */
  function migrateSwitchWidget(widgets, settings) {
    if (settings.switchAdded) return widgets;
    if (isLegacyLayout(widgets)) {
      const hasSwitch = widgets.some((w) => w.type === "switch");
      if (!hasSwitch) {
        const def = LEGACY_DEFAULT_WIDGETS.find((w) => w.type === "switch");
        if (def) widgets.push(normalizeWidget(Object.assign({}, def, { id: makeId() })));
      }
    }
    settings.switchAdded = true;
    saveSettings(settings);
    return widgets;
  }

  /* Widget tangki air belum ada di layout lama — tambahkan sekali saja,
     lalu tandai supaya tidak muncul lagi setelah pengguna menghapusnya.
     Hanya untuk layout lama; template GH tidak memuat tangki. */
  function migrateWaterWidget(widgets, settings) {
    if (settings.waterAdded) return widgets;
    if (isLegacyLayout(widgets)) {
      const hasWater = widgets.some((w) => w.type === "water");
      if (!hasWater) {
        const def = LEGACY_DEFAULT_WIDGETS.find((w) => w.type === "water");
        if (def) widgets.push(normalizeWidget(Object.assign({}, def, { id: makeId() })));
      }
    }
    settings.waterAdded = true;
    saveSettings(settings);
    return widgets;
  }

  /* Widget "Ultrasonic" di template GH versi lama diartikan sebagai jarak
     sensor dalam cm. Sekarang diartikan sebagai level air tangki, jadi
     digantikan widget tangki (persentase isi tangki). Sekali jalan lewat
     settings.ghTankAdded, supaya widget yang dihapus user tidak muncul
     lagi di reload berikutnya. */
  function migrateGhTank(widgets, settings) {
    if (settings.ghTankAdded) return widgets;
    const ref = DEFAULT_WIDGETS.find((d) => d.path === "waterLevel");
    let changed = false;
    widgets.forEach((w) => {
      if (w.path !== "ultrasonic") return;
      if (w.type !== "gauge" && w.type !== "number") return;
      if (!w.groupTopic || !ref) return;
      w.type = ref.type;
      w.title = ref.title;
      w.path = ref.path;
      w.unit = ref.unit;
      w.decimals = ref.decimals;
      w.min = ref.min;
      w.max = ref.max;
      w.zones = Object.assign({}, ref.zones);
      w.color = ref.color;
      changed = true;
    });
    settings.ghTankAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* Layout lama = punya grup lama, atau widget dengan topic hydro/telemetry. */
  function isLegacyLayout(widgets) {
    return widgets.some((w) => LEGACY_GROUPS.indexOf(w.group) >= 0) ||
      widgets.some((w) =>
        LEGACY_DEFAULT_WIDGETS.some((d) => d.path === w.path && d.topic === w.topic)
      );
  }

  /* Instalasi lama yang layout-nya masih persis bawaan lama diganti
     template GH sekali saja. Layout yang sudah dikustomisasi user
     tidak disentuh. */
  function migrateGhTemplate(widgets, settings) {
    if (settings.ghTemplateAdded) return widgets;
    settings.ghTemplateAdded = true;

    if (!isLegacyLayout(widgets)) {
      saveSettings(settings);
      return widgets;
    }

    const untouched =
      widgets.length === LEGACY_DEFAULT_WIDGETS.length &&
      widgets.every((w) =>
        LEGACY_DEFAULT_WIDGETS.some(
          (d) =>
            d.path === w.path &&
            d.topic === w.topic &&
            d.title === w.title &&
            (!w.group || d.group === w.group)
        )
      );

    if (!untouched) {
      saveSettings(settings);
      return widgets;
    }

    const fresh = clone(DEFAULT_WIDGETS).map(normalizeWidget);
    settings.groups = DEFAULT_GROUPS.slice();
    settings.collapsedGroups = [];
    settings.groupTopics = clone(DEFAULT_GROUP_TOPICS);
    settings.groupTopicsAdded = true;
    settings.groupDescs = clone(DEFAULT_GROUP_DESCS);
    settings.groupDescsAdded = true;
    saveSettings(settings);
    saveWidgets(fresh);
    return fresh;
  }

  /* Zona boleh berisi batas atas (warn/crit ≥) saja, batas bawah
     (warnLow/critLow ≤) saja, atau keduanya. Setiap pasangan harus
     lengkap — setengah terisi dianggap tidak valid. */
  function num(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeZones(raw) {
    if (!raw || typeof raw !== "object") return null;
    const zones = {};

    const warn = num(raw.warn);
    const crit = num(raw.crit);
    if (warn !== null || crit !== null) {
      if (warn === null || crit === null) return null;
      zones.warn = warn;
      zones.crit = crit;
    }

    const warnLow = num(raw.warnLow);
    const critLow = num(raw.critLow);
    if (warnLow !== null || critLow !== null) {
      if (warnLow === null || critLow === null) return null;
      zones.warnLow = warnLow;
      zones.critLow = critLow;
    }
    return Object.keys(zones).length ? zones : null;
  }

  /* Widget lama dibuat sebelum zona bawah (≤) ada, dan beberapa widget
     bawaan (Water Temperature, TDS) belum punya zona sama sekali.
     Ambil zona dari widget bawaan dengan path sama. Dijalankan sekali
     saja lewat settings.lowerZonesAdded, jadi zona yang dihapus user
     tidak muncul lagi di reload berikutnya. */
  function migrateLowerZones(widgets, settings) {
    if (settings.lowerZonesAdded) return widgets;
    let changed = false;
    widgets.forEach((w) => {
      const ref =
        DEFAULT_WIDGETS.find((d) => d.path === w.path && d.topic === w.topic && d.zones) ||
        legacyZoneRef(w.path);
      if (!ref) return;
      if (!w.zones) {
        w.zones = Object.assign({}, ref);
        changed = true;
        return;
      }
      if (w.zones.warnLow !== undefined) return;
      if (ref.warnLow === undefined) return;
      if (w.zones.warn !== undefined && ref.warnLow >= w.zones.warn) return;
      w.zones.warnLow = ref.warnLow;
      w.zones.critLow = ref.critLow;
      changed = true;
    });
    settings.lowerZonesAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* Zona bawaan untuk path widget lama. */
  function legacyZoneRef(path) {
    const zone = (window.AppConfig.LEGACY_ZONE_BY_PATH || {})[path];
    return zone || null;
  }

  /* ── Migrasi kontrak MQTT baru ────────────────────────────────
     Kontrak lama memakai payload JSON `{"cmd":"NUTRIENT_A_ON"}` di topic
     `hydro/<grup>/cmd`. Kontrak baru: topic `cmd/pump/<id>` dengan payload
     polos `ON`/`OFF`, ditambah widget status, availability, dan tombol
     kontrol per grup.

     Empat langkah, semua idempoten (berdasar nilai lama, bukan posisi):
     1. Rename path switch pH: pumpPhA/pumpPhB -> pumpPhUp/pumpPhDown.
     2. Ganti topic publish switch ke `cmd/pump/<id>` + payload ON/OFF.
     3. Tambah widget status/availability/tombol per grup yang belum punya.
     4. Isi `originPath` pada switch pompa yang masih kosong. */

  function migrateGhContract(widgets, settings) {
    if (settings.ghContractAdded) return widgets;
    let changed = false;

    // 1. Rename path & label switch pH.
    const phRename = {
      pumpPhA: { path: "pumpPhUp", title: "Pompa Dosing pH Up" },
      pumpPhB: { path: "pumpPhDown", title: "Pompa Dosing pH Down" },
    };
    widgets.forEach((w) => {
      if (w.type !== "switch" || w.groupTopic !== true) return;
      const rename = phRename[w.path];
      if (!rename) return;
      w.path = rename.path;
      w.title = rename.title;
      w.label = rename.title;
      changed = true;
    });

    // 2. Topic publish switch -> cmd/pump/<id>, payload polos ON/OFF.
    const cmdIdByPath = window.AppConfig.PUMP_CMD_ID_BY_PATH || {};
    widgets.forEach((w) => {
      if (w.type !== "switch" || w.groupTopic !== true) return;
      // Sudah sesuai kontrak baru? jangan sentuh.
      if (w.pubPayloadOn === "ON" && w.pubPayloadOff === "OFF") return;
      // Payload lama = JSON yang memuat kunci "cmd" (mis.
      // {"device":"ESP32","cmd":"PUMP_ON"}). Yang sudah dikustomisasi user
      // (JSON tanpa "cmd") tidak di-overwrite.
      if (!/^\{.*"cmd".*\}$/.test(w.pubPayloadOn || "")) return;
      const cmdId = cmdIdByPath[w.path];
      if (!cmdId) return;
      w.pubSubTopic = "cmd/pump/" + cmdId;
      w.pubPayloadOn = "ON";
      w.pubPayloadOff = "OFF";
      w.pubPayload = "";
      w.payloadMode = "fixed";
      changed = true;
    });

    // 3. Tambah widget kontrak baru per grup GH yang belum punya.
    const groups = [];
    widgets.forEach((w) => {
      // Hanya grup GH (widgetnya terikat main topic grup) yang mendapat
      // widget status/availability — grup layout lama tidak.
      if (!w.group || w.groupTopic !== true) return;
      if (groups.indexOf(w.group) < 0) groups.push(w.group);
    });
    groups.forEach((group) => {
      const hasStatus = widgets.some(
        (w) => w.group === group && w.groupTopic === true && w.subTopic === "status"
      );
      if (hasStatus) return;
      const main = groupMainTopic(settings, group);
      if (!main) return;
      const fresh = window.AppConfig.buildGhContractWidgets(group, main).map((w) =>
        normalizeWidget(Object.assign({}, w, { id: makeId() }))
      );
      fresh.forEach((w) => widgets.push(w));
      changed = true;
    });

    // 4. Isi originPath pada switch pompa yang belum punya.
    widgets.forEach((w) => {
      if (w.type !== "switch" || w.groupTopic !== true) return;
      if (String(w.path || "").indexOf("pump") !== 0) return;
      if (w.originPath) return;
      w.originPath = "pumpOrigin." + w.path;
      changed = true;
    });

    settings.ghContractAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* ── Migrasi ke kontrak firmware ESP32 ─────────────────────────
     Firmware (hydro_mqtt.h + config.h) hanya punya satu perangkat:
       root   : "hydro/hydro-test893h/HYDRO1_OECF"
       status : <root>/status  (field `mode` & `status`)
       mode   : <root>/cmd/mode (payload polos "AUTO"/"MANUAL")

     Layout lama dashboard memakai 4 grup GH1–GH4 dengan main topic
     "hydro/GH*" dan DUA tombol mode (AUTO/MANUAL). Migrasi ini
     mem Consolidasi semuanya ke satu grup "HYDRO1" yang terikat ke root
     firmware, mengganti dua tombol mode dengan SATU switch mode, dan
     menambahkan widget status resmi (ALARM/WARNING/NORMAL).

     Idempoten: sekali jalan lewat settings.firmwareContractAdded, jadi
     widget yang sengaja dihapus pengguna tidak muncul lagi di reload
     berikutnya. */

  /* Kunci pencocokan widget kontrak firmware. */
  function firmwareWidgetKey(w) {
    if (w.modeSwitch) return "mode-switch";
    if (w.type === "button") return "button:" + String(w.pubSubTopic || "");
    if (w.type === "system") return "system";
    if (w.type === "text" && !w.path) return "";
    const base = String(w.type || "") + ":" + String(w.path || "");
    if (base === "number:") return "";
    return base;
  }

  /* Apakah widget ini mengirim perintah mode operasi (topic cmd/mode)?
     Deteksi dilakukan longgar: metadata publish, topic publish, atau
     judul widget — layout lama bisa menyimpan bentuk mana saja. */
  function isModeCommandWidget(w) {
    const pubSub = String(w.pubSubTopic || "").trim();
    if (pubSub === "cmd/mode" || pubSub === "/cmd/mode") return true;
    const pub = String(w.pubTopic || "").trim();
    if (pub) {
      const tail = pub.split("/").slice(-2).join("/");
      if (tail === "cmd/mode") return true;
    }
    if (w.type === "switch" && String(w.path || "").toLowerCase() === "mode") return true;
    const title = String(w.title || "").trim().toLowerCase();
    if (title.indexOf("mode") >= 0 && /auto|manual/.test(title)) return true;
    return false;
  }

  /* Path sensor yang tidak ada di firmware — widget lama seperti ini
     tidak akan pernah menerima data, jadi dibuang. */
  const FIRMWARE_DEAD_PATHS = [
    "humidity", "ec", "waterTemp", "ultrasonic", "light", "lamp",
    "pump", "device", "soilMoisture", "lightIntensity",
  ];

  /* Daftar grup yang sedang aktif: grup dari settings lebih dulu, lalu
     grup yang dipakai widget tapi belum terdaftar. Dipakai migrasi
     firmware agar layout 4 panel tidak dipaksa jadi satu grup. */
  function currentGroupNames(widgets, settings) {
    const names = [];
    const push = (name) => {
      if (!name) return;
      if (names.indexOf(name) < 0) names.push(name);
    };
    (settings.groups || []).forEach(push);
    (widgets || []).forEach((w) => push(w.group));
    return names;
  }

  function migrateFirmwareContract(widgets, settings) {
    if (settings.firmwareContractAdded) return widgets;
    let changed = false;

    const root = window.AppConfig.FIRMWARE_ROOT;

    /* Grup aktif: grup yang punya widget, digabung dengan daftar grup di
       settings. Layout 4 panel (PANEL1-PANEL4) tidak boleh dipaksa jadi
       satu grup — tiap panel punya main topic dan statusnya sendiri. */
    const targetGroups = currentGroupNames(widgets, settings);

    /* 1. Buang kontrol mode lama (tombol AUTO/MANUAL, switch mode versi
       lama). Switch mode canonical (modeSwitch=true) dipertahankan. */
    const before = widgets.length;
    widgets = widgets.filter((w) => {
      if (!isModeCommandWidget(w)) return true;
      if (w.modeSwitch === true) return true;
      changed = true;
      return false;
    });
    if (widgets.length !== before) changed = true;

    /* 2. Widget tanpa grup diikat ke grup pertama yang tersedia. */
    const fallbackGroup = targetGroups[0] || window.AppConfig.DEFAULT_GROUPS[0] || "PANEL1";
    widgets.forEach((w) => {
      if (w.group) return;
      w.group = fallbackGroup;
      changed = true;
    });

    /* 3. Widget lama (layout 5 grup / topic bebas) diikat ke main topic
       grupnya dengan sub topic telemetry. Tombol lama publish ke
       `hydro/cmd` dengan payload JSON — kontrak itu tidak ada di
       firmware, jadi dibuang. */
    widgets = widgets.filter((w) => {
      if (!w.group || w.groupTopic) return true;
      if (w.type === "button") {
        changed = true;
        return false;
      }
      const main = groupMainTopic(settings, w.group) || root;
      w.groupTopic = true;
      w.subTopic = window.AppConfig.GH_SUB_TELEMETRY;
      w.topic = joinTopic(main, w.subTopic);
      changed = true;
      return true;
    });

    /* 3c. Topic baca widget yang terikat grup diarahkan ke main topic
       grupnya (bukan root firmware lama). */
    widgets.forEach((w) => {
      if (!w.groupTopic) return;
      const sub = w.subTopic;
      if (sub !== window.AppConfig.GH_SUB_TELEMETRY &&
          sub !== window.AppConfig.GH_SUB_STATUS &&
          sub !== window.AppConfig.GH_SUB_AVAILABILITY) return;
      const main = groupMainTopic(settings, w.group) || root;
      const want = joinTopic(main, sub);
      if (w.topic !== want) {
        w.topic = want;
        changed = true;
      }
    });

    /* 3d. Topic publish widget diarahkan ke main topic grupnya. */
    widgets.forEach((w) => {
      const sub = String(w.pubSubTopic || "").trim();
      if (!sub) return;
      const main = groupMainTopic(settings, w.group) || root;
      const want = joinTopic(main, sub);
      if (w.pubTopic !== want) {
        w.pubTopic = want;
        changed = true;
      }
    });

    /* 3b. Buang widget sensor lama yang path-nya tidak ada di firmware
       (humidity, ec, ultrasonic, ...) — tidak akan pernah dapat data. */
    const beforeDead = widgets.length;
    widgets = widgets.filter((w) => {
      const path = String(w.path || "");
      if (!path) return true;
      if (FIRMWARE_DEAD_PATHS.indexOf(path) >= 0) {
        changed = true;
        return false;
      }
      return true;
    });
    if (widgets.length !== beforeDead) changed = true;

    /* 4. Buang duplikat kontrak: sisakan satu widget per kunci
       (mode switch, tiap field status, availability, tiap tombol).
       Kunci dihitung PER GRUP, jadi tiap panel boleh punya widget
       dengan kunci yang sama. */
    const seen = {};
    widgets = widgets.filter((w) => {
      const key = firmwareWidgetKey(w);
      if (!key) return true;
      const scoped = String(w.group || "") + "::" + key;
      if (seen[scoped]) {
        changed = true;
        return false;
      }
      seen[scoped] = true;
      return true;
    });

    /* 5. Pastikan seluruh widget kontrak firmware ada di tiap grup:
       switch mode, widget status resmi, availability, dan keempat
       switch pompa dosing. */
    targetGroups.forEach((group) => {
      const main = groupMainTopic(settings, group) || root;
      const contract = window.AppConfig.buildGhContractWidgets(group, main)
        .concat(window.AppConfig.buildGhPumpWidgets(group, main));
      const present = {};
      widgets.forEach((w) => {
        if (w.group !== group) return;
        present[firmwareWidgetKey(w)] = true;
      });
      contract.forEach((ref) => {
        const key = firmwareWidgetKey(ref);
        if (present[key]) return;
        widgets.push(normalizeWidget(Object.assign({}, ref, { id: makeId() })));
        changed = true;
      });
    });

    /* 6. Metadata switch mode harus persis kontrak firmware, per grup. */
    widgets.forEach((w) => {
      if (w.type !== "switch" || !w.modeSwitch) return;
      const meta = window.AppConfig.GH_MODE_SWITCH || {};
      const main = groupMainTopic(settings, w.group) || root;
      w.groupTopic = true;
      w.subTopic = window.AppConfig.GH_SUB_STATUS;
      w.topic = joinTopic(main, w.subTopic);
      w.pubSubTopic = meta.pubSubTopic || "cmd/mode";
      w.pubTopic = joinTopic(main, w.pubSubTopic);
      w.path = meta.path || "mode";
      w.switchOnValue = meta.switchOnValue || "MANUAL";
      w.switchOffValue = meta.switchOffValue || "AUTO";
      w.pubPayloadOn = meta.pubPayloadOn || "MANUAL";
      w.pubPayloadOff = meta.pubPayloadOff || "AUTO";
      w.pubPayload = "";
      w.payloadMode = "fixed";
      w.originPath = "";
      w.label = w.label || meta.label || w.title;
    });

    /* 7. Widget status resmi: sub topic status + flag officialStatus. */
    widgets.forEach((w) => {
      if (w.type !== "text") return;
      if (w.subTopic !== window.AppConfig.GH_SUB_STATUS) return;
      if (String(w.path || "") === "status") w.officialStatus = true;
    });

    /* 8. originPath hanya untuk switch pompa — switch mode membacanya
       dari field `mode`, bukan dari objek asal instruksi. */
    widgets.forEach((w) => {
      if (w.type !== "switch" || !w.groupTopic) return;
      const isPump = String(w.path || "").indexOf("pump") === 0;
      if (!isPump && w.originPath) {
        w.originPath = "";
        changed = true;
      }
    });

    /* 8b. Switch pompa: lengkapi topic state yang dipublish firmware
       (`<root>/pump/<id>/state`) supaya status switch akurat walau
       telemetry belum pernah tiba. */
    widgets.forEach((w) => {
      if (w.type !== "switch" || !w.groupTopic) return;
      const cmdId = window.AppConfig.PUMP_CMD_ID_BY_PATH[String(w.path || "")];
      if (!cmdId) return;
      const main = groupMainTopic(settings, w.group) || root;
      const wantState = joinTopic(main, "pump/" + cmdId + "/state");
      if (w.stateTopic !== wantState || w.stateSub !== "pump/" + cmdId + "/state") {
        w.stateTopic = wantState;
        w.stateSub = "pump/" + cmdId + "/state";
        changed = true;
      }
    });

    /* 9. Group & main topic: daftar grup dipertahankan apa adanya, hanya
       grup yang belum punya main topic/deskripsi yang diisi. */
    const groups = targetGroups.slice();
    if (!groups.length) groups.push(fallbackGroup);
    settings.groups = groups;
    settings.collapsedGroups = (settings.collapsedGroups || []).filter((g) =>
      groups.includes(g)
    );
    if (!settings.groupTopics) settings.groupTopics = {};
    if (!settings.groupDescs) settings.groupDescs = {};
    groups.forEach((group) => {
      if (!settings.groupTopics[group]) {
        settings.groupTopics[group] =
          (window.AppConfig.DEFAULT_GROUP_TOPICS || {})[group] || root;
      }
      if (!settings.groupDescs[group]) {
        settings.groupDescs[group] =
          (window.AppConfig.DEFAULT_GROUP_DESCS || {})[group] || group;
      }
    });
    settings.groupTopicsAdded = true;
    settings.groupDescsAdded = true;
    changed = true;

    settings.firmwareContractAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* ── Migrasi ke layout header baru ────────────────────────────
     Status resmi firmware (NORMAL / WARNING / ALARM) dipindahkan dari
     widget kartu ke header dashboard (badge + marquee), dan tombol
     "Clear Alarm" juga pindah ke header. Widget status lama yang
     memuat uptime/rssi/SSID/koneksi digantikan SATU widget
     "system" multi-baris.

     Idempoten: sekali jalan lewat settings.headerStatusContractAdded,
     jadi widget yang sengaja dihapus pengguna tidak muncul lagi di
     reload berikutnya. */

  /* Path widget status lama yang harus dibuang. */
  const LEGACY_STATUS_PATHS = [
    "mode", "status", "alarmReason", "warningReason", "uptime", "rssi",
  ];

  function isLegacyStatusWidget(w) {
    /* Widget status lama: tipe text/number yang membaca field status
       firmware dari topic `<main>/status`. */
    if (w.type !== "text" && w.type !== "number") return false;
    if (String(w.subTopic || "") !== window.AppConfig.GH_SUB_STATUS) return false;
    return LEGACY_STATUS_PATHS.indexOf(String(w.path || "")) >= 0;
  }

  function isLegacyAvailabilityWidget(w) {
    return (
      w.type === "text" &&
      !w.path &&
      String(w.subTopic || "") === window.AppConfig.GH_SUB_AVAILABILITY
    );
  }

  function isLegacyClearAlarmWidget(w) {
    if (w.type !== "button") return false;
    const sub = String(w.pubSubTopic || "").trim();
    if (sub === "cmd/alarm_clear" || sub === "/cmd/alarm_clear") return true;
    const pub = String(w.pubTopic || "").trim();
    return pub.split("/").slice(-2).join("/") === "cmd/alarm_clear";
  }

  function migrateHeaderStatusContract(widgets, settings) {
    if (settings.headerStatusContractAdded) return widgets;
    let changed = false;

    const root = window.AppConfig.FIRMWARE_ROOT;
    const targetGroup = window.AppConfig.DEFAULT_GROUPS[0] || "HYDRO1";

    /* 1. Buang widget status/availability lama dan tombol Clear Alarm
       (keduanya sudah pindah ke header). */
    const before = widgets.length;
    widgets = widgets.filter((w) => {
      if (
        isLegacyStatusWidget(w) ||
        isLegacyAvailabilityWidget(w) ||
        isLegacyClearAlarmWidget(w)
      ) {
        changed = true;
        return false;
      }
      return true;
    });
    if (widgets.length !== before) changed = true;

    /* 2. Pastikan ada satu widget system consolidated per grup. */
    const groups = [];
    const pushGroup = (name) => {
      if (!name) return;
      if (groups.indexOf(name) < 0) groups.push(name);
    };
    widgets.forEach((w) => {
      if (!w.group || w.groupTopic !== true) return;
      pushGroup(w.group);
    });
    /* Grup yang hanya punya widget status lama (mis. satu-satunya widget
       adalah "Status Sistem") tetap harus mendapat widget system. */
    (settings.groups || []).forEach(pushGroup);
    groups.forEach((group) => {
      const hasSystem = widgets.some((w) => w.type === "system" && w.group === group);
      if (hasSystem) return;
      const main = groupMainTopic(settings, group);
      if (!main) return;
      widgets.push(
        normalizeWidget(
          Object.assign({}, window.AppConfig.buildGhContractWidgets(group, main)[0], {
            id: makeId(),
          })
        )
      );
      changed = true;
    });

    /* 3. Widget system selalu terikat ke topic status + availability
       milik grupnya. */
    widgets.forEach((w) => {
      if (w.type !== "system") return;
      const main = groupMainTopic(settings, w.group) || root;
      w.groupTopic = true;
      w.subTopic = window.AppConfig.GH_SUB_STATUS;
      w.topic = joinTopic(main, w.subTopic);
      w.availabilitySubTopic = window.AppConfig.GH_SUB_AVAILABILITY;
      w.availabilityTopic = joinTopic(main, w.availabilitySubTopic);
      changed = true;
    });

    settings.headerStatusContractAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* ── Migrasi ke layout 4 panel ────────────────────────────────
     Instalasi lama punya satu grup (mis. HYDRO1) yang terikat ke root
     firmware. Layout baru memakai empat panel:
       PANEL1 → hydro/panel1/HYDROPANEL1
       PANEL2 → hydro/panel2/HYDROPANEL2
       PANEL3 → hydro/panel3/HYDROPANEL3
       PANEL4 → hydro/panel4/HYDROPANEL4
     Widget sumber dikloning ke keempat panel. Semua kustomisasi
     (judul, zona, unit, warna, payload publish, metadata mode switch,
     originPath) ikut terbawa; hanya grup + topic yang ditulis ulang.

     Idempoten: sekali jalan lewat settings.multiPanelGroupsAdded. */
  function migrateMultiPanelGroups(widgets, settings) {
    const panelNames = window.AppConfig.DEFAULT_GROUPS || [];
    if (!panelNames.length) return widgets;

    let changed = false;

    /* Widget tiap grup legacy (bukan PANEL1-4) selalu dibuang: layout
       baru hanya boleh punya empat panel. Widget tanpa grup tetap
       dipertahankan karena itu kustomisasi user. */
    const dropLegacy = function (list) {
      const kept = list.filter(function (w) {
        return !w.group || panelNames.indexOf(w.group) >= 0;
      });
      return kept;
    };

    const hasAllPanels = panelNames.every((name) =>
      widgets.some((w) => w.group === name)
    );

    if (!hasAllPanels) {
      /* Sumber kloning: grup dengan widget terbanyak (panel lama lebih
         dulu diprioritaskan kalau sudah ada). */
      const sourceGroup = pickSourceGroup(widgets, settings, panelNames);
      const sourceWidgets = sourceGroup
        ? widgets.filter((w) => w.group === sourceGroup)
        : widgets.slice();

      if (sourceWidgets.length) {
        /* Widget sumber dibuang lalu diganti empat kloning — kalau tidak
           dibuang, widget lama (tanpa grup atau grup non-panel) akan
           muncul dobel bersama kloningnya. */
        const cloned = [];
        panelNames.forEach((group) => {
          const main = (window.AppConfig.DEFAULT_GROUP_TOPICS || {})[group] || "";
          sourceWidgets.forEach((w) => {
            cloned.push(cloneWidgetForGroup(w, group, main));
          });
        });
        widgets = (sourceGroup
          ? widgets.filter((w) => !w.group)
          : []
        ).concat(cloned);
        changed = true;
      }
    } else {
      /* Sudah ada keempat panel, tapi instalasi lama menyisakan grup
         legacy (mis. GH2/GH3/GH4). Buang widget-nya. */
      const kept = dropLegacy(widgets);
      if (kept.length !== widgets.length) {
        widgets = kept;
        changed = true;
      }
    }

    /* Grup = empat panel. Widget di luar panel (mis. widget kustom
       tanpa grup) tetap dipertahankan. */
    const groups = (settings.groups || []).filter((g) => panelNames.indexOf(g) >= 0);
    panelNames.forEach((name) => {
      if (groups.indexOf(name) < 0) groups.push(name);
    });
    settings.groups = groups;
    settings.collapsedGroups = [];

    /* Main topic & deskripsi grup lama (mis. HYDRO1) dibuang — grup itu
       sudah tidak ada, jadi sisa entry-nya cuma jadi datasampah. */
    if (settings.groupTopics) {
      Object.keys(settings.groupTopics).forEach(function (key) {
        if (groups.indexOf(key) < 0) delete settings.groupTopics[key];
      });
    }
    if (settings.groupDescs) {
      Object.keys(settings.groupDescs).forEach(function (key) {
        if (groups.indexOf(key) < 0) delete settings.groupDescs[key];
      });
    }

    ensurePanelTopics(settings, panelNames);
    settings.multiPanelGroupsAdded = true;
    saveSettings(settings);

    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* Pastikan tiap panel punya main topic & deskripsi. */
  function ensurePanelTopics(settings, panelNames) {
    if (!settings.groupTopics) settings.groupTopics = {};
    if (!settings.groupDescs) settings.groupDescs = {};
    panelNames.forEach((group) => {
      if (!settings.groupTopics[group]) {
        settings.groupTopics[group] =
          (window.AppConfig.DEFAULT_GROUP_TOPICS || {})[group] || "";
      }
      if (!settings.groupDescs[group]) {
        settings.groupDescs[group] =
          (window.AppConfig.DEFAULT_GROUP_DESCS || {})[group] || group;
      }
    });
  }

  /* Grup sumber untuk kloning: grup panel yang sudah ada didahulukan,
     lalu grup lain yang punya widget terbanyak. */
  function pickSourceGroup(widgets, settings, panelNames) {
    const panelSet = new Set(panelNames || []);
    const names = [];
    const push = function (name) {
      if (name && names.indexOf(name) < 0) names.push(name);
    };

    (settings.groups || []).forEach(push);
    widgets.forEach((w) => push(w.group));

    const countOf = function (name) {
      return widgets.filter((w) => w.group === name).length;
    };

    const sorted = names.slice().sort(function (a, b) {
      const panelDelta =
        (panelSet.has(b) ? 1 : 0) - (panelSet.has(a) ? 1 : 0);
      if (panelDelta) return panelDelta;
      return countOf(b) - countOf(a);
    });

    for (let i = 0; i < sorted.length; i += 1) {
      if (countOf(sorted[i]) > 0) return sorted[i];
    }
    return sorted[0] || "";
  }

  /* Kloning satu widget ke grup panel lain: id baru, grup baru, dan
     seluruh topic ditulis ulang mengikuti main topic panel. */
  function cloneWidgetForGroup(src, group, main) {
    const w = Object.assign({}, src);
    w.id = makeId();
    w.group = group;

    if (w.groupTopic) {
      w.topic = joinTopic(main, w.subTopic);
      if (w.type === "system") {
        w.availabilitySubTopic =
          w.availabilitySubTopic || window.AppConfig.GH_SUB_AVAILABILITY;
        w.availabilityTopic = joinTopic(main, w.availabilitySubTopic);
      }
      if (w.type === "button" || w.type === "switch") {
        w.pubTopic = joinTopic(main, w.pubSubTopic || "cmd");
      }
    }

    /* Topic state pompa mengikuti main topic panel. */
    if (w.stateSub) {
      w.stateTopic = joinTopic(main, w.stateSub);
    }

    return normalizeWidget(w);
  }

  /* ── Topic state pompa ────────────────────────────────────────
     Firmware memublish status tiap pompa ke `<root>/pump/<id>/state`
     (retained, payload polos "ON"/"OFF"). Dashboard subscribe topik ini
     sebagai sumber status switch yang paling akurat, karena payload
     telemetry belum tentu pernah tiba.

     Migrasi ini selalu dijalankan (bukan sekali lewat flag), jadi
     widget pompa yang tersimpan sebelum kontrak ini ada tetap
     mendapat topic state-nya. Idempoten: bila topic sudah sama,
     tidak ada yang ditulis. */
  function migratePumpStateTopics(widgets, settings) {
    let changed = false;
    widgets.forEach((w) => {
      if (w.type !== "switch" || !w.groupTopic) return;
      const cmdId = window.AppConfig.PUMP_CMD_ID_BY_PATH[String(w.path || "")];
      if (!cmdId) return;
      const main = groupMainTopic(settings, w.group);
      const stateSub = "pump/" + cmdId + "/state";
      const wantState = joinTopic(main, stateSub);
      if (!wantState) return;
      if (w.stateTopic !== wantState || w.stateSub !== stateSub) {
        w.stateTopic = wantState;
        w.stateSub = stateSub;
        changed = true;
      }
    });
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* ── Grup widget ────────────────────────────────────────────── */

  /* Widget lama belum punya konsep grup — kelompokkan sekali saja lewat
     settings.groupsAdded, supaya grup yang dihapus pengguna tidak muncul
     lagi di reload berikutnya. Widget buatan sendiri tetap tanpa grup. */
  function migrateGroups(widgets, settings) {
    if (settings.groupsAdded) return widgets;
    const legacy = isLegacyLayout(widgets);
    widgets.forEach((w) => {
      if (w.group) return;
      const ref = legacy
        ? LEGACY_DEFAULT_WIDGETS.find(
            (d) => d.path === w.path && d.topic === w.topic && d.group
          )
        : DEFAULT_WIDGETS.find((d) => d.path === w.path && d.topic === w.topic && d.group);
      if (ref) w.group = ref.group;
    });
    settings.groups = legacy ? LEGACY_GROUPS.slice() : DEFAULT_GROUPS.slice();
    settings.groupsAdded = true;
    saveSettings(settings);
    saveWidgets(widgets);
    return widgets;
  }

  /* Tambah grup baru ke daftar (dipakai tombol "+ Grup" dan editor). */
  function addGroup(settings, name) {
    const clean = String(name || "").trim();
    if (!clean) return false;
    if (!Array.isArray(settings.groups)) settings.groups = [];
    if (settings.groups.includes(clean)) return false;
    settings.groups.push(clean);
    saveSettings(settings);
    return true;
  }

  /* Ganti nama grup — main topic dan deskripsi ikut terbawa. */
  function renameGroup(settings, oldName, newName) {
    if (!settings.groupTopics) settings.groupTopics = {};
    if (settings.groupTopics[oldName] !== undefined) {
      settings.groupTopics[newName] = settings.groupTopics[oldName];
      delete settings.groupTopics[oldName];
    }
    if (!settings.groupDescs) settings.groupDescs = {};
    if (settings.groupDescs[oldName] !== undefined) {
      settings.groupDescs[newName] = settings.groupDescs[oldName];
      delete settings.groupDescs[oldName];
    }
    saveSettings(settings);
  }

  /* Hapus grup — main topic dan deskripsi ikut terhapus. */
  function removeGroup(settings, name) {
    if (settings.groupTopics) delete settings.groupTopics[name];
    if (settings.groupDescs) delete settings.groupDescs[name];
    saveSettings(settings);
  }

  /* Urutan tampilan grup: daftar settings.groups dulu, lalu grup yang dipakai
     widget tapi belum terdaftar, dan "tanpa grup" selalu di akhir. */
  function groupOrder(widgets, settings) {
    const order = [];
    const push = (name) => {
      if (name && !order.includes(name)) order.push(name);
    };
    (settings.groups || []).forEach(push);
    widgets.forEach((w) => push(w.group));
    order.push("");
    return order;
  }

  /* Peta nama grup -> widget di dalam grup itu ("" = tanpa grup). */
  function widgetsByGroup(widgets, settings) {
    const map = new Map();
    groupOrder(widgets, settings).forEach((name) => map.set(name, []));
    widgets.forEach((w) => {
      const key = w.group || "";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(w);
    });
    return map;
  }

  /* ── Normalisasi widget ───────────────────────────────────── */

  function normalizeWidget(raw) {
    const w = Object.assign({}, raw);
    w.id = raw.id || makeId();
    w.type = window.AppConfig.WIDGET_TYPES.includes(raw.type) ? raw.type : "number";
    w.title = String(raw.title || "Widget");
    w.group = String(raw.group || "").trim();
    w.topic = String(raw.topic || "");
    w.path = String(raw.path || "");
    /* Path ke objek {origin, reason} di payload telemetry (widget switch).
       Bukan topic — jadi tidak pernah di-join dengan main topic grup. */
    w.originPath = String(raw.originPath || "");
    /* Topic state pompa (retained "ON"/"OFF") yang dipublish firmware di
       `<root>/pump/<id>/state`. Dipakai switch pompa sebagai sumber status
       yang paling akurat; telemetry tetap jadi sumber alternatif. */
    w.stateTopic = String(raw.stateTopic || "");
    w.stateSub = String(raw.stateSub || "");
    /* Topic kedua untuk widget system consolidated (status koneksi
       perangkat). Bukan topic — dihitung dari main topic grup. */
    w.availabilityTopic = String(raw.availabilityTopic || "");
    w.availabilitySubTopic = String(raw.availabilitySubTopic || "");
    w.unit = String(raw.unit || "");
    w.decimals = clamp(Number(raw.decimals) || 0, 0, 4);
    w.min = Number(raw.min) || 0;
    w.max = Number.isFinite(Number(raw.max)) ? Number(raw.max) : 100;
    if (w.max <= w.min) w.max = w.min + 1;
    w.zones = normalizeZones(raw.zones);
    w.color = /^#[0-9a-fA-F]{6}$/.test(raw.color || "") ? raw.color : "#2DD4BF";
    w.staleMs = clamp(Number(raw.staleMs) || 30000, 1000, 3600000);
    /* Topic yang diikat ke main topic grup: simpan sub topic saja,
       topic lengkap dihitung ulang dari main topic grup. */
    w.groupTopic = raw.groupTopic === true;
    w.subTopic = String(raw.subTopic || "");
    w.pubSubTopic = String(raw.pubSubTopic || "");
    w.pubTopic = String(raw.pubTopic || "");
    w.pubPayload = String(raw.pubPayload || "");
    w.pubPayloadOn = String(raw.pubPayloadOn || "");
    w.pubPayloadOff = String(raw.pubPayloadOff || "");
    w.payloadMode = raw.payloadMode === "template" ? "template" : "fixed";
    w.label = String(raw.label || w.title);
    /* Switch mode operasi: nilainya bukan boolean, tapi string mode
       ("MANUAL"/"AUTO") dari payload status firmware. */
    w.modeSwitch = raw.modeSwitch === true;
    w.switchOnValue = String(raw.switchOnValue || "MANUAL");
    w.switchOffValue = String(raw.switchOffValue || "AUTO");
    /* Widget yang field `status`-nya dipakai sebagai sumber resmi
       status firmware (NORMAL / WARNING / ALARM). */
    w.officialStatus = raw.officialStatus === true;

    // Nilai runtime (tidak dipersistensi)
    w.lastValue = undefined;
    w.lastSeen = 0;
    w.state = "no-data";
    w.switchOn = false;
    w.origin = "";
    w.reason = "";
    /* Data runtime widget system consolidated (uptime/rssi/ssid/koneksi). */
    w.systemData = { uptime: undefined, rssi: undefined, ssid: "", availability: "" };
    return w;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function makeId() {
    return "w_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* ── Snapshot server ──────────────────────────────────────────
     Bentuk payload yang disimpan di server. Berisi broker, daftar
     grup, main topic, deskripsi, seluruh widget, dan pengaturan
     (termasuk status collapse & mode demo). Nilai runtime widget
     (lastValue, state, ...) dibuang supaya file server tetap kecil. */

  function buildServerSnapshot(widgets, broker, settings) {
    const snap = exportConfig(widgets, broker, settings);
    snap.collapsedGroups =
      settings && Array.isArray(settings.collapsedGroups)
        ? settings.collapsedGroups.slice()
        : [];
    snap.simMode = Boolean(settings && settings.simMode);

    /* Settings mentah disimpan utuh supaya applyServerSnapshot bisa
       memulihkan semua flag migrasi + preferensi, bukan hanya subset. */
    snap.settings = settings ? clone(settings) : {};

    snap.migrations = {
      switchAdded: true,
      lowerZonesAdded: true,
      waterAdded: true,
      groupsAdded: true,
      groupTopicsAdded: true,
      groupDescsAdded: true,
      ghTemplateAdded: true,
      ghTankAdded: true,
      ghContractAdded: true,
      firmwareContractAdded: true,
      headerStatusContractAdded: true,
      multiPanelGroupsAdded: true,
    };
    return snap;
  }

  /* Terapkan snapshot server ke state aplikasi. Mengembalikan
     { widgets, broker, settings } yang sudah dinormalisasi. */
  function applyServerSnapshot(raw) {
    const imported = importConfig(raw);

    /* Settings dasar dari state browser, lalu ditimpa oleh settings
       server (bila ada) supaya semua preferensi & flag migrasi ikut
       pulih dari server. */
    const settings = loadSettings();

    if (raw.settings && typeof raw.settings === "object") {
      Object.assign(settings, clone(raw.settings));
    }

    settings.groups = imported.groups.slice();
    settings.groupTopics = Object.assign({}, imported.groupTopics);
    settings.groupDescs = Object.assign({}, imported.groupDescs);
    settings.collapsedGroups = Array.isArray(raw.collapsedGroups)
      ? raw.collapsedGroups.map((g) => String(g))
      : [];
    settings.simMode = Boolean(raw.simMode);

    /* Flag migrasi mengikuti server. Snapshot server lama (tanpa blok
       `migrations`) dianggap belum tahu status migrasi, jadi semua flag
       diset false — migrasi di bawah bersifat idempoten, jadi aman
       dijalankan ulang. */
    const migrations = raw.migrations && typeof raw.migrations === "object"
      ? raw.migrations
      : null;

    [
      "switchAdded", "lowerZonesAdded", "waterAdded", "groupsAdded",
      "groupTopicsAdded", "groupDescsAdded", "ghTemplateAdded",
      "ghTankAdded", "ghContractAdded", "firmwareContractAdded",
      "headerStatusContractAdded", "multiPanelGroupsAdded",
    ].forEach(function (key) {
      if (migrations && typeof migrations[key] === "boolean") {
        settings[key] = migrations[key];
      } else {
        settings[key] = false;
      }
    });

    return {
      widgets: imported.widgets,
      broker: imported.broker,
      settings: settings,
    };
  }

  /* ── Export / import ──────────────────────────────────────── */

  function exportConfig(widgets, broker, settings) {
    return {
      app: "Hydroponic Automation System — BPVP x Faperta Unmul",
      version: window.AppConfig.SETTINGS_VERSION,
      exportedAt: new Date().toISOString(),
      broker: broker,
      groups: settings && Array.isArray(settings.groups) ? settings.groups.slice() : [],
      groupTopics:
        settings && settings.groupTopics ? clone(settings.groupTopics) : {},
      groupDescs:
        settings && settings.groupDescs ? clone(settings.groupDescs) : {},
      widgets: widgets.map(function (w) {
        const copy = Object.assign({}, w);
        delete copy.lastValue;
        delete copy.lastSeen;
        delete copy.state;
        return copy;
      }),
    };
  }

  function importConfig(raw) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        throw new Error("File bukan JSON yang valid.");
      }
    }
    if (!data || typeof data !== "object") {
      throw new Error("Struktur file tidak dikenali.");
    }
    if (!Array.isArray(data.widgets)) {
      throw new Error("File tidak berisi daftar widget.");
    }
    if (data.version !== undefined && Number(data.version) > window.AppConfig.SETTINGS_VERSION) {
      throw new Error("Versi file lebih baru dari dashboard ini.");
    }
    return {
      broker: data.broker && typeof data.broker === "object" ? data.broker : loadBroker(),
      groups: Array.isArray(data.groups)
        ? data.groups.map((g) => String(g).trim()).filter((g) => g !== "")
        : [],
      groupTopics: normalizeGroupTopics(data.groupTopics),
      groupDescs: normalizeGroupDescs(data.groupDescs),
      widgets: data.widgets.map(normalizeWidget),
    };
  }

  return {
    loadWidgets: loadWidgets,
    saveWidgets: saveWidgets,
    resetWidgets: resetWidgets,
    loadBroker: loadBroker,
    saveBroker: saveBroker,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    migrateSwitchWidget: migrateSwitchWidget,
    migrateLowerZones: migrateLowerZones,
    migrateWaterWidget: migrateWaterWidget,
    migrateGhTank: migrateGhTank,
    migrateGroups: migrateGroups,
    migrateGhTemplate: migrateGhTemplate,
    migrateGroupTopics: migrateGroupTopics,
    migrateGroupDescs: migrateGroupDescs,
    migrateGhContract: migrateGhContract,
    migrateFirmwareContract: migrateFirmwareContract,
    migrateHeaderStatusContract: migrateHeaderStatusContract,
    migrateMultiPanelGroups: migrateMultiPanelGroups,
    migratePumpStateTopics: migratePumpStateTopics,
    addGroup: addGroup,
    renameGroup: renameGroup,
    removeGroup: removeGroup,
    groupOrder: groupOrder,
    widgetsByGroup: widgetsByGroup,
    groupMainTopic: groupMainTopic,
    groupOfTopic: groupOfTopic,
    groupDesc: groupDesc,
    setGroupDesc: setGroupDesc,
    joinTopic: joinTopic,
    resolveGroupTopics: resolveGroupTopics,
    setGroupTopic: setGroupTopic,
    exportConfig: exportConfig,
    importConfig: importConfig,
    buildServerSnapshot: buildServerSnapshot,
    applyServerSnapshot: applyServerSnapshot,
    normalizeWidget: normalizeWidget,
    makeId: makeId,
  };
})();
