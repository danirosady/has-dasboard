/* Mode demo: telemetri hydroponik sintetis + simulator ESP32.
   Data dialirkan lewat pipeline yang sama dengan pesan MQTT sungguhan,
   sehingga dashboard tetap demonstrable saat broker atau ESP32 offline.

   Setiap grup GH disimulasikan pada topic-nya sendiri, jadi nilainya
   berbeda-beda antar grup (GH1 tidak sama dengan GH2). Satu grup punya
   tiga sumber — telemetry, status, dan availability — dengan bentuk
   payload berbeda-beda, sama seperti firmware sungguhan.

   Mode operasi per grup (AUTO/MANUAL) disimulasikan juga, supaya
   penolakan perintah pompa di mode AUTO bisa didemokan. */
window.Simulator = (function () {
  const { SIM_FIELDS, DEFAULT_TOPIC } = window.AppConfig;

  let timer = null;
  let tickHandler = function () {};
  let running = false;
  let phase = 0;

  /* Topic yang disimulasikan: [{ topic, kind, group, index, label }] */
  let sources = [];
  /* state[group] = { values, mode, origins } */
  let state = {};

  const startedAt = Date.now();

  /* Offset per grup supaya tiap greenhouse punya karakter berbeda. */
  const GROUP_OFFSETS = {
    temperature: 1.1,
    humidity: 3,
    ph: 0.15,
    ec: 0.1,
    waterTemp: 0.8,
    tds: 45,
    waterLevel: 2,
    ultrasonic: 6,
  };

  /* Kunci pompa yang punya asal instruksi (dipakai payload telemetry). */
  const PUMP_KEYS = ["pumpNutrientA", "pumpNutrientB", "pumpPhUp", "pumpPhDown"];

  /* Entri SIM_FIELDS yang berupa angka (bukan objek origin). */
  function numericKeys() {
    return Object.keys(SIM_FIELDS).filter((key) => Array.isArray(SIM_FIELDS[key]));
  }

  /* Entri SIM_FIELDS `pumpOrigin.<key>` → default asal instruksi. */
  function defaultOrigin(pumpKey) {
    const def = SIM_FIELDS["pumpOrigin." + pumpKey];
    return def ? Object.assign({}, def) : { origin: "AUTO", reason: "" };
  }

  function setSources(list) {
    const next = (list || []).filter((s) => s && s.topic);
    sources = next.length
      ? next.map((s, i) => ({
          topic: s.topic,
          kind: s.kind || "telemetry",
          group: s.group || s.label || "GH" + (i + 1),
          index: typeof s.index === "number" ? s.index : i,
          label: s.label || "GH" + (i + 1),
        }))
      : [
          {
            topic: DEFAULT_TOPIC,
            kind: "telemetry",
            group: "ESP32",
            index: 0,
            label: "ESP32",
          },
        ];
    resetState();
  }

  function sourceFor(topic) {
    for (let i = 0; i < sources.length; i++) {
      if (sources[i].topic === topic) return sources[i];
    }
    return sources[0] || null;
  }

  /* Sumber untuk sebuah grup (punya topic telemetry). */
  function groupSource(group) {
    for (let i = 0; i < sources.length; i++) {
      if (sources[i].group === group && sources[i].kind === "telemetry") return sources[i];
    }
    return null;
  }

  function resetState() {
    state = {};
    sources.forEach((source) => {
      if (state[source.group]) return;
      const values = {};
      numericKeys().forEach((key) => {
        const [base, min, max] = SIM_FIELDS[key];
        const offset = (GROUP_OFFSETS[key] || 0) * source.index;
        values[key] = clamp(base + offset, min, max);
      });
      const origins = {};
      PUMP_KEYS.forEach((key) => {
        origins[key] = defaultOrigin(key);
      });
      state[source.group] = {
        values: values,
        mode: "AUTO",
        alarmLatched: false,
        alarmCount: 0,
        warningCount: 0,
        origins: origins,
      };
    });
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function buildTelemetryPayload(source) {
    const st = state[source.group];
    const values = st ? st.values : {};
    const payload = {
      device: "ESP32-" + source.label,
      timestamp: Date.now(),
      temperature: round(values.temperature, 1),
      humidity: round(values.humidity, 1),
      ph: round(values.ph, 2),
      ec: round(values.ec, 2),
      waterTemp: round(values.waterTemp, 1),
      tds: Math.round(values.tds),
      waterLevel: round(values.waterLevel, 1),
      ultrasonic: Math.round(values.ultrasonic),
      light: Math.round(values.light),
      lamp: values.lamp ? 1 : 0,
      pump: values.pump ? 1 : 0,
      pumpNutrientA: values.pumpNutrientA ? 1 : 0,
      pumpNutrientB: values.pumpNutrientB ? 1 : 0,
      pumpPhUp: values.pumpPhUp ? 1 : 0,
      pumpPhDown: values.pumpPhDown ? 1 : 0,
      pumpOrigin: {},
    };
    PUMP_KEYS.forEach((key) => {
      const origin = st && st.origins[key] ? st.origins[key] : defaultOrigin(key);
      payload.pumpOrigin[key] = { origin: origin.origin, reason: origin.reason };
    });
    return payload;
  }

  /* Payload status — bentuknya sama dengan firmware hydro_mqtt.h:
     field `status` berisi NORMAL / WARNING / ALARM, `alarmLatched`,
     `warningCount`, `alarmReason`, dan `warningReason`. */
  function buildStatusPayload(source) {
    const st = state[source.group];
    const alarm = Boolean(st && st.alarmCount);
    const warning = Boolean(st && st.warningCount);
    const status = alarm ? "ALARM" : warning ? "WARNING" : "NORMAL";
    return {
      mode: st ? st.mode : "AUTO",
      status: status,
      alarm: alarm,
      alarmLatched: Boolean(st && st.alarmLatched),
      warningCount: st ? st.warningCount : 0,
      alarmReason: alarm ? "WATER LEVEL LOW" : "",
      warningReason: warning ? "PH MELIHUI BATAS ATAS" : "",
      uptime: Math.round((Date.now() - startedAt) / 1000),
      rssi: -58,
      ip: "192.168.1.10",
      ssid: "HydroSim-2G",
    };
  }

  /* Payload per sumber — bentuknya sama dengan firmware sungguhan:
     telemetry & status JSON, availability teks polos. */
  function buildPayload(source) {
    if (source.kind === "status") return buildStatusPayload(source);
    if (source.kind === "availability") return "online";
    return buildTelemetryPayload(source);
  }

  function round(n, decimals) {
    const p = Math.pow(10, decimals);
    return Math.round(n * p) / p;
  }

  function walk() {
    sources.forEach((source) => {
      const st = state[source.group];
      if (!st) return;
      const values = st.values;
      numericKeys().forEach((key) => {
        const [, min, max, drift] = SIM_FIELDS[key];
        if (key === "pump") return; // dikendalikan tombol
        if (key === "lamp") return; // dikendalikan switch
        if (key === "pumpNutrientA" || key === "pumpNutrientB") return;
        if (key === "pumpPhUp" || key === "pumpPhDown") return;
        if (key === "light") {
          // Siklus siang/malam: gelombang sinus, bukan random walk
          phase += 0.12;
          const span = max - min;
          values.light = min + span * (0.5 + 0.5 * Math.sin(phase));
          return;
        }
        values[key] += (Math.random() - 0.5) * 2 * drift;
        if (values[key] < min) values[key] = min;
        if (values[key] > max) values[key] = max;
      });
    });
  }

  function emit() {
    sources.forEach((source) => {
      tickHandler(buildPayload(source), source.topic);
    });
  }

  function start(onTick) {
    if (typeof onTick === "function") tickHandler = onTick;
    if (running) return;
    if (!sources.length) setSources(null);
    running = true;
    emit();
    timer = setInterval(function () {
      walk();
      emit();
    }, 2000);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
  }

  /* Perintah dari tombol/switch kontrol.
     Perilaku meniru firmware:
     - pompa ON ditolak saat mode grup masih AUTO
     - pompa OFF selalu diterima (operator harus bisa mematikan)
     - tombol mode mengubah mode operasi grup
     - tombol clear alarm menghapus latch alarm

     Returns { value, ok, reason } — `ok:false` berarti perintah ditolak
     dan state tidak boleh berubah di sisi dashboard. */
  function command(widget, desired) {
    const source = sourceFor(widget.topic) || groupSource(widget.group);
    if (!source) return { value: 0, ok: false, reason: "Sumber simulasi tidak tersedia" };
    const st = state[source.group];
    if (!st) return { value: 0, ok: false, reason: "Sumber simulasi tidak tersedia" };

    const pubSub = String(widget.pubSubTopic || "");

    /* Perintah mode operasi. Firmware hydro_mqtt.h hanya menerima payload
       polos "AUTO" atau "MANUAL" di topic `<root>/cmd/mode`. Switch mode
       dashboard mengirim pubPayloadOn ("MANUAL") saat ON dan
       pubPayloadOff ("AUTO") saat OFF — jadi simulator memakai kedua
       payload itu, bukan nilai tetap. */
    if (pubSub === "cmd/mode" || pubSub === "/cmd/mode") {
      const want = desired === 0 || desired === 1
        ? String(
            desired === 1
              ? widget.pubPayloadOn || "MANUAL"
              : widget.pubPayloadOff || "AUTO"
          )
          .trim()
          .toUpperCase()
        : String(widget.pubPayload || "").trim().toUpperCase();
      if (want !== "AUTO" && want !== "MANUAL") {
        return { value: 0, ok: false, reason: "Payload harus AUTO atau MANUAL" };
      }
      st.mode = want;
      emit();
      // Nilai balik = mode aktual (bukan boolean), sesuai isi payload
      // status firmware.
      return { value: want, ok: true, reason: "" };
    }

    if (pubSub === "cmd/alarm_clear") {
      st.alarmLatched = false;
      st.alarmCount = 0;
      emit();
      return { value: 1, ok: true, reason: "" };
    }

    /* Switch pompa. */
    const key = widget.path && Array.isArray(SIM_FIELDS[widget.path]) ? widget.path : "pump";
    const current = st.values[key] ? 1 : 0;
    const want = desired === 0 || desired === 1 ? desired : current ? 0 : 1;

    /* Penolakan hanya untuk pompa dosing — lampu & tombol lain bebas. */
    const isPump = key.indexOf("pump") === 0;
    if (isPump && want === 1 && st.mode !== "MANUAL") {
      return { value: current, ok: false, reason: "Sistem dalam mode AUTO" };
    }
    if (isPump && st.alarmLatched && want === 1) {
      return { value: current, ok: false, reason: "ALARM aktif" };
    }

    st.values[key] = want;
    if (isPump) st.origins[key] = { origin: "MANUAL", reason: "perintah manual" };
    emit();
    return { value: want, ok: true, reason: "" };
  }

  function isRunning() {
    return running;
  }

  function topic() {
    return sources.length ? sources[0].topic : DEFAULT_TOPIC;
  }

  function topics() {
    return sources.map((s) => s.topic);
  }

  resetState();

  return {
    start: start,
    stop: stop,
    command: command,
    isRunning: isRunning,
    buildPayload: buildPayload,
    setSources: setSources,
    topic: topic,
    topics: topics,
  };
})();
