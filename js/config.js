/* Konstanta global dashboard hydroponik. */

/* ── Root topic firmware ESP32 ────────────────────────────────
   Sumber: HYDROPONIC_SYSTEM_FAPERTA/config.h + hydro_mqtt.h
     #define MQTT_TOPIC_ROOT "hydro/hydro-test893h"
     #define MQTT_DEVICE_ID   "HYDRO1_OECF"
   Firmware membentuk root = MQTT_TOPIC_ROOT "/" + deviceId, jadi
   root di dashboard = "hydro/hydro-test893h/HYDRO1_OECF".
   Broker: config.h memakai MQTT_BROKER_HOST "broker.avisha.id".
   Browser tidak bisa membuka TCP MQTT mentah, jadi dashboard memakai
   listener WebSocket TLS di port 8084 (wss://broker.avisha.id:8084/mqtt).
   Kredensial broker diambil dari config.h firmware. */
const FIRMWARE_ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const FIRMWARE_TOPIC_ROOT = "hydro/hydro-test893h";
const FIRMWARE_BROKER_HOST = "broker.avisha.id";
const FIRMWARE_BROKER_WS_PORT = 8084;
const FIRMWARE_BROKER_WS_PATH = "/mqtt";
/* Kredensial broker MQTT privat (dipakai firmware via config.h). */
const FIRMWARE_BROKER_USER = "hydro";
const FIRMWARE_BROKER_PASS = "rahasia33";

/* ── Template default: satu grup per panel ESP32 ────────────────
   Dashboard sekarang managing 4 panel hydroponik. Tiap panel punya
   main topic sendiri dan widget config yang sama:
     PANEL1 → hydro/panel1/HYDROPANEL1
     PANEL2 → hydro/panel2/HYDROPANEL2
     PANEL3 → hydro/panel3/HYDROPANEL3
     PANEL4 → hydro/panel4/HYDROPANEL4
   Per grup: sensor (pH, TDS, temperature, level tangki) dari
   `<main>/telemetry`, switch pompa dosing ke `<main>/cmd/pump/*`,
   mode operasi dari `<main>/status`, plus status & availability.

   FIRMWARE_ROOT (root lama satu panel) tetap disimpan sebagai
   fallback migrasi instalasi lama dan kompatibilitas firmware. */
const GH_GROUP_NAMES = ["PANEL1", "PANEL2", "PANEL3", "PANEL4"];

const GH_MAIN_TOPICS = {
  PANEL1: "hydro/panel1/HYDROPANEL1",
  PANEL2: "hydro/panel2/HYDROPANEL2",
  PANEL3: "hydro/panel3/HYDROPANEL3",
  PANEL4: "hydro/panel4/HYDROPANEL4",
};

/* Deskripsi grup (nama tempat/posisi) yang tampil kecil di bawah nama grup
   pada header grup. Kosong = tidak ditampilkan. */
const GH_GROUP_DESCS = {
  PANEL1: "Hydro Panel 1",
  PANEL2: "Hydro Panel 2",
  PANEL3: "Hydro Panel 3",
  PANEL4: "Hydro Panel 4",
};

/* Sub topic default: sensor & status switch baca dari telemetry,
   switch publish perintah ke cmd. */
const GH_SUB_TELEMETRY = "telemetry";
const GH_SUB_CMD = "cmd";
/* Sub topic status perangkat (mode operasi, alarm, uptime, RSSI). */
const GH_SUB_STATUS = "status";
/* Sub topic availability (retained: "online"/"offline"). */
const GH_SUB_AVAILABILITY = "availability";

/* ── Propagasi ambang runtime ke ESP32 ───────────────────────────
   Topic perintah ambang: `<root>/cmd/thresholds`.
   Dashboard mengirim setpoint warn/crit keempat sensor sekaligus, lalu
   firmware memvalidasi, menyimpan ke NVS, dan memakainya untuk alarm,
   status, tampilan, serta dosing otomatis.

   GH_THRESHOLD_SENSORS memetakan `path` widget telemetry -> key di
   payload ambang. Hanya empat sensor ini yang dipropagasikan. */
const GH_SUB_THRESHOLDS = "cmd/thresholds";

const GH_THRESHOLD_SENSORS = {
  ph: "ph",
  tds: "tds",
  temperature: "temperature",
  waterLevel: "waterLevel",
};

/* Ambang default = fallback firmware (config.h DEF_*) dipakai kalau
   widget sensor belum punya zona, atau widgetnya tidak ada di dashboard.
   Nilai ini harus sama persis dengan default di config.h firmware. */
const GH_THRESHOLD_DEFAULTS = {
  ph: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
  tds: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
  temperature: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
  waterLevel: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
};

/* 4 pompa dosing per grup. `path` = kunci state di payload telemetry,
   `cmdId` = segmen topic perintah `cmd/pump/<cmdId>`.
   `stateSub` = segmen topic state pompa yang dipublish firmware
   (`<root>/pump/<stateSub>/state`, retained, payload polos "ON"/"OFF"). */
const GH_PUMPS = [
  { title: "Pompa Dosing Nutrisi A", path: "pumpNutrientA", cmdId: "nutrient_a", stateSub: "nutrient_a" },
  { title: "Pompa Dosing Nutrisi B", path: "pumpNutrientB", cmdId: "nutrient_b", stateSub: "nutrient_b" },
  { title: "Pompa Dosing pH Up", path: "pumpPhUp", cmdId: "ph_up", stateSub: "ph_up" },
  { title: "Pompa Dosing pH Down", path: "pumpPhDown", cmdId: "ph_down", stateSub: "ph_down" },
];

/* Widget consolidated per grup — SATU widget multi-baris yang memuat
   uptime, sinyal Wi-Fi, status koneksi, dan SSID.
   Data diambil dari dua topik:
     `<main>/status`       → uptime, rssi, ssid
     `<main>/availability` → koneksi perangkat ("online"/"offline")
   Status resmi NORMAL/WARNING/ALARM tidak lagi jadi widget; nilainya
   dipindahkan ke header dashboard (badge + marquee). */
const GH_SYSTEM_WIDGET = {
  title: "Status Sistem",
  type: "system",
  subTopic: GH_SUB_STATUS,
  availabilitySubTopic: GH_SUB_AVAILABILITY,
};

/* Widget status lama — dipakai hanya sebagai daftar kunci yang harus
   dibuang saat migrasi ke layout baru. */
const GH_LEGACY_STATUS_WIDGETS = [
  { title: "Mode Aktual", type: "text", path: "mode" },
  { title: "Status Sistem", type: "text", path: "status" },
  { title: "Alarm", type: "text", path: "alarmReason" },
  { title: "Warning", type: "text", path: "warningReason" },
  { title: "Uptime", type: "number", path: "uptime" },
  { title: "Sinyal WiFi", type: "number", path: "rssi" },
];

/* Widget availability lama (payload polos "online"/"offline"). */
const GH_AVAILABILITY_WIDGET = {
  title: "Koneksi",
  type: "text",
  path: "",
};

/* Kontrol mode operasi: SATU switch (bukan dua tombol AUTO/MANUAL).
   Sesuai firmware hydro_mqtt.h (mqttHandleModeCommand) yang hanya
   menerima payload polos "AUTO" atau "MANUAL" di topic
   `<root>/cmd/mode`. Switch ON = MANUAL, OFF = AUTO, dan status
   aktual dibaca dari field `mode` pada payload `<root>/status`
   (bukan dari state optimistis browser).

   `modeSwitch: true` menandai widget ini sebagai switch mode: nilainya
   dibaca dari path status (bukan boolean telemetry), dan textswitch
   menampilkan "MANUAL"/"AUTO" sebagai label, bukan "ON"/"OFF". */
const GH_MODE_SWITCH = {
  title: "Mode Operasi",
  label: "Mode Operasi",
  type: "switch",
  pubSubTopic: "cmd/mode",
  path: "mode",
  modeSwitch: true,
  switchOnValue: "MANUAL",
  switchOffValue: "AUTO",
  pubPayloadOn: "MANUAL",
  pubPayloadOff: "AUTO",
};

/* Tombol kontrol per grup. Semuanya publish ke topic perintah, bukan
   membaca data (path-nya cuma untuk menampilkan status balik).
   Tombol "Clear Alarm" sekarang ada di header dashboard, jadi tidak lagi
   dibuat sebagai kartu widget. */
const GH_BUTTONS = [];

/* Widget kontrak per grup: satu widget system consolidated + switch mode.
   Dipakai template GH dan migrasi widget lama (migrateGhContract) —
   satu sumber kebenaran supaya keduanya tidak berbeda. */
function buildGhContractWidgets(group, main) {
  const statusTopic = main + "/" + GH_SUB_STATUS;
  const list = [];

  /* Widget consolidated: uptime / sinyal / koneksi / SSID. */
  list.push({
    type: GH_SYSTEM_WIDGET.type,
    title: GH_SYSTEM_WIDGET.title,
    group: group,
    groupTopic: true,
    subTopic: GH_SYSTEM_WIDGET.subTopic,
    topic: statusTopic,
    /* Topik kedua untuk status koneksi perangkat. */
    availabilitySubTopic: GH_SYSTEM_WIDGET.availabilitySubTopic,
    availabilityTopic: main + "/" + GH_SYSTEM_WIDGET.availabilitySubTopic,
    pubSubTopic: "",
    pubTopic: "",
    path: "",
    originPath: "",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#2DD4BF",
    staleMs: 30000,
  });

  /* Switch mode operasi — satu switch untuk AUTO/MANUAL. */
  list.push({
    type: GH_MODE_SWITCH.type,
    title: GH_MODE_SWITCH.title,
    group: group,
    groupTopic: true,
    subTopic: GH_SUB_STATUS,
    topic: statusTopic,
    pubSubTopic: GH_MODE_SWITCH.pubSubTopic,
    pubTopic: main + "/" + GH_MODE_SWITCH.pubSubTopic,
    path: GH_MODE_SWITCH.path,
    originPath: "",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#FBBF24",
    staleMs: 30000,
    pubPayloadOn: GH_MODE_SWITCH.pubPayloadOn,
    pubPayloadOff: GH_MODE_SWITCH.pubPayloadOff,
    pubPayload: "",
    payloadMode: "fixed",
    label: GH_MODE_SWITCH.label,
    modeSwitch: true,
    switchOnValue: GH_MODE_SWITCH.switchOnValue,
    switchOffValue: GH_MODE_SWITCH.switchOffValue,
  });

  return list;
}

/* Widget switch untuk satu pompa dosing — dipakai template dan migrasi
   agar metadata publish kedua keduanya identik. */
function buildGhPumpWidgets(group, main) {
  const topic = main + "/" + GH_SUB_TELEMETRY;
  return GH_PUMPS.map(function (pump) {
    return {
      type: "switch",
      title: pump.title,
      group: group,
      groupTopic: true,
      subTopic: GH_SUB_TELEMETRY,
      topic: topic,
      pubSubTopic: "cmd/pump/" + pump.cmdId,
      pubTopic: main + "/cmd/pump/" + pump.cmdId,
      path: pump.path,
      /* Topic state pompa yang dipublish firmware (retained "ON"/"OFF").
         Dipakai sebagai sumber status switch yang paling akurat; telemetry
         tetap jadi sumber alternatif. */
      stateTopic: main + "/pump/" + pump.stateSub + "/state",
      stateSub: "pump/" + pump.stateSub + "/state",
      /* Path ke objek {origin, reason} di payload telemetry. */
      originPath: "pumpOrigin." + pump.path,
      unit: "",
      decimals: 0,
      min: 0,
      max: 100,
      zones: null,
      color: "#FBBF24",
      staleMs: 30000,
      pubPayloadOn: "ON",
      pubPayloadOff: "OFF",
      pubPayload: "",
      payloadMode: "fixed",
      label: pump.title,
    };
  });
}

function buildGhTemplateWidgets() {
  const sensors = [
    {
      type: "gauge",
      title: "pH Level",
      path: "ph",
      unit: "pH",
      decimals: 2,
      min: 0,
      max: 14,
      zones: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
      color: "#38BDF8",
    },
    {
      type: "gauge",
      title: "TDS",
      path: "tds",
      unit: "ppm",
      decimals: 0,
      min: 0,
      max: 2000,
      zones: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
      color: "#38BDF8",
    },
    {
      type: "gauge",
      title: "Temperature",
      path: "temperature",
      unit: "°C",
      decimals: 1,
      min: 0,
      max: 50,
      zones: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
      color: "#2DD4BF",
    },
    {
      /* Sensor ultrasonic di atas tangki: yang diukur level air tangki,
         bukan jarak dalam cm. Ditampilkan sebagai tangki (persentase isi). */
      type: "water",
      title: "Level Air Tangki",
      path: "waterLevel",
      unit: "%",
      decimals: 0,
      min: 0,
      max: 100,
      zones: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
      color: "#38BDF8",
    },
  ];

  const widgets = [];

  GH_GROUP_NAMES.forEach(function (group) {
    const main = GH_MAIN_TOPICS[group];
    const topic = main + "/" + GH_SUB_TELEMETRY;

    sensors.forEach(function (sensor) {
      widgets.push(
        Object.assign(
          {
            group: group,
            groupTopic: true,
            subTopic: GH_SUB_TELEMETRY,
            topic: topic,
            pubSubTopic: "",
            pubTopic: "",
            unit: "",
            decimals: 0,
            min: 0,
            max: 100,
            zones: null,
            color: "#2DD4BF",
            staleMs: 30000,
          },
          sensor
        )
      );
    });

    buildGhPumpWidgets(group, main).forEach(function (w) {
      widgets.push(w);
    });

    /* Widget status, availability, dan tombol kontrol per grup. */
    buildGhContractWidgets(group, main).forEach(function (w) {
      widgets.push(w);
    });
  });

  return widgets;
}

/* ── Layout lama (sebelum template GH) ───────────────────────────
   Dipakai hanya untuk memigrasi instalasi lama: widget yang dihapus
   pengguna tidak boleh muncul lagi, dan zona bawah (≤) widget lama
   tetap diisi. Bukan template default. */
const LEGACY_GROUP_NAMES = ["Kondisi Air", "Nutrisi", "Tangki", "Kontrol", "Device"];

const LEGACY_DEFAULT_WIDGETS = [
  {
    type: "gauge",
    title: "Air Temperature",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "temperature",
    unit: "°C",
    decimals: 1,
    min: 0,
    max: 50,
    zones: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "Air Humidity",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "humidity",
    unit: "%",
    decimals: 1,
    min: 0,
    max: 100,
    zones: { warn: 75, crit: 88, warnLow: 45, critLow: 30 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "Water Temperature",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "waterTemp",
    unit: "°C",
    decimals: 1,
    min: 0,
    max: 40,
    zones: { warn: 26, crit: 30, warnLow: 18, critLow: 15 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "TDS",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "tds",
    unit: "ppm",
    decimals: 0,
    min: 0,
    max: 2000,
    zones: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "gauge",
    title: "pH Level",
    group: "Nutrisi",
    topic: "hydro/telemetry",
    path: "ph",
    unit: "pH",
    decimals: 2,
    min: 0,
    max: 14,
    zones: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "gauge",
    title: "EC / TDS",
    group: "Nutrisi",
    topic: "hydro/telemetry",
    path: "ec",
    unit: "mS/cm",
    decimals: 2,
    min: 0,
    max: 4,
    zones: { warn: 2.2, crit: 2.8, warnLow: 1.2, critLow: 0.8 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "water",
    title: "Water Level",
    group: "Tangki",
    topic: "hydro/telemetry",
    path: "waterLevel",
    unit: "%",
    decimals: 0,
    min: 0,
    max: 100,
    zones: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "button",
    title: "Nutrient Pump",
    group: "Kontrol",
    topic: "hydro/telemetry",
    path: "pump",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#FBBF24",
    staleMs: 30000,
    pubTopic: "hydro/cmd",
    pubPayload: '{"device":"ESP32","cmd":"PUMP_ON"}',
    payloadMode: "fixed",
    label: "Nutrient Pump",
  },
  {
    type: "switch",
    title: "Grow Light",
    group: "Kontrol",
    topic: "hydro/telemetry",
    path: "lamp",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#FBBF24",
    staleMs: 30000,
    pubTopic: "hydro/cmd",
    pubPayloadOn: '{"device":"ESP32","cmd":"LAMP_ON"}',
    pubPayloadOff: '{"device":"ESP32","cmd":"LAMP_OFF"}',
    payloadMode: "fixed",
    label: "Grow Light",
  },
  {
    type: "text",
    title: "Device ID",
    group: "Device",
    topic: "hydro/telemetry",
    path: "device",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#2DD4BF",
    staleMs: 30000,
  },
];

window.AppConfig = {
  STORAGE: {
    widgets: "fap_widgets",
    broker: "fap_broker",
    settings: "fap_settings",
    corrupt: "fap_widgets_corrupt",
  },

  SETTINGS_VERSION: 1,

  LOG_MAX: 200,
  PAYLOAD_PREVIEW_MAX: 300,
  STALE_CHECK_INTERVAL: 1000,
  UI_UPDATE_THROTTLE_MS: 100,
  BUTTON_LOCKOUT_MS: 400,

  /* Broker bawaan: listener WebSocket TLS broker.avisha.id:8084/mqtt,
     sama dengan config.h firmware (host + kredensial), dan sudah
     otomatis terhubung saat dashboard dibuka. */
  /* Broker yang mewajibkan autentikasi MQTT. Kalau preset broker ini
     dipakai tanpa username, dashboard menampilkan petunjuk agar operator
     mengisi kredensial, bukan menunggu koneksi yang pasti ditolak. */
  BROKER_AUTH_HOSTS: ["broker.avisha.id"],

  DEFAULT_BROKER: {
    preset: "firmware",
    host: FIRMWARE_BROKER_HOST,
    port: FIRMWARE_BROKER_WS_PORT,
    path: FIRMWARE_BROKER_WS_PATH,
    clientId: "",
    username: FIRMWARE_BROKER_USER,
    password: FIRMWARE_BROKER_PASS,
    secure: true,
  },

  /* Pilihan siap pakai. */
  BROKER_PRESETS: {
    firmware: {
      label: "Broker Firmware (broker.avisha.id:8084/mqtt, TLS)",
      host: FIRMWARE_BROKER_HOST,
      port: FIRMWARE_BROKER_WS_PORT,
      path: FIRMWARE_BROKER_WS_PATH,
      username: FIRMWARE_BROKER_USER,
      password: FIRMWARE_BROKER_PASS,
      secure: true,
    },
    local: {
      label: "Mosquitto Lokal (localhost:9001)",
      host: "localhost",
      port: 9001,
      path: "/mqtt",
    },
    emqx: {
      label: "EMQX Publik (broker.emqx.io:8083)",
      host: "broker.emqx.io",
      port: 8083,
      path: "/mqtt",
    },
  },

  DEFAULT_SETTINGS: {
    version: 1,
    simMode: false,
    /* Tandai migrasi widget switch sudah dijalankan, supaya widget yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    switchAdded: false,
    /* Tandai migrasi zona bawah (≤) sudah dijalankan, supaya zona yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    lowerZonesAdded: false,
    /* Tandai migrasi widget tangki air sudah dijalankan, supaya widget yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    waterAdded: false,
    /* Tandai migrasi grup sudah dijalankan, supaya grup yang dihapus pengguna
       tidak muncul lagi saat reload berikutnya. */
    groupsAdded: false,
    /* Tandai migrasi main topic per grup sudah dijalankan. */
    groupTopicsAdded: false,
    /* Tandai layout lama sudah diganti template GH (bila masih utuh). */
    ghTemplateAdded: false,
    /* Tandai widget "Ultrasonic" di template GH sudah diganti tangki. */
    ghTankAdded: false,
    /* Tandai kontrak MQTT baru (topic cmd/pump/*, status, availability,
       originPath) sudah dimigrasikan ke widget yang ada. */
    ghContractAdded: false,
    /* Tandai migrasi ke kontrak firmware (root topic, satu switch mode,
       widget status resmi) sudah dijalankan. */
    firmwareContractAdded: false,
    /* Tandai migrasi ke layout header baru (status resmi dipindah ke header,
       widget status lama diganti satu widget system consolidated) sudah
       dijalankan. */
    headerStatusContractAdded: false,
    /* Tandai migrasi ke layout 4 panel (PANEL1-PANEL4) sudah dijalankan. */
    multiPanelGroupsAdded: false,
    /* Daftar grup (urutan tampilan). */
    groups: [],
    /* Grup yang sedang dirapatkan (chevron ke atas). */
    collapsedGroups: [],
    /* Main topic per grup: { "GH1": "hydro/GH1", ... }. */
    groupTopics: {},
    /* Deskripsi grup per grup: { "GH1": "Greenhouse 1", ... }. */
    groupDescs: {},
    /* Tandai migrasi deskripsi grup sudah dijalankan. */
    groupDescsAdded: false,
  },

  /* Nama grup bawaan, urutan tampil di dashboard. */
  DEFAULT_GROUPS: GH_GROUP_NAMES.slice(),

  /* Main topic bawaan tiap grup — diedit dari header grup. */
  DEFAULT_GROUP_TOPICS: Object.assign({}, GH_MAIN_TOPICS),

  /* Deskripsi bawaan tiap grup — tampil kecil di bawah nama grup. */
  DEFAULT_GROUP_DESCS: Object.assign({}, GH_GROUP_DESCS),

  /* Sub topic default per tipe widget (relatif terhadap main topic grup). */
  GH_SUB_TELEMETRY: GH_SUB_TELEMETRY,
  GH_SUB_CMD: GH_SUB_CMD,

  /* Judul untuk widget yang tidak masuk grup mana pun. */
  UNGROUPED_TITLE: "Tanpa Grup",

  /* Topic default tempat data ESP32 dikirim. */
  DEFAULT_TOPIC: FIRMWARE_ROOT + "/" + GH_SUB_TELEMETRY,
  DEFAULT_CMD_TOPIC: FIRMWARE_ROOT + "/" + GH_SUB_CMD,

  /* Root topic firmware (MQTT_TOPIC_ROOT/MQTT_DEVICE_ID). */
  FIRMWARE_ROOT: FIRMWARE_ROOT,
  FIRMWARE_TOPIC_ROOT: FIRMWARE_TOPIC_ROOT,

  /* Metadata switch mode operasi (dipakai store/widgets/app). */
  GH_MODE_SWITCH: GH_MODE_SWITCH,

  /* Pemetaan status resmi firmware -> lampu status grup.
     hydro_mqtt.h mengisi field `status` dengan NORMAL / WARNING / ALARM. */
  FIRMWARE_STATUS_SEVERITY: {
    ALARM: "crit",
    WARNING: "warn",
    NORMAL: "ok",
  },

  WIDGET_TYPES: ["gauge", "number", "text", "button", "switch", "water", "system"],

  /* Widget bawaan — 4 grup (PANEL1-PANEL4): 4 sensor + 4 switch pompa +
     1 widget system consolidated + 1 switch mode per grup. */
  DEFAULT_WIDGETS: buildGhTemplateWidgets(),

  /* Layout lama — hanya untuk migrasi instalasi lama. */
  LEGACY_GROUPS: LEGACY_GROUP_NAMES.slice(),
  LEGACY_DEFAULT_WIDGETS: LEGACY_DEFAULT_WIDGETS,

  /* Zona default untuk migrasi widget lama (bukan dipakai widget baru). */
  LEGACY_ZONE_BY_PATH: {
    temperature: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
    tds: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
    ph: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
    ec: { warn: 2.2, crit: 2.8, warnLow: 1.2, critLow: 0.8 },
    waterTemp: { warn: 26, crit: 30, warnLow: 18, critLow: 15 },
    waterLevel: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
    humidity: { warn: 75, crit: 88, warnLow: 45, critLow: 30 },
  },

  /* Nilai awal mode demo: [nilai, min, max, drift].
     Entri `pumpOrigin.*` bukan angka — nilainya objek {origin, reason}
     yang dipakai simulator untuk mengisi asal instruksi pompa. */
  SIM_FIELDS: {
    temperature: [26.5, 18, 38, 0.35],
    humidity: [68, 40, 95, 1.1],
    ph: [6.2, 4.5, 8.5, 0.05],
    ec: [1.8, 0.4, 3.2, 0.04],
    waterTemp: [24.2, 16, 32, 0.2],
    tds: [860, 300, 1400, 12],
    waterLevel: [72, 0, 100, 0.6],
    ultrasonic: [38, 3, 120, 1.4],
    light: [540, 0, 1000, 25],
    lamp: [0, 0, 1, 0],
    pump: [0, 0, 1, 0],
    pumpNutrientA: [0, 0, 1, 0],
    pumpNutrientB: [0, 0, 1, 0],
    pumpPhUp: [0, 0, 1, 0],
    pumpPhDown: [0, 0, 1, 0],
    "pumpOrigin.pumpNutrientA": { origin: "AUTO", reason: "TDS 380 dalam rentang" },
    "pumpOrigin.pumpNutrientB": { origin: "AUTO", reason: "TDS 380 dalam rentang" },
    "pumpOrigin.pumpPhUp": { origin: "AUTO", reason: "pH 6.20 dalam rentang" },
    "pumpOrigin.pumpPhDown": { origin: "AUTO", reason: "pH 6.20 dalam rentang" },
  },

  /* Sub topic tambahan per grup (status & availability). */
  GH_SUB_STATUS: GH_SUB_STATUS,
  GH_SUB_AVAILABILITY: GH_SUB_AVAILABILITY,

  /* Propagasi ambang runtime ke ESP32: topic perintah + mapping
     path sensor -> key payload + ambang default (sama dengan config.h). */
  GH_SUB_THRESHOLDS: GH_SUB_THRESHOLDS,
  GH_THRESHOLD_SENSORS: GH_THRESHOLD_SENSORS,
  GH_THRESHOLD_DEFAULTS: GH_THRESHOLD_DEFAULTS,

  /* Widget kontrak baru per grup: status, availability, dan tombol kontrol.
     Dipakai template GH dan migrasi widget lama (migrateGhContract) —
     satu sumber kebenaran supaya keduanya tidak berbeda. */
  buildGhContractWidgets: buildGhContractWidgets,
  buildGhPumpWidgets: buildGhPumpWidgets,

  /* Mapping path pompa -> id pada topic perintah `cmd/pump/<id>`. */
  PUMP_CMD_ID_BY_PATH: {
    pumpNutrientA: "nutrient_a",
    pumpNutrientB: "nutrient_b",
    pumpPhUp: "ph_up",
    pumpPhDown: "ph_down",
  },
};
