/**
 * alarmsAndCalendar.js
 * Motore di calcolo turni, sveglie intelligenti personalizzabili ed esportazione
 * iCalendar (.ics RFC 5545), JSON e CSV.
 */
(function (global) {
  'use strict';

  const SHIFT_META = {
    M: { code: 'M', name: 'Mattina', defaultStart: '07:00', defaultEnd: '14:00' },
    P: { code: 'P', name: 'Pomeriggio', defaultStart: '14:00', defaultEnd: '21:00' },
    N: { code: 'N', name: 'Notte', defaultStart: '21:00', defaultEnd: '07:00' },
    H12: { code: 'H12', name: 'H12 / SAMOT', defaultStart: '08:00', defaultEnd: '20:00' },
  };

  const WEEKDAYS_IT = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];

  function getDefaultShiftTimes() {
    return {
      M: { start: '07:00', end: '14:00' },
      P: { start: '14:00', end: '21:00' },
      N: { start: '21:00', end: '07:00' },
      H12: { start: '08:00', end: '20:00' },
    };
  }

  function getDefaultAlarmRules() {
    return {
      M: {
        enabled: true,
        mode: 'offset',
        offsetHours: 2,
        offsetMinutes: 0,
        fixedTime: '05:00',
        secondaryEnabled: false,
        secondaryDelayMin: 15,
        label: 'Sveglia Turno Mattina',
      },
      P: {
        enabled: true,
        mode: 'offset',
        offsetHours: 1,
        offsetMinutes: 0,
        fixedTime: '13:00',
        secondaryEnabled: false,
        secondaryDelayMin: 15,
        label: 'Sveglia Turno Pomeriggio',
      },
      N: {
        enabled: true,
        mode: 'offset',
        offsetHours: 2,
        offsetMinutes: 0,
        fixedTime: '19:00',
        secondaryEnabled: false,
        secondaryDelayMin: 15,
        label: 'Sveglia Turno Notte',
      },
      H12: {
        enabled: true,
        mode: 'offset',
        offsetHours: 1,
        offsetMinutes: 30,
        fixedTime: '06:30',
        secondaryEnabled: false,
        secondaryDelayMin: 15,
        label: 'Sveglia Turno H12',
      },
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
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
   * Calcola data e ora della sveglia (primaria ed eventuale secondaria) dato un turno.
   */
  function computeAlarmForShift(dateISO, shiftCode, shiftTimes, alarmRules) {
    const times = shiftTimes[shiftCode] || getDefaultShiftTimes()[shiftCode];
    const rule = alarmRules[shiftCode] || getDefaultAlarmRules()[shiftCode];
    const startMin = timeToMinutes(times.start);
    const endMin = timeToMinutes(times.end);
    const endDayOffset = endMin <= startMin || shiftCode === 'N' ? 1 : 0;

    const shiftEndDateISO = endDayOffset > 0 ? addDaysISO(dateISO, endDayOffset) : dateISO;

    if (!rule || !rule.enabled) {
      return {
        shiftStartDate: dateISO,
        shiftStartTime: times.start,
        shiftEndDate: shiftEndDateISO,
        shiftEndTime: times.end,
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
    let alarmTime = times.start;
    let minutesBeforeShift = 0;

    if (rule.mode === 'fixed') {
      const fixedMin = timeToMinutes(rule.fixedTime);
      // Se l'orario fisso è più tardi dell'inizio turno (es. sveglia alle 23:00 per turno 07:00), assume il giorno prima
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
      shiftStartTime: times.start,
      shiftEndDate: shiftEndDateISO,
      shiftEndTime: times.end,
      alarmEnabled: true,
      alarmDate: alarmDateISO,
      alarmTime,
      minutesBeforeShift,
      secondaryAlarmDate,
      secondaryAlarmTime,
      secondaryMinutesBeforeShift,
      alarmLabel: rule.label || `Sveglia ${SHIFT_META[shiftCode]?.name || shiftCode}`,
    };
  }

  /**
   * Genera tutti gli eventi e la mappa per data dalle assegnazioni attive dello studente.
   */
  function buildStudentCalendar(parsedData, assignments, shiftTimes, alarmRules, h12Pattern) {
    const active = assignments.filter((a) => a.enabled);
    const events = [];
    const daysMap = {}; // "YYYY-MM-DD" -> { dateISO, shifts: [], suspension: string|null, inPeriod: boolean }

    // Segna le sospensioni presenti nel PDF
    const suspensions = parsedData.suspensionsMap || {};

    for (const assign of active) {
      if (!assign.startDate || !assign.endDate) continue;
      let cursor = assign.startDate;
      let oddCounter = 0;
      let guard = 0;

      while (cursor <= assign.endDate && guard < 450) {
        guard++;
        const [y, m, d] = cursor.split('-').map(Number);
        const monthKey = `${y}-${pad2(m)}`;
        const monthSchedule = parsedData.scheduleByKey[monthKey];
        const suspensionLabel = suspensions[cursor] || (monthSchedule && monthSchedule.suspensions[d]) || null;

        if (!daysMap[cursor]) {
          daysMap[cursor] = {
            dateISO: cursor,
            shifts: [],
            suspension: suspensionLabel,
            inPeriod: true,
          };
        } else {
          daysMap[cursor].inPeriod = true;
          if (suspensionLabel) daysMap[cursor].suspension = suspensionLabel;
        }

        let shiftCode = null;
        if (!suspensionLabel) {
          if (assign.turno === 'H12') {
            if (h12Pattern === 'giornaliero' && monthSchedule) {
              shiftCode = monthSchedule.turni.GIORNALIERO[d] ? 'H12' : null;
            } else if (h12Pattern === 'mon_fri') {
              const dow = parseISODateUTC(cursor).getUTCDay();
              if (dow >= 1 && dow <= 5) shiftCode = 'H12';
            } else if (h12Pattern === 'odd_days') {
              if (oddCounter % 2 === 0) shiftCode = 'H12';
              oddCounter++;
            }
          } else if (monthSchedule && monthSchedule.turni[assign.turno]) {
            shiftCode = monthSchedule.turni[assign.turno][d] || null;
            if (shiftCode && assign.turno === 'GIORNALIERO') {
              // Giornaliero usa M o orari M
              shiftCode = 'M';
            }
          }
        }

        if (shiftCode) {
          const calc = computeAlarmForShift(cursor, shiftCode, shiftTimes, alarmRules);
          const ev = {
            id: `${cursor}-${assign.id}-${shiftCode}`,
            dateISO: cursor,
            weekday: WEEKDAYS_IT[parseISODateUTC(cursor).getUTCDay()],
            shiftCode,
            shiftName: SHIFT_META[shiftCode]?.name || shiftCode,
            hospital: assign.hospital,
            unit: assign.unit,
            turnoLabel: assign.turno === 'GIORNALIERO' ? 'Giornaliero' : assign.turno === 'H12' ? 'H12' : `${assign.turno}° Turno`,
            periodLabel: assign.periodLabel,
            ...calc,
          };
          events.push(ev);
          daysMap[cursor].shifts.push(ev);
        }

        cursor = addDaysISO(cursor, 1);
      }
    }

    events.sort((a, b) => a.dateISO.localeCompare(b.dateISO) || a.shiftStartTime.localeCompare(b.shiftStartTime));

    const stats = {
      totalShifts: events.length,
      M: events.filter((e) => e.shiftCode === 'M').length,
      P: events.filter((e) => e.shiftCode === 'P').length,
      N: events.filter((e) => e.shiftCode === 'N').length,
      H12: events.filter((e) => e.shiftCode === 'H12').length,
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
    let pos = 0;
    parts.push(line.slice(0, 74));
    pos = 74;
    while (pos < line.length) {
      parts.push(' ' + line.slice(pos, pos + 73));
      pos += 73;
    }
    return parts.join('\r\n');
  }

  /**
   * Genera un file .ics RFC 5545 valido con VTIMEZONE Europe/Rome e VALARM intelligenti.
   */
  function buildIcsContent(events, student, options) {
    const opts = Object.assign(
      {
        includeShiftEvents: true,
        includeAlarmEvents: true,
        includeSecondaryAlarm: true,
        calendarName: `Turni ${student ? student.cognome + ' ' + student.nome : 'Tirocinio'}`,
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
      // Fuso orario Europe/Rome standard (CET/CEST)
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
      'END:VTIMEZONE',
    ];

    const dtstamp = toIcsUtcNow();

    for (const ev of events) {
      if (opts.includeShiftEvents) {
        const uid = `shift-${ev.id.replace(/[^a-zA-Z0-9-]/g, '')}@leggimiilturno`;
        const summary = `Turno ${ev.shiftName} (${ev.shiftCode}) - ${ev.unit}`;
        const descParts = [
          `Studente: ${student ? `${student.cognome} ${student.nome} (${student.matricola})` : ''}`,
          `Sede: ${ev.hospital}`,
          `Reparto: ${ev.unit}`,
          `Turno: ${ev.turnoLabel} (${ev.shiftName})`,
          `Orario: ${ev.shiftStartTime} - ${ev.shiftEndTime}`,
        ];
        if (ev.alarmEnabled) {
          descParts.push(`Sveglia intelligente: ${ev.alarmTime} (${ev.alarmDate})`);
          if (opts.includeSecondaryAlarm && ev.secondaryAlarmTime) {
            descParts.push(`Seconda sveglia: ${ev.secondaryAlarmTime}`);
          }
        }

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${uid}`);
        lines.push(`DTSTAMP:${dtstamp}`);
        lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(ev.shiftStartDate, ev.shiftStartTime)}`);
        lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(ev.shiftEndDate, ev.shiftEndTime)}`);
        lines.push(`SUMMARY:${escapeIcsText(summary)}`);
        lines.push(`LOCATION:${escapeIcsText(ev.hospital)}`);
        lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
        lines.push('STATUS:CONFIRMED');

        if (ev.alarmEnabled) {
          lines.push('BEGIN:VALARM');
          lines.push('ACTION:DISPLAY');
          lines.push(`DESCRIPTION:${escapeIcsText(`${ev.alarmLabel} - ${ev.unit} (${ev.shiftStartTime})`)}`);
          lines.push(`TRIGGER:-PT${Math.max(0, Math.round(ev.minutesBeforeShift))}M`);
          lines.push('END:VALARM');

          if (opts.includeSecondaryAlarm && ev.secondaryAlarmTime) {
            lines.push('BEGIN:VALARM');
            lines.push('ACTION:DISPLAY');
            lines.push(`DESCRIPTION:${escapeIcsText(`Seconda sveglia: ${ev.unit} (${ev.shiftStartTime})`)}`);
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

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${alarmUid}`);
        lines.push(`DTSTAMP:${dtstamp}`);
        lines.push(`DTSTART;TZID=Europe/Rome:${toIcsDateTime(ev.alarmDate, ev.alarmTime)}`);
        lines.push(`DTEND;TZID=Europe/Rome:${toIcsDateTime(alarmEndDate, alarmEnd.time)}`);
        lines.push(`SUMMARY:${escapeIcsText(`⏰ Sveglia Turno ${ev.shiftCode} (${ev.shiftStartTime}) - ${ev.unit}`)}`);
        lines.push(`LOCATION:${escapeIcsText(ev.hospital)}`);
        lines.push(`DESCRIPTION:${escapeIcsText(`Sveglia automatica per turno ${ev.shiftName} delle ${ev.shiftStartTime} presso ${ev.unit} (${ev.hospital}).`)}`);
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`DESCRIPTION:${escapeIcsText(`⏰ Sveglia Turno ${ev.shiftCode} - ${ev.unit}`)}`);
        lines.push('TRIGGER:PT0M');
        lines.push('END:VALARM');
        lines.push('END:VEVENT');
      }
    }

    lines.push('END:VCALENDAR');
    return lines.map(foldIcsLine).join('\r\n') + '\r\n';
  }

  function buildAlarmsJson(events, student) {
    const alarms = events
      .filter((e) => e.alarmEnabled)
      .map((e) => ({
        alarmDate: e.alarmDate,
        alarmTime: e.alarmTime,
        secondaryAlarmDate: e.secondaryAlarmDate,
        secondaryAlarmTime: e.secondaryAlarmTime,
        label: `${e.alarmLabel} (${e.unit})`,
        shiftDate: e.dateISO,
        shiftCode: e.shiftCode,
        shiftStart: e.shiftStartTime,
        shiftEnd: e.shiftEndTime,
        hospital: e.hospital,
        unit: e.unit,
      }));

    return JSON.stringify(
      {
        student: student || null,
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
      'Data Sveglia',
      'Ora Sveglia',
      'Seconda Sveglia',
      'Data Turno',
      'Giorno',
      'Turno',
      'Inizio Turno',
      'Fine Turno',
      'Reparto',
      'Sede',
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
          `"${(e.unit || '').replace(/"/g, '""')}"`,
          `"${(e.hospital || '').replace(/"/g, '""')}"`,
        ].join(';')
      );

    return '\uFEFF' + [header, ...rows].join('\r\n');
  }

  global.TurniEngine = {
    SHIFT_META,
    WEEKDAYS_IT,
    getDefaultShiftTimes,
    getDefaultAlarmRules,
    computeAlarmForShift,
    buildStudentCalendar,
    buildIcsContent,
    buildAlarmsJson,
    buildAlarmsCsv,
    parseISODateUTC,
    pad2,
  };
})(window);
