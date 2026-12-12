/**
 * app.js
 * Logica dell'interfaccia a 4 fasi:
 *   1. Caricamento e parsing del PDF turni
 *   2. Identificazione studente (Cognome, Nome, Matricola)
 *   3. Configurazione orari turni e regole sveglie intelligenti
 *   4. Calendario interattivo, export .ics e integrazione sveglie telefono
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'leggimi_il_turno_prefs_v1';

  const state = {
    currentStep: 1,
    maxUnlockedStep: 1,
    parsedData: null,
    student: null,
    assignments: [],
    shiftTimes: TurniEngine.getDefaultShiftTimes(),
    alarmRules: TurniEngine.getDefaultAlarmRules(),
    h12Pattern: 'giornaliero',
    calendarResult: null,
    activeMonthKey: null, // 'YYYY-MM'
    availableMonthKeys: [],
    calendarView: 'grid', // 'grid' | 'list'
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

  function loadPreferences() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const prefs = JSON.parse(raw);
      if (prefs.shiftTimes) {
        state.shiftTimes = Object.assign(TurniEngine.getDefaultShiftTimes(), prefs.shiftTimes);
      }
      if (prefs.alarmRules) {
        const defaults = TurniEngine.getDefaultAlarmRules();
        for (const k of Object.keys(defaults)) {
          if (prefs.alarmRules[k]) {
            defaults[k] = Object.assign(defaults[k], prefs.alarmRules[k]);
          }
        }
        state.alarmRules = defaults;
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
      const payload = {
        shiftTimes: state.shiftTimes,
        alarmRules: state.alarmRules,
        h12Pattern: state.h12Pattern,
        lastIdentity: {
          cognome: $('input-cognome').value.trim(),
          nome: $('input-nome').value.trim(),
          matricola: $('input-matricola').value.trim(),
        },
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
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

    if (step === 3) {
      renderPhase3();
    } else if (step === 4) {
      generateAndRenderCalendar();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function unlockStep(step) {
    if (step > state.maxUnlockedStep) {
      state.maxUnlockedStep = step;
    }
    document.querySelectorAll('.step-item').forEach((btn) => {
      const s = Number(btn.dataset.step);
      btn.disabled = s > state.maxUnlockedStep;
    });
  }

  /* ---------------------- FASE 1: PDF UPLOAD ---------------------- */
  function showStatus(el, type, html) {
    el.className = `status-box ${type}`;
    el.innerHTML = html;
    el.classList.remove('hidden');
  }

  async function processPdfBuffer(arrayBuffer, fileName) {
    const statusEl = $('parse-status');
    const summaryEl = $('parse-summary');
    const detailsEl = $('parse-details');
    const nextBtn = $('btn-to-phase-2');

    showStatus(statusEl, 'info', `Analisi di <strong>${escapeHtml(fileName)}</strong> in corso...`);
    summaryEl.classList.add('hidden');
    detailsEl.classList.add('hidden');
    nextBtn.disabled = true;

    try {
      const parsed = await TurniParser.parseTurniPdf(arrayBuffer);
      state.parsedData = parsed;

      if (parsed.months.length === 0 && parsed.assignments.length === 0) {
        showStatus(
          statusEl,
          'error',
          'Non sono riuscito a riconoscere né lo schema turni né la tabella studenti in questo PDF. Verifica che sia il file ufficiale dei turni.'
        );
        return;
      }

      $('stat-months').textContent = parsed.months.length;
      $('stat-students').textContent = parsed.studentCount;
      $('stat-hospitals').textContent = parsed.hospitals.length;
      summaryEl.classList.remove('hidden');

      const monthsList = parsed.months.map((m) => m.label).join(', ') || 'Nessuno';
      const hospList = parsed.hospitals.map((h) => `<li>${escapeHtml(h)}</li>`).join('');
      $('parse-details-body').innerHTML = `
        <p><strong>Pagine lette:</strong> ${parsed.pageCount}</p>
        <p><strong>Mesi estratti:</strong> ${escapeHtml(monthsList)}</p>
        <p><strong>Strutture rilevate:</strong></p>
        <ul>${hospList}</ul>
      `;
      detailsEl.classList.remove('hidden');

      if (parsed.months.length === 0 || parsed.studentCount === 0) {
        showStatus(
          statusEl,
          'warn',
          `File letto parzialmente (${parsed.months.length} mesi, ${parsed.studentCount} studenti). Controlla i dettagli prima di proseguire.`
        );
      } else {
        showStatus(
          statusEl,
          'success',
          `Perfetto! <strong>${escapeHtml(fileName)}</strong> analizzato con successo.`
        );
      }

      nextBtn.disabled = parsed.studentCount === 0;
      if (parsed.studentCount > 0) {
        unlockStep(2);
      }
    } catch (err) {
      console.error(err);
      showStatus(
        statusEl,
        'error',
        `Errore durante la lettura del PDF: ${escapeHtml(err.message || String(err))}`
      );
    }
  }

  function handleSelectedFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      showStatus($('parse-status'), 'error', 'Per favore seleziona un file in formato PDF (.pdf).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => processPdfBuffer(reader.result, file.name);
    reader.onerror = () => showStatus($('parse-status'), 'error', 'Impossibile leggere il file selezionato.');
    reader.readAsArrayBuffer(file);
  }

  async function loadWorkspaceSamplePdf() {
    const statusEl = $('parse-status');
    try {
      showStatus(statusEl, 'info', 'Caricamento di <code>assegnazioni definitive.pdf</code>...');
      const resp = await fetch('./assegnazioni%20definitive.pdf');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      await processPdfBuffer(buf, 'assegnazioni definitive.pdf');
    } catch (err) {
      showStatus(
        statusEl,
        'warn',
        'Caricamento diretto non disponibile in modalità file locale (<code>file://</code>). Clicca su <strong>Scegli file PDF</strong> o trascina il file <code>assegnazioni definitive.pdf</code> qui sopra.'
      );
    }
  }

  /* ---------------------- FASE 2: IDENTIFICAZIONE ---------------------- */
  function renderAssignmentsList() {
    const container = $('assignments-list');
    container.innerHTML = '';

    for (const assign of state.assignments) {
      const card = document.createElement('div');
      card.className = `assignment-card ${assign.enabled ? '' : 'inactive'}`;

      const turnoDesc = assign.turno === 'H12'
        ? 'H12 (12 ore)'
        : assign.turno === 'GIORNALIERO'
          ? 'Giornaliero'
          : `${assign.turno}° Turno`;

      card.innerHTML = `
        <div class="assignment-main">
          <span class="assignment-period">Periodo ${assign.periodIndex} · ${escapeHtml(assign.periodLabel)}</span>
          <span class="assignment-title">${escapeHtml(assign.unit)} — ${escapeHtml(turnoDesc)}</span>
          <span class="assignment-sub">${escapeHtml(assign.hospital)}</span>
        </div>
        <label class="assignment-toggle">
          <input type="checkbox" ${assign.enabled ? 'checked' : ''} data-assign-id="${escapeHtml(assign.id)}" />
          <span>Includi</span>
        </label>
      `;

      const cb = card.querySelector('input[type="checkbox"]');
      cb.addEventListener('change', () => {
        assign.enabled = cb.checked;
        card.classList.toggle('inactive', !assign.enabled);
        const anyEnabled = state.assignments.some((a) => a.enabled);
        $('btn-to-phase-3').disabled = !anyEnabled;
      });

      container.appendChild(card);
    }
  }

  function handleIdentitySearch(e) {
    e.preventDefault();
    if (!state.parsedData) return;

    const cognome = $('input-cognome').value.trim();
    const nome = $('input-nome').value.trim();
    const matricola = $('input-matricola').value.trim();
    const feedback = $('student-search-feedback');
    const profileBox = $('student-profile-box');
    const nextBtn = $('btn-to-phase-3');

    if (!matricola && (!cognome || !nome)) {
      showStatus(feedback, 'warn', 'Inserisci Cognome, Nome e Matricola per cercare il tuo profilo.');
      profileBox.classList.add('hidden');
      nextBtn.disabled = true;
      return;
    }

    const res = TurniParser.findStudentAssignments(state.parsedData, { cognome, nome, matricola });
    if (res.status === 'not_found') {
      showStatus(
        feedback,
        'error',
        'Nessuno studente trovato con questi dati. Controlla la matricola (es. 0798214) o verifica Cognome e Nome.'
      );
      profileBox.classList.add('hidden');
      nextBtn.disabled = true;
      return;
    }

    state.student = res.student;
    state.assignments = res.assignments;
    savePreferences();

    if (res.status === 'matricola_mismatch_name') {
      showStatus(
        feedback,
        'warn',
        `Matricola trovata per <strong>${escapeHtml(res.student.cognome)} ${escapeHtml(res.student.nome)}</strong>. Verifica che sia il tuo profilo.`
      );
    } else if (res.status === 'name_only') {
      showStatus(
        feedback,
        'info',
        `Profilo trovato tramite Nome e Cognome (Matricola PDF: <strong>${escapeHtml(res.student.matricola)}</strong>).`
      );
    } else {
      feedback.classList.add('hidden');
    }

    $('student-full-name').textContent = `${res.student.cognome} ${res.student.nome}`;
    $('student-meta').textContent = `Matricola: ${res.student.matricola} · ${res.student.anno} · ${res.assignments.length} assegnazioni trovate`;
    profileBox.classList.remove('hidden');

    renderAssignmentsList();
    nextBtn.disabled = state.assignments.length === 0;
    if (state.assignments.length > 0) {
      unlockStep(3);
      unlockStep(4);
    }
  }

  /* ---------------------- FASE 3: ORARI & SVEGLIE ---------------------- */
  function syncTimeInputsToState() {
    state.shiftTimes.M.start = $('time-M-start').value || '07:00';
    state.shiftTimes.M.end = $('time-M-end').value || '14:00';
    state.shiftTimes.P.start = $('time-P-start').value || '14:00';
    state.shiftTimes.P.end = $('time-P-end').value || '21:00';
    state.shiftTimes.N.start = $('time-N-start').value || '21:00';
    state.shiftTimes.N.end = $('time-N-end').value || '07:00';
    state.shiftTimes.H12.start = $('time-H12-start').value || '08:00';
    state.shiftTimes.H12.end = $('time-H12-end').value || '20:00';
    state.h12Pattern = $('h12-pattern').value || 'giornaliero';
    savePreferences();
    updateAlarmPreviewPills();
  }

  function hasH12Assignment() {
    return state.assignments.some((a) => a.enabled && a.turno === 'H12');
  }

  function formatAlarmResultText(code) {
    const sample = TurniEngine.computeAlarmForShift('2026-10-10', code, state.shiftTimes, state.alarmRules);
    if (!sample.alarmEnabled) return 'Sveglia disattivata';
    const dayNote = sample.alarmDate !== sample.shiftStartDate ? ' (giorno prima)' : '';
    const secNote = sample.secondaryAlarmTime ? ` + 2ª alle ${sample.secondaryAlarmTime}` : '';
    return `Turno ${sample.shiftStartTime} → Sveglia ${sample.alarmTime}${dayNote}${secNote}`;
  }

  function updateAlarmPreviewPills() {
    const codes = hasH12Assignment() ? ['M', 'P', 'N', 'H12'] : ['M', 'P', 'N'];
    for (const code of codes) {
      const pill = document.getElementById(`alarm-pill-${code}`);
      if (pill) pill.textContent = formatAlarmResultText(code);
    }

    const previewEl = $('alarm-live-preview');
    previewEl.innerHTML = `<strong>Anteprima sveglie attive:</strong> ` + codes.map((c) => {
      const meta = TurniEngine.SHIFT_META[c];
      return `<span class="shift-tag tag-${c}">${meta.name}: ${escapeHtml(formatAlarmResultText(c).replace(/^Turno \d{2}:\d{2} → /, ''))}</span>`;
    }).join(' ');
  }

  function renderAlarmRulesCards() {
    const container = $('alarm-rules-container');
    container.innerHTML = '';
    const codes = hasH12Assignment() ? ['M', 'P', 'N', 'H12'] : ['M', 'P', 'N'];

    for (const code of codes) {
      const rule = state.alarmRules[code];
      const meta = TurniEngine.SHIFT_META[code];
      const card = document.createElement('div');
      card.className = 'alarm-rule-card';

      card.innerHTML = `
        <div class="alarm-rule-head">
          <label class="alarm-rule-toggle">
            <input type="checkbox" class="rule-enabled" ${rule.enabled ? 'checked' : ''} />
            <span class="shift-tag tag-${code}">${meta.code} · ${meta.name}</span>
          </label>
          <span class="alarm-result-pill" id="alarm-pill-${code}">${escapeHtml(formatAlarmResultText(code))}</span>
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
        rule.label = labelIn.value.trim() || `Sveglia ${meta.name}`;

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
    $('time-M-start').value = state.shiftTimes.M.start;
    $('time-M-end').value = state.shiftTimes.M.end;
    $('time-P-start').value = state.shiftTimes.P.start;
    $('time-P-end').value = state.shiftTimes.P.end;
    $('time-N-start').value = state.shiftTimes.N.start;
    $('time-N-end').value = state.shiftTimes.N.end;
    $('time-H12-start').value = state.shiftTimes.H12.start;
    $('time-H12-end').value = state.shiftTimes.H12.end;
    $('h12-pattern').value = state.h12Pattern;

    const showH12 = hasH12Assignment();
    $('h12-time-row').classList.toggle('hidden', !showH12);
    $('h12-days-box').classList.toggle('hidden', !showH12);

    renderAlarmRulesCards();
    updateAlarmPreviewPills();
  }

  /* ---------------------- FASE 4: CALENDARIO & EXPORT ---------------------- */
  function generateAndRenderCalendar() {
    if (!state.parsedData || !state.student) return;

    const result = TurniEngine.buildStudentCalendar(
      state.parsedData,
      state.assignments,
      state.shiftTimes,
      state.alarmRules,
      state.h12Pattern
    );
    state.calendarResult = result;

    $('p4-summary-desc').innerHTML = `
      Profilo: <strong>${escapeHtml(state.student.cognome)} ${escapeHtml(state.student.nome)}</strong>
      (Matr. <code>${escapeHtml(state.student.matricola)}</code>) —
      ${result.stats.totalShifts} turni programmati e ${result.stats.alarmsCount} sveglie intelligenti calcolate.
    `;

    $('calendar-stats').innerHTML = `
      <div class="stat-card"><span class="stat-value">${result.stats.totalShifts}</span><span class="stat-label">Turni totali</span></div>
      <div class="stat-card"><span class="stat-value">${result.stats.M}</span><span class="stat-label">Mattine (M)</span></div>
      <div class="stat-card"><span class="stat-value">${result.stats.P}</span><span class="stat-label">Pomeriggi (P)</span></div>
      <div class="stat-card"><span class="stat-value">${result.stats.N}</span><span class="stat-label">Notti (N)${result.stats.H12 ? ` + ${result.stats.H12} H12` : ''}</span></div>
    `;

    // Determina i mesi disponibili dai periodi attivi (o dallo schema)
    const monthsSet = new Set();
    for (const a of state.assignments.filter((x) => x.enabled)) {
      if (!a.startDate || !a.endDate) continue;
      let [sy, sm] = a.startDate.split('-').map(Number);
      const [ey, em] = a.endDate.split('-').map(Number);
      while (sy < ey || (sy === ey && sm <= em)) {
        monthsSet.add(`${sy}-${TurniEngine.pad2(sm)}`);
        sm++;
        if (sm > 12) {
          sm = 1;
          sy++;
        }
      }
    }
    state.availableMonthKeys = Array.from(monthsSet).sort();
    if (!state.activeMonthKey || !monthsSet.has(state.activeMonthKey)) {
      state.activeMonthKey = state.availableMonthKeys[0] || (state.parsedData.months[0] && state.parsedData.months[0].key) || '2026-10';
    }

    renderActiveMonth();
    renderAlarmsMiniList();
  }

  function renderActiveMonth() {
    if (!state.activeMonthKey || !state.calendarResult) return;
    const [year, month] = state.activeMonthKey.split('-').map(Number);
    const monthName = TurniParser.MONTH_NAMES_IT[month];
    $('current-month-label').textContent = `${monthName} ${year}`;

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
    // Lunedì = 0 ... Domenica = 6
    const startOffset = (firstDayDate.getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-cell outside';
      container.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dateISO = `${year}-${TurniEngine.pad2(month)}-${TurniEngine.pad2(d)}`;
      const dayInfo = state.calendarResult.daysMap[dateISO];
      const cell = document.createElement('div');

      if (!dayInfo) {
        cell.className = 'cal-cell';
        cell.innerHTML = `<div class="cal-day-num"><span>${d}</span></div>`;
        container.appendChild(cell);
        continue;
      }

      if (dayInfo.suspension && dayInfo.shifts.length === 0) {
        cell.className = 'cal-cell shift-S clickable';
        cell.innerHTML = `
          <div class="cal-day-num"><span>${d}</span></div>
          <span class="cal-shift-pill badge-S">Sosp.</span>
          <span class="cal-dept-line" title="${escapeHtml(dayInfo.suspension)}">${escapeHtml(dayInfo.suspension)}</span>
        `;
        cell.addEventListener('click', () => openDayModal(dateISO, dayInfo));
        container.appendChild(cell);
        continue;
      }

      if (dayInfo.shifts.length === 0) {
        cell.className = 'cal-cell';
        cell.innerHTML = `
          <div class="cal-day-num"><span>${d}</span></div>
          <span class="cal-alarm-line" style="opacity:0.6;">Riposo</span>
        `;
        container.appendChild(cell);
        continue;
      }

      const mainShift = dayInfo.shifts[0];
      cell.className = `cal-cell shift-${mainShift.shiftCode} clickable`;

      const pillsHtml = dayInfo.shifts
        .map((s) => `<span class="cal-shift-pill badge-${s.shiftCode}">${s.shiftCode} ${s.shiftStartTime}</span>`)
        .join('');

      const alarmLine = mainShift.alarmEnabled
        ? `<span class="cal-alarm-line">⏰ ${mainShift.alarmTime}</span>`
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
      container.innerHTML = '<p class="hint-text">Nessun turno lavorativo previsto in questo mese (riposo o sospensione).</p>';
      return;
    }

    container.innerHTML = '';
    for (const ev of monthEvents) {
      const row = document.createElement('div');
      row.className = 'list-row';
      const [, m, d] = ev.dateISO.split('-');
      const alarmTxt = ev.alarmEnabled
        ? `⏰ ${ev.alarmTime}${ev.alarmDate !== ev.dateISO ? ' (sera prima)' : ''}${ev.secondaryAlarmTime ? ` / ${ev.secondaryAlarmTime}` : ''}`
        : 'Nessuna sveglia';

      row.innerHTML = `
        <div class="list-date">${ev.weekday.slice(0, 3)} ${d}/${m}</div>
        <div><span class="cal-shift-pill badge-${ev.shiftCode}">${ev.shiftCode} · ${ev.shiftStartTime}–${ev.shiftEndTime}</span></div>
        <div>
          <strong>${escapeHtml(ev.unit)}</strong>
          <div class="hint-text">${escapeHtml(ev.hospital)} (${escapeHtml(ev.turnoLabel)})</div>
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
    el.innerHTML = alarms
      .slice(0, 60)
      .map(
        (e) =>
          `<div><strong>${e.alarmDate} ${e.alarmTime}</strong> — ${escapeHtml(e.shiftName)} (${e.shiftStartTime}) · ${escapeHtml(e.unit)}</div>`
      )
      .join('') + (alarms.length > 60 ? `<div class="hint-text">... e altre ${alarms.length - 60} sveglie nel file scaricabile.</div>` : '');
  }

  function openDayModal(dateISO, dayInfo) {
    const [y, m, d] = dateISO.split('-');
    $('modal-title').textContent = `Dettaglio del ${d}/${m}/${y}`;
    const body = $('modal-body');

    if (dayInfo.suspension && dayInfo.shifts.length === 0) {
      body.innerHTML = `<div class="status-box warn">${escapeHtml(dayInfo.suspension)}</div>`;
    } else {
      body.innerHTML = dayInfo.shifts
        .map(
          (s) => `
          <div class="assignment-card" style="display:block;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span class="shift-tag tag-${s.shiftCode}">${s.shiftName} (${s.shiftCode})</span>
              <strong>${s.shiftStartTime} – ${s.shiftEndTime}${s.shiftEndDate !== s.shiftStartDate ? ' (+1g)' : ''}</strong>
            </div>
            <div><strong>Reparto:</strong> ${escapeHtml(s.unit)}</div>
            <div><strong>Sede:</strong> ${escapeHtml(s.hospital)}</div>
            <div><strong>Gruppo:</strong> ${escapeHtml(s.turnoLabel)}</div>
            <div style="margin-top:8px; padding-top:8px; border-top:1px solid #e2e8f0;">
              <strong>⏰ Sveglia intelligente:</strong>
              ${
                s.alarmEnabled
                  ? `${s.alarmTime} (${s.alarmDate === s.dateISO ? 'stesso giorno' : 'giorno precedente: ' + s.alarmDate})` +
                    (s.secondaryAlarmTime ? `<br><strong>2ª Sveglia:</strong> ${s.secondaryAlarmTime}` : '')
                  : 'Disattivata per questo turno'
              }
            </div>
          </div>
        `
        )
        .join('');
    }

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

  function safeFileSlug(student) {
    if (!student) return 'turni';
    return `${student.cognome}_${student.nome}_${student.matricola}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_');
  }

  /* ---------------------- INIT & EVENT BINDINGS ---------------------- */
  function init() {
    loadPreferences();

    // Stepper buttons
    document.querySelectorAll('.step-item').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.step)));
    });
    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.goto)));
    });

    // Fase 1: Dropzone
    const dropzone = $('dropzone');
    const pdfInput = $('pdf-input');

    $('btn-choose-file').addEventListener('click', (e) => {
      e.stopPropagation();
      pdfInput.click();
    });
    $('btn-load-sample').addEventListener('click', (e) => {
      e.stopPropagation();
      loadWorkspaceSamplePdf();
    });
    dropzone.addEventListener('click', () => pdfInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pdfInput.click();
      }
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleSelectedFile(e.dataTransfer.files[0]);
      }
    });
    pdfInput.addEventListener('change', () => {
      if (pdfInput.files && pdfInput.files[0]) {
        handleSelectedFile(pdfInput.files[0]);
      }
    });
    $('btn-to-phase-2').addEventListener('click', () => goToStep(2));

    // Fase 2
    $('identity-form').addEventListener('submit', handleIdentitySearch);
    $('btn-to-phase-3').addEventListener('click', () => goToStep(3));

    // Fase 3
    ['time-M-start', 'time-M-end', 'time-P-start', 'time-P-end', 'time-N-start', 'time-N-end', 'time-H12-start', 'time-H12-end', 'h12-pattern'].forEach((id) => {
      $(id).addEventListener('change', syncTimeInputsToState);
    });
    $('btn-reset-alarms').addEventListener('click', () => {
      state.shiftTimes = TurniEngine.getDefaultShiftTimes();
      state.alarmRules = TurniEngine.getDefaultAlarmRules();
      savePreferences();
      renderPhase3();
    });
    $('btn-to-phase-4').addEventListener('click', () => goToStep(4));

    // Fase 4: Calendario e Export
    $('btn-prev-month').addEventListener('click', () => {
      const idx = state.availableMonthKeys.indexOf(state.activeMonthKey);
      if (idx > 0) {
        state.activeMonthKey = state.availableMonthKeys[idx - 1];
        renderActiveMonth();
      }
    });
    $('btn-next-month').addEventListener('click', () => {
      const idx = state.availableMonthKeys.indexOf(state.activeMonthKey);
      if (idx >= 0 && idx < state.availableMonthKeys.length - 1) {
        state.activeMonthKey = state.availableMonthKeys[idx + 1];
        renderActiveMonth();
      }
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
      });
      downloadBlob(ics, `turni_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
    });

    $('btn-download-alarms-only-ics').addEventListener('click', () => {
      if (!state.calendarResult) return;
      const ics = TurniEngine.buildIcsContent(state.calendarResult.events, state.student, {
        includeShiftEvents: false,
        includeAlarmEvents: true,
        includeSecondaryAlarm: $('opt-include-secondary-alarm').checked,
        calendarName: `Sveglie ${state.student ? state.student.cognome : ''}`,
      });
      downloadBlob(ics, `sveglie_${safeFileSlug(state.student)}.ics`, 'text/calendar;charset=utf-8');
    });

    $('btn-download-json').addEventListener('click', () => {
      if (!state.calendarResult) return;
      const json = TurniEngine.buildAlarmsJson(state.calendarResult.events, state.student);
      downloadBlob(json, `sveglie_${safeFileSlug(state.student)}.json`, 'application/json;charset=utf-8');
    });

    $('btn-download-csv').addEventListener('click', () => {
      if (!state.calendarResult) return;
      const csv = TurniEngine.buildAlarmsCsv(state.calendarResult.events);
      downloadBlob(csv, `sveglie_${safeFileSlug(state.student)}.csv`, 'text/csv;charset=utf-8');
    });

    $('btn-copy-alarms').addEventListener('click', async () => {
      if (!state.calendarResult) return;
      const lines = state.calendarResult.events
        .filter((e) => e.alarmEnabled)
        .map((e) => `${e.alarmDate} ${e.alarmTime} - ${e.shiftName} (${e.shiftStartTime}) @ ${e.unit}`)
        .join('\n');
      try {
        await navigator.clipboard.writeText(lines);
        $('btn-copy-alarms').textContent = '✓ Copiato!';
        setTimeout(() => {
          $('btn-copy-alarms').textContent = '📋 Copia elenco sveglie';
        }, 1800);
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
        new Notification('⏰ Prova Sveglia Turno Mattina', {
          body: 'Sveglia delle 05:00 per Turno Mattina (07:00) — Pronto Soccorso',
        });
      } else {
        alert('Permesso notifiche non concesso.');
      }
    });

    $('btn-start-over').addEventListener('click', () => goToStep(2));

    $('modal-close').addEventListener('click', closeDayModal);
    $('modal-backdrop').addEventListener('click', closeDayModal);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('day-modal').classList.contains('hidden')) {
        closeDayModal();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
