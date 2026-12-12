/**
 * app.js
 * Interfaccia universale a 4 fasi per qualsiasi schema turni:
 *   1. Carica file (PDF, CSV, JSON) oppure genera a rotazione / compila manualmente
 *   2. Identificazione o personalizzazione profilo
 *   3. Tipi di turno, orari e sveglie intelligenti personalizzabili
 *   4. Calendario interattivo (con modifica singolo giorno), colori, export .ics e guida telefono
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'leggimi_il_turno_universal_v2';

  const state = {
    currentStep: 1,
    maxUnlockedStep: 1,
    parsedData: null,
    student: null,
    assignments: [],
    shiftTypes: TurniEngine.getDefaultShiftTypes(),
    activeCodes: ['M', 'P', 'N'],
    alarmRules: {},
    calendarColors: TurniEngine.getDefaultCalendarColors(),
    h12Pattern: 'giornaliero',
    dayOverrides: {}, // { 'YYYY-MM-DD': 'M' | 'R' | ... }
    calendarResult: null,
    activeMonthKey: null,
    availableMonthKeys: [],
    calendarView: 'grid',
    // Stato builder Fase 1
    cycleSequence: ['P', 'M', 'N', 'R', 'R'],
    manualDays: {}, // { 'YYYY-MM-DD': code }
    manualBrush: 'M',
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureShiftCodeExists(code, idxHint) {
    const c = TurniParser.normalizeCode(code);
    if (!c) return null;
    if (!state.shiftTypes[c]) {
      state.shiftTypes[c] = TurniEngine.createShiftType(c, idxHint || Object.keys(state.shiftTypes).length);
    }
    if (!state.alarmRules[c]) {
      state.alarmRules[c] = TurniEngine.getDefaultAlarmRule(c, state.shiftTypes[c]);
    }
    if (!state.calendarColors[c]) {
      state.calendarColors[c] = state.shiftTypes[c].color;
    }
    return c;
  }

  function initDefaultRules() {
    for (const [code, def] of Object.entries(state.shiftTypes)) {
      if (!state.alarmRules[code]) {
        state.alarmRules[code] = TurniEngine.getDefaultAlarmRule(code, def);
      }
    }
  }

  function loadPreferences() {
    initDefaultRules();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const prefs = JSON.parse(raw);
      if (prefs.shiftTypes) {
        for (const [k, v] of Object.entries(prefs.shiftTypes)) {
          state.shiftTypes[k] = Object.assign(TurniEngine.createShiftType(k, 0), v);
        }
      }
      if (prefs.alarmRules) {
        for (const [k, v] of Object.entries(prefs.alarmRules)) {
          state.alarmRules[k] = Object.assign(TurniEngine.getDefaultAlarmRule(k, state.shiftTypes[k]), v);
        }
      }
      if (prefs.calendarColors) {
        state.calendarColors = Object.assign(TurniEngine.getDefaultCalendarColors(), prefs.calendarColors);
      }
      if (prefs.h12Pattern) state.h12Pattern = prefs.h12Pattern;
      if (prefs.lastIdentity) {
        if (prefs.lastIdentity.cognome) $('input-cognome').value = prefs.lastIdentity.cognome;
        if (prefs.lastIdentity.nome) $('input-nome').value = prefs.lastIdentity.nome;
        if (prefs.lastIdentity.matricola) $('input-matricola').value = prefs.lastIdentity.matricola;
      }
    } catch (_) {
      // Ignora errori localStorage
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          shiftTypes: state.shiftTypes,
          alarmRules: state.alarmRules,
          calendarColors: state.calendarColors,
          h12Pattern: state.h12Pattern,
          lastIdentity: {
            cognome: $('input-cognome').value.trim(),
            nome: $('input-nome').value.trim(),
            matricola: $('input-matricola').value.trim(),
          },
        })
      );
    } catch (_) {
      // Ignora errori localStorage
    }
  }

  /* ---------------------- NAVIGAZIONE FASI ---------------------- */
  function goToStep(step) {
    if (step > state.maxUnlockedStep) return;
    state.currentStep = step;

    document.querySelectorAll('.phase-card').forEach((el, idx) => {
      el.classList.toggle('active', idx + 1 === step);
    });

    document.querySelectorAll('.step-item').forEach((btn) => {
      const s = Number(btn.dataset.step);
      btn.disabled = s > state.maxUnlockedStep;
      btn.classList.toggle('active', s === step);
      btn.classList.toggle('done', s < step && s <= state.maxUnlockedStep);
    });

    if (step === 2) setupPhase2();
    else if (step === 3) renderPhase3();
    else if (step === 4) generateAndRenderCalendar();

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function unlockStep(step) {
    if (step > state.maxUnlockedStep) state.maxUnlockedStep = step;
    document.querySelectorAll('.step-item').forEach((btn) => {
      btn.disabled = Number(btn.dataset.step) > state.maxUnlockedStep;
    });
  }

  function showStatus(el, type, html) {
    el.className = `status-box ${type}`;
    el.innerHTML = html;
    el.classList.remove('hidden');
  }

  /* ---------------------- FASE 1: GESTIONE SORGENTI ---------------------- */
  function applyParsedSchedule(parsed, label) {
    const statusEl = $('parse-status');
    const summaryEl = $('parse-summary');
    const detailsEl = $('parse-details');
    const nextBtn = $('btn-to-phase-2');
    const monthPrompt = $('csv-month-prompt');

    state.parsedData = parsed;
    state.dayOverrides = {};

    if (parsed.needsMonthYear) {
      monthPrompt.classList.remove('hidden');
      showStatus(statusEl, 'warn', `File <strong>${escapeHtml(label)}</strong> letto (${parsed.studentCount} righe), seleziona Mese e Anno qui sopra per completare.`);
      summaryEl.classList.add('hidden');
      detailsEl.classList.add('hidden');
      nextBtn.disabled = true;
      return;
    }
    monthPrompt.classList.add('hidden');

    if (parsed.months.length === 0 && parsed.assignments.length === 0) {
      showStatus(statusEl, 'error', 'Non sono riuscito a riconoscere turni validi in questo file. Prova un altro PDF/CSV oppure usa "Genera a Rotazione" / "Compila".');
      summaryEl.classList.add('hidden');
      detailsEl.classList.add('hidden');
      nextBtn.disabled = true;
      return;
    }

    // Registra automaticamente tutti i codici turno trovati + eventuali orari suggeriti da CSV
    const detected = parsed.detectedCodes && parsed.detectedCodes.length > 0 ? parsed.detectedCodes : ['M', 'P', 'N'];
    detected.forEach((c, idx) => ensureShiftCodeExists(c, idx));
    if (parsed.suggestedTimes) {
      for (const [c, t] of Object.entries(parsed.suggestedTimes)) {
        if (state.shiftTypes[c]) {
          state.shiftTypes[c].start = t.start;
          state.shiftTypes[c].end = t.end;
        }
      }
    }
    state.activeCodes = Array.from(new Set(detected));

    $('stat-months').textContent = parsed.months.length;
    $('stat-students').textContent = parsed.studentCount;
    $('stat-hospitals').textContent = state.activeCodes.length;
    summaryEl.classList.remove('hidden');

    const monthsList = parsed.months.map((m) => m.label).join(', ') || 'Personalizzato';
    const codesList = state.activeCodes.join(', ') || '—';
    $('parse-details-body').innerHTML = `
      <p><strong>Origine:</strong> ${escapeHtml(label)}</p>
      <p><strong>Mesi rilevati:</strong> ${escapeHtml(monthsList)}</p>
      <p><strong>Codici turno:</strong> ${escapeHtml(codesList)}</p>
    `;
    detailsEl.classList.remove('hidden');

    showStatus(statusEl, 'success', `Schema <strong>${escapeHtml(label)}</strong> pronto!`);
    nextBtn.disabled = parsed.assignments.length === 0;
    if (parsed.assignments.length > 0) {
      unlockStep(2);
    }
  }

  async function handleSelectedFile(file) {
    if (!file) return;
    const statusEl = $('parse-status');
    const nameLower = file.name.toLowerCase();
    showStatus(statusEl, 'info', `Analisi di <strong>${escapeHtml(file.name)}</strong> in corso...`);

    try {
      if (nameLower.endsWith('.pdf') || file.type === 'application/pdf') {
        const buf = await file.arrayBuffer();
        const parsed = await TurniParser.parseTurniPdf(buf);
        applyParsedSchedule(parsed, file.name);
      } else if (nameLower.endsWith('.json')) {
        const text = await file.text();
        const parsed = TurniParser.parseJsonTurni(text);
        applyParsedSchedule(parsed, file.name);
      } else {
        const text = await file.text();
        const parsed = TurniParser.parseCsvTurni(text);
        applyParsedSchedule(parsed, file.name);
      }
    } catch (err) {
      console.error(err);
      showStatus(statusEl, 'error', `Errore lettura file: ${escapeHtml(err.message || String(err))}`);
    }
  }

  async function loadWorkspaceSamplePdf() {
    const statusEl = $('parse-status');
    try {
      showStatus(statusEl, 'info', 'Caricamento di <code>assegnazioni definitive.pdf</code>...');
      const resp = await fetch('./assegnazioni%20definitive.pdf');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const parsed = await TurniParser.parseTurniPdf(buf);
      applyParsedSchedule(parsed, 'assegnazioni definitive.pdf');
    } catch (_) {
      showStatus(
        statusEl,
        'warn',
        'File di esempio non disponibile in questo contesto. Carica un qualsiasi PDF o CSV dal tuo dispositivo oppure usa i tab <strong>Genera a Rotazione</strong> / <strong>Compila</strong>.'
      );
    }
  }

  /* ---------------------- BUILDER ROTAZIONE & MANUALE ---------------------- */
  function renderCycleSequence() {
    const box = $('cycle-sequence-list');
    box.innerHTML = '';
    if (state.cycleSequence.length === 0) {
      box.innerHTML = '<span class="hint-text">Nessun giorno nella sequenza. Clicca i turni sopra per costruirla.</span>';
      return;
    }
    state.cycleSequence.forEach((code, idx) => {
      const pill = document.createElement('span');
      pill.className = 'seq-pill';
      pill.innerHTML = `<span>${idx + 1}. ${escapeHtml(code)}</span><button type="button" aria-label="Rimuovi">✕</button>`;
      pill.querySelector('button').addEventListener('click', () => {
        state.cycleSequence.splice(idx, 1);
        renderCycleSequence();
      });
      box.appendChild(pill);
    });
  }

  function renderManualPainter() {
    const brushBox = $('manual-brush-buttons');
    const gridBox = $('manual-days-grid');
    const year = parseInt($('manual-year').value, 10) || 2026;
    const month = parseInt($('manual-month').value, 10) || 12;

    const paletteCodes = ['M', 'P', 'N', 'G', 'R'];
    for (const c of Object.keys(state.shiftTypes)) {
      if (!paletteCodes.includes(c) && !state.shiftTypes[c].isRest) paletteCodes.push(c);
    }

    brushBox.innerHTML = '';
    for (const c of paletteCodes) {
      const def = state.shiftTypes[c] || TurniEngine.createShiftType(c, 0);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip-add ${state.manualBrush === c ? 'active-brush' : ''}`;
      btn.style.borderColor = def.color;
      btn.style.background = state.manualBrush === c ? TurniEngine.hexToSoftBg(def.color, 0.22) : '#fff';
      btn.textContent = c === 'R' ? 'Riposo (R)' : `${c} (${def.name})`;
      btn.addEventListener('click', () => {
        state.manualBrush = c;
        renderManualPainter();
      });
      brushBox.appendChild(btn);
    }

    const daysInMonth = new Date(year, month, 0).getDate();
    gridBox.innerHTML = '';
    for (let d = 1; d <= daysInMonth; d++) {
      const dateISO = TurniParser.toISODate(year, month, d);
      const current = state.manualDays[dateISO] || '';
      const def = current ? (state.shiftTypes[current] || TurniEngine.createShiftType(current, 0)) : null;

      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'manual-day-btn';
      if (def) {
        cell.style.background = TurniEngine.hexToSoftBg(def.color, 0.16);
        cell.style.borderColor = def.color;
      }
      cell.innerHTML = `<strong>${d}</strong><span>${escapeHtml(current || '—')}</span>`;
      cell.addEventListener('click', () => {
        if (state.manualDays[dateISO] === state.manualBrush) {
          delete state.manualDays[dateISO];
        } else {
          state.manualDays[dateISO] = state.manualBrush;
        }
        renderManualPainter();
      });
      gridBox.appendChild(cell);
    }
  }

  /* ---------------------- FASE 2: IDENTIFICAZIONE FLESSIBILE ---------------------- */
  function setupPhase2() {
    if (!state.parsedData) return;
    const hasPeople = Boolean(state.parsedData.hasPeopleList);
    const quickBox = $('quick-picker-box');
    const sel = $('select-roster-entity');
    const feedback = $('student-search-feedback');
    const profileBox = $('student-profile-box');

    feedback.classList.add('hidden');

    if (hasPeople) {
      $('p2-desc').textContent = 'Cerca il tuo nominativo/ID nel file caricato oppure seleziona la tua riga dal menu qui sotto.';
      $('tag-opt-cognome').textContent = '';
      $('tag-opt-nome').textContent = '';
      $('field-matricola-wrap').classList.remove('hidden');
      $('btn-search-identity').textContent = 'Cerca i miei turni';

      const entities = TurniParser.getRosterEntities(state.parsedData);
      sel.innerHTML = '<option value="">— Seleziona dall\'elenco —</option>';
      for (const ent of entities) {
        const opt = document.createElement('option');
        opt.value = ent.key;
        opt.textContent = ent.display;
        sel.appendChild(opt);
      }
      quickBox.classList.remove('hidden');

      // Se già cercato in precedenza su questo schema, mantieni lo stato
      if (state.assignments.length > 0) {
        profileBox.classList.remove('hidden');
        $('btn-to-phase-3').disabled = false;
      } else {
        profileBox.classList.add('hidden');
        $('btn-to-phase-3').disabled = true;
      }
    } else {
      $('p2-desc').textContent = 'Inserisci (facoltativamente) il tuo nome per intestare il calendario esportato sul telefono, oppure prosegui subito.';
      $('tag-opt-cognome').textContent = '(opzionale)';
      $('tag-opt-nome').textContent = '(opzionale)';
      $('field-matricola-wrap').classList.add('hidden');
      quickBox.classList.add('hidden');
      $('btn-search-identity').textContent = 'Applica intestazione';

      // Auto-conferma schema personale
      const res = TurniParser.findStudentAssignments(state.parsedData, {
        cognome: $('input-cognome').value.trim(),
        nome: $('input-nome').value.trim(),
        matricola: '',
      });
      applyStudentSearchResult(res);
    }
  }

  function applyStudentSearchResult(res) {
    const feedback = $('student-search-feedback');
    const profileBox = $('student-profile-box');
    const nextBtn = $('btn-to-phase-3');

    if (res.status === 'not_found') {
      showStatus(feedback, 'error', 'Nessuna corrispondenza trovata. Prova a selezionare il tuo nome dal menu a tendina o controlla ID/Nome.');
      profileBox.classList.add('hidden');
      nextBtn.disabled = true;
      return;
    }

    state.student = res.student;
    state.assignments = res.assignments;
    savePreferences();

    if (res.status === 'matricola_mismatch_name') {
      showStatus(feedback, 'warn', `ID trovato per <strong>${escapeHtml(res.student.cognome)} ${escapeHtml(res.student.nome)}</strong>. Verifica che sia il tuo profilo.`);
    } else {
      feedback.classList.add('hidden');
    }

    const fullName = [res.student.cognome, res.student.nome].filter(Boolean).join(' ') || 'Il mio Calendario';
    $('student-full-name').textContent = fullName;
    const metaParts = [];
    if (res.student.matricola) metaParts.push(`ID/Matricola: ${res.student.matricola}`);
    metaParts.push(`${res.assignments.length} ${res.assignments.length === 1 ? 'periodo' : 'periodi'}`);
    $('student-meta').textContent = metaParts.join(' · ');
    profileBox.classList.remove('hidden');

    renderAssignmentsList();
    nextBtn.disabled = state.assignments.length === 0;
    if (state.assignments.length > 0) {
      unlockStep(3);
      unlockStep(4);
    }
  }

  function renderAssignmentsList() {
    const container = $('assignments-list');
    container.innerHTML = '';

    for (const assign of state.assignments) {
      const card = document.createElement('div');
      card.className = `assignment-card ${assign.enabled ? '' : 'inactive'}`;
      const turnoDesc = assign.turno === 'DIRECT'
        ? 'Schema diretto'
        : assign.turno === 'H12'
          ? 'H12'
          : assign.turno === 'GIORNALIERO'
            ? 'Giornaliero'
            : /^\d+$/.test(assign.turno)
              ? `${assign.turno}° Turno`
              : assign.turno;

      card.innerHTML = `
        <div class="assignment-main">
          <span class="assignment-period">${escapeHtml(assign.periodLabel)}</span>
          <span class="assignment-title">${escapeHtml(assign.unit)} — ${escapeHtml(turnoDesc)}</span>
          <span class="assignment-sub">${escapeHtml(assign.hospital)}</span>
        </div>
        <label class="assignment-toggle">
          <input type="checkbox" ${assign.enabled ? 'checked' : ''} />
          <span>Includi</span>
        </label>
      `;

      const cb = card.querySelector('input[type="checkbox"]');
      cb.addEventListener('change', () => {
        assign.enabled = cb.checked;
        card.classList.toggle('inactive', !assign.enabled);
        $('btn-to-phase-3').disabled = !state.assignments.some((a) => a.enabled);
      });
      container.appendChild(card);
    }
  }

  function handleIdentitySearch(e) {
    e.preventDefault();
    if (!state.parsedData) return;
    const res = TurniParser.findStudentAssignments(state.parsedData, {
      cognome: $('input-cognome').value.trim(),
      nome: $('input-nome').value.trim(),
      matricola: $('input-matricola').value.trim(),
      entityKey: $('select-roster-entity').value,
    });
    applyStudentSearchResult(res);
  }

  /* ---------------------- FASE 3: TURNI DINAMICI & SVEGLIE ---------------------- */
  function getActiveWorkingCodes() {
    const working = [];
    for (const c of state.activeCodes) {
      const def = state.shiftTypes[c];
      if (def && !def.isRest) working.push(c);
    }
    return working.length > 0 ? working : ['M', 'P', 'N'];
  }

  function hasH12Assignment() {
    return state.assignments.some((a) => a.enabled && a.turno === 'H12');
  }

  function formatAlarmResultText(code) {
    const def = state.shiftTypes[code];
    if (!def || def.isRest) return 'Giorno di riposo';
    const sample = TurniEngine.computeAlarmForShift('2026-10-10', code, state.shiftTypes, state.alarmRules);
    if (!sample.alarmEnabled) return 'Sveglia disattivata';
    const dayNote = sample.alarmDate !== sample.shiftStartDate ? ' (giorno prima)' : '';
    const secNote = sample.secondaryAlarmTime ? ` + 2ª alle ${sample.secondaryAlarmTime}` : '';
    return `Turno ${sample.shiftStartTime} → Sveglia ${sample.alarmTime}${dayNote}${secNote}`;
  }

  function updateAlarmPreviewPills() {
    const codes = getActiveWorkingCodes();
    for (const code of codes) {
      const pill = document.getElementById(`alarm-pill-${code}`);
      if (pill) pill.textContent = formatAlarmResultText(code);
    }

    const previewEl = $('alarm-live-preview');
    previewEl.innerHTML = '<strong>Anteprima sveglie attive:</strong> ' + codes.map((c) => {
      const def = state.shiftTypes[c];
      return `<span class="shift-tag" style="background:${TurniEngine.hexToSoftBg(def.color, 0.18)}; color:${def.color}; border:1px solid ${def.color};">${escapeHtml(def.name)}: ${escapeHtml(formatAlarmResultText(c).replace(/^Turno \d{2}:\d{2} → /, ''))}</span>`;
    }).join(' ');
  }

  function renderShiftTypeCards() {
    const container = $('shift-types-container');
    container.innerHTML = '';

    for (const code of state.activeCodes) {
      ensureShiftCodeExists(code);
      const def = state.shiftTypes[code];
      const row = document.createElement('div');
      row.className = 'shift-time-row';
      row.innerHTML = `
        <div class="shift-type-top">
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="shift-tag" style="background:${TurniEngine.hexToSoftBg(def.color, 0.2)}; color:${def.color}; border:1px solid ${def.color};">${escapeHtml(code)}</span>
            <input type="text" class="shift-type-name-input" value="${escapeHtml(def.name)}" title="Nome visualizzato" />
          </div>
          <label class="rest-toggle-inline">
            <input type="checkbox" class="shift-is-rest" ${def.isRest ? 'checked' : ''} />
            Riposo (no sveglia)
          </label>
        </div>
        <div class="time-pair ${def.isRest ? 'hidden' : ''}">
          <label>Inizio <input type="time" class="shift-start" value="${def.start}" /></label>
          <label>Fine <input type="time" class="shift-end" value="${def.end}" /></label>
        </div>
      `;

      const nameIn = row.querySelector('.shift-type-name-input');
      const restCb = row.querySelector('.shift-is-rest');
      const startIn = row.querySelector('.shift-start');
      const endIn = row.querySelector('.shift-end');
      const timePair = row.querySelector('.time-pair');

      const onChange = () => {
        def.name = nameIn.value.trim() || code;
        def.isRest = restCb.checked;
        def.start = startIn.value || '08:00';
        def.end = endIn.value || '16:00';
        timePair.classList.toggle('hidden', def.isRest);
        savePreferences();
        renderAlarmRulesCards();
        updateAlarmPreviewPills();
      };

      nameIn.addEventListener('input', () => {
        def.name = nameIn.value.trim() || code;
        savePreferences();
        updateAlarmPreviewPills();
      });
      restCb.addEventListener('change', onChange);
      startIn.addEventListener('change', onChange);
      endIn.addEventListener('change', onChange);
      container.appendChild(row);
    }
  }

  function renderAlarmRulesCards() {
    const container = $('alarm-rules-container');
    container.innerHTML = '';
    const codes = getActiveWorkingCodes();

    for (const code of codes) {
      ensureShiftCodeExists(code);
      const rule = state.alarmRules[code];
      const def = state.shiftTypes[code];
      const card = document.createElement('div');
      card.className = 'alarm-rule-card';

      card.innerHTML = `
        <div class="alarm-rule-head">
          <label class="alarm-rule-toggle">
            <input type="checkbox" class="rule-enabled" ${rule.enabled ? 'checked' : ''} />
            <span class="shift-tag" style="background:${TurniEngine.hexToSoftBg(def.color, 0.2)}; color:${def.color}; border:1px solid ${def.color};">${escapeHtml(code)} · ${escapeHtml(def.name)}</span>
          </label>
          <span class="alarm-result-pill" id="alarm-pill-${escapeHtml(code)}">${escapeHtml(formatAlarmResultText(code))}</span>
        </div>

        <div class="alarm-rule-body ${rule.enabled ? '' : 'disabled'}">
          <div class="mini-field">
            <label>Modalità sveglia</label>
            <select class="rule-mode">
              <option value="offset" ${rule.mode === 'offset' ? 'selected' : ''}>Prima dell'inizio turno</option>
              <option value="fixed" ${rule.mode === 'fixed' ? 'selected' : ''}>Orario fisso</option>
            </select>
          </div>

          <div class="mini-field rule-offset-wrap ${rule.mode === 'offset' ? '' : 'hidden'}">
            <label>Anticipo (Ore / Minuti)</label>
            <div class="offset-inputs">
              <input type="number" class="rule-hours" min="0" max="12" value="${rule.offsetHours}" title="Ore prima" />
              <input type="number" class="rule-mins" min="0" max="59" step="5" value="${rule.offsetMinutes}" title="Minuti prima" />
            </div>
          </div>

          <div class="mini-field rule-fixed-wrap ${rule.mode === 'fixed' ? '' : 'hidden'}">
            <label>Ora sveglia fissa</label>
            <input type="time" class="rule-fixed-time" value="${rule.fixedTime}" />
          </div>

          <div class="mini-field">
            <label>
              <input type="checkbox" class="rule-sec-enabled" ${rule.secondaryEnabled ? 'checked' : ''} />
              2ª sveglia di sicurezza (+min)
            </label>
            <input type="number" class="rule-sec-delay" min="5" max="60" step="5" value="${rule.secondaryDelayMin}" ${rule.secondaryEnabled ? '' : 'disabled'} />
          </div>

          <div class="mini-field">
            <label>Etichetta sveglia</label>
            <input type="text" class="rule-label" value="${escapeHtml(rule.label)}" />
          </div>
        </div>
      `;

      const enabledCb = card.querySelector('.rule-enabled');
      const bodyEl = card.querySelector('.alarm-rule-body');
      const modeSel = card.querySelector('.rule-mode');
      const offsetWrap = card.querySelector('.rule-offset-wrap');
      const fixedWrap = card.querySelector('.rule-fixed-wrap');
      const hoursIn = card.querySelector('.rule-hours');
      const minsIn = card.querySelector('.rule-mins');
      const fixedIn = card.querySelector('.rule-fixed-time');
      const secCb = card.querySelector('.rule-sec-enabled');
      const secDelay = card.querySelector('.rule-sec-delay');
      const labelIn = card.querySelector('.rule-label');

      const updateRule = () => {
        rule.enabled = enabledCb.checked;
        rule.mode = modeSel.value;
        rule.offsetHours = Math.max(0, Math.min(12, parseInt(hoursIn.value, 10) || 0));
        rule.offsetMinutes = Math.max(0, Math.min(59, parseInt(minsIn.value, 10) || 0));
        rule.fixedTime = fixedIn.value || '05:00';
        rule.secondaryEnabled = secCb.checked;
        rule.secondaryDelayMin = Math.max(5, Math.min(60, parseInt(secDelay.value, 10) || 15));
        rule.label = labelIn.value.trim() || `Sveglia ${def.name}`;

        bodyEl.classList.toggle('disabled', !rule.enabled);
        offsetWrap.classList.toggle('hidden', rule.mode !== 'offset');
        fixedWrap.classList.toggle('hidden', rule.mode !== 'fixed');
        secDelay.disabled = !rule.secondaryEnabled;

        savePreferences();
        updateAlarmPreviewPills();
      };

      [enabledCb, modeSel, hoursIn, minsIn, fixedIn, secCb, secDelay, labelIn].forEach((el) => {
        el.addEventListener('change', updateRule);
        el.addEventListener('input', updateRule);
      });

      container.appendChild(card);
    }
  }

  function renderPhase3() {
    $('h12-pattern').value = state.h12Pattern;
    $('h12-days-box').classList.toggle('hidden', !hasH12Assignment());
    renderShiftTypeCards();
    renderAlarmRulesCards();
    updateAlarmPreviewPills();
  }

  /* ---------------------- FASE 4: CALENDARIO & INTEGRAZIONE ---------------------- */
  function generateAndRenderCalendar() {
    if (!state.parsedData || !state.student) return;

    const result = TurniEngine.buildStudentCalendar(
      state.parsedData,
      state.assignments,
      state.shiftTypes,
      state.alarmRules,
      state.h12Pattern,
      state.dayOverrides
    );
    state.calendarResult = result;

    const profileLabel = [state.student.cognome, state.student.nome].filter(Boolean).join(' ') || 'Profilo personale';
    const idSuffix = state.student.matricola ? ` (ID <code>${escapeHtml(state.student.matricola)}</code>)` : '';
    $('p4-summary-desc').innerHTML = `
      <strong>${escapeHtml(profileLabel)}</strong>${idSuffix} —
      ${result.stats.totalShifts} turni programmati e ${result.stats.alarmsCount} sveglie intelligenti calcolate.
      Tocca un giorno per visualizzarlo o modificarlo.
    `;

    const codeEntries = Object.entries(result.stats.byCode);
    const statCards = [
      `<div class="stat-card"><span class="stat-value">${result.stats.totalShifts}</span><span class="stat-label">Turni totali</span></div>`,
      `<div class="stat-card"><span class="stat-value">${result.stats.alarmsCount}</span><span class="stat-label">Sveglie attive</span></div>`,
    ];
    for (const [code, cnt] of codeEntries.slice(0, 2)) {
      const def = state.shiftTypes[code] || TurniEngine.createShiftType(code, 0);
      statCards.push(`<div class="stat-card"><span class="stat-value" style="color:${def.color};">${cnt}</span><span class="stat-label">${escapeHtml(def.name)} (${escapeHtml(code)})</span></div>`);
    }
    $('calendar-stats').innerHTML = statCards.join('');

    renderLegend();

    const monthsSet = new Set();
    for (const a of state.assignments.filter((x) => x.enabled)) {
      if (!a.startDate || !a.endDate) continue;
      let [sy, sm] = a.startDate.split('-').map(Number);
      const [ey, em] = a.endDate.split('-').map(Number);
      while (sy < ey || (sy === ey && sm <= em)) {
        monthsSet.add(`${sy}-${TurniEngine.pad2(sm)}`);
        sm++;
        if (sm > 12) { sm = 1; sy++; }
      }
    }
    state.availableMonthKeys = Array.from(monthsSet).sort();
    if (!state.activeMonthKey || !monthsSet.has(state.activeMonthKey)) {
      state.activeMonthKey = state.availableMonthKeys[0] || '2026-10';
    }

    renderCalendarColorControls();
    renderActiveMonth();
    renderAlarmsMiniList();
  }

  function renderLegend() {
    const leg = $('calendar-legend');
    const parts = getActiveWorkingCodes().map((code) => {
      const def = state.shiftTypes[code];
      const bg = TurniEngine.hexToSoftBg(def.color, 0.2);
      return `<span class="legend-item"><span class="dot-badge" style="background:${bg}; color:${def.color}; border:1px solid ${def.color};">${escapeHtml(code)}</span> ${escapeHtml(def.name)}</span>`;
    });
    parts.push('<span class="legend-item"><span class="dot-badge badge-R"></span> Riposo</span>');
    leg.innerHTML = parts.join('');
  }

  function renderCalendarColorControls() {
    const grid = $('calendar-colors-grid');
    const splitBox = $('split-ics-buttons');
    if (!grid || !splitBox || !state.calendarResult) return;

    const workingCodes = getActiveWorkingCodes();
    const items = workingCodes.map((code) => {
      const def = state.shiftTypes[code];
      return {
        key: code,
        label: `${def.name} (${code})`,
        count: state.calendarResult.stats.byCode[code] || 0,
      };
    });
    items.push({ key: 'ALARM', label: '⏰ Sveglie', count: state.calendarResult.stats.alarmsCount });

    grid.innerHTML = '';
    for (const it of items) {
      const currentColor = state.calendarColors[it.key] || (state.shiftTypes[it.key] && state.shiftTypes[it.key].color) || '#0f766e';
      const wrap = document.createElement('label');
      wrap.className = 'color-option-item';
      wrap.innerHTML = `
        <span>${escapeHtml(it.label)}</span>
        <input type="color" value="${escapeHtml(currentColor)}" data-color-key="${escapeHtml(it.key)}" />
      `;
      const input = wrap.querySelector('input');
      input.addEventListener('input', () => {
        state.calendarColors[it.key] = input.value;
        if (state.shiftTypes[it.key]) {
          state.shiftTypes[it.key].color = input.value;
        }
        savePreferences();
        updateSplitButtonDots();
        renderLegend();
        renderActiveMonth();
      });
      grid.appendChild(wrap);
    }

    splitBox.innerHTML = '';
    for (const it of items) {
      if (it.count === 0) continue;
      const hex = state.calendarColors[it.key] || (state.shiftTypes[it.key] && state.shiftTypes[it.key].color) || '#0f766e';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-color-ics';
      btn.dataset.splitKey = it.key;
      btn.innerHTML = `
        <span class="color-swatch-dot" style="background:${escapeHtml(hex)}"></span>
        <span>${escapeHtml(it.label)} (${it.count})</span>
      `;
      btn.addEventListener('click', () => downloadSplitIcs(it.key, it.label));
      splitBox.appendChild(btn);
    }
  }

  function updateSplitButtonDots() {
    document.querySelectorAll('#split-ics-buttons .btn-color-ics').forEach((btn) => {
      const key = btn.dataset.splitKey;
      const dot = btn.querySelector('.color-swatch-dot');
      if (dot && state.calendarColors[key]) dot.style.background = state.calendarColors[key];
    });
  }

  function downloadSplitIcs(key, label) {
    if (!state.calendarResult) return;
    const colorHex = state.calendarColors[key] || '#0f766e';
    const profileLabel = state.student ? [state.student.cognome, state.student.nome].filter(Boolean).join(' ') : 'Turni';

    if (key === 'ALARM') {
      const ics = TurniEngine.buildIcsContent(state.calendarResult.events, state.student, {
        includeShiftEvents: false,
        includeAlarmEvents: true,
        includeSecondaryAlarm: $('opt-include-secondary-alarm').checked,
        calendarName: `Sveglie ${profileLabel}`,
        colors: state.calendarColors,
        calendarColorHex: colorHex,
      });
      downloadBlob(ics, `sveglie_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
      return;
    }

    const filteredEvents = state.calendarResult.events.filter((e) => e.shiftCode === key);
    const ics = TurniEngine.buildIcsContent(filteredEvents, state.student, {
      includeShiftEvents: true,
      includeAlarmEvents: false,
      includeSecondaryAlarm: $('opt-include-secondary-alarm').checked,
      calendarName: `${label} - ${profileLabel}`,
      colors: state.calendarColors,
      calendarColorHex: colorHex,
    });
    downloadBlob(ics, `turni_${key.toLowerCase()}_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
  }

  function renderActiveMonth() {
    if (!state.activeMonthKey || !state.calendarResult) return;
    const [year, month] = state.activeMonthKey.split('-').map(Number);
    $('current-month-label').textContent = `${TurniParser.MONTH_NAMES_IT[month]} ${year}`;

    const idx = state.availableMonthKeys.indexOf(state.activeMonthKey);
    $('btn-prev-month').disabled = idx <= 0;
    $('btn-next-month').disabled = idx === -1 || idx >= state.availableMonthKeys.length - 1;

    renderCalendarGrid(year, month);
    renderCalendarList(state.activeMonthKey);
  }

  function renderCalendarGrid(year, month) {
    const container = $('calendar-days');
    container.innerHTML = '';

    const firstDayDate = new Date(Date.UTC(year, month - 1, 1));
    const startOffset = (firstDayDate.getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-cell outside';
      container.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dateISO = `${year}-${TurniEngine.pad2(month)}-${TurniEngine.pad2(d)}`;
      const dayInfo = state.calendarResult.daysMap[dateISO] || { dateISO, shifts: [], suspension: null, inPeriod: false };
      const cell = document.createElement('div');

      if (dayInfo.suspension && dayInfo.shifts.length === 0) {
        cell.className = 'cal-cell shift-S clickable';
        cell.innerHTML = `
          <div class="cal-day-num"><span>${d}</span></div>
          <span class="cal-shift-pill badge-S"><span class="cal-shift-code">Sosp</span></span>
          <span class="cal-dept-line" title="${escapeHtml(dayInfo.suspension)}">${escapeHtml(dayInfo.suspension)}</span>
        `;
        cell.addEventListener('click', () => openDayModal(dateISO, dayInfo));
        container.appendChild(cell);
        continue;
      }

      if (dayInfo.shifts.length === 0) {
        cell.className = 'cal-cell clickable';
        cell.innerHTML = `
          <div class="cal-day-num"><span>${d}</span></div>
          <span class="cal-alarm-line cal-rest-label" style="opacity:0.55;">${dayInfo.inPeriod ? 'Riposo' : ''}</span>
        `;
        cell.addEventListener('click', () => openDayModal(dateISO, dayInfo));
        container.appendChild(cell);
        continue;
      }

      const mainShift = dayInfo.shifts[0];
      const hex = state.calendarColors[mainShift.shiftCode] || mainShift.shiftColor || '#0f766e';
      cell.className = 'cal-cell clickable';
      cell.style.background = TurniEngine.hexToSoftBg(hex, 0.11);
      cell.style.borderColor = TurniEngine.hexToSoftBg(hex, 0.55);

      const pillsHtml = dayInfo.shifts
        .map((s) => {
          const cHex = state.calendarColors[s.shiftCode] || s.shiftColor || '#0f766e';
          return `<span class="cal-shift-pill" style="background:${TurniEngine.hexToSoftBg(cHex, 0.22)}; color:${cHex}; border:1px solid ${cHex};"><span class="cal-shift-code">${escapeHtml(s.shiftCode)}</span><span class="cal-shift-time">${s.shiftStartTime}</span></span>`;
        })
        .join('');

      const alarmLine = mainShift.alarmEnabled
        ? `<span class="cal-alarm-line"><span class="cal-alarm-icon">⏰ </span>${mainShift.alarmTime}</span>`
        : '';

      cell.innerHTML = `
        <div class="cal-day-num"><span>${d}</span></div>
        ${pillsHtml}
        ${alarmLine}
        <span class="cal-dept-line" title="${escapeHtml(mainShift.unit)}">${escapeHtml(mainShift.unit)}</span>
      `;
      cell.addEventListener('click', () => openDayModal(dateISO, dayInfo));
      container.appendChild(cell);
    }
  }

  function renderCalendarList(monthKey) {
    const container = $('calendar-list-view');
    const monthEvents = state.calendarResult.events.filter((e) => e.dateISO.startsWith(monthKey));
    if (monthEvents.length === 0) {
      container.innerHTML = '<p class="hint-text">Nessun turno lavorativo previsto in questo mese.</p>';
      return;
    }

    container.innerHTML = '';
    for (const ev of monthEvents) {
      const row = document.createElement('div');
      row.className = 'list-row';
      const [, m, d] = ev.dateISO.split('-');
      const hex = state.calendarColors[ev.shiftCode] || ev.shiftColor || '#0f766e';
      const alarmTxt = ev.alarmEnabled
        ? `⏰ ${ev.alarmTime}${ev.alarmDate !== ev.dateISO ? ' (sera prima)' : ''}${ev.secondaryAlarmTime ? ` / ${ev.secondaryAlarmTime}` : ''}`
        : 'Nessuna sveglia';

      row.innerHTML = `
        <div class="list-date">${ev.weekday.slice(0, 3)} ${d}/${m}</div>
        <div><span class="cal-shift-pill" style="background:${TurniEngine.hexToSoftBg(hex, 0.2)}; color:${hex}; border:1px solid ${hex};">${escapeHtml(ev.shiftCode)} · ${ev.shiftStartTime}–${ev.shiftEndTime}</span></div>
        <div>
          <strong>${escapeHtml(ev.unit)}</strong>
          <div class="hint-text">${escapeHtml(ev.hospital || ev.turnoLabel)}</div>
        </div>
        <div class="list-alarm">${escapeHtml(alarmTxt)}</div>
      `;
      container.appendChild(row);
    }
  }

  function renderAlarmsMiniList() {
    const el = $('alarms-mini-list');
    const alarms = state.calendarResult.events.filter((e) => e.alarmEnabled);
    if (alarms.length === 0) {
      el.innerHTML = '<span class="hint-text">Nessuna sveglia attiva. Attivale nella Fase 3.</span>';
      return;
    }
    el.innerHTML =
      alarms
        .slice(0, 60)
        .map((e) => `<div><strong>${e.alarmDate} ${e.alarmTime}</strong> — ${escapeHtml(e.shiftName)} (${e.shiftStartTime})</div>`)
        .join('') +
      (alarms.length > 60 ? `<div class="hint-text">... e altre ${alarms.length - 60} sveglie nel file scaricabile.</div>` : '');
  }

  function openDayModal(dateISO, dayInfo) {
    const [y, m, d] = dateISO.split('-');
    $('modal-title').textContent = `Giorno ${d}/${m}/${y}`;
    const body = $('modal-body');

    let infoHtml = '';
    if (dayInfo.suspension && dayInfo.shifts.length === 0) {
      infoHtml = `<div class="status-box warn">${escapeHtml(dayInfo.suspension)}</div>`;
    } else if (dayInfo.shifts.length === 0) {
      infoHtml = '<p class="hint-text">Giorno attualmente impostato su <strong>Riposo</strong>.</p>';
    } else {
      infoHtml = dayInfo.shifts
        .map((s) => {
          const hex = state.calendarColors[s.shiftCode] || s.shiftColor || '#0f766e';
          return `
            <div class="assignment-card" style="display:block;">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                <span class="shift-tag" style="background:${TurniEngine.hexToSoftBg(hex, 0.2)}; color:${hex}; border:1px solid ${hex};">${escapeHtml(s.shiftName)} (${escapeHtml(s.shiftCode)})</span>
                <strong>${s.shiftStartTime} – ${s.shiftEndTime}${s.shiftEndDate !== s.shiftStartDate ? ' (+1g)' : ''}</strong>
              </div>
              ${s.unit ? `<div><strong>Attività / Reparto:</strong> ${escapeHtml(s.unit)}</div>` : ''}
              ${s.hospital && s.hospital !== s.unit ? `<div><strong>Luogo:</strong> ${escapeHtml(s.hospital)}</div>` : ''}
              <div style="margin-top:8px; padding-top:8px; border-top:1px solid #e2e8f0;">
                <strong>⏰ Sveglia intelligente:</strong>
                ${s.alarmEnabled
                  ? `${s.alarmTime} (${s.alarmDate === s.dateISO ? 'stesso giorno' : 'giorno precedente: ' + s.alarmDate})` +
                    (s.secondaryAlarmTime ? `<br><strong>2ª Sveglia:</strong> ${s.secondaryAlarmTime}` : '')
                  : 'Disattivata'}
              </div>
            </div>
          `;
        })
        .join('');
    }

    const currentOverride = Object.prototype.hasOwnProperty.call(state.dayOverrides, dateISO)
      ? state.dayOverrides[dateISO]
      : (dayInfo.shifts[0] ? dayInfo.shifts[0].shiftCode : 'R');

    const codeOptions = [
      ...getActiveWorkingCodes().map((c) => `<option value="${escapeHtml(c)}" ${currentOverride === c ? 'selected' : ''}>${escapeHtml(c)} — ${escapeHtml(state.shiftTypes[c].name)}</option>`),
      `<option value="R" ${currentOverride === 'R' ? 'selected' : ''}>Riposo</option>`,
    ].join('');

    body.innerHTML = `
      ${infoHtml}
      <div class="modal-edit-box">
        <strong>Modifica turno di questo giorno:</strong>
        <div class="modal-edit-row">
          <select id="modal-day-shift-select">${codeOptions}</select>
          <button type="button" id="btn-save-day-override" class="btn btn-primary btn-sm">Applica modifica</button>
        </div>
      </div>
    `;

    $('btn-save-day-override').addEventListener('click', () => {
      state.dayOverrides[dateISO] = $('modal-day-shift-select').value;
      closeDayModal();
      generateAndRenderCalendar();
    });

    $('day-modal').classList.remove('hidden');
  }

  function closeDayModal() {
    $('day-modal').classList.add('hidden');
  }

  function downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function safeFileSlug(profile) {
    if (!profile) return 'turni';
    const parts = [profile.cognome, profile.nome, profile.matricola].filter(Boolean).join('_');
    return (parts || 'turni').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  }

  /* ---------------------- INIT & EVENT BINDINGS ---------------------- */
  function init() {
    loadPreferences();

    // Date default per generatore rotazione & manuale
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const todayISO = TurniParser.toISODate(y, m, now.getDate());
    const endISO = TurniParser.addDaysISO(todayISO, 60);
    $('cycle-start').value = todayISO;
    $('cycle-end').value = endISO;
    $('manual-month').value = String(m);
    $('manual-year').value = String(y);
    $('csv-fallback-month').value = String(m);
    $('csv-fallback-year').value = String(y);

    renderCycleSequence();
    renderManualPainter();

    // Stepper navigation
    document.querySelectorAll('.step-item').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.step)));
    });
    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.goto)));
    });

    // Fase 1: Source tabs
    document.querySelectorAll('.source-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const src = tab.dataset.source;
        document.querySelectorAll('.source-tab').forEach((t) => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.source-panel').forEach((p) => {
          p.classList.toggle('active', p.id === `source-${src}`);
        });
      });
    });

    // Fase 1: File upload
    const dropzone = $('dropzone');
    const fileInput = $('file-input');

    $('btn-choose-file').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
    $('btn-download-csv-template').addEventListener('click', (e) => {
      e.stopPropagation();
      downloadBlob(TurniParser.buildSampleCsv(), 'modello_turni.csv', 'text/csv;charset=utf-8');
    });
    $('btn-load-sample').addEventListener('click', (e) => { e.stopPropagation(); loadWorkspaceSamplePdf(); });
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
    });
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleSelectedFile(e.dataTransfer.files[0]);
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files[0]) handleSelectedFile(fileInput.files[0]);
    });

    $('btn-apply-csv-month').addEventListener('click', () => {
      if (!state.parsedData || !state.parsedData.rawMatrixRows) return;
      const month = parseInt($('csv-fallback-month').value, 10);
      const year = parseInt($('csv-fallback-year').value, 10);
      const rebuilt = TurniParser.buildMatrixResult(
        state.parsedData.rawMatrixRows,
        state.parsedData.sourceKind,
        state.parsedData.pageCount,
        month,
        year
      );
      applyParsedSchedule(rebuilt, `${TurniParser.MONTH_NAMES_IT[month]} ${year}`);
    });

    // Fase 1: Cycle builder
    document.querySelectorAll('[data-cycle-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.cycleSequence.push(btn.dataset.cycleAdd);
        renderCycleSequence();
      });
    });
    $('btn-cycle-add-custom').addEventListener('click', () => {
      const code = TurniParser.normalizeCode($('cycle-custom-code').value);
      if (!code) return;
      ensureShiftCodeExists(code);
      state.cycleSequence.push(code);
      $('cycle-custom-code').value = '';
      renderCycleSequence();
      renderManualPainter();
    });
    $('btn-cycle-clear').addEventListener('click', () => {
      state.cycleSequence = [];
      renderCycleSequence();
    });
    $('btn-generate-cycle').addEventListener('click', () => {
      try {
        const parsed = TurniParser.buildCycleSchedule(
          $('cycle-start').value,
          $('cycle-end').value,
          state.cycleSequence,
          $('cycle-place').value.trim()
        );
        applyParsedSchedule(parsed, 'Rotazione personalizzata');
      } catch (err) {
        showStatus($('parse-status'), 'error', escapeHtml(err.message));
      }
    });

    // Fase 1: Manual builder & paste
    $('manual-month').addEventListener('change', renderManualPainter);
    $('manual-year').addEventListener('change', renderManualPainter);
    $('btn-parse-paste').addEventListener('click', () => {
      const year = parseInt($('manual-year').value, 10) || new Date().getFullYear();
      const parsedMap = TurniParser.parseQuickText($('quick-paste-text').value, year);
      const count = Object.keys(parsedMap).length;
      if (count === 0) {
        showStatus($('parse-status'), 'warn', 'Nessuna riga riconosciuta. Usa il formato: 14/12/2026 M');
        return;
      }
      Object.assign(state.manualDays, parsedMap);
      Object.values(parsedMap).forEach((c) => ensureShiftCodeExists(c));
      const firstDate = Object.keys(parsedMap).sort()[0];
      const [fy, fm] = firstDate.split('-').map(Number);
      $('manual-year').value = String(fy);
      $('manual-month').value = String(fm);
      renderManualPainter();
      showStatus($('parse-status'), 'info', `Importati ${count} giorni nella griglia! Ora clicca "Usa i turni compilati".`);
    });
    $('btn-apply-manual').addEventListener('click', () => {
      try {
        const parsed = TurniParser.buildDirectScheduleResult(state.manualDays, {
          sourceKind: 'manual',
          place: $('manual-place').value.trim() || 'Turni personali',
        });
        applyParsedSchedule(parsed, 'Calendario compilato manualmente');
      } catch (err) {
        showStatus($('parse-status'), 'error', escapeHtml(err.message));
      }
    });

    $('btn-to-phase-2').addEventListener('click', () => goToStep(2));

    // Fase 2
    $('identity-form').addEventListener('submit', handleIdentitySearch);
    $('select-roster-entity').addEventListener('change', () => {
      if ($('select-roster-entity').value) {
        handleIdentitySearch(new Event('submit'));
      }
    });
    $('btn-to-phase-3').addEventListener('click', () => goToStep(3));

    // Fase 3
    $('h12-pattern').addEventListener('change', () => {
      state.h12Pattern = $('h12-pattern').value;
      savePreferences();
    });
    $('btn-add-shift-type').addEventListener('click', () => {
      const raw = prompt('Inserisci il codice breve del turno (es. T1, SW, A, Sera):');
      if (!raw) return;
      const code = ensureShiftCodeExists(raw);
      if (!code) return;
      if (!state.activeCodes.includes(code)) state.activeCodes.push(code);
      savePreferences();
      renderPhase3();
    });
    $('btn-reset-alarms').addEventListener('click', () => {
      for (const c of state.activeCodes) {
        state.alarmRules[c] = TurniEngine.getDefaultAlarmRule(c, state.shiftTypes[c]);
      }
      savePreferences();
      renderPhase3();
    });
    $('btn-to-phase-4').addEventListener('click', () => goToStep(4));

    // Fase 4
    $('btn-prev-month').addEventListener('click', () => {
      const idx = state.availableMonthKeys.indexOf(state.activeMonthKey);
      if (idx > 0) { state.activeMonthKey = state.availableMonthKeys[idx - 1]; renderActiveMonth(); }
    });
    $('btn-next-month').addEventListener('click', () => {
      const idx = state.availableMonthKeys.indexOf(state.activeMonthKey);
      if (idx >= 0 && idx < state.availableMonthKeys.length - 1) { state.activeMonthKey = state.availableMonthKeys[idx + 1]; renderActiveMonth(); }
    });

    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.calendarView = btn.dataset.view;
        document.querySelectorAll('.view-btn').forEach((b) => b.classList.toggle('active', b === btn));
        $('calendar-grid-view').classList.toggle('hidden', state.calendarView !== 'grid');
        $('calendar-list-view').classList.toggle('hidden', state.calendarView !== 'list');
      });
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === `tab-${target}`);
        });
      });
    });

    $('btn-download-ics').addEventListener('click', () => {
      if (!state.calendarResult) return;
      const ics = TurniEngine.buildIcsContent(state.calendarResult.events, state.student, {
        includeShiftEvents: true,
        includeAlarmEvents: $('opt-include-alarm-events').checked,
        includeSecondaryAlarm: $('opt-include-secondary-alarm').checked,
        colors: state.calendarColors,
      });
      downloadBlob(ics, `turni_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
    });

    $('btn-download-alarms-only-ics').addEventListener('click', () => {
      if (!state.calendarResult) return;
      const profileLabel = state.student ? [state.student.cognome, state.student.nome].filter(Boolean).join(' ') : '';
      const ics = TurniEngine.buildIcsContent(state.calendarResult.events, state.student, {
        includeShiftEvents: false,
        includeAlarmEvents: true,
        includeSecondaryAlarm: $('opt-include-secondary-alarm').checked,
        calendarName: profileLabel ? `Sveglie ${profileLabel}` : 'Sveglie Turni',
        colors: state.calendarColors,
        calendarColorHex: state.calendarColors.ALARM,
      });
      downloadBlob(ics, `sveglie_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
    });

    $('btn-download-json').addEventListener('click', () => {
      if (!state.calendarResult) return;
      downloadBlob(TurniEngine.buildAlarmsJson(state.calendarResult.events, state.student), `sveglie_${safeFileSlug(state.student)}.json`, 'application/json;charset=utf-8');
    });

    $('btn-download-csv').addEventListener('click', () => {
      if (!state.calendarResult) return;
      downloadBlob(TurniEngine.buildAlarmsCsv(state.calendarResult.events), `sveglie_${safeFileSlug(state.student)}.csv`, 'text/csv;charset=utf-8');
    });

    $('btn-copy-alarms').addEventListener('click', async () => {
      if (!state.calendarResult) return;
      const lines = state.calendarResult.events
        .filter((e) => e.alarmEnabled)
        .map((e) => `${e.alarmDate} ${e.alarmTime} - ${e.shiftName} (${e.shiftStartTime})`)
        .join('\n');
      try {
        await navigator.clipboard.writeText(lines);
        $('btn-copy-alarms').textContent = '✓ Copiato!';
        setTimeout(() => { $('btn-copy-alarms').textContent = '📋 Copia elenco sveglie'; }, 1800);
      } catch (_) {
        alert('Copia non riuscita dal browser. Usa il download JSON o CSV.');
      }
    });

    $('btn-test-notification').addEventListener('click', async () => {
      if (!('Notification' in window)) {
        alert('Il browser non supporta le notifiche desktop/mobile.');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        new Notification('⏰ Prova Sveglia Turno', {
          body: 'Sveglia di prova attivata correttamente per i tuoi turni!',
        });
      } else {
        alert('Permesso notifiche non concesso.');
      }
    });

    $('btn-start-over').addEventListener('click', () => goToStep(1));

    $('modal-close').addEventListener('click', closeDayModal);
    $('modal-backdrop').addEventListener('click', closeDayModal);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('day-modal').classList.contains('hidden')) closeDayModal();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
