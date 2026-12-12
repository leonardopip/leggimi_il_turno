/**
 * alarmsAndCalendar.js
 * Motore dinamico per qualsiasi tipo di turno, avvisi predefiniti (giorno prima + 1 ora prima,
 * modificabili), rilevamento automatico di schemi ripetitivi (RRULE/EXDATE) ed export .ics / JSON / CSV.
 */
(function (global) {
  'use strict';

  const WEEKDAYS_IT = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
  const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

  const PALETTE_HEX = [
    '#f59e0b', '#2563eb', '#7c3aed', '#16a34a', '#0d9488',
    '#db2777', '#ea580c', '#4f46e5', '#0284c7', '#65a30d',
  ];

  function getDefaultShiftTypes() {
    return {
      M: { code: 'M', name: 'Mattina', start: '07:00', end: '14:00', color: '#f59e0b', isRest: false },
      P: { code: 'P', name: 'Pomeriggio', start: '14:00', end: '21:00', color: '#2563eb', isRest: false },
      N: { code: 'N', name: 'Notte', start: '21:00', end: '07:00', color: '#7c3aed', isRest: false },
      G: { code: 'G', name: 'Giornaliero', start: '09:00', end: '18:00', color: '#16a34a', isRest: false },
      H12: { code: 'H12', name: 'Turno 12h', start: '08:00', end: '20:00', color: '#0d9488', isRest: false },
      A: { code: 'A', name: 'Apertura', start: '08:00', end: '14:00', color: '#ea580c', isRest: false },
      C: { code: 'C', name: 'Chiusura', start: '15:00', end: '21:00', color: '#0284c7', isRest: false },
      R: { code: 'R', name: 'Riposo', start: '00:00', end: '00:00', color: '#94a3b8', isRest: true },
    };
  }

  function createShiftType(code, indexHint) {
    const clean = String(code || '').toUpperCase().trim();
    const defaults = getDefaultShiftTypes();
    if (defaults[clean]) return { ...defaults[clean] };
    const isRest = typeof TurniParser !== 'undefined' && TurniParser.isRestCode ? TurniParser.isRestCode(clean) : clean === 'R';
    const color = isRest ? '#94a3b8' : PALETTE_HEX[(indexHint || 0) % PALETTE_HEX.length];
    return { code: clean, name: clean, start: '08:00', end: '16:00', color, isRest };
  }

  /**
   * Regola avvisi predefinita per OGNI turno:
   *  1) Giorno prima (default: attivo, 24 ore prima; modificabile in orario fisso la sera prima)
   *  2) Avviso / Sveglia prima del turno (default: attivo, 1 ora prima; modificabile)
   */
  function getDefaultAlarmRule(code, shiftType) {
    const name = shiftType ? shiftType.name : String(code || '').toUpperCase();
    return {
      enabled: true,
      mode: 'offset',
      offsetHours: 1,
      offsetMinutes: 0,
      fixedTime: '06:00',
      dayBeforeEnabled: true,
      dayBeforeMode: '24h', // '24h' | 'fixed_time'
      dayBeforeTime: '20:00',
      label: `Sveglia ${name}`,
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '');
    if (clean.length !== 6) return [15, 118, 110];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function hexToSoftBg(hex, alpha) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function parseISODateUTC(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function isoToDayNum(iso) {
    return Math.floor(parseISODateUTC(iso).getTime() / 86400000);
  }

  function dayNumToISO(dayNum) {
    const dt = new Date(dayNum * 86400000);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function formatUTCDateISO(dt) {
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function addDaysISO(iso, days) {
    const dt = parseISODateUTC(iso);
    dt.setUTCDate(dt.getUTCDate() + days);
    return formatUTCDateISO(dt);
  }

  function timeToMinutes(hhmm) {
    const [h, m] = (hhmm || '00:00').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function minutesToTime(totalMinutes) {
    const dayShift = Math.floor(totalMinutes / 1440);
    const mod = ((totalMinutes % 1440) + 1440) % 1440;
    const h = Math.floor(mod / 60);
    const m = mod % 60;
    return { dayOffset: dayShift, time: `${pad2(h)}:${pad2(m)}` };
  }

  /**
   * Calcola gli avvisi (giorno prima + preavviso/sveglia) per un singolo turno.
   */
  function computeAlarmForShift(dateISO, shiftCode, shiftTypes, alarmRules) {
    const def = (shiftTypes && shiftTypes[shiftCode]) || createShiftType(shiftCode, 0);
    const rule = (alarmRules && alarmRules[shiftCode]) || getDefaultAlarmRule(shiftCode, def);
    const startMin = timeToMinutes(def.start);
    const endMin = timeToMinutes(def.end);
    const endDayOffset = endMin <= startMin ? 1 : 0;
    const shiftEndDateISO = endDayOffset > 0 ? addDaysISO(dateISO, endDayOffset) : dateISO;

    if (!rule || def.isRest) {
      return {
        shiftStartDate: dateISO,
        shiftStartTime: def.start,
        shiftEndDate: shiftEndDateISO,
        shiftEndTime: def.end,
        alarmEnabled: false,
        alarmDate: null,
        alarmTime: null,
        minutesBeforeShift: 0,
        dayBeforeEnabled: false,
        dayBeforeMinutesBeforeShift: 0,
        dayBeforeText: '',
        alarmLabel: '',
      };
    }

    // 1. Avviso principale / Sveglia prima del turno
    let alarmEnabled = Boolean(rule.enabled);
    let alarmDateISO = null;
    let alarmTime = null;
    let minutesBeforeShift = 0;

    if (alarmEnabled) {
      if (rule.mode === 'fixed') {
        const fixedMin = timeToMinutes(rule.fixedTime || '06:00');
        if (fixedMin > startMin) {
          alarmDateISO = addDaysISO(dateISO, -1);
          minutesBeforeShift = 1440 - fixedMin + startMin;
        } else {
          alarmDateISO = dateISO;
          minutesBeforeShift = startMin - fixedMin;
        }
        alarmTime = rule.fixedTime || '06:00';
      } else {
        const offsetTotal = (Number(rule.offsetHours) || 0) * 60 + (Number(rule.offsetMinutes) || 0);
        minutesBeforeShift = Math.max(0, offsetTotal);
        const res = minutesToTime(startMin - minutesBeforeShift);
        alarmDateISO = res.dayOffset !== 0 ? addDaysISO(dateISO, res.dayOffset) : dateISO;
        alarmTime = res.time;
      }
    }

    // 2. Avviso il giorno prima
    const dayBeforeEnabled = rule.dayBeforeEnabled !== false;
    let dayBeforeMinutesBeforeShift = 0;
    let dayBeforeText = '';
    if (dayBeforeEnabled) {
      if (rule.dayBeforeMode === 'fixed_time') {
        const prevMin = timeToMinutes(rule.dayBeforeTime || '20:00');
        dayBeforeMinutesBeforeShift = Math.max(60, 1440 - prevMin + startMin);
        dayBeforeText = `Giorno prima alle ${rule.dayBeforeTime || '20:00'}`;
      } else {
        dayBeforeMinutesBeforeShift = 1440; // esattamente 24h prima
        dayBeforeText = `24h prima (${def.start})`;
      }
    }

    return {
      shiftStartDate: dateISO,
      shiftStartTime: def.start,
      shiftEndDate: shiftEndDateISO,
      shiftEndTime: def.end,
      alarmEnabled,
      alarmDate: alarmDateISO,
      alarmTime,
      minutesBeforeShift,
      dayBeforeEnabled,
      dayBeforeMinutesBeforeShift,
      dayBeforeText,
      alarmLabel: rule.label || `Sveglia ${def.name}`,
    };
  }

  function buildStudentCalendar(parsedData, assignments, shiftTypes, alarmRules, h12Pattern, dayOverrides) {
    const active = (assignments || []).filter((a) => a.enabled);
    const overrides = dayOverrides || {};
    const events = [];
    const daysMap = {};
    const suspensions = (parsedData && parsedData.suspensionsMap) || {};

    for (const assign of active) {
      if (!assign.startDate || !assign.endDate) continue;
      let cursor = assign.startDate;
      let oddCounter = 0;
      let guard = 0;

      while (cursor <= assign.endDate && guard < 750) {
        guard++;
        const [y, m, d] = cursor.split('-').map(Number);
        const monthKey = `${y}-${pad2(m)}`;
        const monthSchedule = parsedData.scheduleByKey && parsedData.scheduleByKey[monthKey];
        const suspensionLabel = suspensions[cursor] || (monthSchedule && monthSchedule.suspensions && monthSchedule.suspensions[d]) || null;

        if (!daysMap[cursor]) {
          daysMap[cursor] = { dateISO: cursor, shifts: [], suspension: suspensionLabel, inPeriod: true };
        } else {
          daysMap[cursor].inPeriod = true;
          if (suspensionLabel) daysMap[cursor].suspension = suspensionLabel;
        }

        let shiftCode = null;
        if (Object.prototype.hasOwnProperty.call(overrides, cursor)) {
          shiftCode = overrides[cursor] || null;
        } else if (!suspensionLabel) {
          if (assign.turno === 'DIRECT' && assign.directDays) {
            shiftCode = assign.directDays[cursor] || null;
          } else if (assign.turno === 'H12') {
            if (h12Pattern === 'giornaliero' && monthSchedule && monthSchedule.turni.GIORNALIERO) {
              shiftCode = monthSchedule.turni.GIORNALIERO[d] ? 'H12' : null;
            } else if (h12Pattern === 'mon_fri') {
              const dow = parseISODateUTC(cursor).getUTCDay();
              if (dow >= 1 && dow <= 5) shiftCode = 'H12';
            } else if (h12Pattern === 'odd_days') {
              if (oddCounter % 2 === 0) shiftCode = 'H12';
              oddCounter++;
            }
          } else if (monthSchedule && monthSchedule.turni && monthSchedule.turni[assign.turno]) {
            shiftCode = monthSchedule.turni[assign.turno][d] || null;
            if (shiftCode === 'M' && assign.turno === 'GIORNALIERO' && shiftTypes.G && !shiftTypes.G.isRest) {
              shiftCode = 'G';
            }
          }
        }

        const def = shiftCode ? (shiftTypes[shiftCode] || createShiftType(shiftCode, 0)) : null;
        if (shiftCode && def && !def.isRest) {
          const calc = computeAlarmForShift(cursor, shiftCode, shiftTypes, alarmRules);
          const ev = {
            id: `${cursor}-${assign.id}-${shiftCode}`,
            dateISO: cursor,
            weekday: WEEKDAYS_IT[parseISODateUTC(cursor).getUTCDay()],
            shiftCode,
            shiftName: def.name,
            shiftColor: def.color || '#0f766e',
            hospital: assign.hospital || '',
            unit: assign.unit || def.name,
            turnoLabel: assign.turno === 'DIRECT'
              ? 'Schema personale'
              : assign.turno === 'GIORNALIERO'
                ? 'Giornaliero'
                : assign.turno === 'H12'
                  ? 'H12'
                  : /^\d+$/.test(assign.turno)
                    ? `${assign.turno}° Turno`
                    : assign.turno,
            periodLabel: assign.periodLabel || '',
            ...calc,
          };
          events.push(ev);
          daysMap[cursor].shifts.push(ev);
        }

        cursor = addDaysISO(cursor, 1);
      }
    }

    for (const [dateISO, code] of Object.entries(overrides)) {
      if (daysMap[dateISO] || !code) continue;
      const def = shiftTypes[code] || createShiftType(code, 0);
      daysMap[dateISO] = { dateISO, shifts: [], suspension: null, inPeriod: true };
      if (!def.isRest) {
        const calc = computeAlarmForShift(dateISO, code, shiftTypes, alarmRules);
        const ev = {
          id: `${dateISO}-override-${code}`,
          dateISO,
          weekday: WEEKDAYS_IT[parseISODateUTC(dateISO).getUTCDay()],
          shiftCode: code,
          shiftName: def.name,
          shiftColor: def.color || '#0f766e',
          hospital: (active[0] && active[0].hospital) || '',
          unit: (active[0] && active[0].unit) || def.name,
          turnoLabel: 'Modifica manuale',
          periodLabel: '',
          ...calc,
        };
        events.push(ev);
        daysMap[dateISO].shifts.push(ev);
      }
    }

    events.sort((a, b) => a.dateISO.localeCompare(b.dateISO) || a.shiftStartTime.localeCompare(b.shiftStartTime));

    const byCode = {};
    for (const ev of events) {
      byCode[ev.shiftCode] = (byCode[ev.shiftCode] || 0) + 1;
    }

    const stats = {
      totalShifts: events.length,
      byCode,
      alarmsCount: events.filter((e) => e.alarmEnabled).length,
    };

    return { events, daysMap, stats };
  }

  /* ==================== RILEVAMENTO SCHEMI RIPETITIVI (RRULE) ==================== */
  function verifySeriesMatch(expectedDayNums, exdateNums, actualDayNums) {
    const exSet = new Set(exdateNums);
    const expanded = expectedDayNums.filter((d) => !exSet.has(d));
    if (expanded.length !== actualDayNums.length) return false;
    for (let i = 0; i < expanded.length; i++) {
      if (expanded[i] !== actualDayNums[i]) return false;
    }
    return true;
  }

  function findBestWeeklySeries(dayNums) {
    if (dayNums.length < 4) return null;
    const weekdaySet = new Set();
    for (const dn of dayNums) {
      weekdaySet.add(new Date(dn * 86400000).getUTCDay());
    }
    if (weekdaySet.size < 2 || weekdaySet.size > 6) return null;

    // Prova segmenti dove gli eventi non hanno buchi superiori a 21 giorni
    const segments = [];
    let curSeg = [dayNums[0]];
    for (let i = 1; i < dayNums.length; i++) {
      if (dayNums[i] - dayNums[i - 1] > 21) {
        segments.push(curSeg);
        curSeg = [];
      }
      curSeg.push(dayNums[i]);
    }
    segments.push(curSeg);

    const seriesList = [];
    const used = new Set();

    for (const seg of segments) {
      if (seg.length < 4) continue;
      const segWeekdays = new Set(seg.map((dn) => new Date(dn * 86400000).getUTCDay()));
      const segSet = new Set(seg);
      const start = seg[0];
      const end = seg[seg.length - 1];
      const expected = [];
      const exdates = [];

      for (let dn = start; dn <= end; dn++) {
        const dow = new Date(dn * 86400000).getUTCDay();
        if (segWeekdays.has(dow)) {
          expected.push(dn);
          if (!segSet.has(dn)) exdates.push(dn);
        }
      }

      if (exdates.length <= Math.floor(expected.length * 0.25) && verifySeriesMatch(expected, exdates, seg)) {
        const orderedDays = [1, 2, 3, 4, 5, 6, 0].filter((d) => segWeekdays.has(d)).map((d) => ICS_WEEKDAYS[d]);
        seriesList.push({
          type: 'weekly',
          startDayNum: start,
          endDayNum: end,
          byDays: orderedDays,
          rrule: `FREQ=WEEKLY;BYDAY=${orderedDays.join(',')}`,
          descriptionLabel: `ogni settimana (${orderedDays.join(', ')})`,
          exdateDayNums: exdates,
          coveredDayNums: seg,
        });
        seg.forEach((d) => used.add(d));
      }
    }

    if (seriesList.length === 0) return null;
    const singles = dayNums.filter((d) => !used.has(d));
    return { seriesList, singles };
  }

  function findBestIntervalSeries(dayNums) {
    if (dayNums.length < 3) return null;

    // Raccogli gli intervalli candidati più frequenti tra occorrenze vicine
    const freq = new Map();
    for (let i = 0; i < dayNums.length; i++) {
      for (let j = i + 1; j < Math.min(dayNums.length, i + 4); j++) {
        const diff = dayNums[j] - dayNums[i];
        if (diff >= 1 && diff <= 31) {
          freq.set(diff, (freq.get(diff) || 0) + 1);
        }
      }
    }

    const candidates = Array.from(freq.entries())
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([k]) => k);

    let bestResult = null;
    let bestOutputCount = dayNums.length;

    for (const k of candidates.slice(0, 8)) {
      const actualSet = new Set(dayNums);
      const used = new Set();
      const seriesList = [];

      for (let idx = 0; idx < dayNums.length; idx++) {
        const start = dayNums[idx];
        if (used.has(start)) continue;

        const segActual = [start];
        const expected = [start];
        const exdates = [];
        let cursor = start;

        while (true) {
          const next1 = cursor + k;
          if (actualSet.has(next1) && !used.has(next1)) {
            expected.push(next1);
            segActual.push(next1);
            cursor = next1;
          } else if (actualSet.has(cursor + 2 * k) && !used.has(cursor + 2 * k)) {
            // Singola festività saltata nel ciclo
            expected.push(next1, cursor + 2 * k);
            exdates.push(next1);
            segActual.push(cursor + 2 * k);
            cursor = cursor + 2 * k;
          } else {
            break;
          }
        }

        if (segActual.length >= 3 && exdates.length <= Math.floor(expected.length * 0.25) && verifySeriesMatch(expected, exdates, segActual)) {
          const end = segActual[segActual.length - 1];
          seriesList.push({
            type: 'daily_interval',
            interval: k,
            startDayNum: start,
            endDayNum: end,
            rrule: k === 1 ? 'FREQ=DAILY' : `FREQ=DAILY;INTERVAL=${k}`,
            descriptionLabel: k === 1 ? 'ogni giorno' : `ogni ${k} giorni`,
            exdateDayNums: exdates,
            coveredDayNums: segActual,
          });
          segActual.forEach((d) => used.add(d));
        }
      }

      if (seriesList.length > 0) {
        const singles = dayNums.filter((d) => !used.has(d));
        const outputCount = seriesList.length + singles.length;
        if (outputCount < bestOutputCount) {
          bestOutputCount = outputCount;
          bestResult = { seriesList, singles };
        }
      }
    }

    return bestResult;
  }

  /**
   * Comprime una lista omogenea di occorrenze (stesso orario/luogo/avvisi) usando RRULE + EXDATE.
   */
  function compressDateGroup(items, dateField) {
    const byDayNum = new Map();
    for (const it of items) {
      const dn = isoToDayNum(it[dateField]);
      if (!byDayNum.has(dn)) byDayNum.set(dn, it);
    }
    const dayNums = Array.from(byDayNum.keys()).sort((a, b) => a - b);
    if (dayNums.length < 3) {
      return { series: [], singles: dayNums.map((dn) => byDayNum.get(dn)) };
    }

    const weeklyRes = findBestWeeklySeries(dayNums);
    const intervalRes = findBestIntervalSeries(dayNums);

    let chosen = null;
    if (weeklyRes && intervalRes) {
      const wCount = weeklyRes.seriesList.length + weeklyRes.singles.length;
      const iCount = intervalRes.seriesList.length + intervalRes.singles.length;
      chosen = wCount <= iCount ? weeklyRes : intervalRes;
    } else {
      chosen = weeklyRes || intervalRes;
    }

    if (!chosen) {
      return { series: [], singles: dayNums.map((dn) => byDayNum.get(dn)) };
    }

    const series = chosen.seriesList.map((s) => ({
      ...s,
      sample: byDayNum.get(s.startDayNum),
      startDateISO: dayNumToISO(s.startDayNum),
      endDateISO: dayNumToISO(s.endDayNum),
      exdateISOs: s.exdateDayNums.map(dayNumToISO),
    }));
    const singles = chosen.singles.map((dn) => byDayNum.get(dn));
    return { series, singles };
  }

  function analyzeScheduleCompression(events) {
    const groups = new Map();
    for (const ev of events) {
      const sig = [
        ev.shiftCode,
        ev.shiftStartTime,
        ev.shiftEndTime,
        ev.unit,
        ev.hospital,
        ev.alarmEnabled ? ev.minutesBeforeShift : 'noalarm',
        ev.dayBeforeEnabled ? ev.dayBeforeMinutesBeforeShift : 'nodaybefore',
      ].join('|');
      if (!groups.has(sig)) groups.set(sig, []);
      groups.get(sig).push(ev);
    }

    const seriesOut = [];
    const singlesOut = [];
    for (const list of groups.values()) {
      const { series, singles } = compressDateGroup(list, 'shiftStartDate');
      seriesOut.push(...series);
      singlesOut.push(...singles);
    }

    return {
      series: seriesOut,
      singles: singlesOut,
      originalCount: events.length,
      totalVEvents: seriesOut.length + singlesOut.length,
    };
  }

  /* ==================== EXPORT ICS (RFC 5545 + RRULE + VALARM) ==================== */
  function toIcsDateTime(dateISO, hhmm) {
    return `${dateISO.replace(/-/g, '')}T${hhmm.replace(':', '')}00`;
  }

  function toIcsUntilUtc(endDateISO, hhmm) {
    // Se l'evento inizia prima delle 02:00 locali, 22:59:59Z di endDateISO è 23:59/00:59; altrimenti 23:59:59Z di endDateISO è sicuro
    const startMin = timeToMinutes(hhmm);
    if (startMin < 120) {
      return `${endDateISO.replace(/-/g, '')}T225959Z`;
    }
    return `${endDateISO.replace(/-/g, '')}T235959Z`;
  }

  function toIcsUtcNow() {
    const now = new Date();
    return (
      now.getUTCFullYear() +
      pad2(now.getUTCMonth() + 1) +
      pad2(now.getUTCDate()) +
      'T' +
      pad2(now.getUTCHours()) +
      pad2(now.getUTCMinutes()) +
      pad2(now.getUTCSeconds()) +
      'Z'
    );
  }

  function escapeIcsText(str) {
    return String(str || '')
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function foldIcsLine(line) {
    if (line.length <= 74) return line;
    const parts = [];
    parts.push(line.slice(0, 74));
    let pos = 74;
    while (pos < line.length) {
      parts.push(' ' + line.slice(pos, pos + 73));
      pos += 73;
    }
    return parts.join('\r\n');
  }

  function appendShiftAlarms(lines, ev) {
    if (ev.dayBeforeEnabled) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`Promemoria domani: Turno ${ev.shiftName} (${ev.shiftStartTime})`)}`);
      lines.push(`TRIGGER:-PT${Math.max(1, Math.round(ev.dayBeforeMinutesBeforeShift))}M`);
      lines.push('END:VALARM');
    }
    if (ev.alarmEnabled) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`${ev.alarmLabel} (${ev.shiftStartTime})`)}`);
      lines.push(`TRIGGER:-PT${Math.max(0, Math.round(ev.minutesBeforeShift))}M`);
      lines.push('END:VALARM');
    }
  }

  function emitShiftVEvent(lines, dtstamp, ev, profile, recurrence) {
    const profileLabel = profile ? [profile.cognome, profile.nome].filter(Boolean).join(' ').trim() : '';
    const placeSuffix = ev.unit && ev.unit !== ev.shiftName ? ` - ${ev.unit}` : '';
    const summary = `Turno ${ev.shiftName} (${ev.shiftCode})${placeSuffix}`;

    const descParts = [];
    if (profileLabel) {
      descParts.push(`Profilo: ${profileLabel}${profile && profile.matricola ? ` (${profile.matricola})` : ''}`);
    }
    if (ev.hospital) descParts.push(`Luogo: ${ev.hospital}`);
    if (ev.unit && ev.unit !== ev.hospital) descParts.push(`Attività: ${ev.unit}`);
    descParts.push(`Turno: ${ev.shiftName} (${ev.shiftCode})`);
    descParts.push(`Orario: ${ev.shiftStartTime} - ${ev.shiftEndTime}`);
    if (recurrence) {
      descParts.push(`Schema ricorrente: ${recurrence.descriptionLabel}`);
    }
    if (ev.dayBeforeEnabled) descParts.push(`Avviso giorno prima: ${ev.dayBeforeText}`);
    if (ev.alarmEnabled) descParts.push(`Avviso / Sveglia: ${ev.alarmTime}`);

    const uidBase = recurrence
      ? `series-${ev.id}-${recurrence.startDateISO}-${recurrence.endDateISO}`
      : `shift-${ev.id}`;
    const uid = `${uidBase.replace(/[^a-zA-Z0-9-]/g, '')}@leggimiilturno`;

    const startDate = recurrence ? recurrence.startDateISO : ev.shiftStartDate;
    const endDate = recurrence
      ? (ev.shiftEndDate !== ev.shiftStartDate ? addDaysISO(startDate, 1) : startDate)
      : ev.shiftEndDate;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(startDate, ev.shiftStartTime)}`);
    lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(endDate, ev.shiftEndTime)}`);
    if (recurrence) {
      lines.push(`RRULE:${recurrence.rrule};UNTIL=${toIcsUntilUtc(recurrence.endDateISO, ev.shiftStartTime)}`);
      if (recurrence.exdateISOs && recurrence.exdateISOs.length > 0) {
        const exList = recurrence.exdateISOs.map((d) => toIcsDateTime(d, ev.shiftStartTime)).join(',');
        lines.push(`EXDATE;TZID=Europe/Rome:${exList}`);
      }
    }
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (ev.hospital || ev.unit) lines.push(`LOCATION:${escapeIcsText(ev.hospital || ev.unit)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    lines.push('STATUS:CONFIRMED');
    appendShiftAlarms(lines, ev);
    lines.push('END:VEVENT');
  }

  function emitAlarmVEvent(lines, dtstamp, ev, recurrence) {
    const alarmStartMin = timeToMinutes(ev.alarmTime);
    const alarmEnd = minutesToTime(alarmStartMin + 5);
    const startDate = recurrence ? recurrence.startDateISO : ev.alarmDate;
    const endDate = alarmEnd.dayOffset > 0 ? addDaysISO(startDate, alarmEnd.dayOffset) : startDate;

    const uidBase = recurrence
      ? `alarm-series-${ev.id}-${recurrence.startDateISO}-${recurrence.endDateISO}`
      : `alarm-${ev.id}`;
    const uid = `${uidBase.replace(/[^a-zA-Z0-9-]/g, '')}@leggimiilturno`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(startDate, ev.alarmTime)}`);
    lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(endDate, alarmEnd.time)}`);
    if (recurrence) {
      lines.push(`RRULE:${recurrence.rrule};UNTIL=${toIcsUntilUtc(recurrence.endDateISO, ev.alarmTime)}`);
      if (recurrence.exdateISOs && recurrence.exdateISOs.length > 0) {
        const exList = recurrence.exdateISOs.map((d) => toIcsDateTime(d, ev.alarmTime)).join(',');
        lines.push(`EXDATE;TZID=Europe/Rome:${exList}`);
      }
    }
    lines.push(`SUMMARY:${escapeIcsText(`⏰ Sveglia ${ev.shiftName} (${ev.shiftStartTime})`)}`);
    if (ev.hospital || ev.unit) lines.push(`LOCATION:${escapeIcsText(ev.hospital || ev.unit)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(`Sveglia automatica per turno ${ev.shiftName} delle ${ev.shiftStartTime}.`)}`);
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(`⏰ Sveglia ${ev.shiftName}`)}`);
    lines.push('TRIGGER:PT0M');
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  /**
   * Genera un file .ics separato filtrato per uno specifico codice turno (es. solo M, solo P, solo N),
   * così l'utente può importarlo in sotto-calendari colorati diversamente su Google Calendar / Apple Calendar.
   */
  function buildIcsForShiftCode(events, shiftCode, profile, options) {
    const code = String(shiftCode || '').toUpperCase().trim();
    const filtered = (events || []).filter((e) => String(e.shiftCode || '').toUpperCase() === code);
    const opts = Object.assign({}, options || {});
    const shiftType = opts.shiftType || (filtered[0] ? { name: filtered[0].shiftName, color: filtered[0].shiftColor } : createShiftType(code, 0));
    const profileLabel = profile ? [profile.cognome, profile.nome].filter(Boolean).join(' ').trim() : '';
    const calTitle = opts.calendarName || `Turni ${shiftType.name} (${code})${profileLabel ? ' - ' + profileLabel : ''}`;

    return buildIcsContent(filtered, profile, {
      includeShiftEvents: true,
      includeAlarmEvents: false,
      useRecurrence: opts.useRecurrence !== false,
      calendarName: calTitle,
      calendarColorHex: opts.calendarColorHex || shiftType.color || null,
    });
  }

  function buildIcsContent(events, profile, options) {
    const profileLabel = profile ? [profile.cognome, profile.nome].filter(Boolean).join(' ').trim() : '';
    const opts = Object.assign(
      {
        includeShiftEvents: true,
        includeAlarmEvents: false,
        useRecurrence: true,
        calendarName: profileLabel ? `Turni ${profileLabel}` : 'I miei Turni',
        calendarColorHex: null,
      },
      options || {}
    );

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//LeggimiIlTurno//CalendarioTurniSveglie//IT',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(opts.calendarName)}`,
      'X-WR-TIMEZONE:Europe/Rome',
    ];
    if (opts.calendarColorHex) {
      lines.push(`X-APPLE-CALENDAR-COLOR:${String(opts.calendarColorHex).toUpperCase()}`);
    }
    lines.push(
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Rome',
      'X-LIC-LOCATION:Europe/Rome',
      'BEGIN:DAYLIGHT',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'TZNAME:CEST',
      'DTSTART:19700329T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'TZNAME:CET',
      'DTSTART:19701025T030000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
      'END:STANDARD',
      'END:VTIMEZONE'
    );

    const dtstamp = toIcsUtcNow();

    if (opts.includeShiftEvents) {
      if (opts.useRecurrence) {
        const compressed = analyzeScheduleCompression(events);
        for (const s of compressed.series) {
          emitShiftVEvent(lines, dtstamp, s.sample, profile, s);
        }
        for (const ev of compressed.singles) {
          emitShiftVEvent(lines, dtstamp, ev, profile, null);
        }
      } else {
        for (const ev of events) {
          emitShiftVEvent(lines, dtstamp, ev, profile, null);
        }
      }
    }

    if (opts.includeAlarmEvents) {
      const alarmEvents = events.filter((e) => e.alarmEnabled && e.alarmDate && e.alarmTime);
      if (opts.useRecurrence) {
        const alarmGroups = new Map();
        for (const ev of alarmEvents) {
          const sig = `${ev.shiftCode}|${ev.alarmTime}|${ev.shiftStartTime}|${ev.unit}|${ev.hospital}`;
          if (!alarmGroups.has(sig)) alarmGroups.set(sig, []);
          alarmGroups.get(sig).push(ev);
        }
        for (const list of alarmGroups.values()) {
          const { series, singles } = compressDateGroup(list, 'alarmDate');
          for (const s of series) emitAlarmVEvent(lines, dtstamp, s.sample, s);
          for (const ev of singles) emitAlarmVEvent(lines, dtstamp, ev, null);
        }
      } else {
        for (const ev of alarmEvents) {
          emitAlarmVEvent(lines, dtstamp, ev, null);
        }
      }
    }

    lines.push('END:VCALENDAR');
    return lines.map(foldIcsLine).join('\r\n') + '\r\n';
  }

  function buildAlarmsJson(events, profile) {
    const alarms = events
      .filter((e) => e.alarmEnabled)
      .map((e) => ({
        alarmDate: e.alarmDate,
        alarmTime: e.alarmTime,
        dayBeforeText: e.dayBeforeEnabled ? e.dayBeforeText : null,
        label: e.alarmLabel,
        shiftDate: e.dateISO,
        shiftCode: e.shiftCode,
        shiftName: e.shiftName,
        shiftStart: e.shiftStartTime,
        shiftEnd: e.shiftEndTime,
        place: e.hospital || e.unit,
      }));

    return JSON.stringify(
      {
        profile: profile || null,
        generatedAt: new Date().toISOString(),
        totalAlarms: alarms.length,
        alarms,
      },
      null,
      2
    );
  }

  function buildAlarmsCsv(events) {
    const header = [
      'Data Sveglia', 'Ora Sveglia', 'Avviso Giorno Prima', 'Data Turno',
      'Giorno', 'Turno', 'Inizio Turno', 'Fine Turno', 'Attività / Luogo',
    ].join(';');

    const rows = events
      .filter((e) => e.alarmEnabled)
      .map((e) =>
        [
          e.alarmDate,
          e.alarmTime,
          e.dayBeforeEnabled ? e.dayBeforeText : '',
          e.dateISO,
          e.weekday,
          e.shiftName,
          e.shiftStartTime,
          e.shiftEndTime,
          `"${(e.unit || e.hospital || '').replace(/"/g, '""')}"`,
        ].join(';')
      );

    return '\uFEFF' + [header, ...rows].join('\r\n');
  }

  global.TurniEngine = {
    WEEKDAYS_IT,
    getDefaultShiftTypes,
    createShiftType,
    getDefaultAlarmRule,
    hexToSoftBg,
    computeAlarmForShift,
    buildStudentCalendar,
    analyzeScheduleCompression,
    buildIcsContent,
    buildIcsForShiftCode,
    buildAlarmsJson,
    buildAlarmsCsv,
    parseISODateUTC,
    pad2,
  };
})(window);
