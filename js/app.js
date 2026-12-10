/* Orkestrasi dashboard: grid widget, editor, pipeline MQTT, staleness,
   log, mode demo, export/import. */
window.App = (function () {
  const {
    STORAGE, DEFAULT_BROKER, DEFAULT_TOPIC, DEFAULT_CMD_TOPIC,
    LOG_MAX, PAYLOAD_PREVIEW_MAX, STALE_CHECK_INTERVAL,
    BUTTON_LOCKOUT_MS, UI_UPDATE_THROTTLE_MS,
  } = window.AppConfig;

  let widgets = [];
  let broker = Object.assign({}, DEFAULT_BROKER);
  let settings = { simMode: false };

  /* Status resmi firmware, TERPISAH per grup/panel.
     Sumber tunggal untuk header dashboard, widget "system", dan lampu
     status grup. Diisi dari payload `<main topic grup>/status` dan
     `<main topic grup>/availability` — bukan dari state optimistis
     browser. Status PANEL1 tidak boleh menyentuh PANEL2-4. */
  function createFirmwareStatus() {
    return {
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
    };
  }

  const firmwareStatusByGroup = new Map();

  /* Status firmware milik sebuah grup. Grup tanpa entri dibuat baru,
     jadi widget/header tidak pernah membaca undefined. */
  function firmwareStatusOf(group) {
    const key = group || "";
    if (!firmwareStatusByGroup.has(key)) {
      firmwareStatusByGroup.set(key, createFirmwareStatus());
    }
    return firmwareStatusByGroup.get(key);
  }

  /* Buang status grup yang sudah tidak ada (grup dihapus). */
  function pruneFirmwareStatus() {
    const alive = new Set((settings.groups || []).map((g) => String(g)));
    firmwareStatusByGroup.forEach(function (_value, key) {
      if (!alive.has(key)) firmwareStatusByGroup.delete(key);
    });
  }

  const cards = new Map();   // widgetId -> elemen kartu
  const logEntries = [];
  const lastRenderAt = new Map(); // widgetId -> timestamp update terakhir

  let editingId = null;
  let pendingButton = null;
  let pendingSwitch = null;

  const ui = {};

  /* ══ Inisialisasi ═════════════════════════════════════════ */

  async function init() {
    cacheDom();
    await loadState();
    bindEvents();
    render();
    startStaleTimer();
    updateSimUi();
    updateFirmwareHeader();
    updateSystemWidgets();
    // Mode demo yang tersimpan harus langsung hidup kembali setelah reload,
    // bukan hanya saat tombolnya diklik.
    if (settings.simMode) {
      syncSimSources();
      window.Simulator.start(handleSimTick);
    } else {
      // Auto-connect ke broker saat dashboard pertama dibuka. Konfigurasi
      // broker default diambil dari config.h firmware (host broker.avisha.id
      // lewat WebSocket TLS, port 8084 path /mqtt).
      autoConnect();
    }
    warnIfStaleHtml();
  }

  /* ══ Persistensi server ════════════════════════════════════
     Sumber utama konfigurasi ada di server (JSON), localStorage hanya
     cache/fallback. Jadi saat halaman dibuka:
       1. ambil snapshot dari server,
       2. kalau ada -> pakai, lalu simpan ke localStorage sebagai cache,
       3. kalau tidak ada (server kosong / offline) -> pakai localStorage,
       4. kalau localStorage juga kosong -> pakai default.

     Setiap perubahan konfigurasi disimpan ke server otomatis (debounce),
     jadi layout tetap ada walau browser lain / device lain dibuka. */

  const SERVER_CONFIG_URL = "api/config.php";
  const SERVER_SAVE_DEBOUNCE_MS = 1200;

  let serverSaveTimer = null;
  let serverSavePending = false;
  let serverSaveFailed = false;

  function configEndpoint() {
    const base = String(window.location.pathname || "").replace(/\/[^/]*$/, "");
    return base.replace(/\/+$/, "") + "/" + SERVER_CONFIG_URL;
  }

  /* Ambil snapshot konfigurasi dari server. Return null kalau server
     tidak punya config atau tidak bisa dihubungi. */
  async function fetchServerSnapshot() {
    try {
      const res = await fetch(configEndpoint(), {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) return null;
      const payload = await res.json();
      if (!payload || !payload.ok || !payload.config) return null;
      return payload.config;
    } catch (err) {
      return null;
    }
  }

  /* Kirim snapshot konfigurasi ke server. */
  async function postServerSnapshot() {
    const snapshot = window.Store.buildServerSnapshot(widgets, broker, settings);
    try {
      const res = await fetch(configEndpoint(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(snapshot),
      });
      if (!res.ok) {
        serverSaveFailed = true;
        return false;
      }
      serverSaveFailed = false;
      return true;
    } catch (err) {
      serverSaveFailed = true;
      return false;
    }
  }

  /* Jadwalkan penyimpanan ke server (debounce) supaya drag/ketik
     tidak memicu request per keystroke. */
  function scheduleServerSave() {
    serverSavePending = true;
    if (serverSaveTimer) clearTimeout(serverSaveTimer);
    serverSaveTimer = setTimeout(function () {
      serverSaveTimer = null;
      if (!serverSavePending) return;
      serverSavePending = false;
      postServerSnapshot();
    }, SERVER_SAVE_DEBOUNCE_MS);
  }

  /* Simpan konfigurasi ke server sekarang juga (dipakai setelah aksi
     besar: impor, reset layout). */
  function saveServerNow() {
    if (serverSaveTimer) {
      clearTimeout(serverSaveTimer);
      serverSaveTimer = null;
    }
    serverSavePending = false;
    postServerSnapshot();
  }

  /* Muat state: server lebih dulu, localStorage sebagai fallback. */
  async function loadState() {
    const serverSnapshot = await fetchServerSnapshot();
    if (serverSnapshot) {
      try {
        const applied = window.Store.applyServerSnapshot(serverSnapshot);
        widgets = applied.widgets;
        broker = applied.broker;
        settings = applied.settings;
        // Cache lokal ikut diperbarui supaya offline tetap konsisten.
        window.Store.saveWidgets(widgets);
        window.Store.saveBroker(broker);
        window.Store.saveSettings(settings);
      } catch (err) {
        /* Snapshot server rusak -> jatuh ke localStorage. */
        loadLocalState();
      }
    } else {
      loadLocalState();
    }

    runMigrations();
    /* Migrasi bisa mengubah widget/grup (mis. membersihkan grup legacy
       dari instalasi lama), jadi hasil akhir langsung dikirim ke server
       supaya snapshot server selalu sama dengan state aktif. */
    scheduleServerSave();
    pruneFirmwareStatus();
    writeBrokerForm();
    ui.simToggle.checked = settings.simMode;
  }

  /* Muat dari localStorage saja (fallback server kosong/offline). */
  function loadLocalState() {
    widgets = window.Store.loadWidgets();
    broker = window.Store.loadBroker();
    settings = window.Store.loadSettings();
  }

  /* Urutan migrasi layout. Migrasi 4 panel (migrateMultiPanelGroups)
     harus jalan setelah migrasi grup & main topic lama, dan sebelum
     kontrak firmware/header supaya kontrak per panel terpasang di
     grup yang benar. */
  function runMigrations() {
    widgets = window.Store.migrateGhTemplate(widgets, settings);
    widgets = window.Store.migrateGhTank(widgets, settings);
    widgets = window.Store.migrateSwitchWidget(widgets, settings);
    widgets = window.Store.migrateLowerZones(widgets, settings);
    widgets = window.Store.migrateWaterWidget(widgets, settings);
    widgets = window.Store.migrateGroups(widgets, settings);
    window.Store.migrateGroupTopics(settings);
    window.Store.migrateGroupDescs(settings);
    // Kontrak MQTT baru (topic cmd/pump/*, widget status/availability,
    // originPath) - harus setelah migrasi template GH & tangki, dan
    // sebelum resolveGroupTopics() agar pubTopic ter-resolve dari
    // pubSubTopic yang baru.
    widgets = window.Store.migrateGhContract(widgets, settings);
    // Layout 4 panel: satu panel lama di-clone jadi PANEL1-PANEL4,
    // masing-masing dengan main topic sendiri.
    widgets = window.Store.migrateMultiPanelGroups(widgets, settings);
    // Kontrak firmware ESP32: tiap panel punya satu switch mode
    // (ON=MANUAL / OFF=AUTO) dan widget status resmi
    // (NORMAL/WARNING/ALARM). Harus sebelum resolveGroupTopics() agar
    // topic lengkap ter-resolve dari sub topic.
    widgets = window.Store.migrateFirmwareContract(widgets, settings);
    // Layout header baru: status resmi firmware pindah ke header
    // (badge + marquee) dan tombol Clear Alarm juga pindah ke header,
    // sedangkan widget uptime/rssi/koneksi/SSID digantikan satu widget
    // "system" multi-baris.
    widgets = window.Store.migrateHeaderStatusContract(widgets, settings);
    // Topic efektif = main topic grup + sub topic widget.
    window.Store.resolveGroupTopics(widgets, settings);
    // Topic state pompa (`<main topic>/pump/<id>/state`) - selalu
    // dijalankan, supaya widget pompa yang tersimpan sebelum kontrak
    // ini ada tetap subscribe ke topic status pompa firmware.
    widgets = window.Store.migratePumpStateTopics(widgets, settings);
  }

  /* Hubungkan ke broker tanpa perlu klik tombol "Hubungkan".
     Konfigurasi diambil dari localStorage; kalau belum pernah diisi,
     dipakai DEFAULT_BROKER (broker firmware). */
  function autoConnect() {
    if (!broker || !broker.host) return;
    if (window.MqttClient.isConnected()) return;
    if (
      !broker.username &&
      (window.AppConfig.BROKER_AUTH_HOSTS || []).indexOf(broker.host) >= 0
    ) {
      setHint(
        "Menghubungkan ke " + broker.host + ":" + broker.port +
          " tanpa kredensial — broker ini biasanya mewajibkan username/password. " +
          "Isi kredensial di pengaturan Broker bila koneksi ditolak.",
        ""
      );
    } else {
      setHint("Menghubungkan ke " + broker.host + ":" + broker.port + "…", "");
    }
    window.MqttClient.connect(broker, onMqttStatus);
  }

  /* Browser bisa menahan index.html versi lama (heuristic caching) sementara
     app.js sudah baru. Editor tetap jalan, tapi field baru tidak ada — beri
     tahu user agar hard-refresh, daripada gagal diam-diam. */
  function warnIfStaleHtml() {
    if (
      ui.f.warnLow && ui.f.critLow && ui.f.group && ui.dialog &&
      ui.f.subTopic && ui.f.pubSubTopic && ui.f.originPath && ui.z.root && ui.dlg.input2
    ) return;
    const banner = document.createElement("div");
    banner.className = "stale-banner";
    banner.textContent =
      "Versi HTML di cache browser lebih lama. Tekan Ctrl+F5 (hard reload) agar field baru muncul.";
    document.body.insertBefore(banner, document.body.firstChild);
  }

  /* HTML bisa lebih tua dari JS kalau browser masih menahan salinan
     cached.(setProperty pada elemen null = TypeError) — jadi setiap akses
     elemen form dicek dulu, dan bagian yang tidak ada dilewati diam-diam. */
  function setValue(el, value) {
    if (el) el.value = value;
  }

  function setDisabled(el, disabled) {
    if (el) el.disabled = disabled;
  }

  function setHidden(el, hidden) {
    if (el) el.hidden = hidden;
  }

  function readText(el) {
    return el ? String(el.value).trim() : "";
  }

  /* Pasang listener hanya kalau elemennya ada — HTML yang lebih tua tidak
     punya tombol/field baru, dan addEventListener pada null akan melempar. */
  function on(el, event, handler) {
    if (el) el.addEventListener(event, handler);
  }

  function cacheDom() {
    // HTML lama (cache browser) belum punya wrapper grup — pakai grid lama
    // sebagai gantinya supaya dashboard tetap tampil.
    const groupsEl =
      document.getElementById("widget-groups") || document.getElementById("widget-grid");
    if (groupsEl && !groupsEl.classList.contains("widget-groups")) {
      groupsEl.classList.add("widget-groups");
    }
    ui.groups = groupsEl;
    ui.emptyHint = document.getElementById("empty-hint");
    ui.modal = document.getElementById("editor-modal");
    ui.form = document.getElementById("widget-form");
    ui.heading = document.getElementById("w-heading");
    ui.error = document.getElementById("w-error");

    ui.f = {
      type: document.getElementById("w-type"),
      title: document.getElementById("w-title"),
      group: document.getElementById("w-group"),
      groupList: document.getElementById("w-group-list"),
      topic: document.getElementById("w-topic"),
      subTopic: document.getElementById("w-subtopic"),
      mainTopicHint: document.getElementById("w-main-topic-hint"),
      path: document.getElementById("w-path"),
      originPath: document.getElementById("w-originpath"),
      originPathBlock: document.getElementById("w-originpath-block"),
      unit: document.getElementById("w-unit"),
      decimals: document.getElementById("w-decimals"),
      min: document.getElementById("w-min"),
      max: document.getElementById("w-max"),
      zones: document.getElementById("w-zones"),
      warn: document.getElementById("w-warn"),
      crit: document.getElementById("w-crit"),
      warnLow: document.getElementById("w-warnlow"),
      critLow: document.getElementById("w-critlow"),
      color: document.getElementById("w-color"),
      stale: document.getElementById("w-stale"),
      buttonFields: document.getElementById("button-fields"),
      pubTopic: document.getElementById("w-pubtopic"),
      pubSubTopic: document.getElementById("w-pubsubtopic"),
      payloadMode: document.getElementById("w-payloadmode"),
      payload: document.getElementById("w-payload"),
      payloadOn: document.getElementById("w-payloadon"),
      payloadOff: document.getElementById("w-payloadoff"),
      label: document.getElementById("w-label"),
      dataSection: document.getElementById("w-section-data"),
      dataTitle: document.getElementById("w-data-title"),
      dataNote: document.getElementById("w-data-note"),
      displaySection: document.getElementById("w-section-display"),
      zonesSection: document.getElementById("w-section-zones"),
      payloadBlock: document.getElementById("w-payload-block"),
      switchPayloadBlock: document.getElementById("w-switch-payload-block"),
    };

    /* Slider visual zona warna (trek + band warn/crit + handle tarik). */
    ui.z = {
      root: document.getElementById("w-zone-slider"),
      track: document.getElementById("w-zone-track"),
      ticks: document.getElementById("w-zone-ticks"),
      minLabel: document.getElementById("w-zone-min-label"),
      maxLabel: document.getElementById("w-zone-max-label"),
      bands: {
        critLow: document.getElementById("w-zb-critlow"),
        warnLow: document.getElementById("w-zb-warnlow"),
        warn: document.getElementById("w-zb-warn"),
        crit: document.getElementById("w-zb-crit"),
      },
      handles: {
        critLow: document.getElementById("w-zh-critlow"),
        warnLow: document.getElementById("w-zh-warnlow"),
        warn: document.getElementById("w-zh-warn"),
        crit: document.getElementById("w-zh-crit"),
      },
    };

    ui.b = {
      preset: document.getElementById("b-preset"),
      host: document.getElementById("b-host"),
      port: document.getElementById("b-port"),
      path: document.getElementById("b-path"),
      clientId: document.getElementById("b-clientid"),
      username: document.getElementById("b-username"),
      password: document.getElementById("b-password"),
      secure: document.getElementById("b-secure"),
      connect: document.getElementById("b-connect"),
      disconnect: document.getElementById("b-disconnect"),
      hint: document.getElementById("b-hint"),
      modal: document.getElementById("broker-modal"),
      body: document.getElementById("broker-body"),
      openBtn: document.getElementById("btn-broker-settings"),
      closeBtn: document.getElementById("broker-close"),
      backdrop: document.getElementById("broker-backdrop"),
    };

    ui.connPill = document.getElementById("conn-pill");
    ui.connDot = document.getElementById("conn-dot");
    ui.connLabel = document.getElementById("conn-label");
    ui.simPill = document.getElementById("sim-pill");

    /* Header: badge status firmware + marquee alarm/warning + Clear Alarm. */
    ui.fwStatusBadge = document.getElementById("fw-status-badge");
    ui.fwAlarmRow = document.getElementById("fw-alarm-row");
    ui.fwWarningRow = document.getElementById("fw-warning-row");
    ui.fwOkRow = document.getElementById("fw-ok-row");
    ui.fwAlarmText = document.getElementById("fw-alarm-text");
    ui.fwWarningText = document.getElementById("fw-warning-text");
    ui.fwClearAlarm = document.getElementById("btn-clear-alarm");

    ui.logPanel = document.getElementById("log-panel");
    ui.logList = document.getElementById("log-list");
    ui.logCount = document.getElementById("log-count");
    ui.toastStack = document.getElementById("toast-stack");
    ui.simToggle = document.getElementById("sim-toggle");
    ui.fileImport = document.getElementById("file-import");

    ui.dialog = document.getElementById("dialog-modal");
    ui.dlg = {
      title: document.getElementById("dlg-title"),
      message: document.getElementById("dlg-message"),
      inputBlock: document.getElementById("dlg-input-block"),
      inputLabel: document.getElementById("dlg-input-label"),
      input: document.getElementById("dlg-input"),
      input2Block: document.getElementById("dlg-input2-block"),
      input2Label: document.getElementById("dlg-input2-label"),
      input2: document.getElementById("dlg-input2"),
      error: document.getElementById("dlg-error"),
      cancel: document.getElementById("dlg-cancel"),
      confirm: document.getElementById("dlg-confirm"),
      backdrop: document.getElementById("dlg-backdrop"),
    };
  }

  /* ══ Render grid ═══════════════════════════════════════════ */

  function render() {
    cards.clear();
    if (!ui.groups) return;
    ui.groups.innerHTML = "";
    const byGroup = window.Store.widgetsByGroup(widgets, settings);
    window.Store.groupOrder(widgets, settings).forEach((name) => {
      const list = byGroup.get(name) || [];
      // Grup kosong tanpa nama tidak perlu ditampilkan.
      if (!name && !list.length) return;
      ui.groups.appendChild(buildGroupSection(name, list));
    });
    ui.emptyHint.hidden = widgets.length > 0;
    updateSimUi();
  }

  function buildGroupSection(name, list) {
    const section = document.createElement("section");
    section.className = "widget-group";
    section.dataset.group = name;
    const collapsed = settings.collapsedGroups.indexOf(name) >= 0;
    section.dataset.collapsed = collapsed ? "true" : "false";

    // Strip lampu status di atas tab grup: merah = alarm, kuning = warning,
    // hijau = normal — mengikuti widget paling parah di grup ini.
    const statusStrip = document.createElement("div");
    statusStrip.className = "group-status";
    statusStrip.innerHTML =
      '<span class="lamp lamp-crit" data-lamp="crit"><span class="lamp-circle"></span>Alarm</span>' +
      '<span class="lamp lamp-warn" data-lamp="warn"><span class="lamp-circle"></span>Warning</span>' +
      '<span class="lamp lamp-ok" data-lamp="ok"><span class="lamp-circle"></span>Normal</span>';
    updateGroupStatusStrip(statusStrip, list, name);
    section.appendChild(statusStrip);

    const title = name || window.AppConfig.UNGROUPED_TITLE;
    const desc = name ? window.Store.groupDesc(settings, name) : "";
    const head = document.createElement("header");
    head.className = "group-head";
    head.innerHTML =
      '<button class="group-toggle" type="button" data-act="group-toggle" aria-expanded="' +
      (collapsed ? "false" : "true") +
      '" title="Rapatkan / expand grup">&#9662;</button>' +
      '<div class="group-heading">' +
      '<h2 class="group-name">' + escapeHTML(title) + "</h2>" +
      (desc
        ? '<span class="group-desc" title="Deskripsi grup">' +
          escapeHTML(desc) +
          "</span>"
        : "") +
      "</div>" +
      '<span class="group-count">' + list.length + "</span>" +
      '<div class="group-tools">' +
      (name
        ? '<button class="btn-icon" type="button" data-act="group-edit" title="Ubah nama & deskripsi grup">&#9998;</button>' +
          '<button class="btn-icon" type="button" data-act="group-topic" title="Ubah main topic grup">&#8644;</button>' +
          '<button class="btn-icon danger" type="button" data-act="group-delete" title="Hapus grup">&#10005;</button>'
        : "") +
      "</div>";
    section.appendChild(head);

    const body = document.createElement("div");
    body.className = "group-body grid";
    list.forEach((widget) => {
      const card = window.Widgets.buildCard(widget);
      cards.set(widget.id, card);
      body.appendChild(card);
      window.Widgets.updateWidget(card, widget);
    });
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "group-empty";
      empty.textContent = "Belum ada widget di grup ini.";
      body.appendChild(empty);
    }
    section.appendChild(body);
    return section;
  }

  /* ── Lampu status grup ═════════════════════════════════════
     Merah/kuning/hijau di atas tab grup meniru widget paling parah:
     crit > warn > ok. Widget tanpa data tidak menyalakan lampu.
     Untuk grup firmware, status resmi dari payload `<root>/status`
     ikut dipertimbangkan — jadi ALARM/WARNING/NORMAL yang tampil di
     header juga terlihat di lampu grup. */
  const SEVERITY_RANK = { ok: 1, warn: 2, crit: 3 };

  function worstGroupSeverity(list, groupName) {
    let worst = null;
    list.forEach((widget) => {
      const s = window.Widgets.severityFor(widget);
      if (s === "unknown") return;
      if (!worst || SEVERITY_RANK[s] > SEVERITY_RANK[worst]) worst = s;
    });
    // Grup yang punya status firmware resmi ikut dipertimbangkan —
    // hanya kalau payload status grup itu benar-benar sudah diterima.
    if (groupName) {
      const fw = firmwareSeverity(groupName);
      if (fw !== "unknown" && (!worst || SEVERITY_RANK[fw] > SEVERITY_RANK[worst])) {
        worst = fw;
      }
    }
    return worst || "unknown";
  }

  /* Grup yang punya main topic (semua grup modern). Legacy root firmware
     tetap ikut dihitung lewat main topic grup itu sendiri. */
  function isFirmwareGroup(groupName) {
    return Boolean(window.Store.groupMainTopic(settings, groupName));
  }

  function updateGroupStatusStrip(strip, list, groupName) {
    if (!strip) return;
    const severity = worstGroupSeverity(list, groupName);
    strip.dataset.severity = severity;
    strip.querySelectorAll(".lamp").forEach((lamp) => {
      lamp.dataset.active = lamp.dataset.lamp === severity ? "true" : "false";
    });
  }

  /* Segarkan lampu status grup tempat widget ini berada. */
  function refreshGroupStatus(widget) {
    const name = widget.group || "";
    const section = Array.prototype.find.call(
      ui.groups.children || [],
      (el) => el.classList && el.classList.contains("widget-group") && el.dataset.group === name
    );
    if (!section) return;
    const strip = section.querySelector(".group-status");
    const list = widgets.filter((w) => (w.group || "") === name);
    updateGroupStatusStrip(strip, list, name);
  }

  /* ══ Aksi grup ══════════════════════════════════════════════ */

  function toggleGroup(section) {
    const name = section.dataset.group;
    const next = section.dataset.collapsed !== "true";
    section.dataset.collapsed = next ? "true" : "false";
    const btn = section.querySelector(".group-toggle");
    if (btn) btn.setAttribute("aria-expanded", next ? "false" : "true");
    settings.collapsedGroups = settings.collapsedGroups.filter((g) => g !== name);
    if (next) settings.collapsedGroups.push(name);
    saveSettingsAndPush();
  }

  /* Ubah nama + deskripsi grup dalam satu form. Deskripsi (nama tempat/
     posisi) tampil kecil di bawah nama grup; main topic tidak tampil. */
  async function editGroup(section) {
    const name = section.dataset.group;
    if (!name) return;
    const result = await askForm(
      "Ubah Grup",
      "Nama grup dan deskripsinya (nama tempat atau posisi).",
      [
        { key: "name", label: "Nama grup", value: name },
        {
          key: "desc",
          label: "Deskripsi (nama tempat/posisi)",
          value: window.Store.groupDesc(settings, name),
        },
      ],
      function (values) {
        const clean = String(values.name || "").trim();
        if (!clean) return "Nama grup tidak boleh kosong.";
        if (clean !== name && settings.groups.indexOf(clean) >= 0) {
          return "Sudah ada grup dengan nama \"" + clean + "\".";
        }
        return null;
      }
    );
    if (!result) return;
    const clean = String(result.name || "").trim();
    const desc = String(result.desc || "").trim();
    if (clean !== name) {
      settings.groups = settings.groups.map((g) => (g === name ? clean : g));
      settings.collapsedGroups = settings.collapsedGroups.map((g) => (g === name ? clean : g));
      widgets.forEach((w) => {
        if (w.group === name) w.group = clean;
      });
      // Main topic ikut pindah ke nama grup baru.
      window.Store.renameGroup(settings, name, clean);
      window.Store.resolveGroupTopics(widgets, settings);
      // Status firmware ikut pindah ke grup baru.
      const moved = firmwareStatusOf(name);
      firmwareStatusByGroup.delete(name);
      firmwareStatusByGroup.set(clean, moved);
    }
    window.Store.setGroupDesc(settings, clean, desc);
    saveWidgets();
    render();
    toast("Grup \"" + clean + "\" diperbarui.", "ok");
  }

  /* Ubah main topic satu grup. Semua widget di grup itu ikut berubah
     karena topic efektifnya = main topic grup + sub topic widget. */
  async function editGroupTopic(section) {
    const name = section.dataset.group;
    if (!name) return;
    const current = window.Store.groupMainTopic(settings, name);
    const count = widgets.filter((w) => w.group === name).length;
    const clean = await askText(
      "Main Topic Grup " + name,
      "Main topic untuk grup \"" + name + "\". Topic lengkap tiap widget = main topic + \"/\" + sub topic.",
      current,
      "Main topic",
      function (value) {
        if (!value) return "Main topic tidak boleh kosong.";
        if (/\s/.test(value)) return "Main topic tidak boleh mengandung spasi.";
        return null;
      }
    );
    if (clean === null) return;
    window.Store.setGroupTopic(settings, name, clean);
    window.Store.resolveGroupTopics(widgets, settings);
    saveWidgets();
    render();
    syncSubscriptions();
    toast(
      "Main topic " + name + " = " + clean + " (" + count + " widget ikut diperbarui).",
      "ok"
    );
  }

  async function deleteGroup(section) {
    const name = section.dataset.group;
    if (!name) return;
    const count = widgets.filter((w) => w.group === name).length;
    const question = count
      ? count + " widget di dalamnya akan pindah ke Tanpa Grup."
      : "Grup ini masih kosong.";
    const confirmed = await askConfirm(
      "Hapus Grup",
      question + " Hapus grup \"" + name + "\"?",
      "Hapus",
      true
    );
    if (!confirmed) return;
    widgets.forEach((w) => {
      if (w.group === name) w.group = "";
    });
    settings.groups = settings.groups.filter((g) => g !== name);
    settings.collapsedGroups = settings.collapsedGroups.filter((g) => g !== name);
    window.Store.removeGroup(settings, name);
    pruneFirmwareStatus();
    saveWidgets();
    render();
    toast("Grup dihapus.", "warn");
  }

  /* Buat grup baru. Return nama grup, atau null kalau dibatalkan. */
  async function promptNewGroup(seed) {
    const result = await askForm(
      "Grup Baru",
      "Nama grup dan deskripsinya (nama tempat atau posisi).",
      [
        { key: "name", label: "Nama grup", value: seed || "" },
        { key: "desc", label: "Deskripsi (nama tempat/posisi)", value: "" },
      ],
      function (values) {
        const clean = String(values.name || "").trim();
        if (!clean) return "Nama grup tidak boleh kosong.";
        if (settings.groups.indexOf(clean) >= 0) {
          return "Grup \"" + clean + "\" sudah ada.";
        }
        return null;
      }
    );
    if (!result) return null;
    const name = String(result.name || "").trim();
    const desc = String(result.desc || "").trim();
    window.Store.addGroup(settings, name);
    window.Store.setGroupDesc(settings, name, desc);
    // Main topic awal mengikuti pola template: hydro/<nama grup>.
    if (!window.Store.groupMainTopic(settings, name)) {
      window.Store.setGroupTopic(settings, name, defaultMainTopic(name));
    }
    saveSettingsAndPush();
    refreshGroupList();
    render();
    return name;
  }

  /* Main topic default untuk grup baru. Polanya mengikuti firmware:
     root broker + segment perangkat, yaitu
     "<MQTT_TOPIC_ROOT>/<nama grup>". Jadi grup "HYDRO2" ->
     "hydro/hydro-test893h/HYDRO2", bentuk yang sama dengan
     root firmware "hydro/hydro-test893h/HYDRO1_OECF". */
  function defaultMainTopic(group) {
    const name = String(group || "").trim().replace(/\s+/g, "-");
    if (!name) return window.AppConfig.DEFAULT_TOPIC;
    return window.AppConfig.FIRMWARE_TOPIC_ROOT + "/" + name;
  }

  /* Isi daftar pilihan grup di form editor. */
  function refreshGroupList() {
    const list = ui.f.groupList;
    if (!list) return;
    list.innerHTML = "";
    settings.groups.forEach((name) => {
      const option = document.createElement("option");
      option.value = name;
      list.appendChild(option);
    });
  }

  function refreshCard(widget) {
    const card = cards.get(widget.id);
    if (!card) return;
    const now = Date.now();
    const last = lastRenderAt.get(widget.id) || 0;
    if (now - last < UI_UPDATE_THROTTLE_MS) {
      clearTimeout(refreshCard._timers[widget.id]);
      refreshCard._timers[widget.id] = setTimeout(() => {
        lastRenderAt.set(widget.id, Date.now());
        window.Widgets.updateWidget(card, widget);
        refreshGroupStatus(widget);
      }, UI_UPDATE_THROTTLE_MS);
      return;
    }
    lastRenderAt.set(widget.id, now);
    window.Widgets.updateWidget(card, widget);
    refreshGroupStatus(widget);
  }
  refreshCard._timers = {};

  /* Simpan widget + settings sekaligus. Snapshot server memuat keduanya,
     jadi setiap perubahan widget ikut menyimpan state settings terbaru
     (grup, main topic, deskripsi, flag migrasi). */
  function saveWidgets() {
    window.Store.saveWidgets(widgets);
    window.Store.saveSettings(settings);
    scheduleServerSave();
  }

  /* Simpan settings + broker + widget sekaligus ke server. Dipakai
     untuk perubahan yang tidak menyentuh daftar widget (grup, topic,
     deskripsi, mode demo, broker). */
  function saveSettingsAndPush() {
    window.Store.saveSettings(settings);
    scheduleServerSave();
  }

  /* ══ Propagasi ambang ke ESP32 ══════════════════════════════
     Widget sensor (pH, TDS, suhu, level air) menyimpan zonanya di
     localStorage, lalu ambang itu diteruskan ke firmware lewat
     `<main topic grup>/cmd/thresholds`. Firmware memvalidasi, menyimpan
     ke NVS, dan memakai nilainya untuk alarm, status, tampilan, serta
     dosing otomatis.

     Payload selalu berisi keempat sensor sekaligus — firmware menyimpan
     ambang sebagai satu set, jadi sebagian sensor tidak boleh hilang
     dari payload. Sensor yang widgetnya tidak ada atau zonanya belum
     lengkap memakai ambang default (sama dengan fallback config.h). */

  /* Ambang satu sensor: dari zona widget di grup yang sama, atau default.
     `group` dipakai untuk memilih widget sensor yang benar — tiap panel
     punya ambang sendiri, jadi widget dari panel lain tidak boleh
     dipakai sebagai pengganti (nilainya berbeda per perangkat). */
  function thresholdForSensor(key, group) {
    const mapping = window.AppConfig.GH_THRESHOLD_SENSORS || {};
    const defaults = window.AppConfig.GH_THRESHOLD_DEFAULTS[key];
    const path = Object.keys(mapping).find((p) => mapping[p] === key);
    if (!path || !defaults) return {};

    const candidates = widgets.filter((w) => w.path === path && w.zones);
    const inGroup = candidates.filter((w) => (w.group || "") === (group || ""));
    /* Widget tanpa `group` hanya ada di layout legacy satu panel. Kalau
       tidak ada satu pun widget tanpa group, panel ini benar-benar punya
       zona sendiri dan tidak boleh memakai zona panel lain. */
    const legacy = candidates.filter((w) => !w.group);
    const widget = inGroup[0] || legacy[0];
    const zones = widget && widget.zones ? widget.zones : null;

    const out = {};
    const copyPair = function (upper, lower) {
      const u = zones ? zones[upper] : undefined;
      const l = zones ? zones[lower] : undefined;
      if (Number.isFinite(u) && Number.isFinite(l)) {
        out[upper] = u;
        out[lower] = l;
        return;
      }
      if (Number.isFinite(defaults[upper]) && Number.isFinite(defaults[lower])) {
        out[upper] = defaults[upper];
        out[lower] = defaults[lower];
      }
    };
    copyPair("warn", "crit");
    copyPair("warnLow", "critLow");

    /* Firmware menolak payload kalau batas bawah >= batas atas.
       Pair bawah bisa berasal dari default sementara pair atas diisi
       manual, jadi batas bawah diturunkan sedikit di bawah warn. */
    if (Number.isFinite(out.warn) && Number.isFinite(out.warnLow) &&
        out.warnLow >= out.warn) {
      const step = Math.max(Math.abs(out.warn) * 0.01, 0.01);
      out.warnLow = Math.max(out.warn - step, 0);
      if (Number.isFinite(out.critLow)) {
        out.critLow = Math.max(out.warnLow - step, 0);
      }
    }
    return out;
  }

  /* Payload lengkap keempat sensor. */
  function buildThresholdPayload(group) {
    const payload = {};
    Object.keys(window.AppConfig.GH_THRESHOLD_DEFAULTS || {}).forEach((key) => {
      payload[key] = thresholdForSensor(key, group);
    });
    return payload;
  }

  /* Topic perintah ambang: main topic grup + "/cmd/thresholds".
     Grup tanpa main topic (layout lama) jatuh ke root firmware lama. */
  function thresholdTopic(group) {
    const main = group ? window.Store.groupMainTopic(settings, group) : "";
    const root = main || window.AppConfig.FIRMWARE_ROOT;
    return window.Store.joinTopic(root, window.AppConfig.GH_SUB_THRESHOLDS);
  }

  /* Kirim ambang ke firmware. Return true kalau payload terkirim. */
  function publishThresholds(group) {
    const topic = thresholdTopic(group);
    const payload = buildThresholdPayload(group);

    if (settings.simMode) {
      addLog("out", topic, JSON.stringify(payload) + "  (mode demo → tidak dikirim)");
      return false;
    }

    if (!window.MqttClient.isConnected()) {
      addLog("err", topic, "Publish dilewati — broker offline");
      toast("Broker offline: ambang tidak dikirim ke ESP32.", "err");
      return false;
    }

    const sent = window.MqttClient.publish(topic, payload);
    if (sent) {
      addLog("out", topic, JSON.stringify(payload));
      toast("Ambang dikirim ke ESP32, menunggu konfirmasi…", "ok");
    } else {
      toast("Gagal mengirim ambang ke ESP32.", "err");
    }
    return sent;
  }

  /* ══ Pipeline nilai ════════════════════════════════════════ */

  function applyToWidget(widget, data, isJson) {
    widget.lastSeen = Date.now();

    if (!isJson) {
      // Payload bukan JSON: nilai dipakai apa adanya (widget text tetap bisa).
      widget.lastValue = typeof data === "string" ? data : data;
      widget.state = widget.type === "text" ? "ok" : "error";
      return;
    }

    // Tombol kontrol tanpa path tidak membaca data apa pun.
    if (widget.type === "button" && !widget.path) {
      widget.lastValue = undefined;
      widget.state = "no-data";
      return;
    }

    /* Widget system consolidated: nilainya bukan satu field, tapi
       gabungan payload `status` + topik `availability` — diisi lewat
       updateSystemWidgets(). */
    if (widget.type === "system") {
      widget.lastValue = undefined;
      widget.state = "ok";
      return;
    }

    const result = window.Widgets.extractValue(data, widget.path);
    if (!result.found) {
      widget.lastValue = undefined;
      widget.state = "no-data";
      return;
    }
    widget.lastValue = result.value;
    if (widget.type === "switch") {
      // Switch mode operasi: nilainya string mode ("MANUAL"/"AUTO") dari
      // payload status firmware — bukan boolean. Switch pompa tetap
      // boolean (true/false di payload telemetry).
      if (widget.modeSwitch) {
        widget.switchOn = isManualMode(widget, result.value);
      } else {
        widget.switchOn = window.Widgets.isTruthyState(result.value);
      }
      widget.state = "ok";
      applyOrigin(widget, data);
      return;
    }
    if (
      widget.type !== "text" &&
      widget.type !== "button" &&
      !window.Widgets.isNumeric(result.value)
    ) {
      widget.state = "error";
    } else {
      widget.state = "ok";
    }
  }

  /* Switch mode operasi aktif kalau nilai status sama dengan
     switchOnValue ("MANUAL"). Nilai lain dianggap AUTO. */
  function isManualMode(widget, value) {
    if (value === undefined || value === null) return false;
    const onValue = String(widget.switchOnValue || "MANUAL").trim().toUpperCase();
    return String(value).trim().toUpperCase() === onValue;
  }

  /* Widget switch punya dua sumber data: boolean state (widget.path) dan
     objek asal instruksi {origin, reason} (widget.originPath). */
  function applyOrigin(widget, data) {
    if (widget.type !== "switch" || !widget.originPath) {
      widget.origin = "";
      widget.reason = "";
      return;
    }
    const o = window.Widgets.extractValue(data, widget.originPath);
    if (o.found && o.value && typeof o.value === "object") {
      widget.origin = String(o.value.origin || "");
      widget.reason = String(o.value.reason || "");
    } else {
      widget.origin = "";
      widget.reason = "";
    }
  }

  /* ══ Status firmware (sumber tunggal header) ════════════════
     Payload `<root>/status` adalah sumber resmi status perangkat:
     field `status` berisi NORMAL / WARNING / ALARM, `mode` berisi
     AUTO / MANUAL, plus uptime, rssi, dan SSID. Topic
     `<root>/availability` berisi "online"/"offline" polos.

     Nilai ini dipakai untuk:
       - badge status di header,
       - marquee alarm / warning,
       - widget "system" multi-baris,
       - lampu status grup. */

  function firmwareTopicSet(sub) {
    const set = new Set();
    (settings.groups || []).forEach(function (group) {
      const main = window.Store.groupMainTopic(settings, group);
      if (main) set.add(main + "/" + sub);
    });
    set.add(window.AppConfig.FIRMWARE_ROOT + "/" + sub);
    return set;
  }

  /* Grup asal sebuah topic: main topic grup yang paling panjang cocok
     dengan awal topic. Dipakai untuk status firmware ke grup yang
     benar — tanpa ini, status PANEL1 bisa menimpa PANEL2.
     Logikanya ada di Store supaya bisa diuji terpisah. */
  function groupOfTopic(topic) {
    return window.Store.groupOfTopic(settings, topic);
  }

  function applyFirmwareStatus(data, isJson, group) {
    if (!isJson || !data || typeof data !== "object") return;
    const status = firmwareStatusOf(group);
    status.lastSeen = Date.now();

    const state = String(data.status || "").trim().toUpperCase();
    if (state) status.status = state;
    const mode = String(data.mode || "").trim().toUpperCase();
    if (mode) status.mode = mode;

    status.alarm = data.alarm === true;
    status.alarmLatched = data.alarmLatched === true;
    status.warningCount = Number(data.warningCount) || 0;
    status.alarmReason = String(data.alarmReason || "");
    status.warningReason = String(data.warningReason || "");
    if (data.uptime !== undefined && data.uptime !== null) {
      status.uptime = Number(data.uptime) || 0;
    }
    if (data.rssi !== undefined && data.rssi !== null) {
      status.rssi = Number(data.rssi);
    }
    if (data.ssid !== undefined && data.ssid !== null) {
      status.ssid = String(data.ssid).trim();
    }

    updateFirmwareHeader();
    updateSystemWidgets();
    refreshAllGroupStrips();
  }

  function applyFirmwareAvailability(payloadText, group) {
    const raw = String(payloadText || "").trim().toLowerCase();
    if (raw !== "online" && raw !== "offline") return;
    const status = firmwareStatusOf(group);
    status.availability = raw;
    status.lastSeen = Date.now();
    updateSystemWidgets();
    refreshAllGroupStrips();
  }

  /* Badge + marquee header mengikuti status resmi firmware. Header
     bersifat agregat: badge menunjukkan panel terburuk, marquee
     menampilkan panel yang bermasalah — jadi status tiap panel tetap
     terisolasi, hanya tampilannya yang diringkas. */
  function updateFirmwareHeader() {
    const groups = (settings.groups || []).filter((g) => firmwareStatusOf(g).lastSeen);
    const worst = aggregateFirmwareStatus(groups);

    if (ui.fwStatusBadge) {
      ui.fwStatusBadge.dataset.severity = worst.severity;
      ui.fwStatusBadge.textContent = worst.status || "UNKNOWN";
    }

    const hasAlarm = worst.alarm;
    const hasWarning = !hasAlarm && worst.warning;

    setHidden(ui.fwAlarmRow, !hasAlarm);
    setHidden(ui.fwWarningRow, !hasWarning);
    setHidden(ui.fwOkRow, hasAlarm || hasWarning);

    if (ui.fwAlarmText) {
      ui.fwAlarmText.textContent = worst.alarmText;
    }
    if (ui.fwWarningText) {
      ui.fwWarningText.textContent = worst.warningText;
    }
  }

  /* Agregasi status beberapa grup: panel terburuk yang menentukan
     badge, tapi pesan alarm/warning menyebut panel mana penyebabnya. */
  function aggregateFirmwareStatus(groups) {
    const out = {
      status: "UNKNOWN",
      severity: "unknown",
      alarm: false,
      warning: false,
      alarmText: "",
      warningText: "",
    };
    let rank = 0;
    const rankOf = { ok: 1, warn: 2, crit: 3 };

    groups.forEach(function (group) {
      const st = firmwareStatusOf(group);
      if (!st.lastSeen) return;
      const sev = firmwareSeverity(group);
      const severityRank = rankOf[sev] || 0;
      const isAlarm = st.alarm || st.alarmLatched || st.status === "ALARM";
      const isWarning =
        !isAlarm && (st.status === "WARNING" || st.warningCount > 0);

      if (isAlarm) {
        out.alarm = true;
        if (!out.alarmText) {
          out.alarmText =
            "[" + group + "] " + (st.alarmReason || "Alarm aktif — penyebab tidak dilaporkan firmware.");
        }
      } else if (isWarning && !out.warning) {
        out.warning = true;
        out.warningText =
          "[" + group + "] " + (st.warningReason || "Peringatan aktif — penyebab tidak dilaporkan firmware.");
      }

      if (severityRank > rank) {
        rank = severityRank;
        out.severity = sev;
        out.status = st.status || "UNKNOWN";
      }
    });

    if (!out.alarm && !out.warning) {
      out.severity = rank ? "ok" : "unknown";
      out.status = rank ? "NORMAL" : "UNKNOWN";
    }
    return out;
  }

  /* Severity resmi firmware mengikuti mapping di config.js, untuk satu
     grup. Grup tanpa payload status = unknown (tidak menyalakan lampu). */
  function firmwareSeverity(group) {
    const st = firmwareStatusOf(group);
    if (!st.lastSeen) return "unknown";
    const map = window.AppConfig.FIRMWARE_STATUS_SEVERITY || {};
    return map[st.status] || "unknown";
  }

  /* Widget system consolidated: uptime / sinyal / SSID dari status,
     koneksi dari availability — status milik grup widget itu sendiri. */
  function updateSystemWidgets() {
    widgets.forEach(function (widget) {
      if (widget.type !== "system") return;
      if (!widget.systemData) {
        widget.systemData = { uptime: undefined, rssi: undefined, ssid: "", availability: "" };
      }
      const status = firmwareStatusOf(widget.group);
      widget.systemData.uptime = status.uptime;
      widget.systemData.rssi = status.rssi;
      widget.systemData.ssid = status.ssid;
      widget.systemData.availability = status.availability;
      refreshCard(widget);
    });
  }

  function refreshAllGroupStrips() {
    if (!ui.groups) return;
    Array.prototype.forEach.call(ui.groups.children, function (section) {
      if (!section.classList || !section.classList.contains("widget-group")) return;
      const name = section.dataset.group || "";
      const list = widgets.filter(function (w) { return (w.group || "") === name; });
      updateGroupStatusStrip(section.querySelector(".group-status"), list, name);
    });
  }

  function handleMessage(topic, payloadText) {
    addLog("in", topic, payloadText);
    if (settings.simMode) return; // mode demo menguasai tampilan

    // Balasan perintah firmware (hydro/<grup>/event/cmd) — di luar subtree
    // cmd/ supaya tidak dipantulkan balik ke firmware.
    if (/\/event\/cmd$/.test(topic)) {
      handleCommandAck(topic, payloadText);
      return;
    }

    const parsed = window.Widgets.parsePayload(payloadText);

    /* Status & availability firmware — dibaca terpisah karena widget
       system memakai dua topik sekaligus, dan mode switch juga membaca
       field `mode` dari topic yang sama. Grup asal ditentukan dari
       source topic, jadi status tiap panel tidak saling menimpa. */
    const sourceGroup = groupOfTopic(topic);
    if (firmwareTopicSet(window.AppConfig.GH_SUB_STATUS).has(topic)) {
      applyFirmwareStatus(parsed.data, parsed.ok, sourceGroup);
    }
    if (firmwareTopicSet(window.AppConfig.GH_SUB_AVAILABILITY).has(topic)) {
      applyFirmwareAvailability(payloadText, sourceGroup);
    }

    widgets.forEach((widget) => {
      if (!widget.topic) return;
      if (!window.MqttClient.matchTopic(widget.topic, topic)) return;
      applyToWidget(widget, parsed.data, parsed.ok);
      refreshCard(widget);
    });

    /* Topic state pompa firmware (`<root>/pump/<id>/state`, retained
       "ON"/"OFF") — sumber status switch pompa yang paling akurat,
       karena payload telemetry bisa belum pernah tiba. */
    widgets.forEach((widget) => {
      if (widget.type !== "switch" || !widget.stateTopic) return;
      if (!window.MqttClient.matchTopic(widget.stateTopic, topic)) return;
      applyPumpState(widget, payloadText);
      refreshCard(widget);
    });
  }

  /* Payload state pompa firmware = teks polos "ON" / "OFF".
     Nilai ini yang ditampilkan pada switch, apa pun isi telemetry. */
  function applyPumpState(widget, payloadText) {
    const raw = String(payloadText || "").trim().toUpperCase();
    widget.lastSeen = Date.now();
    if (raw !== "ON" && raw !== "OFF") {
      widget.state = "no-data";
      return;
    }
    widget.lastValue = raw;
    widget.switchOn = raw === "ON";
    widget.state = "ok";
  }

  /* Balasan perintah: ok=false → toast penolakan + kembalikan switch
     yang sudah tampil ON secara optimistis. Mode operasi tidak diubah —
     mode dibaca dari payload status.

     Balasan datang per grup (hydro/<grup>/event/cmd) dan sub-topik
     perintah pompa identik di semua grup ("cmd/pump/ph_up"), jadi
     rollback harus dicocokkan ke grup asal balasan — kalau tidak,
     penolakan di GH1 ikut mematikan switch pH Up GH2/GH3/GH4. */
  function handleCommandAck(topic, payloadText) {
    const ack = window.Widgets.parsePayload(payloadText);
    if (!ack.ok || !ack.data || typeof ack.data !== "object") return;
    const result = ack.data;

    // Konfirmasi ambang: firmware sudah menyimpan ambang baru ke NVS
    // dan langsung mengevaluasi ulang alarm.
    if (String(result.target || "") === "thresholds") {
      if (result.ok === false) {
        toast("Ambah ditolak oleh ESP32 — " + (result.reason || "tidak diketahui"), "err");
      } else {
        toast("Ambah disimpan ESP32 dan alarm dievaluasi ulang.", "ok");
      }
      return;
    }

    if (result.ok !== false) return;

    toast("Perintah ditolak — " + (result.reason || "tidak diketahui"), "err");

    const target = String(result.target || "");
    if (!target) return;
    const ackMain = String(topic).replace(/\/event\/cmd$/, "");

    widgets.forEach((widget) => {
      if (widget.type !== "switch") return;
      const groupMain = widget.group
        ? window.Store.groupMainTopic(settings, widget.group)
        : "";
      if (groupMain) {
        // Widget milik grup: grupnya harus grup asal balasan.
        if (groupMain !== ackMain) return;
        const pub = String(widget.pubSubTopic || "");
        if (!(pub === "cmd/" + target || pub.endsWith("/" + target))) return;
      } else {
        // Tanpa grup: cocokkan topic publish lengkap.
        if (String(widget.pubTopic || "") !== ackMain + "/cmd/" + target) return;
      }
      // Switch mode operasi TIDAK diubah — mode aktual hanya sah dari
      // field `mode` pada payload status. Jadi perintah mode yang
      // ditolak hanya menampilkan toast.
      if (widget.modeSwitch === true) return;
      widget.switchOn = false;
      widget.lastValue = false;
      refreshCard(widget);
    });
  }

  /* Mode demo: tiap grup GH disimulasikan pada topic-nya sendiri, jadi
     widget hanya diperbarui dari payload grupnya — bukan semua widget
     ikut berubah nilai seperti sebelumnya. Ekstraksi nilai memakai
     applyToWidget() yang sama dengan jalur MQTT, supaya simulator dan
     broker tidak bisa berbeda perilaku. */
  function handleSimTick(payload, topic) {
    addLog("in", topic || window.Simulator.topic(), JSON.stringify(payload));
    const isJson = typeof payload !== "string";

    /* Sumber status & availability ikut mengisi header + widget system,
       supaya mode demo menampilkan bentuk yang sama dengan broker.
       Routing status memakai grup asal topic, sama seperti jalur MQTT. */
    if (topic && firmwareTopicSet(window.AppConfig.GH_SUB_STATUS).has(topic)) {
      applyFirmwareStatus(payload, isJson, groupOfTopic(topic));
    }
    if (topic && firmwareTopicSet(window.AppConfig.GH_SUB_AVAILABILITY).has(topic)) {
      applyFirmwareAvailability(payload, groupOfTopic(topic));
    }

    widgets.forEach((widget) => {
      if (!widget.topic) return;
      if (topic && !window.MqttClient.matchTopic(widget.topic, topic)) return;
      applyToWidget(widget, payload, isJson);
      refreshCard(widget);
    });
  }

  /* Sumber simulasi = satu set per grup: telemetry, status, dan
     availability, masing-masing dengan bentuk payload yang berbeda
     (sama seperti firmware). Sumber per-widget.topic tidak bisa dipakai:
     widget status & availability akan ikut menerima payload telemetry. */
  function syncSimSources() {
    const sources = [];
    const seen = new Set();
    const indexOf = {};
    (settings.groups || []).forEach((group, i) => {
      indexOf[group] = i;
    });

    const groups = [];
    widgets.forEach((widget) => {
      if (!widget.group) return;
      if (groups.indexOf(widget.group) < 0) groups.push(widget.group);
    });

    groups.forEach((group) => {
      const main = window.Store.groupMainTopic(settings, group);
      if (!main) return;
      const index = indexOf[group] !== undefined ? indexOf[group] : sources.length;
      [
        ["telemetry", main + "/" + window.AppConfig.GH_SUB_TELEMETRY],
        ["status", main + "/" + window.AppConfig.GH_SUB_STATUS],
        ["availability", main + "/" + window.AppConfig.GH_SUB_AVAILABILITY],
      ].forEach((pair) => {
        const kind = pair[0];
        const topic = pair[1];
        if (seen.has(topic)) return;
        seen.add(topic);
        sources.push({
          topic: topic,
          kind: kind,
          group: group,
          index: index,
          label: group,
        });
      });
    });

    // Widget tanpa grup (layout lama) tetap disimulasikan pada topic-nya.
    widgets.forEach((widget) => {
      if (widget.type === "button") return;
      if (!widget.topic || seen.has(widget.topic)) return;
      seen.add(widget.topic);
      sources.push({
        topic: widget.topic,
        kind: "telemetry",
        group: widget.group || "",
        index: sources.length,
        label: widget.group || "ESP32",
      });
    });

    window.Simulator.setSources(sources);
  }

  /* ══ Staleness ═════════════════════════════════════════════ */

  function startStaleTimer() {
    setInterval(function () {
      const now = Date.now();
      widgets.forEach((widget) => {
        const previous = widget.state;
        if (!widget.lastSeen) {
          if (widget.state !== "no-data") {
            widget.state = "no-data";
            refreshCard(widget);
          }
          return;
        }
        if (now - widget.lastSeen > widget.staleMs) {
          if (widget.state !== "stale") {
            widget.state = "stale";
            refreshCard(widget);
          }
        } else if (widget.state === "stale") {
          widget.state = "ok";
          refreshCard(widget);
        }
        if (previous !== widget.state) refreshCard(widget);
      });
    }, STALE_CHECK_INTERVAL);
  }

  /* ══ Editor ════════════════════════════════════════════════ */

  function openEditor(id) {
    editingId = id || null;
    const widget = id ? widgets.find((w) => w.id === id) : null;

    ui.heading.textContent = widget ? "Edit Widget" : "Tambah Widget";
    ui.error.hidden = true;
    setHidden(document.getElementById("w-delete"), !widget);

    setValue(ui.f.type, widget ? widget.type : "gauge");
    setValue(ui.f.title, widget ? widget.title : "");
    setValue(ui.f.group, widget ? widget.group : "");
    refreshGroupList();
    setValue(ui.f.topic, widget ? widget.topic : DEFAULT_TOPIC);
    setValue(ui.f.path, widget ? widget.path : "");
    setValue(ui.f.originPath, widget ? widget.originPath : "");
    setValue(ui.f.unit, widget ? widget.unit : "");
    setValue(ui.f.decimals, widget ? widget.decimals : 1);
    setValue(ui.f.min, widget ? widget.min : 0);
    setValue(ui.f.max, widget ? widget.max : 100);
    setValue(ui.f.color, widget ? widget.color : "#2DD4BF");
    setValue(ui.f.stale, widget ? widget.staleMs : 30000);

    const zones = widget && widget.zones ? widget.zones : null;
    if (ui.f.zones) ui.f.zones.checked = Boolean(zones);
    setValue(ui.f.warn, zones && zones.warn !== undefined ? zones.warn : "");
    setValue(ui.f.crit, zones && zones.crit !== undefined ? zones.crit : "");
    setValue(ui.f.warnLow, zones && zones.warnLow !== undefined ? zones.warnLow : "");
    setValue(ui.f.critLow, zones && zones.critLow !== undefined ? zones.critLow : "");
    setDisabled(ui.f.warn, !zones);
    setDisabled(ui.f.crit, !zones);
    setDisabled(ui.f.warnLow, !zones);
    setDisabled(ui.f.critLow, !zones);

    setValue(ui.f.pubTopic, widget ? widget.pubTopic : DEFAULT_CMD_TOPIC);
    setValue(ui.f.pubSubTopic, widget ? widget.pubSubTopic : window.AppConfig.GH_SUB_CMD);
    setValue(ui.f.payloadMode, widget ? widget.payloadMode : "fixed");
    setValue(ui.f.payload, widget ? widget.pubPayload : '{"device":"ESP32","cmd":"ON"}');
    setValue(ui.f.payloadOn, widget ? widget.pubPayloadOn : '{"device":"ESP32","cmd":"ON"}');
    setValue(ui.f.payloadOff, widget ? widget.pubPayloadOff : '{"device":"ESP32","cmd":"OFF"}');
    setValue(ui.f.label, widget ? widget.label : "");

    // Widget bergrup selalu terikat ke main topic grup — yang diedit hanya
    // sub topic; topic lengkap berasal dari main topic grup.
    const groupName = widget ? widget.group : "";
    const mainTopic = groupName ? effectiveMainTopic(groupName) : "";
    let sub = widget && widget.subTopic ? widget.subTopic : "";
    let pubSub = widget && widget.pubSubTopic ? widget.pubSubTopic : "";
    if (widget && widget.group && !widget.groupTopic) {
      // Widget lama bergrup dengan topic mandiri: pecah jadi sub topic
      // supaya topic lengkapnya tidak berubah saat disimpan.
      if (widget.topic && !sub) sub = tailAfterMain(widget.topic, mainTopic);
      if (widget.pubTopic && !pubSub) pubSub = tailAfterMain(widget.pubTopic, mainTopic);
    }
    setValue(ui.f.subTopic, sub || window.AppConfig.GH_SUB_TELEMETRY);
    if (pubSub) setValue(ui.f.pubSubTopic, pubSub);
    syncGroupTopicMode(mainTopic);

    syncFormForType();
    renderZoneSlider();
    ui.modal.hidden = false;
    setTimeout(() => ui.f.title.focus(), 30);
  }

  /* Ekor topic lengkap setelah main topic grup — untuk memecah topic
     mandiri widget lama menjadi sub topic. */
  function tailAfterMain(topic, main) {
    const full = String(topic || "").trim();
    const head = main ? window.Store.joinTopic(main, "") : "";
    if (head && full.startsWith(head)) return full.slice(head.length).replace(/^\/+/, "");
    return full;
  }

  function closeEditor() {
    ui.modal.hidden = true;
    editingId = null;
    pendingButton = null;
  }

  /* Main topic efektif sebuah grup.
     Grup yang sudah terdaftar memakai main topic yang disimpan; grup yang
     baru diketik di editor belum terdaftar, jadi main topic default
     "hydro/<nama>" dipakai dan disimpan saat widget disimpan. */
  function effectiveMainTopic(group) {
    const known = window.Store.groupMainTopic(settings, group);
    if (known) return known;
    if (group && settings.groups.indexOf(group) < 0) return defaultMainTopic(group);
    return "";
  }

  /* Tampilan form mengikuti mode main topic grup.
     Widget yang punya grup selalu terikat: field "Topic MQTT" jadi hasil
     turunan (tidak bisa diedit) dan sub topic yang bisa diedit — sesuai
     kebutuhan "main topic cukup diubah satu kali di header grup".
     Widget tanpa grup memakai topic bebas. */
  function syncGroupTopicMode(mainTopic) {
    const inherit = Boolean(readText(ui.f.group));
    const subBlock = document.getElementById("w-subtopic-block");
    const pubSubBlock = document.getElementById("w-pubsubtopic-block");
    setHidden(subBlock, !inherit);
    setHidden(pubSubBlock, !inherit);
    setDisabled(ui.f.topic, inherit);
    setDisabled(ui.f.pubTopic, inherit);
    const group = readText(ui.f.group);
    const main = mainTopic || effectiveMainTopic(group);
    if (ui.f.mainTopicHint) {
      ui.f.mainTopicHint.textContent = main
        ? "Main topic grup: " + main
        : "Grup ini belum punya main topic — ubah dari header grup.";
    }
    if (inherit) {
      const sub = readText(ui.f.subTopic);
      setValue(ui.f.topic, window.Store.joinTopic(main, sub));
      const pubSub = readText(ui.f.pubSubTopic);
      setValue(ui.f.pubTopic, window.Store.joinTopic(main, pubSub));
    }
  }

  /* ══ Slider visual zona warna ═══════════════════════════════
     Trek horizontal min→max dengan band warna warn (kuning) dan crit
     (merah) di sisi kanan (batas ≥) dan kiri (batas ≤), plus handle
     yang bisa ditarik. Sinkron dua arah dengan kolom angka di bawahnya. */

  const ZONE_COLORS = { ok: "#2DD4BF", warn: "#FBBF24", crit: "#F87171" };

  function zoneInput(bound) {
    return { warn: ui.f.warn, crit: ui.f.crit, warnLow: ui.f.warnLow, critLow: ui.f.critLow }[bound];
  }

  function zoneValue(bound) {
    const el = zoneInput(bound);
    if (!el) return null;
    const n = Number(String(el.value).trim());
    return Number.isFinite(n) ? n : null;
  }

  /* Rentang trek mengikuti kolom Min/Max di form. */
  function zoneRange() {
    const min = Number(ui.f.min.value);
    const max = Number(ui.f.max.value);
    if (Number.isFinite(min) && Number.isFinite(max) && max > min) {
      return { lo: min, hi: max };
    }
    return { lo: 0, hi: 100 };
  }

  function formatZoneValue(v) {
    return String(Math.round(v * 100) / 100);
  }

  let lastZoneTickKey = null;

  /* Langkah "cantik" terkecil (deret 1-2-5) agar jumlah tick ≤ maxTicks. */
  function zoneNiceStep(span, maxTicks) {
    const series = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
    for (let i = 0; i < series.length; i++) {
      if (span / series[i] <= maxTicks) return series[i];
    }
    return series[series.length - 1];
  }

  /* Garis minor (per langkah kecil, kelipatan 0.1 bila rentang memungkinkan)
     dan angka pada garis mayor agar skala mudah dibaca. */
  function buildZoneTicks(lo, hi) {
    const z = ui.z;
    if (!z || !z.ticks) return;
    const span = hi - lo;
    if (!(span > 0)) {
      z.ticks.innerHTML = "";
      return;
    }
    const minor = zoneNiceStep(span, 100);
    const major = zoneNiceStep(span, 10);
    const nMinor = Math.max(1, Math.round(span / minor));
    const perMajor = Math.max(1, Math.round(major / minor));
    const frag = document.createDocumentFragment();
    for (let i = 0; i <= nMinor; i++) {
      const p = (i / nMinor) * 100;
      const isMajor = i % perMajor === 0;
      const tick = document.createElement("i");
      tick.className = isMajor ? "zone-tick zone-tick-major" : "zone-tick";
      tick.style.left = p + "%";
      frag.appendChild(tick);
      if (isMajor) {
        const label = document.createElement("span");
        label.className = "zone-tick-label";
        if (i === 0) label.classList.add("zone-tick-label-start");
        else if (i === nMinor) label.classList.add("zone-tick-label-end");
        label.textContent = formatZoneValue(lo + i * minor);
        label.style.left = p + "%";
        frag.appendChild(label);
      }
    }
    z.ticks.innerHTML = "";
    z.ticks.appendChild(frag);
  }

  function renderZoneSlider() {
    const z = ui.z;
    if (!z || !z.root) return;
    const enabled = Boolean(ui.f.zones && ui.f.zones.checked);
    setHidden(z.root, !enabled);
    if (!enabled) return;

    const { lo, hi } = zoneRange();
    const span = hi - lo || 1;
    const pct = function (v) {
      return Math.min(100, Math.max(0, ((v - lo) / span) * 100));
    };
    const clamp = function (v) {
      return Math.min(hi, Math.max(lo, v));
    };

    if (z.minLabel) z.minLabel.textContent = String(lo);
    if (z.maxLabel) z.maxLabel.textContent = String(hi);

    // Garis & angka step dibangun ulang hanya saat rentang berubah.
    const tickKey = lo + "|" + hi;
    if (tickKey !== lastZoneTickKey) {
      lastZoneTickKey = tickKey;
      buildZoneTicks(lo, hi);
    }

    // Area normal memakai warna aksen widget yang sedang diedit.
    const accent = ui.f.color && /^#[0-9a-fA-F]{6}$/.test(ui.f.color.value)
      ? ui.f.color.value
      : ZONE_COLORS.ok;
    if (z.track) z.track.style.background = accent;

    const warn = zoneValue("warn");
    const crit = zoneValue("crit");
    const warnLow = zoneValue("warnLow");
    const critLow = zoneValue("critLow");

    /* Sisi kiri: critLow (merah) lalu warnLow (kuning) dari ujung min. */
    placeZoneBand(z.bands.critLow, 0, pct(clamp(critLow !== null ? critLow : lo)));
    placeZoneBand(z.bands.warnLow, pct(clamp(critLow !== null ? critLow : lo)), pct(clamp(warnLow !== null ? warnLow : lo)));
    /* Sisi kanan: warn (kuning) lalu crit (merah) sampai ujung max. */
    placeZoneBand(z.bands.warn, pct(clamp(warn !== null ? warn : hi)), pct(clamp(crit !== null ? crit : hi)));
    placeZoneBand(z.bands.crit, pct(clamp(crit !== null ? crit : hi)), 100);

    placeZoneHandle(z.handles.critLow, critLow, pct);
    placeZoneHandle(z.handles.warnLow, warnLow, pct);
    placeZoneHandle(z.handles.warn, warn, pct);
    placeZoneHandle(z.handles.crit, crit, pct);
  }

  function placeZoneBand(el, fromPct, toPct) {
    if (!el) return;
    const width = Math.max(0, toPct - fromPct);
    el.style.left = fromPct + "%";
    el.style.width = width + "%";
    el.style.visibility = width > 0 ? "visible" : "hidden";
  }

  function placeZoneHandle(handle, value, pct) {
    if (!handle) return;
    if (value === null) {
      handle.style.display = "none";
      return;
    }
    handle.style.display = "";
    handle.style.left = pct(value) + "%";
    const tag = handle.querySelector(".zone-tag");
    if (tag) tag.textContent = formatZoneValue(value);
  }

  /* Urutan batas saat handle ditarik: critLow ≤ warnLow ≤ warn ≤ crit. */
  function clampZoneBound(bound, v) {
    const { lo, hi } = zoneRange();
    const span = hi - lo || 1;
    const eps = (span * 0.005) || 0.01;
    const pick = function (other, fallback) {
      const n = zoneValue(other);
      return n === null ? fallback : n;
    };
    let loC = lo;
    let hiC = hi;
    if (bound === "critLow") {
      hiC = Math.min(hiC, pick("warnLow", hi) - eps, pick("warn", hi) - eps);
    } else if (bound === "warnLow") {
      loC = Math.max(loC, pick("critLow", lo) + eps);
      hiC = Math.min(hiC, pick("warn", hi) - eps);
    } else if (bound === "warn") {
      loC = Math.max(loC, pick("warnLow", lo) + eps);
      hiC = Math.min(hiC, pick("crit", hi) - eps);
    } else if (bound === "crit") {
      loC = Math.max(loC, pick("warn", lo) + eps);
    }
    return Math.min(hiC, Math.max(loC, v));
  }

  function bindZoneSlider() {
    const z = ui.z;
    if (!z || !z.track) return;
    Object.keys(z.handles).forEach(function (bound) {
      const handle = z.handles[bound];
      if (!handle) return;
      handle.addEventListener("pointerdown", function (event) {
        const input = zoneInput(bound);
        if (!input || input.disabled || !ui.f.zones.checked) return;
        event.preventDefault();
        try { handle.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
        const move = function (e) {
          const rect = z.track.getBoundingClientRect();
          if (rect.width <= 0) return;
          const { lo, hi } = zoneRange();
          const raw = lo + ((e.clientX - rect.left) / rect.width) * (hi - lo);
          const stepped = Math.round(raw * 10) / 10; /* langkah 0.1 */
          input.value = formatZoneValue(clampZoneBound(bound, stepped));
          renderZoneSlider();
        };
        const up = function () {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      });
    });
  }

  /* Susun isi form sesuai tipe widget.
     Widget kontrol (button/switch) fokus ke field publish; widget data
     fokus ke sumber data, nilai, dan zona. Section yang tidak relevan
     disembunyikan — isiannya tetap dibaca saat disimpan, jadi tidak hilang.
     Returns true kalau mode kontrol aktif. */
  function syncFormForType() {
    const type = ui.f.type.value;
    const isControl = type === "button" || type === "switch";

    setHidden(ui.f.buttonFields, !isControl);
    setHidden(ui.f.payloadBlock, type !== "button");
    setHidden(ui.f.switchPayloadBlock, type !== "switch");
    setHidden(ui.f.displaySection, isControl);
    setHidden(ui.f.zonesSection, isControl);
    setHidden(ui.f.dataNote, !isControl);
    // Field "Path Asal Instruksi" hanya relevan untuk switch pompa.
    setHidden(ui.f.originPathBlock, type !== "switch");
    if (ui.f.dataTitle) {
      ui.f.dataTitle.textContent = isControl ? "Status Balik (opsional)" : "Sumber Data";
    }
    return isControl;
  }

  /* Fokuskan field utama mode yang sedang aktif supaya user langsung
     isi bagian yang relevan. */
  function focusFormMode(isControl) {
    const target = isControl ? ui.f.pubTopic : ui.f.topic;
    const section = isControl ? ui.f.buttonFields : ui.f.dataSection;
    if (section && section.scrollIntoView) {
      section.scrollIntoView({ block: "nearest" });
    }
    if (target && target.focus) target.focus();
  }

  /* Baca zona dari form. Batas atas (≥) dan batas bawah (≤) berdiri
     sendiri: isi keduanya atau kosongkan keduanya.
     Returns { zones, error }. */
  function collectZones() {
    if (!ui.f.zones.checked) return { zones: null, error: null };

    const read = function (el) {
      if (!el) return null;
      const raw = String(el.value).trim();
      if (raw === "") return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };

    const zones = {};
    let error = null;
    const warn = read(ui.f.warn);
    const crit = read(ui.f.crit);
    const warnLow = read(ui.f.warnLow);
    const critLow = read(ui.f.critLow);

    if (warn === null && crit === null) {
      // batas atas tidak dipakai
    } else if (warn === null || crit === null) {
      error = "Batas atas: isi Warn ≥ dan Crit ≥ sekaligus, atau kosongkan keduanya.";
    } else {
      zones.warn = warn;
      zones.crit = crit;
    }

    if (warnLow === null && critLow === null) {
      // batas bawah tidak dipakai
    } else if (warnLow === null || critLow === null) {
      error =
        error || "Batas bawah: isi Warn ≤ dan Crit ≤ sekaligus, atau kosongkan keduanya.";
    } else {
      zones.warnLow = warnLow;
      zones.critLow = critLow;
    }

    if (!error && zones.warn === undefined && zones.warnLow === undefined) {
      error = "Isi minimal satu batas zona (atas atau bawah).";
    }
    return { zones: Object.keys(zones).length ? zones : null, error: error };
  }

  function collectForm(zoneResult) {
    const type = ui.f.type.value;
    const group = readText(ui.f.group);
    // Widget bergrup selalu terikat main topic grup — tanpa pilihan manual.
    const inherit = Boolean(group);
    const mainTopic = group ? effectiveMainTopic(group) : "";
    const subTopic = readText(ui.f.subTopic);
    const pubSubTopic = readText(ui.f.pubSubTopic);

    const widget = {
      id: editingId || window.Store.makeId(),
      type: type,
      title: readText(ui.f.title) || "Widget",
      group: group,
      groupTopic: inherit,
      subTopic: inherit ? subTopic : "",
      pubSubTopic: inherit ? pubSubTopic : "",
      topic: inherit ? window.Store.joinTopic(mainTopic, subTopic) : readText(ui.f.topic),
      path: readText(ui.f.path),
      originPath: type === "switch" ? readText(ui.f.originPath) : "",
      unit: readText(ui.f.unit),
      decimals: Number(ui.f.decimals.value),
      min: Number(ui.f.min.value),
      max: Number(ui.f.max.value),
      zones: zoneResult.zones,
      color: ui.f.color.value,
      staleMs: Number(ui.f.stale.value),
      pubTopic:
        type === "button" || type === "switch"
          ? inherit
            ? window.Store.joinTopic(mainTopic, pubSubTopic)
            : readText(ui.f.pubTopic)
          : "",
      pubPayload: type === "button" ? readText(ui.f.payload) : "",
      pubPayloadOn: type === "switch" ? readText(ui.f.payloadOn) : "",
      pubPayloadOff: type === "switch" ? readText(ui.f.payloadOff) : "",
      /* Widget system consolidated membaca dua topik: `status` (uptime,
         rssi, ssid) dan `availability` (koneksi perangkat). */
      availabilitySubTopic:
        type === "system" ? window.AppConfig.GH_SUB_AVAILABILITY : "",
      availabilityTopic:
        type === "system" && inherit
          ? window.Store.joinTopic(mainTopic, window.AppConfig.GH_SUB_AVAILABILITY)
          : "",
      payloadMode: ui.f.payloadMode.value,
      label:
        type === "button" || type === "switch"
          ? readText(ui.f.label) || readText(ui.f.title) || "Kirim"
          : "",
    };
    return widget;
  }

  function validate(widget) {
    if (!widget.title) return "Judul widget wajib diisi.";
    if (widget.groupTopic) {
      if (!effectiveMainTopic(widget.group)) {
        return "Grup \"" + widget.group + "\" belum punya main topic — ubah dari header grup.";
      }
      if (!widget.subTopic) return "Sub topic wajib diisi untuk widget yang punya grup.";
    }
    if (widget.type !== "button" && widget.type !== "switch") {
      if (!widget.topic) return "Topic MQTT wajib diisi untuk widget ini.";
      /* Widget system consolidated multi-baris tidak punya zona angka. */
      if (widget.type !== "system") {
        if (!Number.isFinite(widget.min) || !Number.isFinite(widget.max)) {
          return "Min dan Max value harus berupa angka.";
        }
        if (widget.max <= widget.min) return "Max value harus lebih besar dari Min value.";
      }
    }
    if (widget.zones) {
      const z = widget.zones;
      if (z.warn !== undefined) {
        if (z.crit <= z.warn) return "Nilai crit harus lebih besar dari warn.";
      }
      if (z.warnLow !== undefined) {
        if (z.warnLow <= z.critLow) return "Nilai warn ≤ harus lebih besar dari crit ≤.";
        if (z.warn !== undefined && z.warnLow >= z.warn) {
          return "Batas bawah (≤) harus lebih kecil dari batas atas (≥).";
        }
      }
    }
    if ((widget.type === "button" || widget.type === "switch") && !widget.pubTopic) {
      return "Topic publish wajib diisi untuk tombol kontrol.";
    }
    if (widget.groupTopic && (widget.type === "button" || widget.type === "switch") && !widget.pubSubTopic) {
      return "Sub topic publish wajib diisi untuk tombol kontrol yang punya grup.";
    }
    if (widget.type === "switch" && !widget.pubPayloadOn) {
      return "Payload ON wajib diisi untuk switch.";
    }
    if (widget.type === "switch" && !widget.pubPayloadOff) {
      return "Payload OFF wajib diisi untuk switch.";
    }
    if (!Number.isFinite(widget.decimals) || widget.decimals < 0 || widget.decimals > 4) {
      return "Jumlah desimal harus antara 0 dan 4.";
    }
    return null;
  }

  function saveFromForm(event) {
    event.preventDefault();
    const zoneResult = collectZones();
    if (zoneResult.error) {
      ui.error.textContent = zoneResult.error;
      ui.error.hidden = false;
      return;
    }

    // Validasi nilai mentah form dulu — kalau dinormalisasi lebih dulu,
    // nilai di luar rentang akan dijepit diam-diam tanpa pesan.
    const raw = collectForm(zoneResult);
    const problem = validate(raw);
    if (problem) {
      ui.error.textContent = problem;
      ui.error.hidden = false;
      return;
    }

    const widget = window.Store.normalizeWidget(raw);
    const wasEditing = Boolean(editingId);

    if (editingId) {
      const index = widgets.findIndex((w) => w.id === editingId);
      if (index >= 0) {
        const previous = widgets[index];
        widget.lastValue = previous.lastValue;
        widget.lastSeen = previous.lastSeen;
        widget.state = previous.state;
        widget.switchOn = previous.switchOn;
        widgets[index] = widget;
      }
    } else {
      widgets.push(widget);
    }

    // Nama grup yang diketik manual langsung didaftarkan, beserta main
    // topic defaultnya supaya widget terikat grup punya topic yang valid.
    if (widget.group && settings.groups.indexOf(widget.group) < 0) {
      window.Store.addGroup(settings, widget.group);
      window.Store.setGroupTopic(settings, widget.group, defaultMainTopic(widget.group));
      refreshGroupList();
    }

    saveWidgets();
    render();
    syncSubscriptions();
    syncSimSources();
    closeEditor();

    // Ambang sensor langsung diteruskan ke ESP32. Hanya empat sensor
    // yang punya logika alarm/dosing di firmware, jadi hanya itu yang
    // dipropagasikan.
    const thresholdKey = window.AppConfig.GH_THRESHOLD_SENSORS[widget.path];
    if (thresholdKey) {
      publishThresholds(widget.group);
    }

    toast(wasEditing ? "Widget diperbarui." : "Widget ditambahkan.", "ok");
  }

  async function deleteWidget() {
    if (!editingId) return;
    const widget = widgets.find((w) => w.id === editingId);
    const confirmed = await askConfirm(
      "Hapus Widget",
      "Widget \"" + (widget ? widget.title : "") + "\" akan dihapus dari dashboard.",
      "Hapus",
      true
    );
    if (!confirmed) return;
    widgets = widgets.filter((w) => w.id !== editingId);
    saveWidgets();
    render();
    syncSubscriptions();
    syncSimSources();
    closeEditor();
    toast("Widget dihapus.", "warn");
  }

  /* ══ Dialog internal ════════════════════════════════════════
     Menggantikan prompt()/confirm() bawaan browser supaya semua
     interaksi memakai modal milik dashboard. */

  let dialogMode = "confirm";
  let dialogOptions = null;
  let dialogResolve = null;

  /* options: { title, message, defaultValue?, inputLabel?, inputs?,
                confirmText?, danger?, validate? }.
     - mode "confirm": resolve boolean.
     - mode "text": resolve string (satu input).
     - mode "form": resolve objek { key: nilai } (beberapa input).
     validate(values) mengembalikan string pesan error, atau null. */
  function openDialog(options) {
    // HTML lama (cache browser) belum punya markup dialog — beri tahu user.
    if (!ui.dialog || !ui.dlg.title) {
      toast("Dialog belum tersedia — muat ulang halaman (Ctrl+F5).", "err");
      return Promise.resolve(null);
    }
    const opts = options || {};
    const inputs = Array.isArray(opts.inputs) ? opts.inputs : null;
    dialogMode = inputs ? "form" : typeof opts.defaultValue === "string" ? "text" : "confirm";
    dialogOptions = opts;

    ui.dlg.title.textContent = opts.title || "Konfirmasi";
    const message = opts.message || "";
    ui.dlg.message.textContent = message;
    ui.dlg.message.hidden = message === "";

    ui.dlg.inputBlock.hidden = dialogMode === "confirm";
    setHidden(ui.dlg.input2Block, true);
    if (dialogMode === "text") {
      ui.dlg.inputLabel.textContent = opts.inputLabel || "Nilai";
      setValue(ui.dlg.input, opts.defaultValue || "");
    } else if (dialogMode === "form") {
      // Dua input bawaan (pertama & kedua) dipakai berurutan.
      const slots = [
        { block: ui.dlg.inputBlock, label: ui.dlg.inputLabel, input: ui.dlg.input },
        { block: ui.dlg.input2Block, label: ui.dlg.input2Label, input: ui.dlg.input2 },
      ];
      slots.forEach(function (slot, index) {
        const field = inputs[index];
        if (!field || !slot.block) {
          setHidden(slot.block, true);
          return;
        }
        slot.block.hidden = false;
        slot.label.textContent = field.label || "Nilai";
        setValue(slot.input, field.value || "");
      });
    } else {
      setValue(ui.dlg.input, "");
    }

    ui.dlg.error.hidden = true;
    ui.dlg.confirm.textContent = opts.confirmText || "OK";
    ui.dlg.confirm.classList.toggle("btn-danger", Boolean(opts.danger));
    ui.dlg.confirm.classList.toggle("btn-primary", !opts.danger);

    ui.dialog.hidden = false;
    const focusTarget =
      dialogMode === "text" ? ui.dlg.input : dialogMode === "form" ? ui.dlg.input : ui.dlg.confirm;
    setTimeout(function () {
      if (focusTarget) focusTarget.focus();
    }, 30);

    return new Promise(function (resolve) {
      dialogResolve = resolve;
    });
  }

  function closeDialog(action) {
    if (ui.dialog.hidden) return;
    ui.dialog.hidden = true;
    const resolve = dialogResolve;
    const mode = dialogMode;
    const opts = dialogOptions;
    dialogResolve = null;
    dialogOptions = null;
    if (!resolve) return;
    if (mode === "text") {
      resolve(action === "confirm" ? readText(ui.dlg.input) : null);
    } else if (mode === "form") {
      if (action !== "confirm") {
        resolve(null);
        return;
      }
      const values = {};
      (opts.inputs || []).forEach(function (field, index) {
        const slot = index === 0 ? ui.dlg.input : ui.dlg.input2;
        values[field.key] = readText(slot);
      });
      resolve(values);
    } else {
      resolve(action === "confirm");
    }
  }

  /* Dialog konfirmasi ya/tidak. */
  function askConfirm(title, message, confirmText, danger) {
    return openDialog({
      title: title,
      message: message,
      confirmText: confirmText || "OK",
      danger: Boolean(danger),
    });
  }

  /* Dialog input teks (mis. nama grup). Resolve string, atau null kalau batal. */
  function askText(title, message, defaultValue, inputLabel, validate) {
    return openDialog({
      title: title,
      message: message,
      defaultValue: defaultValue || "",
      inputLabel: inputLabel || "Nilai",
      confirmText: "Simpan",
      validate: validate,
    });
  }

  /* Dialog multi-field. inputs: [{ key, label, value }].
     Resolve objek { key: nilai } atau null kalau batal. */
  function askForm(title, message, inputs, validate) {
    return openDialog({
      title: title,
      message: message,
      inputs: inputs,
      confirmText: "Simpan",
      validate: validate,
    });
  }

  /* ══ Aksi kartu ════════════════════════════════════════════ */

  /* Naik/turun hanya di dalam grup yang sama. */
  function moveWidget(id, delta) {
    const index = widgets.findIndex((w) => w.id === id);
    if (index < 0) return;
    const group = widgets[index].group || "";
    const peers = widgets.filter((w) => (w.group || "") === group);
    const pos = peers.findIndex((w) => w.id === id);
    const target = pos + delta;
    if (target < 0 || target >= peers.length) return;
    const otherIndex = widgets.findIndex((w) => w.id === peers[target].id);
    const moved = widgets[index];
    widgets[index] = widgets[otherIndex];
    widgets[otherIndex] = moved;
    saveWidgets();
    render();
  }

  async function removeWidget(id) {
    const widget = widgets.find((w) => w.id === id);
    const confirmed = await askConfirm(
      "Hapus Widget",
      "Widget \"" + (widget ? widget.title : "") + "\" akan dihapus dari dashboard.",
      "Hapus",
      true
    );
    if (!confirmed) return;
    widgets = widgets.filter((w) => w.id !== id);
    saveWidgets();
    render();
    syncSubscriptions();
  }

  function handleButtonPress(widget) {
    const now = Date.now();
    if (pendingButton && pendingButton.id === widget.id && now - pendingButton.at < BUTTON_LOCKOUT_MS) {
      return;
    }
    pendingButton = { id: widget.id, at: now };

    const payload = buildPublishPayload(widget);
    const card = cards.get(widget.id);

    if (settings.simMode) {
      const result = window.Simulator.command(widget);
      if (!result.ok) {
        toast("Perintah ditolak — " + (result.reason || "tidak diketahui"), "err");
        addLog("err", widget.pubTopic, payload + "  (ditolak: " + (result.reason || "") + ")");
        return;
      }
      addLog("out", widget.pubTopic, payload + "  (mode demo → state: " + result.value + ")");
      window.Widgets.flashButton(card);
      return;
    }

    if (!window.MqttClient.isConnected()) {
      addLog("err", widget.pubTopic, "Publish dilewati — broker offline");
      toast("Broker offline: perintah tidak terkirim.", "err");
      return;
    }

    const sent = window.MqttClient.publish(widget.pubTopic, payload);
    if (sent) {
      addLog("out", widget.pubTopic, payload);
      window.Widgets.flashButton(card);
    } else {
      toast("Gagal mengirim perintah.", "err");
    }
  }

  function buildPublishPayload(widget) {
    if (widget.payloadMode !== "template") return widget.pubPayload;
    return widget.pubPayload
      .replace(/\{\{\s*value\s*\}\}/g, "")
      .replace(/\{\{\s*topic\s*\}\}/g, widget.topic)
      .replace(/\{\{\s*title\s*\}\}/g, widget.title);
  }

  /* ── Switch on/off ────────────────────────────────────────── */

  function handleSwitchToggle(widget) {
    const now = Date.now();
    if (pendingSwitch && pendingSwitch.id === widget.id && now - pendingSwitch.at < BUTTON_LOCKOUT_MS) {
      return;
    }
    pendingSwitch = { id: widget.id, at: now };

    const nextState = !widget.switchOn;
    const payload = buildSwitchPayload(widget, nextState);
    const card = cards.get(widget.id);
    const isMode = widget.modeSwitch === true;

    if (settings.simMode) {
      const result = window.Simulator.command(widget, nextState ? 1 : 0);
      if (!result.ok) {
        toast("Perintah ditolak — " + (result.reason || "tidak diketahui"), "err");
        addLog("err", widget.pubTopic, payload + "  (ditolak: " + (result.reason || "") + ")");
        // Switch yang teroptimis ON harus kembali OFF. Switch mode TIDAK
        // diubah — mode aktual hanya dibaca dari payload status.
        if (!isMode) {
          widget.switchOn = false;
          widget.lastValue = false;
          refreshCard(widget);
        }
        return;
      }
      if (isMode) {
        // Mode aktual datang dari payload status — simulator sudah
        // memancarkan status baru, jadi cukup tunggu tick berikutnya.
        addLog("out", widget.pubTopic, payload + "  (mode demo → menunggu status)");
        window.Widgets.flashButton(card);
        return;
      }
      widget.switchOn = result.value === 1;
      addLog("out", widget.pubTopic, payload + "  (mode demo → " + (result.value ? "ON" : "OFF") + ")");
      window.Widgets.flashButton(card);
      refreshCard(widget);
      return;
    }

    if (!window.MqttClient.isConnected()) {
      addLog("err", widget.pubTopic, "Publish dilewati — broker offline");
      toast("Broker offline: perintah tidak dikirim.", "err");
      return;
    }

    const sent = window.MqttClient.publish(widget.pubTopic, payload);
    if (sent) {
      // Switch mode TIDAK diubah secara optimistis: status aktual mode
      // hanya sah dari field `mode` pada payload `<root>/status`.
      if (!isMode) {
        widget.switchOn = nextState;
        refreshCard(widget);
      }
      addLog("out", widget.pubTopic, payload);
      window.Widgets.flashButton(card);
    } else {
      toast("Gagal mengirim perintah.", "err");
    }
  }

  /* Payload switch: fixed memakai pubPayloadOn/pubPayloadOff apa adanya.
     Mode template menyisipkan {{value}} (1/0), {{state}} (ON/OFF),
     {{topic}}, dan {{title}}. */
  function buildSwitchPayload(widget, on) {
    const raw = on ? widget.pubPayloadOn : widget.pubPayloadOff;
    if (widget.payloadMode !== "template") return raw;
    return raw
      .replace(/\{\{\s*value\s*\}\}/g, on ? "1" : "0")
      .replace(/\{\{\s*state\s*\}\}/g, on ? "ON" : "OFF")
      .replace(/\{\{\s*topic\s*\}\}/g, widget.topic)
      .replace(/\{\{\s*title\s*\}\}/g, widget.title);
  }

  /* ── Clear Alarm (tombol header) ─────────────────────────────
     Firmware (hydro_mqtt.h) menerima payload polos "1" di
     `<main topic>/cmd/alarm_clear`. Tombol ini bukan kartu widget, jadi
     publish-nya dilakukan langsung — bukan lewat handleButtonPress().

     Karena header bersifat global sementara alarm terkunci bisa ada di
     panel mana pun, perintah dikirim ke SEMUA panel. Panel yang tidak
     punya alarm hanya mengabaikan perintahnya. */

  function publishClearAlarm() {
    const payload = "1";
    const targets = internals.clearAlarmTargets();

    if (settings.simMode) {
      targets.forEach((main) => {
        const topic = window.Store.joinTopic(main, "cmd/alarm_clear");
        addLog("out", topic, payload + "  (mode demo -> tidak dikirim)");
      });
      toast("Mode demo: Clear Alarm tidak dikirim ke ESP32.", "warn");
      return;
    }

    if (!window.MqttClient.isConnected()) {
      addLog("err", targets.join(", "), "Publish dilewati - broker offline");
      toast("Broker offline: Clear Alarm tidak terkirim.", "err");
      return;
    }

    let sent = 0;
    targets.forEach((main) => {
      const topic = window.Store.joinTopic(main, "cmd/alarm_clear");
      if (!window.MqttClient.publish(topic, payload)) return;
      sent += 1;
      addLog("out", topic, payload);
    });

    if (sent) {
      toast(
        "Clear Alarm dikirim ke " + sent + " panel.",
        "ok"
      );
    } else {
      toast("Gagal mengirim Clear Alarm.", "err");
    }
  }

  /* ══ Broker ═════════════════════════════════════════════════ */

  function openBrokerModal() {
    if (!ui.b.modal) {
      toast("Markup pengaturan tidak ditemukan — muat ulang (Ctrl+F5).", "err");
      return;
    }
    writeBrokerForm();
    ui.b.modal.hidden = false;
  }

  function closeBrokerModal() {
    setHidden(ui.b.modal, true);
  }

  function readBrokerForm() {
    broker.preset = ui.b.preset.value;
    broker.host = ui.b.host.value.trim() || DEFAULT_BROKER.host;
    broker.port = Number(ui.b.port.value) || DEFAULT_BROKER.port;
    broker.path = ui.b.path.value.trim() || DEFAULT_BROKER.path;
    broker.clientId = ui.b.clientId.value.trim();
    broker.username = ui.b.username.value.trim();
    broker.password = ui.b.password.value;
    broker.secure = ui.b.secure.checked;
    window.Store.saveBroker(broker);
    scheduleServerSave();
    return broker;
  }

  function writeBrokerForm() {
    ui.b.preset.value = broker.preset || "custom";
    ui.b.host.value = broker.host;
    ui.b.port.value = broker.port;
    ui.b.path.value = broker.path;
    ui.b.clientId.value = broker.clientId || "";
    ui.b.username.value = broker.username || "";
    ui.b.password.value = broker.password || "";
    ui.b.secure.checked = Boolean(broker.secure);
  }

  /* Pilih preset = isi otomatis host/port/path/kredensial. */
  function applyPreset(name) {
    const preset = window.AppConfig.BROKER_PRESETS[name];
    if (!preset) return;
    ui.b.host.value = preset.host;
    ui.b.port.value = preset.port;
    ui.b.path.value = preset.path;
    ui.b.secure.checked = Boolean(preset.secure);
    /* Preset broker privat membawa kredensialnya (lihat config.h). */
    if (preset.username !== undefined) ui.b.username.value = preset.username;
    if (preset.password !== undefined) ui.b.password.value = preset.password;
  }

  /* Kalau host/port diubah manual, preset jadi "kustom". */
  function detectPreset() {
    const host = ui.b.host.value.trim();
    const port = Number(ui.b.port.value);
    const path = ui.b.path.value.trim() || "/mqtt";
    const secure = ui.b.secure.checked;
    const presets = window.AppConfig.BROKER_PRESETS;
    for (const name of Object.keys(presets)) {
      const p = presets[name];
      if (
        p.host === host &&
        p.port === port &&
        p.path === path &&
        Boolean(p.secure) === secure
      ) {
        ui.b.preset.value = name;
        return;
      }
    }
    ui.b.preset.value = "custom";
  }

  function connectBroker() {
    const cfg = readBrokerForm();
    setHint("Menghubungkan…", "");
    window.MqttClient.connect(cfg, onMqttStatus);
  }

  function onMqttStatus(state, detail) {
    const labels = {
      connected: "ONLINE",
      connecting: "CONNECTING",
      reconnecting: "RECONNECTING",
      offline: "OFFLINE",
      error: "ERROR",
    };
    ui.connPill.dataset.state = state;
    ui.connLabel.textContent = labels[state] || state.toUpperCase();
    ui.b.connect.disabled = state === "connected" || state === "connecting";
    ui.b.disconnect.disabled = state === "offline" || state === "error";

    if (state === "connected") {
      setHint("Terhubung sebagai " + (broker.clientId || "-") + " @ " + broker.host + ":" + broker.port, "ok");
      syncSubscriptions();
    } else if (state === "error") {
      setHint(detail || "Gagal terhubung ke broker.", "err");
      addLog("err", "-", detail || "Koneksi gagal");
    } else if (state === "offline" || state === "reconnecting") {
      setHint(detail || "Broker tidak terjangkau — mencoba lagi tiap 5 detik.", "err");
    }
  }

  function disconnectBroker() {
    window.MqttClient.disconnect();
    setHint("Terputus dari broker.", "");
  }

  function setHint(text, kind) {
    ui.b.hint.textContent = text;
    ui.b.hint.className = "broker-hint" + (kind ? " " + kind : "");
  }

  function syncSubscriptions() {
    const wanted = new Set();
    widgets.forEach((widget) => {
      if (widget.topic) wanted.add(widget.topic);
      /* Topic state pompa firmware (`<root>/pump/<id>/state`) — status
         switch pompa yang sebenarnya dipublish ESP32. */
      if (widget.stateTopic) wanted.add(widget.stateTopic);
      // Balasan perintah firmware tidak punya widget — subscribe eksplisit
      // per grup yang punya switch pompa.
      if (widget.type !== "switch" || !widget.group) return;
      const main = window.Store.groupMainTopic(settings, widget.group);
      if (main) wanted.add(main + "/event/cmd");
    });
    // Konfirmasi ambang dikirim ke `<root>/event/cmd` — subscribe eksplisit
    // supaya tetap diterima walau semua switch pompa dihapus.
    wanted.add(window.AppConfig.FIRMWARE_ROOT + "/event/cmd");
    /* Status & availability firmware — dipakai header (badge + marquee)
       dan widget system consolidated. Subscribe eksplisit supaya tetap
       diterima walau widget-nya dihapus pengguna. */
    firmwareTopicSet(window.AppConfig.GH_SUB_STATUS).forEach(function (topic) {
      wanted.add(topic);
    });
    firmwareTopicSet(window.AppConfig.GH_SUB_AVAILABILITY).forEach(function (topic) {
      wanted.add(topic);
    });
    if (!wanted.size) wanted.add(DEFAULT_TOPIC + "/#");

    window.MqttClient.currentTopics().forEach((topic) => {
      if (!wanted.has(topic)) window.MqttClient.unsubscribe(topic);
    });
    wanted.forEach((topic) => window.MqttClient.subscribe(topic));
  }

  /* ══ Log ════════════════════════════════════════════════════ */

  function addLog(dir, topic, text) {
    const preview = String(text).length > PAYLOAD_PREVIEW_MAX
      ? String(text).slice(0, PAYLOAD_PREVIEW_MAX) + "…"
      : String(text);

    logEntries.push({
      dir: dir,
      topic: topic,
      text: preview,
      time: new Date().toLocaleTimeString("id-ID", { hour12: false }),
    });
    while (logEntries.length > LOG_MAX) logEntries.shift();

    renderLog();
  }

  function renderLog() {
    ui.logCount.textContent = String(logEntries.length);
    if (ui.logPanel.hidden) return;
    ui.logList.innerHTML = logEntries
      .slice()
      .reverse()
      .map((entry) => {
        const dirLabel = entry.dir === "in" ? "RX" : entry.dir === "out" ? "TX" : "!";
        return `<li class="log-item" data-dir="${entry.dir}">
          <div class="log-top">
            <span class="log-dir">${dirLabel}</span>
            <span class="log-topic">${escapeHTML(entry.topic)}</span>
            <span class="log-time">${entry.time}</span>
          </div>
          <div class="log-payload">${escapeHTML(entry.text)}</div>
        </li>`;
      })
      .join("");
  }

  function escapeHTML(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ══ Mode demo ═════════════════════════════════════════════ */

  function toggleSim(enabled) {
    settings.simMode = enabled;
    saveSettingsAndPush();
    ui.simToggle.checked = enabled;

    if (enabled) {
      syncSimSources();
      window.Simulator.start(handleSimTick);
      addLog("out", "simulator", "Mode demo aktif — data sintetis dikirim tiap 2 detik.");
      toast("Mode demo aktif: broker tidak diperlukan.", "warn");
    } else {
      window.Simulator.stop();
      widgets.forEach((widget) => {
        widget.state = "no-data";
        widget.lastValue = undefined;
      });
      render();
      addLog("out", "simulator", "Mode demo dimatikan.");
    }
    updateSimUi();
  }

  function updateSimUi() {
    ui.simPill.hidden = !settings.simMode;
    cards.forEach((card, id) => window.Widgets.setSimBadge(card, settings.simMode));
  }

  /* ══ Export / import ════════════════════════════════════════ */

  function exportConfig() {
    const data = window.Store.exportConfig(widgets, broker, settings);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = "hydroponic-dashboard-" + stamp + ".json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast("Konfigurasi dashboard di-export.", "ok");
  }

  function importConfig(file) {
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const result = window.Store.importConfig(reader.result);
        widgets = result.widgets;
        broker = result.broker;
        if (result.groups.length) {
          result.groups.forEach((name) => {
            if (settings.groups.indexOf(name) < 0) settings.groups.push(name);
          });
          refreshGroupList();
        }
        // Main topic dan deskripsi grup ikut di-import; widget terikat
        // grup dihitung ulang.
        Object.keys(result.groupTopics || {}).forEach((name) => {
          settings.groupTopics[name] = result.groupTopics[name];
        });
        Object.keys(result.groupDescs || {}).forEach((name) => {
          settings.groupDescs[name] = result.groupDescs[name];
        });
        settings.groupTopicsAdded = true;
        settings.groupDescsAdded = true;
        window.Store.saveSettings(settings);
        window.Store.resolveGroupTopics(widgets, settings);
        saveWidgets();
        window.Store.saveBroker(broker);
        scheduleServerSave();
        writeBrokerForm();
        render();
        syncSubscriptions();
        syncSimSources();
        toast("Konfigurasi berhasil di-import.", "ok");
      } catch (err) {
        toast("Import gagal: " + err.message, "err");
      }
    };
    reader.onerror = function () {
      toast("Gagal membaca file.", "err");
    };
    reader.readAsText(file);
  }

  /* ══ Toast ═════════════════════════════════════════════════ */

  function toast(message, kind) {
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = message;
    ui.toastStack.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity .25s";
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  /* ══ Event ══════════════════════════════════════════════════ */

  function bindEvents() {
    window.MqttClient.setMessageHandler(handleMessage);

    on(ui.groups, "click", function (event) {
      const button = event.target.closest("[data-act]");

      if (button) {
        const ownerSection = button.closest(".widget-group");
        switch (button.dataset.act) {
          case "group-edit":
            if (ownerSection) editGroup(ownerSection);
            return;
          case "group-topic":
            if (ownerSection) editGroupTopic(ownerSection);
            return;
          case "group-delete":
            if (ownerSection) deleteGroup(ownerSection);
            return;
        }
      }

      /* Klik di mana saja pada header grup untuk collapse/expand. */
      const head = event.target.closest(".group-head");
      if (head) {
        const section = head.closest(".widget-group");
        if (section) toggleGroup(section);
        return;
      }

      if (!button) return;

      const card = button.closest(".widget-card");
      if (!card) return;
      const id = card.dataset.widgetId;
      const widget = widgets.find((w) => w.id === id);
      if (!widget) return;

      switch (button.dataset.act) {
        case "edit": openEditor(id); break;
        case "remove": removeWidget(id); break;
        case "up": moveWidget(id, -1); break;
        case "down": moveWidget(id, 1); break;
        case "press": handleButtonPress(widget); break;
        case "toggle": handleSwitchToggle(widget); break;
      }
    });

    document.getElementById("btn-add").addEventListener("click", function () { openEditor(null); });
    on(document.getElementById("btn-add-group"), "click", async function () {
      const name = await promptNewGroup("");
      if (name) toast("Grup \"" + name + "\" dibuat.", "ok");
    });
    on(document.getElementById("w-new-group"), "click", async function () {
      const name = await promptNewGroup(readText(ui.f.group));
      if (name) {
        setValue(ui.f.group, name);
        toast("Grup \"" + name + "\" dibuat.", "ok");
      }
    });
    document.getElementById("w-cancel").addEventListener("click", closeEditor);
    document.getElementById("w-delete").addEventListener("click", deleteWidget);
    on(document.getElementById("editor-backdrop"), "click", closeEditor);
    ui.form.addEventListener("submit", saveFromForm);
    // Pesan galat hilang begitu user memperbaiki isiannya.
    on(ui.form, "input", function () { setHidden(ui.error, true); });

    ui.f.type.addEventListener("change", function () {
      focusFormMode(syncFormForType());
    });
    on(ui.f.group, "input", function () { syncGroupTopicMode(); });
    on(ui.f.subTopic, "input", function () { syncGroupTopicMode(); });
    on(ui.f.pubSubTopic, "input", function () { syncGroupTopicMode(); });
    ui.f.zones.addEventListener("change", function () {
      setDisabled(ui.f.warn, !ui.f.zones.checked);
      setDisabled(ui.f.crit, !ui.f.zones.checked);
      setDisabled(ui.f.warnLow, !ui.f.zones.checked);
      setDisabled(ui.f.critLow, !ui.f.zones.checked);
      renderZoneSlider();
    });
    // Slider zona ikut berubah saat angka min/max/batas atau aksen diganti.
    [ui.f.warn, ui.f.crit, ui.f.warnLow, ui.f.critLow, ui.f.min, ui.f.max, ui.f.color].forEach(function (el) {
      on(el, "input", renderZoneSlider);
    });
    bindZoneSlider();

    ui.b.connect.addEventListener("click", connectBroker);
    ui.b.disconnect.addEventListener("click", disconnectBroker);
    ui.b.preset.addEventListener("change", function () {
      applyPreset(ui.b.preset.value);
      readBrokerForm();
    });
    [ui.b.host, ui.b.port, ui.b.path, ui.b.secure].forEach((el) => {
      el.addEventListener("input", function () {
        detectPreset();
        readBrokerForm();
      });
    });
    on(ui.b.openBtn, "click", openBrokerModal);
    on(ui.b.closeBtn, "click", closeBrokerModal);
    on(ui.b.backdrop, "click", closeBrokerModal);

    // Clear Alarm di header dashboard.
    on(ui.fwClearAlarm, "click", publishClearAlarm);

    ui.simToggle.addEventListener("change", function () { toggleSim(ui.simToggle.checked); });

    document.getElementById("log-toggle").addEventListener("click", function () {
      ui.logPanel.hidden = !ui.logPanel.hidden;
      renderLog();
    });
    document.getElementById("log-close").addEventListener("click", function () {
      ui.logPanel.hidden = true;
    });
    document.getElementById("btn-clear-log").addEventListener("click", function () {
      logEntries.length = 0;
      renderLog();
    });

    document.getElementById("btn-export").addEventListener("click", exportConfig);
    document.getElementById("btn-import").addEventListener("click", function () {
      ui.fileImport.click();
    });
    ui.fileImport.addEventListener("change", function () {
      if (ui.fileImport.files && ui.fileImport.files[0]) importConfig(ui.fileImport.files[0]);
      ui.fileImport.value = "";
    });

    on(document.getElementById("btn-reset-layout"), "click", async function () {
      const confirmed = await askConfirm(
        "Layout Default",
        "Kembalikan layout ke konfigurasi default? Widget dan grup yang Anda buat akan hilang.",
        "Kembalikan",
        true
      );
      if (!confirmed) return;
      widgets = window.Store.resetWidgets();
      settings.groups = window.AppConfig.DEFAULT_GROUPS.slice();
      settings.collapsedGroups = [];
      settings.groupTopics = Object.assign({}, window.AppConfig.DEFAULT_GROUP_TOPICS);
      settings.groupTopicsAdded = true;
      settings.groupDescs = Object.assign({}, window.AppConfig.DEFAULT_GROUP_DESCS);
      settings.groupDescsAdded = true;
      window.Store.saveSettings(settings);
      window.Store.resolveGroupTopics(widgets, settings);
      window.Store.saveWidgets(widgets);
      saveServerNow();
      refreshGroupList();
      render();
      syncSubscriptions();
      syncSimSources();
      toast("Layout dikembalikan ke default.", "warn");
    });

    on(ui.dlg.cancel, "click", function () { closeDialog("cancel"); });
    on(ui.dlg.backdrop, "click", function () { closeDialog("cancel"); });
    on(ui.dlg.confirm, "click", function () {
      if (dialogOptions && dialogOptions.validate) {
        const values =
          dialogMode === "text"
            ? readText(ui.dlg.input)
            : dialogMode === "form"
            ? (dialogOptions.inputs || []).reduce(function (acc, field, index) {
                acc[field.key] = readText(index === 0 ? ui.dlg.input : ui.dlg.input2);
                return acc;
              }, {})
            : null;
        const problem = dialogOptions.validate(values);
        if (problem) {
          ui.dlg.error.textContent = problem;
          ui.dlg.error.hidden = false;
          return;
        }
      }
      closeDialog("confirm");
    });
    on(ui.dlg.input, "keydown", function (event) {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (ui.dlg.confirm) ui.dlg.confirm.click();
    });
    on(ui.dlg.input2, "keydown", function (event) {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (ui.dlg.confirm) ui.dlg.confirm.click();
    });

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      if (ui.dialog && !ui.dialog.hidden) {
        closeDialog("cancel");
        return;
      }
      if (!ui.modal.hidden) {
        closeEditor();
        return;
      }
      if (ui.b.modal && !ui.b.modal.hidden) closeBrokerModal();
    });
  }

  /* ══ Startup ═══════════════════════════════════════════════ */

  /* Helper internal yang dibuka untuk pengujian otomatis:
     routing topic -> grup, status firmware per grup, target Clear
     Alarm, dan topic/payload ambang per grup. */
  const internals = {
    groupOfTopic: groupOfTopic,
    firmwareStatusOf: firmwareStatusOf,
    firmwareStatusByGroup: firmwareStatusByGroup,
    thresholdTopic: thresholdTopic,
    buildThresholdPayload: buildThresholdPayload,
    /* Setter untuk harness pengujian: menyuntik state tanpa DOM. */
    setState: function (next) {
      settings = Object.assign({}, settings, next || {});
    },
    setWidgets: function (list) {
      widgets = list || [];
    },
    clearAlarmTargets: function () {
      const targets = (settings.groups || [])
        .map((group) => window.Store.groupMainTopic(settings, group))
        .filter((main) => Boolean(main));
      if (!targets.length) targets.push(window.AppConfig.FIRMWARE_ROOT);
      return targets;
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return {
    init: init,
    toast: toast,
    refreshCard: refreshCard,
    internals: internals,
  };
})();
