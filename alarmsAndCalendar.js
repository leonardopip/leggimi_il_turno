/**
 * alarmsAndCalendar.js
 * Motore dinamico per qualsiasi tipo di turno, calcolo sveglie intelligenti
 * personalizzabili, override giornalieri ed export .ics (RFC 5545 + colori), JSON e CSV.
 */
(function (global) {
  'use strict';

  const WEEKDAYS_IT = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];

  const PALETTE_HEX = [
    '#f59e0b', '#2563eb', '#7c3aed', '#16a34a', '#0d9488',
    '#db2777', '#ea580c', '#4f46e5', '#0284c7', '#65a30d',
  ];

  const CSS3_NAMED_COLORS = [
    ['gold', '#ffd700'],
    ['orange', '#ffa500'],
    ['darkorange', '#ff8c00'],
    ['tomato', '#ff6347'],
    ['crimson', '#dc143c'],
    ['deeppink', '#ff1493'],
    ['royalblue', '#4169e1'],
    ['dodgerblue', '#1e90ff'],
    ['deepskyblue', '#00bfff'],
    ['teal', '#008080'],
    ['mediumseagreen', '#3cb371'],
    ['forestgreen', '#228b22'],
    ['blueviolet', '#8a2be2'],
    ['rebeccapurple', '#663399'],
    ['indigo', '#4b0082'],
    ['slategray', '#708090'],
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
    const isRest = TurniParser && TurniParser.isRestCode ? TurniParser.isRestCode(clean) : clean === 'R';
    const color = isRest ? '#94a3b8' : PALETTE_HEX[(indexHint || 0) % PALETTE_HEX.length];
    return {
      code: clean,
      name: clean,
      start: '08:00',
      end: '16:00',
      color,
      isRest,
    };
  }

  function getDefaultAlarmRule(code, shiftType) {
    const c = String(code || '').toUpperCase();
    if (c === 'M') {
      return { enabled: true, mode: 'offset', offsetHours: 2, offsetMinutes: 0, fixedTime: '05:00', secondaryEnabled: false, secondaryDelayMin: 15, label: 'Sveglia Mattina' };
    }
    if (c === 'P') {
      return { enabled: true, mode: 'offset', offsetHours: 1, offsetMinutes: 0, fixedTime: '13:00', secondaryEnabled: false, secondaryDelayMin: 15, label: 'Sveglia Pomeriggio' };
    }
    if (c === 'N') {
      return { enabled: true, mode: 'offset', offsetHours: 2, offsetMinutes: 0, fixedTime: '19:00', secondaryEnabled: false, secondaryDelayMin: 15, label: 'Sveglia Notte' };
    }
    const name = shiftType ? shiftType.name : c;
    return {
      enabled: true,
      mode: 'offset',
      offsetHours: 1,
      offsetMinutes: 30,
      fixedTime: '07:00',
      secondaryEnabled: false,
      secondaryDelayMin: 15,
      label: `Sveglia ${name}`,
    };
  }

  function getDefaultCalendarColors() {
    return {
      M: '#f59e0b',
      P: '#2563eb',
      N: '#7c3aed',
      G: '#16a34a',
      H12: '#0d9488',
      ALARM: '#e11d48',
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

  function nearestCss3ColorName(hex) {
    const [r, g, b] = hexToRgb(hex);
    let bestName = 'teal';
    let bestDist = Infinity;
    for (const [name, refHex] of CSS3_NAMED_COLORS) {
      const [rr, gg, bb] = hexToRgb(refHex);
      const dist = (r - rr) ** 2 + (g - gg) ** 2 + (b - bb) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        bestName = name;
      }
    }
    return bestName;
  }

  function parseISODateUTC(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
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
    return {
      dayOffset: dayShift,
      time: `${pad2(h)}:${pad2(m)}`,
    };
  }

  /**
   * Calcola data e ora della sveglia (primaria ed eventuale secondaria) dato un codice turno.
   */
  function computeAlarmForShift(dateISO, shiftCode, shiftTypes, alarmRules) {
    const def = (shiftTypes && shiftTypes[shiftCode]) || createShiftType(shiftCode, 0);
    const rule = (alarmRules && alarmRules[shiftCode]) || getDefaultAlarmRule(shiftCode, def);
    const startMin = timeToMinutes(def.start);
    const endMin = timeToMinutes(def.end);
    const endDayOffset = endMin <= startMin ? 1 : 0;
    const shiftEndDateISO = endDayOffset > 0 ? addDaysISO(dateISO, endDayOffset) : dateISO;

    if (!rule || !rule.enabled || def.isRest) {
      return {
        shiftStartDate: dateISO,
        shiftStartTime: def.start,
        shiftEndDate: shiftEndDateISO,
        shiftEndTime: def.end,
        alarmEnabled: false,
        alarmDate: null,
        alarmTime: null,
        minutesBeforeShift: 0,
        secondaryAlarmDate: null,
        secondaryAlarmTime: null,
        secondaryMinutesBeforeShift: 0,
        alarmLabel: '',
      };
    }

    let alarmDateISO = dateISO;
    let alarmTime = def.start;
    let minutesBeforeShift = 0;

    if (rule.mode === 'fixed') {
      const fixedMin = timeToMinutes(rule.fixedTime);
      if (fixedMin > startMin) {
        alarmDateISO = addDaysISO(dateISO, -1);
        minutesBeforeShift = 1440 - fixedMin + startMin;
      } else {
        alarmDateISO = dateISO;
        minutesBeforeShift = startMin - fixedMin;
      }
      alarmTime = rule.fixedTime;
    } else {
      const offsetTotal = (Number(rule.offsetHours) || 0) * 60 + (Number(rule.offsetMinutes) || 0);
      minutesBeforeShift = Math.max(0, offsetTotal);
      const res = minutesToTime(startMin - minutesBeforeShift);
      alarmDateISO = res.dayOffset !== 0 ? addDaysISO(dateISO, res.dayOffset) : dateISO;
      alarmTime = res.time;
    }

    let secondaryAlarmDate = null;
    let secondaryAlarmTime = null;
    let secondaryMinutesBeforeShift = 0;

    if (rule.secondaryEnabled && Number(rule.secondaryDelayMin) > 0) {
      const delay = Number(rule.secondaryDelayMin);
      const secMinFromShiftDay = startMin - minutesBeforeShift + delay;
      const resSec = minutesToTime(secMinFromShiftDay);
      secondaryAlarmDate = resSec.dayOffset !== 0 ? addDaysISO(dateISO, resSec.dayOffset) : dateISO;
      secondaryAlarmTime = resSec.time;
      secondaryMinutesBeforeShift = Math.max(0, minutesBeforeShift - delay);
    }

    return {
      shiftStartDate: dateISO,
      shiftStartTime: def.start,
      shiftEndDate: shiftEndDateISO,
      shiftEndTime: def.end,
      alarmEnabled: true,
      alarmDate: alarmDateISO,
      alarmTime,
      minutesBeforeShift,
      secondaryAlarmDate,
      secondaryAlarmTime,
      secondaryMinutesBeforeShift,
      alarmLabel: rule.label || `Sveglia ${def.name}`,
    };
  }

  /**
   * Genera calendario ed eventi per qualsiasi schema turni (griglia PDF/CSV, diretto, rotazione, manuale)
   * applicando anche eventuali modifiche puntuali (dayOverrides).
   */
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

    // Aggiungi eventuali override su date fuori dai periodi iniziali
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

  function toIcsDateTime(dateISO, hhmm) {
    return `${dateISO.replace(/-/g, '')}T${hhmm.replace(':', '')}00`;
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

  /**
   * Genera un file .ics RFC 5545 con VTIMEZONE Europe/Rome, VALARM e colori.
   */
  function buildIcsContent(events, profile, options) {
    const profileLabel = profile
      ? [profile.cognome, profile.nome].filter(Boolean).join(' ').trim()
      : '';
    const opts = Object.assign(
      {
        includeShiftEvents: true,
        includeAlarmEvents: true,
        includeSecondaryAlarm: true,
        calendarName: profileLabel ? `Turni ${profileLabel}` : 'I miei Turni',
        colors: getDefaultCalendarColors(),
        calendarColorHex: null,
      },
      options || {}
    );

    const colors = Object.assign(getDefaultCalendarColors(), opts.colors || {});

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
      lines.push(`X-APPLE-CALENDAR-COLOR:${opts.calendarColorHex.toUpperCase()}`);
      lines.push(`COLOR:${nearestCss3ColorName(opts.calendarColorHex)}`);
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

    for (const ev of events) {
      if (opts.includeShiftEvents) {
        const uid = `shift-${ev.id.replace(/[^a-zA-Z0-9-]/g, '')}@leggimiilturno`;
        const placeSuffix = ev.unit && ev.unit !== ev.shiftName ? ` - ${ev.unit}` : '';
        const summary = `Turno ${ev.shiftName} (${ev.shiftCode})${placeSuffix}`;
        const descParts = [];
        if (profileLabel) {
          descParts.push(`Profilo: ${profileLabel}${profile && profile.matricola ? ` (${profile.matricola})` : ''}`);
        }
        if (ev.hospital) descParts.push(`Luogo: ${ev.hospital}`);
        if (ev.unit && ev.unit !== ev.hospital) descParts.push(`Attività / Reparto: ${ev.unit}`);
        descParts.push(`Turno: ${ev.shiftName} (${ev.shiftCode})`);
        descParts.push(`Orario: ${ev.shiftStartTime} - ${ev.shiftEndTime}`);
        if (ev.alarmEnabled) {
          descParts.push(`Sveglia intelligente: ${ev.alarmTime} (${ev.alarmDate})`);
          if (opts.includeSecondaryAlarm && ev.secondaryAlarmTime) {
            descParts.push(`Seconda sveglia: ${ev.secondaryAlarmTime}`);
          }
        }

        const evColorHex = colors[ev.shiftCode] || ev.shiftColor || '#0f766e';
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${uid}`);
        lines.push(`DTSTAMP:${dtstamp}`);
        lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(ev.shiftStartDate, ev.shiftStartTime)}`);
        lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(ev.shiftEndDate, ev.shiftEndTime)}`);
        lines.push(`SUMMARY:${escapeIcsText(summary)}`);
        if (ev.hospital || ev.unit) {
          lines.push(`LOCATION:${escapeIcsText(ev.hospital || ev.unit)}`);
        }
        lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
        lines.push(`CATEGORIES:${escapeIcsText(ev.shiftName)}`);
        lines.push(`COLOR:${nearestCss3ColorName(evColorHex)}`);
        lines.push('STATUS:CONFIRMED');

        if (ev.alarmEnabled) {
          lines.push('BEGIN:VALARM');
          lines.push('ACTION:DISPLAY');
          lines.push(`DESCRIPTION:${escapeIcsText(`${ev.alarmLabel} (${ev.shiftStartTime})`)}`);
          lines.push(`TRIGGER:-PT${Math.max(0, Math.round(ev.minutesBeforeShift))}M`);
          lines.push('END:VALARM');

          if (opts.includeSecondaryAlarm && ev.secondaryAlarmTime) {
            lines.push('BEGIN:VALARM');
            lines.push('ACTION:DISPLAY');
            lines.push(`DESCRIPTION:${escapeIcsText(`Seconda sveglia: ${ev.shiftName} (${ev.shiftStartTime})`)}`);
            lines.push(`TRIGGER:-PT${Math.max(0, Math.round(ev.secondaryMinutesBeforeShift))}M`);
            lines.push('END:VALARM');
          }
        }

        lines.push('END:VEVENT');
      }

      if (opts.includeAlarmEvents && ev.alarmEnabled && ev.alarmDate && ev.alarmTime) {
        const alarmStartMin = timeToMinutes(ev.alarmTime);
        const alarmEnd = minutesToTime(alarmStartMin + 5);
        const alarmEndDate = alarmEnd.dayOffset > 0 ? addDaysISO(ev.alarmDate, alarmEnd.dayOffset) : ev.alarmDate;
        const alarmUid = `alarm-${ev.id.replace(/[^a-zA-Z0-9-]/g, '')}@leggimiilturno`;
        const alarmColorHex = colors.ALARM || '#e11d48';

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${alarmUid}`);
        lines.push(`DTSTAMP:${dtstamp}`);
        lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(ev.alarmDate, ev.alarmTime)}`);
        lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(alarmEndDate, alarmEnd.time)}`);
        lines.push(`SUMMARY:${escapeIcsText(`⏰ Sveglia ${ev.shiftName} (${ev.shiftStartTime})`)}`);
        if (ev.hospital || ev.unit) {
          lines.push(`LOCATION:${escapeIcsText(ev.hospital || ev.unit)}`);
        }
        lines.push(`DESCRIPTION:${escapeIcsText(`Sveglia automatica per turno ${ev.shiftName} delle ${ev.shiftStartTime}.`)}`);
        lines.push('CATEGORIES:Sveglia');
        lines.push(`COLOR:${nearestCss3ColorName(alarmColorHex)}`);
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`DESCRIPTION:${escapeIcsText(`⏰ Sveglia ${ev.shiftName}`)}`);
        lines.push('TRIGGER:PT0M');
        lines.push('END:VALARM');
        lines.push('END:VEVENT');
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
        secondaryAlarmDate: e.secondaryAlarmDate,
        secondaryAlarmTime: e.secondaryAlarmTime,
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
      'Data Sveglia', 'Ora Sveglia', 'Seconda Sveglia', 'Data Turno',
      'Giorno', 'Turno', 'Inizio Turno', 'Fine Turno', 'Attività / Luogo',
    ].join(';');

    const rows = events
      .filter((e) => e.alarmEnabled)
      .map((e) =>
        [
          e.alarmDate,
          e.alarmTime,
          e.secondaryAlarmTime || '',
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
    getDefaultCalendarColors,
    hexToSoftBg,
    computeAlarmForShift,
    buildStudentCalendar,
    buildIcsContent,
    buildAlarmsJson,
    buildAlarmsCsv,
    parseISODateUTC,
    pad2,
  };
})(window);
