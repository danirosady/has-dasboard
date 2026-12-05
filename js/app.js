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

  const cards = new Map();   // widgetId -> elemen kartu
  const logEntries = [];
  const lastRenderAt = new Map(); // widgetId -> timestamp update terakhir

  let editingId = null;
  let pendingButton = null;
  let pendingSwitch = null;

  const ui = {};

  /* ══ Inisialisasi ═════════════════════════════════════════ */

  function init() {
    cacheDom();
    loadState();
    bindEvents();
    render();
    startStaleTimer();
    updateSimUi();
    // Mode demo yang tersimpan harus langsung hidup kembali setelah reload,
    // bukan hanya saat tombolnya diklik.
    if (settings.simMode) {
      syncSimSources();
      window.Simulator.start(handleSimTick);
    }
    warnIfStaleHtml();
  }

  /* Browser bisa menahan index.html versi lama (heuristic caching) sementara
     app.js sudah baru. Editor tetap jalan, tapi field baru tidak ada — beri
     tahu user agar hard-refresh, daripada gagal diam-diam. */
  function warnIfStaleHtml() {
    if (
      ui.f.warnLow && ui.f.critLow && ui.f.group && ui.dialog &&
      ui.f.groupTopic && ui.f.subTopic && ui.f.pubSubTopic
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
      groupTopic: document.getElementById("w-group-topic"),
      subTopic: document.getElementById("w-subtopic"),
      mainTopicHint: document.getElementById("w-main-topic-hint"),
      path: document.getElementById("w-path"),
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
      error: document.getElementById("dlg-error"),
      cancel: document.getElementById("dlg-cancel"),
      confirm: document.getElementById("dlg-confirm"),
      backdrop: document.getElementById("dlg-backdrop"),
    };
  }

  function loadState() {
    widgets = window.Store.loadWidgets();
    broker = window.Store.loadBroker();
    settings = window.Store.loadSettings();
    widgets = window.Store.migrateGhTemplate(widgets, settings);
    widgets = window.Store.migrateGhTank(widgets, settings);
    widgets = window.Store.migrateSwitchWidget(widgets, settings);
    widgets = window.Store.migrateLowerZones(widgets, settings);
    widgets = window.Store.migrateWaterWidget(widgets, settings);
    widgets = window.Store.migrateGroups(widgets, settings);
    window.Store.migrateGroupTopics(settings);
    // Topic efektif = main topic grup + sub topic widget.
    window.Store.resolveGroupTopics(widgets, settings);
    writeBrokerForm();
    ui.simToggle.checked = settings.simMode;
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

    const title = name || window.AppConfig.UNGROUPED_TITLE;
    const mainTopic = name ? window.Store.groupMainTopic(settings, name) : "";
    const head = document.createElement("header");
    head.className = "group-head";
    head.innerHTML =
      '<button class="group-toggle" type="button" data-act="group-toggle" aria-expanded="' +
      (collapsed ? "false" : "true") +
      '" title="Rapatkan / expand grup">&#9662;</button>' +
      '<h2 class="group-name">' + escapeHTML(title) + "</h2>" +
      '<span class="group-count">' + list.length + "</span>" +
      (name
        ? '<span class="group-topic" title="Main topic grup">' +
          escapeHTML(mainTopic || "belum ada main topic") +
          "</span>"
        : "") +
      '<div class="group-tools">' +
      (name
        ? '<button class="btn-icon" type="button" data-act="group-topic" title="Ubah main topic grup">&#8644;</button>' +
          '<button class="btn-icon" type="button" data-act="group-rename" title="Rename grup">&#9998;</button>' +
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

  /* ══ Aksi grup ══════════════════════════════════════════════ */

  function toggleGroup(section) {
    const name = section.dataset.group;
    const next = section.dataset.collapsed !== "true";
    section.dataset.collapsed = next ? "true" : "false";
    const btn = section.querySelector(".group-toggle");
    if (btn) btn.setAttribute("aria-expanded", next ? "false" : "true");
    settings.collapsedGroups = settings.collapsedGroups.filter((g) => g !== name);
    if (next) settings.collapsedGroups.push(name);
    window.Store.saveSettings(settings);
  }

  async function renameGroup(section) {
    const name = section.dataset.group;
    if (!name) return;
    const clean = await askText(
      "Rename Grup",
      "Nama baru untuk grup \"" + name + "\":",
      name,
      "Nama grup",
      function (value) {
        if (!value) return "Nama grup tidak boleh kosong.";
        if (value !== name && settings.groups.indexOf(value) >= 0) {
          return "Sudah ada grup dengan nama \"" + value + "\".";
        }
        return null;
      }
    );
    if (clean === null) return;
    settings.groups = settings.groups.map((g) => (g === name ? clean : g));
    settings.collapsedGroups = settings.collapsedGroups.map((g) => (g === name ? clean : g));
    widgets.forEach((w) => {
      if (w.group === name) w.group = clean;
    });
    // Main topic ikut pindah ke nama grup baru.
    window.Store.renameGroup(settings, name, clean);
    window.Store.resolveGroupTopics(widgets, settings);
    saveWidgets();
    render();
    toast("Grup diubah menjadi \"" + clean + "\".", "ok");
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
    saveWidgets();
    render();
    toast("Grup dihapus.", "warn");
  }

  /* Buat grup baru. Return nama grup, atau null kalau dibatalkan. */
  async function promptNewGroup(seed) {
    const name = await askText(
      "Grup Baru",
      "Ketik nama grup baru:",
      seed || "",
      "Nama grup",
      function (value) {
        if (!value) return "Nama grup tidak boleh kosong.";
        if (settings.groups.indexOf(value) >= 0) {
          return "Grup \"" + value + "\" sudah ada.";
        }
        return null;
      }
    );
    if (name === null) return null;
    window.Store.addGroup(settings, name);
    // Main topic awal mengikuti pola template: hydro/<nama grup>.
    if (!window.Store.groupMainTopic(settings, name)) {
      window.Store.setGroupTopic(settings, name, defaultMainTopic(name));
    }
    refreshGroupList();
    render();
    return name;
  }

  /* Main topic default untuk grup baru: hydro/<nama>, tanpa spasi. */
  function defaultMainTopic(group) {
    return "hydro/" + String(group || "").trim().replace(/\s+/g, "-");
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
      }, UI_UPDATE_THROTTLE_MS);
      return;
    }
    lastRenderAt.set(widget.id, now);
    window.Widgets.updateWidget(card, widget);
  }
  refreshCard._timers = {};

  function saveWidgets() {
    window.Store.saveWidgets(widgets);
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

    const result = window.Widgets.extractValue(data, widget.path);
    if (!result.found) {
      widget.lastValue = undefined;
      widget.state = "no-data";
      return;
    }
    widget.lastValue = result.value;
    if (widget.type === "switch") {
      widget.switchOn = window.Widgets.isTruthyState(result.value);
      widget.state = "ok";
      return;
    }
    if (widget.type !== "text" && !window.Widgets.isNumeric(result.value)) {
      widget.state = "error";
    } else {
      widget.state = "ok";
    }
  }

  function handleMessage(topic, payloadText) {
    addLog("in", topic, payloadText);
    if (settings.simMode) return; // mode demo menguasai tampilan

    const parsed = window.Widgets.parsePayload(payloadText);
    widgets.forEach((widget) => {
      if (!widget.topic) return;
      if (!window.MqttClient.matchTopic(widget.topic, topic)) return;
      applyToWidget(widget, parsed.data, parsed.ok);
      refreshCard(widget);
    });
  }

  /* Mode demo: tiap grup GH disimulasikan pada topic-nya sendiri, jadi
     widget hanya diperbarui dari payload grupnya — bukan semua widget
     ikut berubah nilai seperti sebelumnya. */
  function handleSimTick(payload, topic) {
    addLog("in", topic || window.Simulator.topic(), JSON.stringify(payload));
    widgets.forEach((widget) => {
      if (!widget.topic) return;
      if (topic && !window.MqttClient.matchTopic(widget.topic, topic)) return;
      const result = window.Widgets.extractValue(payload, widget.path);
      widget.lastSeen = Date.now();
      if (!result.found) {
        widget.lastValue = undefined;
        widget.state = "no-data";
      } else {
        widget.lastValue = result.value;
        if (widget.type === "switch") {
          widget.switchOn = window.Widgets.isTruthyState(result.value);
          widget.state = "ok";
        } else {
          widget.state =
            widget.type !== "text" && !window.Widgets.isNumeric(result.value) ? "error" : "ok";
        }
      }
      refreshCard(widget);
    });
  }

  /* Sumber simulasi = satu topic per grup (main topic grup + sub topic
     telemetry), supaya tiap GH punya nilai demo yang berbeda. */
  function syncSimSources() {
    const sources = [];
    const seen = new Set();
    widgets.forEach((widget) => {
      if (!widget.topic || seen.has(widget.topic)) return;
      if (widget.type === "button") return;
      seen.add(widget.topic);
      const group = widget.group || "";
      const groupIndex = settings.groups.indexOf(group);
      sources.push({
        topic: widget.topic,
        index: groupIndex >= 0 ? groupIndex : sources.length,
        label: group || "ESP32",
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

    // Mode main topic grup: kalau widget terikat ke grup, yang diedit
    // hanya sub topic — topic lengkap berasal dari main topic grup.
    const groupName = widget ? widget.group : "";
    const mainTopic = groupName ? window.Store.groupMainTopic(settings, groupName) : "";
    const inherits = widget ? widget.groupTopic : Boolean(mainTopic);
    if (ui.f.groupTopic) ui.f.groupTopic.checked = inherits;
    setValue(ui.f.subTopic, widget && widget.subTopic ? widget.subTopic : window.AppConfig.GH_SUB_TELEMETRY);
    syncGroupTopicMode(mainTopic);

    syncFormForType();
    ui.modal.hidden = false;
    setTimeout(() => ui.f.title.focus(), 30);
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
     Saat diikat, field "Topic MQTT" jadi hasil turunan (tidak bisa diedit)
     dan sub topic yang bisa diedit — sesuai kebutuhan "main topic cukup
     diubah satu kali di header grup". */
  function syncGroupTopicMode(mainTopic) {
    const inherit = Boolean(ui.f.groupTopic && ui.f.groupTopic.checked);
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
    const inherit = Boolean(ui.f.groupTopic && ui.f.groupTopic.checked);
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
      if (!widget.group) return "Widget terikat main topic grup harus punya grup.";
      if (!effectiveMainTopic(widget.group)) {
        return "Grup \"" + widget.group + "\" belum punya main topic — ubah dari header grup.";
      }
      if (!widget.subTopic) return "Sub topic wajib diisi untuk widget terikat grup.";
    }
    if (widget.type !== "button" && widget.type !== "switch") {
      if (!widget.topic) return "Topic MQTT wajib diisi untuk widget ini.";
      if (!Number.isFinite(widget.min) || !Number.isFinite(widget.max)) {
        return "Min dan Max value harus berupa angka.";
      }
      if (widget.max <= widget.min) return "Max value harus lebih besar dari Min value.";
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
      return "Sub topic publish wajib diisi untuk tombol kontrol yang terikat grup.";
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
    toast(editingId ? "Widget diperbarui." : "Widget ditambahkan.", "ok");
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

  /* options: { title, message, defaultValue?, inputLabel?, confirmText?,
                danger?, validate? }.
     Resolve: string (mode teks) atau boolean (mode konfirmasi). */
  function openDialog(options) {
    // HTML lama (cache browser) belum punya markup dialog — beri tahu user.
    if (!ui.dialog || !ui.dlg.title) {
      toast("Dialog belum tersedia — muat ulang halaman (Ctrl+F5).", "err");
      return Promise.resolve(null);
    }
    const opts = options || {};
    dialogMode = typeof opts.defaultValue === "string" ? "text" : "confirm";
    dialogOptions = opts;

    ui.dlg.title.textContent = opts.title || "Konfirmasi";
    const message = opts.message || "";
    ui.dlg.message.textContent = message;
    ui.dlg.message.hidden = message === "";

    ui.dlg.inputBlock.hidden = dialogMode !== "text";
    ui.dlg.inputLabel.textContent = opts.inputLabel || "Nilai";
    setValue(ui.dlg.input, dialogMode === "text" ? opts.defaultValue : "");

    ui.dlg.error.hidden = true;
    ui.dlg.confirm.textContent = opts.confirmText || "OK";
    ui.dlg.confirm.classList.toggle("btn-danger", Boolean(opts.danger));
    ui.dlg.confirm.classList.toggle("btn-primary", !opts.danger);

    ui.dialog.hidden = false;
    const focusTarget = dialogMode === "text" ? ui.dlg.input : ui.dlg.confirm;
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
    dialogResolve = null;
    dialogOptions = null;
    if (!resolve) return;
    if (mode === "text") {
      resolve(action === "confirm" ? readText(ui.dlg.input) : null);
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
      const newState = window.Simulator.command(widget);
      addLog("out", widget.pubTopic, payload + "  (mode demo → state: " + newState + ")");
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

    if (settings.simMode) {
      const value = window.Simulator.command(widget, nextState ? 1 : 0);
      widget.switchOn = value === 1;
      addLog("out", widget.pubTopic, payload + "  (mode demo → " + (value ? "ON" : "OFF") + ")");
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
      widget.switchOn = nextState;
      addLog("out", widget.pubTopic, payload);
      window.Widgets.flashButton(card);
      refreshCard(widget);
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

  /* ══ Broker ═════════════════════════════════════════════════ */

  function openBrokerModal() {
    if (!ui.b.modal) {
      toast("Markup broker tidak ditemukan — muat ulang (Ctrl+F5).", "err");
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
    broker.host = ui.b.host.value.trim() || "localhost";
    broker.port = Number(ui.b.port.value) || DEFAULT_BROKER.port;
    broker.path = ui.b.path.value.trim() || DEFAULT_BROKER.path;
    broker.clientId = ui.b.clientId.value.trim();
    broker.username = ui.b.username.value.trim();
    broker.password = ui.b.password.value;
    broker.secure = ui.b.secure.checked;
    window.Store.saveBroker(broker);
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

  /* Pilih preset = isi otomatis host/port/path. */
  function applyPreset(name) {
    const preset = window.AppConfig.BROKER_PRESETS[name];
    if (!preset) return;
    ui.b.host.value = preset.host;
    ui.b.port.value = preset.port;
    ui.b.path.value = preset.path;
    ui.b.secure.checked = false;
  }

  /* Kalau host/port diubah manual, preset jadi "kustom". */
  function detectPreset() {
    const host = ui.b.host.value.trim();
    const port = Number(ui.b.port.value);
    const path = ui.b.path.value.trim() || "/mqtt";
    const presets = window.AppConfig.BROKER_PRESETS;
    for (const name of Object.keys(presets)) {
      const p = presets[name];
      if (p.host === host && p.port === port && p.path === path) {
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
    window.Store.saveSettings(settings);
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
        // Main topic grup ikut di-import; widget terikat grup dihitung ulang.
        Object.keys(result.groupTopics || {}).forEach((name) => {
          settings.groupTopics[name] = result.groupTopics[name];
        });
        settings.groupTopicsAdded = true;
        window.Store.saveSettings(settings);
        window.Store.resolveGroupTopics(widgets, settings);
        saveWidgets();
        window.Store.saveBroker(broker);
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
      if (!button) return;

      const section = button.closest(".widget-group");
      switch (button.dataset.act) {
        case "group-toggle":
          if (section) toggleGroup(section);
          return;
        case "group-topic":
          if (section) editGroupTopic(section);
          return;
        case "group-rename":
          if (section) renameGroup(section);
          return;
        case "group-delete":
          if (section) deleteGroup(section);
          return;
      }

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
    on(ui.f.groupTopic, "change", function () {
      syncGroupTopicMode();
    });
    on(ui.f.group, "input", function () {
      const main = window.Store.groupMainTopic(settings, readText(ui.f.group));
      if (main) syncGroupTopicMode(main);
    });
    on(ui.f.subTopic, "input", function () { syncGroupTopicMode(); });
    on(ui.f.pubSubTopic, "input", function () { syncGroupTopicMode(); });
    ui.f.zones.addEventListener("change", function () {
      setDisabled(ui.f.warn, !ui.f.zones.checked);
      setDisabled(ui.f.crit, !ui.f.zones.checked);
      setDisabled(ui.f.warnLow, !ui.f.zones.checked);
      setDisabled(ui.f.critLow, !ui.f.zones.checked);
    });

    ui.b.connect.addEventListener("click", connectBroker);
    ui.b.disconnect.addEventListener("click", disconnectBroker);
    ui.b.preset.addEventListener("change", function () {
      applyPreset(ui.b.preset.value);
      readBrokerForm();
    });
    [ui.b.host, ui.b.port, ui.b.path].forEach((el) => {
      el.addEventListener("input", function () {
        detectPreset();
        readBrokerForm();
      });
    });
    on(ui.b.openBtn, "click", openBrokerModal);
    on(ui.b.closeBtn, "click", closeBrokerModal);
    on(ui.b.backdrop, "click", closeBrokerModal);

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
      window.Store.saveSettings(settings);
      window.Store.resolveGroupTopics(widgets, settings);
      window.Store.saveWidgets(widgets);
      refreshGroupList();
      render();
      syncSubscriptions();
      syncSimSources();
      toast("Layout dikembalikan ke default.", "warn");
    });

    on(ui.dlg.cancel, "click", function () { closeDialog("cancel"); });
    on(ui.dlg.backdrop, "click", function () { closeDialog("cancel"); });
    on(ui.dlg.confirm, "click", function () {
      if (dialogMode === "text" && dialogOptions && dialogOptions.validate) {
        const problem = dialogOptions.validate(readText(ui.dlg.input));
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

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return { init: init, toast: toast, refreshCard: refreshCard };
})();
