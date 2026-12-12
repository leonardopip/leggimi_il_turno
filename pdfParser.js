/**
 * pdfParser.js
 * Parser universale per schemi turni:
 *  1. PDF strutturati (es. griglia mensile + tabella assegnazioni)
 *  2. PDF generici (matrici mensili persone x giorni o elenchi per data)
 *  3. CSV / TSV / Excel-CSV (lista date o matrice giorni 1..31)
 *  4. JSON, Generatore a rotazione, Inserimento manuale & Incolla testo
 */
(function (global) {
  'use strict';

  const MONTHS_IT = {
    GENNAIO: 1, FEBBRAIO: 2, MARZO: 3, APRILE: 4, MAGGIO: 5, GIUGNO: 6,
    LUGLIO: 7, AGOSTO: 8, SETTEMBRE: 9, OTTOBRE: 10, NOVEMBRE: 11, DICEMBRE: 12,
  };

  const MONTH_NAMES_IT = [
    '', 'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ];

  const REST_CODES = new Set(['R', 'RIP', 'RIPOSO', 'SM', 'SMONTO', 'OFF', 'LIBERO', '-', 'X', 'FERIE', 'F']);

  function normalizeText(str) {
    return (str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[’'`]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeKey(str) {
    return normalizeText(str)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }

  function normalizeMatricola(str) {
    const raw = normalizeText(str);
    if (!raw) return '';
    if (/^\d+$/.test(raw)) return raw.replace(/^0+/, '') || raw;
    return raw.toLowerCase();
  }

  function normalizeCode(raw) {
    const c = normalizeText(raw).toUpperCase().replace(/\s+/g, '');
    if (!c) return '';
    if (c === 'MATTINA' || c === 'MATT') return 'M';
    if (c === 'POMERIGGIO' || c === 'POM') return 'P';
    if (c === 'NOTTE' || c === 'NOT') return 'N';
    if (c === 'GIORNALIERO' || c === 'GIORNO' || c === 'DIURNO') return 'G';
    if (c === 'H12' || c === '12H') return 'H12';
    if (REST_CODES.has(c)) return 'R';
    return c;
  }

  function isRestCode(code) {
    return !code || REST_CODES.has(normalizeText(code).toUpperCase());
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toISODate(year, month, day) {
    return `${year}-${pad2(month)}-${pad2(day)}`;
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

  function collectDetectedCodes(assignments, scheduleByKey) {
    const codes = new Set();
    if (scheduleByKey) {
      for (const m of Object.values(scheduleByKey)) {
        for (const rowMap of Object.values(m.turni || {})) {
          for (const code of Object.values(rowMap || {})) {
            if (code && !isRestCode(code)) codes.add(code);
          }
        }
      }
    }
    for (const a of assignments || []) {
      if (a.turno === 'H12') codes.add('H12');
      if (a.directDays) {
        for (const code of Object.values(a.directDays)) {
          if (code && !isRestCode(code)) codes.add(code);
        }
      }
    }
    return Array.from(codes);
  }

  /* ==================== ESTRAZIONE PDF.JS ==================== */
  async function extractPageItems(page) {
    const content = await page.getTextContent();
    const items = [];
    for (const raw of content.items) {
      const str = (raw.str || '').replace(/\s+/g, ' ').trim();
      if (!str) continue;
      const tr = raw.transform || [1, 0, 0, 1, 0, 0];
      const x = tr[4];
      const y = tr[5];
      const width = raw.width || 0;
      const isRotated = Math.abs(tr[1]) > 0.4 || Math.abs(tr[2]) > 0.4;
      items.push({ str, x, y, width, centerX: x + width / 2, isRotated });
    }
    return items;
  }

  function clusterRows(items, yTolerance) {
    const tol = yTolerance || 3.5;
    const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
    const rows = [];
    for (const item of sorted) {
      let target = null;
      for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6); i--) {
        if (Math.abs(rows[i].y - item.y) <= tol) {
          target = rows[i];
          break;
        }
      }
      if (!target) {
        target = { y: item.y, items: [] };
        rows.push(target);
      }
      target.items.push(item);
    }
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      r.text = r.items.map((it) => it.str).join(' ');
    }
    return rows;
  }

  function parseMonthHeader(text) {
    const norm = normalizeText(text).toUpperCase();
    const m = norm.match(/\b(GENNAIO|FEBBRAIO|MARZO|APRILE|MAGGIO|GIUGNO|LUGLIO|AGOSTO|SETTEMBRE|OTTOBRE|NOVEMBRE|DICEMBRE)\s+(20\d{2})\b/);
    if (!m) return null;
    return {
      month: MONTHS_IT[m[1]],
      year: parseInt(m[2], 10),
      label: `${MONTH_NAMES_IT[MONTHS_IT[m[1]]]} ${m[2]}`,
    };
  }

  function parseShiftRowLabel(text) {
    const norm = normalizeText(text).toUpperCase();
    const m = norm.match(/^([1-5])\s*[°º]?\s*TURNO$/);
    if (m) return m[1];
    if (norm === 'GIORNALIERO') return 'GIORNALIERO';
    return null;
  }

  function detectSuspensions(scheduleMap, suspensionsMap) {
    for (const monthObj of Object.values(scheduleMap)) {
      const hasAnyData = ['1', '2', '3', '4', '5'].some((t) => monthObj.turni[t] && Object.keys(monthObj.turni[t]).length > 0);
      if (!hasAnyData) continue;

      for (let d = 1; d <= monthObj.daysInMonth; d++) {
        const anyShift = ['1', '2', '3', '4', '5', 'GIORNALIERO'].some((t) => monthObj.turni[t] && Boolean(monthObj.turni[t][d]));
        if (!anyShift) {
          let label = 'Sospensione attività';
          if (monthObj.month === 12 || monthObj.month === 1) label = 'Sospensione festività';
          else if (monthObj.month === 3 || monthObj.month === 4) label = 'Sospensione pasquale';
          else if (monthObj.month === 8) label = 'Sospensione estiva';
          monthObj.suspensions[d] = label;
          suspensionsMap[toISODate(monthObj.year, monthObj.month, d)] = label;
        }
      }
    }
  }

  function parseSchedulePage(items, scheduleMap) {
    const horizontalItems = items.filter((it) => !it.isRotated);
    const rows = clusterRows(horizontalItems, 3.5);

    let currentMonth = null;
    let dayColumns = null;

    for (const row of rows) {
      let foundMonth = parseMonthHeader(row.text);
      if (!foundMonth) {
        for (const it of row.items) {
          const hm = parseMonthHeader(it.str);
          if (hm) { foundMonth = hm; break; }
        }
      }
      if (foundMonth) {
        const key = `${foundMonth.year}-${pad2(foundMonth.month)}`;
        if (!scheduleMap[key]) {
          scheduleMap[key] = {
            key,
            year: foundMonth.year,
            month: foundMonth.month,
            label: foundMonth.label,
            daysInMonth: new Date(foundMonth.year, foundMonth.month, 0).getDate(),
            turni: { '1': {}, '2': {}, '3': {}, '4': {}, '5': {}, GIORNALIERO: {} },
            suspensions: {},
          };
        }
        currentMonth = scheduleMap[key];
        dayColumns = null;
        continue;
      }

      if (!currentMonth) continue;

      const dayTokens = row.items.filter((it) => /^\d{1,2}$/.test(it.str) && parseInt(it.str, 10) >= 1 && parseInt(it.str, 10) <= 31);
      const hasHeaderWords = /\b(TURNO|MATRICOLA)\b/i.test(row.text);
      if (hasHeaderWords && dayTokens.length >= 10) {
        dayColumns = dayTokens.map((it) => ({ day: parseInt(it.str, 10), x: it.centerX }));
        continue;
      }

      if (!dayColumns || dayColumns.length === 0) continue;

      const firstCell = row.items[0];
      if (!firstCell) continue;
      let turnoKey = parseShiftRowLabel(firstCell.str);
      if (!turnoKey && row.items.length >= 2) {
        turnoKey = parseShiftRowLabel(`${row.items[0].str} ${row.items[1].str}`);
      }
      if (!turnoKey) continue;

      const minDayX = dayColumns[0].x - 14;
      for (const it of row.items) {
        if (it.centerX < minDayX) continue;
        const code = it.str.trim().toUpperCase();
        if (!/^[MPN]$/.test(code)) continue;

        let bestCol = null;
        let bestDist = Infinity;
        for (const col of dayColumns) {
          const dist = Math.abs(it.centerX - col.x);
          if (dist < bestDist) { bestDist = dist; bestCol = col; }
        }
        if (bestCol && bestDist <= 18) {
          currentMonth.turni[turnoKey][bestCol.day] = code;
        }
      }
    }
  }

  function parseItalianPeriodString(str) {
    const norm = normalizeText(str).toUpperCase();
    const m = norm.match(
      /DAL\s+(\d{1,2})\s+([A-Z]+)(?:\s+(20\d{2}))?\s+AL\s+(\d{1,2})\s+([A-Z]+)\s+(20\d{2})/
    );
    if (!m) return null;
    const d1 = parseInt(m[1], 10);
    const m1 = MONTHS_IT[m[2]];
    const endYear = parseInt(m[6], 10);
    const m2 = MONTHS_IT[m[5]];
    const d2 = parseInt(m[4], 10);
    if (!m1 || !m2) return null;

    let startYear = m[3] ? parseInt(m[3], 10) : endYear;
    if (!m[3] && m1 > m2) startYear = endYear - 1;

    return {
      startDate: toISODate(startYear, m1, d1),
      endDate: toISODate(endYear, m2, d2),
      label: `${d1} ${MONTH_NAMES_IT[m1].slice(0, 3)} ${startYear} – ${d2} ${MONTH_NAMES_IT[m2].slice(0, 3)} ${endYear}`,
    };
  }

  function detectHospitalBanner(rows) {
    for (const row of rows) {
      const upper = normalizeText(row.text).toUpperCase();
      if (upper.includes('SEDE FORMATIVA:') || upper.includes('CORSO DI LAUREA IN INFERMIERISTICA -')) continue;
      if (upper.startsWith('ASSEGNAZIONI ')) return normalizeText(row.text).replace(/^ASSEGNAZIONI\s+/i, '').trim();
      if (upper === 'ISMETT') return 'ISMETT';
      if (upper === 'SAMOT' || upper.includes('SAMOT ASSISTENZA DOMICILIARE')) return 'SAMOT - Assistenza Domiciliare';
      if (upper.includes('ASSEGNAZIONE STUDENTI') && upper.includes('GIACCONE')) return 'A.O.U. Policlinico "P. Giaccone"';
    }
    return null;
  }

  function detectAssignmentColumns(rows) {
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const upper = normalizeText(row.text).toUpperCase();
      if (!upper.includes('COGNOME') || !upper.includes('NOME') || !upper.includes('MATRICOLA')) continue;

      const cols = { headerRowIndex: idx, headerY: row.y, cognome: null, nome: null, matricola: null, anno: null, periods: [] };
      const uoHeaders = [];
      const turnoHeaders = [];

      for (const it of row.items) {
        const u = normalizeText(it.str).toUpperCase();
        if (u === 'COGNOME') cols.cognome = it;
        else if (u === 'NOME') cols.nome = it;
        else if (u === 'MATRICOLA') cols.matricola = it;
        else if (u.includes('ANNO')) cols.anno = it;
        else if (u.includes('UNITA') || u.includes('OPERATIVA')) uoHeaders.push(it);
        else if (u === 'TURNO') turnoHeaders.push(it);
      }

      turnoHeaders.sort((a, b) => a.x - b.x);
      uoHeaders.sort((a, b) => a.x - b.x);

      const mergedUo = [];
      for (const uo of uoHeaders) {
        const prev = mergedUo[mergedUo.length - 1];
        if (prev && Math.abs(uo.x - (prev.x + prev.width)) < 20) {
          prev.width = uo.x + uo.width - prev.x;
          prev.centerX = prev.x + prev.width / 2;
        } else {
          mergedUo.push({ ...uo });
        }
      }

      for (let p = 0; p < turnoHeaders.length; p++) {
        const t = turnoHeaders[p];
        const uo = mergedUo[p] || {
          x: p === 0 && cols.anno ? cols.anno.x + cols.anno.width + 10 : t.x - 140,
          width: 110,
          centerX: t.x - 75,
        };
        cols.periods.push({ index: p, uo, turno: t });
      }

      if (cols.cognome && cols.nome && cols.matricola && cols.periods.length >= 1) return cols;
    }
    return null;
  }

  function extractPeriodsFromBand(rows, columns) {
    const bandItems = [];
    for (let i = 0; i < columns.headerRowIndex; i++) {
      const r = rows[i];
      if (r.y <= columns.headerY) continue;
      for (const it of r.items) bandItems.push(it);
    }
    if (!bandItems.length) return null;

    const periods = columns.periods;
    const zones = periods.map((p, idx) => {
      const left = idx === 0
        ? (columns.anno ? columns.anno.centerX + 20 : p.uo.x - 40)
        : (periods[idx - 1].turno.x + periods[idx - 1].turno.width + p.uo.x) / 2 - 20;
      const right = idx === periods.length - 1
        ? Infinity
        : (p.turno.x + p.turno.width + periods[idx + 1].uo.x) / 2 - 20;
      return { left, right, items: [] };
    });

    for (const it of bandItems) {
      const u = normalizeText(it.str).toUpperCase();
      if (u.includes('SEDE FORMATIVA') || u.includes('PARLAVECCHIO') || u.includes('ROBERTO LATINA') || u.includes('GIUSEPPE D')) continue;
      for (const z of zones) {
        if (it.centerX >= z.left && it.centerX < z.right) { z.items.push(it); break; }
      }
    }

    const parsedPeriods = zones.map((z, idx) => {
      z.items.sort((a, b) => b.y - a.y || a.x - b.x);
      const joined = z.items.map((it) => it.str).join(' ');
      return parseItalianPeriodString(joined) || { startDate: null, endDate: null, label: `Periodo ${idx + 1}` };
    });

    return parsedPeriods.some((p) => p.startDate && p.endDate) ? parsedPeriods : null;
  }

  function classifyCellColumn(item, cols) {
    const cx = item.centerX;
    const cogNomeMid = (cols.cognome.centerX + cols.nome.centerX) / 2;
    const nomeMatMid = (cols.nome.centerX + cols.matricola.centerX) / 2;
    const matAnnoMid = cols.anno ? (cols.matricola.centerX + cols.anno.centerX) / 2 : cols.matricola.x + cols.matricola.width + 18;
    const annoEnd = cols.anno
      ? Math.max(cols.anno.x + Math.max(cols.anno.width, 52) + 8, (cols.anno.centerX + cols.periods[0].uo.centerX) / 2 - 28)
      : matAnnoMid + 48;

    if (cx < cogNomeMid) return { type: 'cognome' };
    if (cx < nomeMatMid) return { type: 'nome' };
    if (cx < matAnnoMid) return { type: 'matricola' };
    if (cx < annoEnd) return { type: 'anno' };

    for (let p = 0; p < cols.periods.length; p++) {
      const per = cols.periods[p];
      const nextUoX = p + 1 < cols.periods.length ? cols.periods[p + 1].uo.x : Infinity;
      const turnoLeft = per.turno.x - 10;
      const turnoRight = p + 1 < cols.periods.length
        ? Math.min(per.turno.x + per.turno.width + 18, (per.turno.centerX + nextUoX) / 2)
        : Infinity;

      if (cx < turnoLeft) return { type: 'uo', periodIndex: p };
      if (cx < turnoRight) return { type: 'turno', periodIndex: p };
    }
    return { type: 'other' };
  }

  function normalizeTurnoValue(val) {
    const clean = normalizeText(val).toUpperCase().replace(/\s+/g, '');
    if (/^[1-5]$/.test(clean)) return clean;
    if (clean === 'H12') return 'H12';
    if (clean === 'GIORNALIERO') return 'GIORNALIERO';
    return clean;
  }

  function parseAssignmentsPage(items, ctx, assignments) {
    const rows = clusterRows(items.filter((it) => !it.isRotated), 3.2);
    const banner = detectHospitalBanner(rows);
    const cols = detectAssignmentColumns(rows);

    if (cols) {
      ctx.columns = cols;
      const periods = extractPeriodsFromBand(rows, cols);
      if (periods) ctx.periods = periods;
      if (banner) ctx.hospital = banner;
      else if (periods) ctx.hospital = 'A.O.U. Policlinico "P. Giaccone"';
    } else if (banner) {
      ctx.hospital = banner;
    }

    if (!ctx.columns) return;
    const startIdx = cols ? cols.headerRowIndex + 1 : 0;

    for (let i = startIdx; i < rows.length; i++) {
      const row = rows[i];
      const upper = normalizeText(row.text).toUpperCase();
      if (
        upper.includes('DIRETTORE DELLA DIDATTICA') || upper.includes('TUTOR DIDATTICI') ||
        upper.includes('DOTT.') || upper.includes('PROF.') || upper.includes('VIA PARLAVECCHIO') ||
        upper.includes('CDLINFERMIERISTICA') || upper.includes('PERIODO DI TIROCINIO') || upper.includes('SCUOLA DI MEDICINA')
      ) continue;

      const cells = { cognome: [], nome: [], matricola: [], anno: [], periods: ctx.periods.map(() => ({ uo: [], turno: [] })) };
      for (const it of row.items) {
        const target = classifyCellColumn(it, ctx.columns);
        if (target.type === 'cognome') cells.cognome.push(it.str);
        else if (target.type === 'nome') cells.nome.push(it.str);
        else if (target.type === 'matricola') cells.matricola.push(it.str);
        else if (target.type === 'anno') cells.anno.push(it.str);
        else if (target.type === 'uo' && cells.periods[target.periodIndex]) cells.periods[target.periodIndex].uo.push(it.str);
        else if (target.type === 'turno' && cells.periods[target.periodIndex]) cells.periods[target.periodIndex].turno.push(it.str);
      }

      const cognome = normalizeText(cells.cognome.join(' '));
      const nome = normalizeText(cells.nome.join(' '));
      const matricola = cells.matricola.join('').replace(/\s+/g, '');
      if (!/^\d{5,9}$/.test(matricola) || !cognome || !nome) continue;

      for (let p = 0; p < cells.periods.length; p++) {
        const uo = normalizeText(cells.periods[p].uo.join(' '));
        let turno = normalizeTurnoValue(cells.periods[p].turno.join(' '));
        if (!uo && !turno) continue;
        if (!turno && uo.toUpperCase().includes('SAMOT')) turno = 'H12';

        const periodMeta = ctx.periods[p] || { startDate: null, endDate: null, label: `Periodo ${p + 1}` };
        assignments.push({
          id: `${matricola}-${p}-${assignments.length}`,
          cognome,
          nome,
          matricola,
          hospital: ctx.hospital || 'Sede',
          periodIndex: p + 1,
          periodLabel: periodMeta.label,
          startDate: periodMeta.startDate,
          endDate: periodMeta.endDate,
          unit: uo || 'Turno',
          turno: turno || 'GIORNALIERO',
          enabled: true,
        });
      }
    }
  }

  /* ==================== PDF GENERICO (MATRICI / ELENCHI) ==================== */
  function parseGenericPdfPages(allPagesItems, pageCount) {
    const scheduleMap = {};
    const assignments = [];
    const directByPerson = new Map();
    const rawMatrixRows = [];
    let activeMonth = null;
    let dayCols = null;

    for (const items of allPagesItems) {
      const rows = clusterRows(items.filter((it) => !it.isRotated), 4);
      for (const row of rows) {
        // Cerca eventuale mese/anno nella pagina
        const mh = parseMonthHeader(row.text);
        if (mh) {
          activeMonth = mh;
        } else {
          for (const it of row.items) {
            const hm = parseMonthHeader(it.str);
            if (hm) { activeMonth = hm; break; }
          }
        }

        // Cerca intestazione giorni 1..31
        const dayTokens = row.items.filter((it) => /^\d{1,2}$/.test(it.str) && parseInt(it.str, 10) >= 1 && parseInt(it.str, 10) <= 31);
        if (dayTokens.length >= 12) {
          dayCols = dayTokens.map((it) => ({ day: parseInt(it.str, 10), x: it.centerX }));
          continue;
        }

        // Caso A: riga matrice con giorni 1..31
        if (dayCols && dayCols.length >= 12) {
          const minDayX = dayCols[0].x - 16;
          const labelItems = row.items.filter((it) => it.centerX < minDayX);
          const cellItems = row.items.filter((it) => it.centerX >= minDayX);
          if (labelItems.length > 0 && cellItems.length > 0) {
            const rawLabel = normalizeText(labelItems.map((it) => it.str).join(' '));
            if (rawLabel && !/^(NOME|COGNOME|DIPENDENTE|TURNO|MATRICOLA|DATA)/i.test(rawLabel)) {
              const dayValues = {};
              for (const it of cellItems) {
                const code = normalizeCode(it.str);
                if (!code || code.length > 8) continue;
                let bestCol = null;
                let bestDist = Infinity;
                for (const col of dayCols) {
                  const dist = Math.abs(it.centerX - col.x);
                  if (dist < bestDist) { bestDist = dist; bestCol = col; }
                }
                if (bestCol && bestDist <= 22) {
                  dayValues[bestCol.day] = code;
                }
              }
              if (Object.keys(dayValues).length > 0) {
                rawMatrixRows.push({
                  label: rawLabel,
                  year: activeMonth ? activeMonth.year : null,
                  month: activeMonth ? activeMonth.month : null,
                  dayValues,
                });
              }
            }
          }
        }

        // Caso B: riga con data esplicita (GG/MM/AAAA o AAAA-MM-GG)
        const dateMatch = row.text.match(/\b(20\d{2}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]20\d{2})\b/);
        if (dateMatch && !dayCols) {
          const dateISO = parseFlexibleDate(dateMatch[1]);
          if (dateISO) {
            const rest = normalizeText(row.text.replace(dateMatch[1], ' '));
            const tokens = rest.split(' ').filter(Boolean);
            if (tokens.length >= 1) {
              const code = normalizeCode(tokens[tokens.length - 1].length <= 8 ? tokens[tokens.length - 1] : tokens[0]);
              const personKey = 'Calendario';
              if (!directByPerson.has(personKey)) directByPerson.set(personKey, {});
              directByPerson.get(personKey)[dateISO] = code;
            }
          }
        }
      }
    }

    if (rawMatrixRows.length > 0) {
      const hasAllMonths = rawMatrixRows.every((r) => r.year && r.month);
      if (!hasAllMonths) {
        return {
          sourceKind: 'generic_pdf',
          pageCount,
          months: [],
          scheduleByKey: {},
          suspensionsMap: {},
          assignments: [],
          studentCount: rawMatrixRows.length,
          hospitals: [],
          detectedCodes: [],
          needsMonthYear: true,
          rawMatrixRows,
          hasPeopleList: rawMatrixRows.length > 1,
        };
      }
      return buildMatrixResult(rawMatrixRows, 'generic_pdf', pageCount);
    }

    if (directByPerson.size > 0) {
      const daysObj = directByPerson.get('Calendario');
      return buildDirectScheduleResult(daysObj, {
        sourceKind: 'generic_pdf',
        pageCount,
        place: 'Turni da PDF',
      });
    }

    return {
      sourceKind: 'generic_pdf',
      pageCount,
      months: [],
      scheduleByKey: {},
      suspensionsMap: {},
      assignments: [],
      studentCount: 0,
      hospitals: [],
      detectedCodes: [],
      hasPeopleList: false,
    };
  }

  function buildMatrixResult(rawMatrixRows, sourceKind, pageCount, fallbackMonth, fallbackYear) {
    const scheduleMap = {};
    const assignments = [];
    const personPeriods = new Map();

    rawMatrixRows.forEach((row, idx) => {
      const y = row.year || fallbackYear;
      const m = row.month || fallbackMonth;
      if (!y || !m) return;

      const monthKey = `${y}-${pad2(m)}`;
      const daysInMonth = new Date(y, m, 0).getDate();
      if (!scheduleMap[monthKey]) {
        scheduleMap[monthKey] = {
          key: monthKey,
          year: y,
          month: m,
          label: `${MONTH_NAMES_IT[m]} ${y}`,
          daysInMonth,
          turni: {},
          suspensions: {},
        };
      }

      const rowKey = row.rowKey || `ROW_${idx + 1}`;
      scheduleMap[monthKey].turni[rowKey] = { ...row.dayValues };

      const startDate = toISODate(y, m, 1);
      const endDate = toISODate(y, m, daysInMonth);
      const parsedName = splitPersonLabel(row.label, row.matricola);

      assignments.push({
        id: `${rowKey}-${monthKey}`,
        cognome: parsedName.cognome,
        nome: parsedName.nome,
        matricola: parsedName.matricola || '',
        hospital: row.place || 'Turni',
        periodIndex: (personPeriods.get(rowKey) || 0) + 1,
        periodLabel: `${MONTH_NAMES_IT[m]} ${y}`,
        startDate,
        endDate,
        unit: row.place || row.label,
        turno: rowKey,
        enabled: true,
      });
      personPeriods.set(rowKey, (personPeriods.get(rowKey) || 0) + 1);
    });

    const months = Object.values(scheduleMap).sort((a, b) => a.key.localeCompare(b.key));
    const uniquePeople = new Set(assignments.map((a) => normalizeKey(`${a.cognome} ${a.nome} ${a.matricola}`)));

    return {
      sourceKind,
      pageCount: pageCount || 1,
      months,
      scheduleByKey: scheduleMap,
      suspensionsMap: {},
      assignments,
      studentCount: uniquePeople.size,
      hospitals: Array.from(new Set(assignments.map((a) => a.hospital).filter(Boolean))),
      detectedCodes: collectDetectedCodes(assignments, scheduleMap),
      needsMonthYear: false,
      hasPeopleList: uniquePeople.size > 1,
    };
  }

  function splitPersonLabel(label, explicitId) {
    const clean = normalizeText(label);
    const idMatch = clean.match(/\b(\d{4,10})\b/);
    const matricola = explicitId || (idMatch ? idMatch[1] : '');
    const withoutId = normalizeText(clean.replace(matricola, ''));
    const parts = withoutId.split(' ').filter(Boolean);
    if (parts.length >= 2) {
      return { cognome: parts[0], nome: parts.slice(1).join(' '), matricola };
    }
    return { cognome: withoutId || 'Turno', nome: '', matricola };
  }

  function isStructuredSchedulePage(items) {
    const joined = normalizeText(items.map((it) => it.str).join(' ')).toUpperCase();
    return joined.includes('SCHEMA TURNI') || /[1-5]\s*[°º]?\s*TURNO/.test(joined);
  }

  function isStructuredAssignmentsPage(items) {
    const joined = normalizeText(items.map((it) => it.str).join(' ')).toUpperCase();
    return joined.includes('MATRICOLA') && (joined.includes('UNITA OPERATIVA') || joined.includes('UNITÀ OPERATIVA') || /\d+\s*[°º]\s*ANNO/.test(joined));
  }

  async function parseTurniPdf(arrayBuffer) {
    if (!global.pdfjsLib) {
      throw new Error('Libreria PDF.js non caricata. Verifica la connessione internet e ricarica la pagina.');
    }

    const isHttp = typeof global.location === 'object' && global.location.protocol.startsWith('http');
    if (isHttp) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    let pdfDoc;
    try {
      pdfDoc = await global.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer), disableWorker: !isHttp }).promise;
    } catch (_) {
      pdfDoc = await global.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer), disableWorker: true }).promise;
    }

    const scheduleMap = {};
    const suspensionsMap = {};
    const assignments = [];
    const allPagesItems = [];
    const ctx = {
      hospital: 'A.O.U. Policlinico "P. Giaccone"',
      periods: [
        { startDate: '2026-10-06', endDate: '2026-12-22', label: '6 Ott 2026 – 22 Dic 2026' },
        { startDate: '2027-03-01', endDate: '2027-04-30', label: '1 Mar 2027 – 30 Apr 2027' },
        { startDate: '2027-05-04', endDate: '2027-07-30', label: '4 Mag 2027 – 30 Lug 2027' },
      ],
      columns: null,
    };

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const items = await extractPageItems(page);
      allPagesItems.push(items);

      if (isStructuredSchedulePage(items)) {
        parseSchedulePage(items, scheduleMap);
      } else if (isStructuredAssignmentsPage(items) || (ctx.columns && /\b\d{6,7}\b/.test(items.map((i) => i.str).join(' ')))) {
        parseAssignmentsPage(items, ctx, assignments);
      }
    }

    detectSuspensions(scheduleMap, suspensionsMap);

    const months = Object.values(scheduleMap).sort((a, b) => a.key.localeCompare(b.key));
    if (months.length > 0 && assignments.length > 0) {
      const uniqueStudents = new Map();
      const hospitalsSet = new Set();
      for (const a of assignments) {
        const matKey = normalizeMatricola(a.matricola);
        if (!uniqueStudents.has(matKey)) {
          uniqueStudents.set(matKey, { cognome: a.cognome, nome: a.nome, matricola: a.matricola });
        }
        hospitalsSet.add(a.hospital);
      }

      return {
        sourceKind: 'structured_pdf',
        pageCount: pdfDoc.numPages,
        months,
        scheduleByKey: scheduleMap,
        suspensionsMap,
        assignments,
        studentCount: uniqueStudents.size,
        hospitals: Array.from(hospitalsSet),
        detectedCodes: collectDetectedCodes(assignments, scheduleMap),
        hasPeopleList: true,
      };
    }

    // Fallback: parser PDF generico (matrici o elenchi)
    return parseGenericPdfPages(allPagesItems, pdfDoc.numPages);
  }

  /* ==================== CSV / TSV / EXCEL-CSV ==================== */
  function detectDelimiter(text) {
    const firstLines = text.split(/\r?\n/).slice(0, 5).join('\n');
    const counts = {
      ';': (firstLines.match(/;/g) || []).length,
      ',': (firstLines.match(/,/g) || []).length,
      '\t': (firstLines.match(/\t/g) || []).length,
    };
    if (counts['\t'] >= counts[';'] && counts['\t'] >= counts[','] && counts['\t'] > 0) return '\t';
    return counts[';'] >= counts[','] ? ';' : ',';
  }

  function parseCsvRows(text) {
    const clean = text.replace(/^\uFEFF/, '');
    const delim = detectDelimiter(clean);
    const rows = [];
    let curRow = [];
    let curCell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      const next = clean[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') { curCell += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else curCell += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === delim) { curRow.push(curCell.trim()); curCell = ''; }
        else if (ch === '\r' && next === '\n') { curRow.push(curCell.trim()); rows.push(curRow); curRow = []; curCell = ''; i++; }
        else if (ch === '\n' || ch === '\r') { curRow.push(curCell.trim()); rows.push(curRow); curRow = []; curCell = ''; }
        else curCell += ch;
      }
    }
    if (curCell.length > 0 || curRow.length > 0) {
      curRow.push(curCell.trim());
      rows.push(curRow);
    }
    return rows.filter((r) => r.some((c) => c !== ''));
  }

  function parseFlexibleDate(str, fallbackYear) {
    const s = normalizeText(str);
    let m = s.match(/^(20\d{2})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
    if (m) return toISODate(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));
    m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2})$/);
    if (m) return toISODate(parseInt(m[3], 10), parseInt(m[2], 10), parseInt(m[1], 10));
    m = s.match(/^(\d{1,2})[\/.-](\d{1,2})$/);
    if (m && fallbackYear) return toISODate(fallbackYear, parseInt(m[2], 10), parseInt(m[1], 10));
    return null;
  }

  function parseCsvTurni(text) {
    const rows = parseCsvRows(text);
    if (rows.length === 0) throw new Error('File CSV vuoto.');

    // Cerca una riga intestazione con giorni 1..31 (Matrice)
    let matrixHeaderIdx = -1;
    let detectedMonth = null;
    for (let i = 0; i < Math.min(rows.length, 6); i++) {
      for (const cell of rows[i]) {
        const mh = parseMonthHeader(cell);
        if (mh) detectedMonth = mh;
      }
      const dayNums = rows[i].filter((c) => /^\d{1,2}$/.test(c) && parseInt(c, 10) >= 1 && parseInt(c, 10) <= 31);
      if (dayNums.length >= 10) {
        matrixHeaderIdx = i;
        break;
      }
    }

    if (matrixHeaderIdx !== -1) {
      const header = rows[matrixHeaderIdx];
      const dayIndices = [];
      let nameCol = 0;
      let idCol = -1;
      header.forEach((h, idx) => {
        if (/^\d{1,2}$/.test(h) && parseInt(h, 10) >= 1 && parseInt(h, 10) <= 31) {
          dayIndices.push({ idx, day: parseInt(h, 10) });
        } else if (/^(matricola|id|codice)$/i.test(normalizeText(h))) {
          idCol = idx;
        } else if (/^(nome|cognome|persona|dipendente|turno|squadra)/i.test(normalizeText(h))) {
          nameCol = idx;
        }
      });

      const rawMatrixRows = [];
      for (let r = matrixHeaderIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        const label = normalizeText(row[nameCol] || '');
        if (!label) continue;
        const matricola = idCol >= 0 ? normalizeText(row[idCol] || '') : '';
        const dayValues = {};
        for (const dc of dayIndices) {
          const code = normalizeCode(row[dc.idx] || '');
          if (code) dayValues[dc.day] = code;
        }
        if (Object.keys(dayValues).length > 0) {
          rawMatrixRows.push({
            label,
            matricola,
            rowKey: `CSV_${r}`,
            year: detectedMonth ? detectedMonth.year : null,
            month: detectedMonth ? detectedMonth.month : null,
            dayValues,
          });
        }
      }

      if (!detectedMonth) {
        return {
          sourceKind: 'csv_matrix',
          pageCount: 1,
          months: [],
          scheduleByKey: {},
          suspensionsMap: {},
          assignments: [],
          studentCount: rawMatrixRows.length,
          hospitals: [],
          detectedCodes: [],
          needsMonthYear: true,
          rawMatrixRows,
          hasPeopleList: rawMatrixRows.length > 1,
        };
      }
      return buildMatrixResult(rawMatrixRows, 'csv_matrix', 1);
    }

    // Formato Lista Date: individua colonne da header o da contenuto
    const firstRowNorm = rows[0].map((c) => normalizeKey(c));
    const hasHeader = firstRowNorm.some((h) => ['data', 'date', 'giorno', 'turno', 'shift', 'codice'].includes(h));
    const startRow = hasHeader ? 1 : 0;

    let colDate = 0;
    let colCode = 1;
    let colStart = -1;
    let colEnd = -1;
    let colPlace = -1;
    let colPerson = -1;
    let colId = -1;

    if (hasHeader) {
      firstRowNorm.forEach((h, idx) => {
        if (h.includes('data') || h === 'date' || h === 'giorno') colDate = idx;
        else if (h.includes('turno') || h.includes('shift') || h.includes('codice')) colCode = idx;
        else if (h.includes('inizio') || h.includes('start') || h === 'da') colStart = idx;
        else if (h.includes('fine') || h.includes('end') || h === 'a') colEnd = idx;
        else if (h.includes('luogo') || h.includes('sede') || h.includes('reparto') || h.includes('attivita')) colPlace = idx;
        else if (h.includes('nome') || h.includes('cognome') || h.includes('persona') || h.includes('dipendente')) colPerson = idx;
        else if (h.includes('matricola') || h === 'id') colId = idx;
      });
    }

    const byPerson = new Map();
    const suggestedTimes = {};

    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r];
      const dateISO = parseFlexibleDate(row[colDate] || '', new Date().getFullYear());
      if (!dateISO) continue;
      const code = normalizeCode(row[colCode] || '');
      if (!code) continue;

      const personLabel = colPerson >= 0 ? normalizeText(row[colPerson] || '') : 'Personale';
      const personId = colId >= 0 ? normalizeText(row[colId] || '') : '';
      const place = colPlace >= 0 ? normalizeText(row[colPlace] || '') : '';
      const key = `${personLabel}||${personId}`;

      if (!byPerson.has(key)) {
        byPerson.set(key, { label: personLabel, matricola: personId, place, directDays: {} });
      }
      const entry = byPerson.get(key);
      entry.directDays[dateISO] = code;
      if (place && !entry.place) entry.place = place;

      if (colStart >= 0 && colEnd >= 0 && !isRestCode(code)) {
        const st = normalizeTime(row[colStart]);
        const en = normalizeTime(row[colEnd]);
        if (st && en && !suggestedTimes[code]) {
          suggestedTimes[code] = { start: st, end: en };
        }
      }
    }

    if (byPerson.size === 0) {
      throw new Error('Non ho trovato date valide nel CSV. Usa colonne come Data;Turno (es. 2026-10-01;M) oppure una tabella giorni 1..31.');
    }

    const assignments = [];
    const allDates = [];
    let idx = 0;
    for (const p of byPerson.values()) {
      const dates = Object.keys(p.directDays).sort();
      allDates.push(...dates);
      const parsedName = splitPersonLabel(p.label === 'Personale' ? '' : p.label, p.matricola);
      assignments.push({
        id: `csv-${idx++}`,
        cognome: parsedName.cognome === 'Turno' ? '' : parsedName.cognome,
        nome: parsedName.nome,
        matricola: p.matricola,
        hospital: p.place || 'Turni',
        periodIndex: 1,
        periodLabel: `${dates[0]} – ${dates[dates.length - 1]}`,
        startDate: dates[0],
        endDate: dates[dates.length - 1],
        unit: p.place || 'Calendario turni',
        turno: 'DIRECT',
        directDays: p.directDays,
        enabled: true,
      });
    }

    const months = buildMonthsSummaryFromDates(allDates);
    const hasPeopleList = byPerson.size > 1 || (colPerson >= 0 && assignments[0].cognome !== '');

    return {
      sourceKind: 'csv_dates',
      pageCount: 1,
      months,
      scheduleByKey: {},
      suspensionsMap: {},
      assignments,
      studentCount: assignments.length,
      hospitals: Array.from(new Set(assignments.map((a) => a.hospital))),
      detectedCodes: collectDetectedCodes(assignments, {}),
      suggestedTimes,
      hasPeopleList,
    };
  }

  function normalizeTime(str) {
    const m = normalizeText(str).match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h > 23 || min > 59) return null;
    return `${pad2(h)}:${pad2(min)}`;
  }

  function buildMonthsSummaryFromDates(dates) {
    const map = {};
    for (const d of dates) {
      const [y, m] = d.split('-').map(Number);
      const key = `${y}-${pad2(m)}`;
      if (!map[key]) {
        map[key] = { key, year: y, month: m, label: `${MONTH_NAMES_IT[m]} ${y}`, daysInMonth: new Date(y, m, 0).getDate(), turni: {}, suspensions: {} };
      }
    }
    return Object.values(map).sort((a, b) => a.key.localeCompare(b.key));
  }

  /* ==================== COSTRUTTORI UNIVERSALI ==================== */
  function buildDirectScheduleResult(directDays, meta) {
    const dates = Object.keys(directDays || {}).sort();
    if (dates.length === 0) {
      throw new Error('Nessun giorno inserito nello schema.');
    }
    const opts = meta || {};
    const place = opts.place || 'Turni';
    const assignments = [{
      id: 'personal-1',
      cognome: '',
      nome: '',
      matricola: '',
      hospital: place,
      periodIndex: 1,
      periodLabel: `${dates[0]} – ${dates[dates.length - 1]}`,
      startDate: dates[0],
      endDate: dates[dates.length - 1],
      unit: place,
      turno: 'DIRECT',
      directDays: { ...directDays },
      enabled: true,
    }];

    return {
      sourceKind: opts.sourceKind || 'manual',
      pageCount: opts.pageCount || 1,
      months: buildMonthsSummaryFromDates(dates),
      scheduleByKey: {},
      suspensionsMap: {},
      assignments,
      studentCount: 1,
      hospitals: [place],
      detectedCodes: collectDetectedCodes(assignments, {}),
      hasPeopleList: false,
    };
  }

  function buildCycleSchedule(startDate, endDate, sequence, place) {
    if (!startDate || !endDate || startDate > endDate) {
      throw new Error('Controlla che la data di inizio sia precedente o uguale alla data di fine.');
    }
    if (!sequence || sequence.length === 0) {
      throw new Error('Aggiungi almeno un elemento alla sequenza della rotazione.');
    }
    const directDays = {};
    let cursor = startDate;
    let step = 0;
    while (cursor <= endDate && step < 750) {
      directDays[cursor] = normalizeCode(sequence[step % sequence.length]);
      cursor = addDaysISO(cursor, 1);
      step++;
    }
    return buildDirectScheduleResult(directDays, { sourceKind: 'cycle', place: place || 'Turni a rotazione' });
  }

  function parseQuickText(text, fallbackYear) {
    const year = fallbackYear || new Date().getFullYear();
    const out = {};
    const lines = String(text || '').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = normalizeText(rawLine);
      if (!line) continue;
      const m = line.match(/^(20\d{2}[\/.-]\d{1,2}[\/.-]\d{1,2}|\d{1,2}[\/.-]\d{1,2}(?:[\/.-]20\d{2})?)\s*[:;\-,\s]\s*([A-Za-z0-9]+)/);
      if (!m) continue;
      const dateISO = parseFlexibleDate(m[1], year);
      const code = normalizeCode(m[2]);
      if (dateISO && code) out[dateISO] = code;
    }
    return out;
  }

  function parseJsonTurni(text) {
    const data = JSON.parse(text);
    const directDays = {};
    if (Array.isArray(data.alarms)) {
      for (const a of data.alarms) {
        if (a.shiftDate && a.shiftCode) directDays[a.shiftDate] = normalizeCode(a.shiftCode);
      }
      return buildDirectScheduleResult(directDays, { sourceKind: 'json', place: (data.alarms[0] && data.alarms[0].hospital) || 'Turni JSON' });
    }
    if (data.days && typeof data.days === 'object') {
      for (const [k, v] of Object.entries(data.days)) {
        if (/^20\d{2}-\d{2}-\d{2}$/.test(k) && v) directDays[k] = normalizeCode(v);
      }
      return buildDirectScheduleResult(directDays, { sourceKind: 'json', place: data.place || 'Turni JSON' });
    }
    throw new Error('Formato JSON non riconosciuto.');
  }

  function buildSampleCsv() {
    return [
      'Data;Turno;Inizio;Fine;Luogo;Persona',
      '2026-12-14;M;07:00;14:00;Ufficio Centrale;Mario Rossi',
      '2026-12-15;P;14:00;21:00;Ufficio Centrale;Mario Rossi',
      '2026-12-16;N;21:00;07:00;Ufficio Centrale;Mario Rossi',
      '2026-12-17;R;;;Ufficio Centrale;Mario Rossi',
      '2026-12-18;M;07:00;14:00;Ufficio Centrale;Mario Rossi',
    ].join('\r\n');
  }

  /* ==================== RICERCA PROFILO FASE 2 ==================== */
  function getRosterEntities(parsedData) {
    const map = new Map();
    for (const a of parsedData.assignments || []) {
      const key = normalizeKey(`${a.cognome}|${a.nome}|${a.matricola}`) || a.id;
      if (!map.has(key)) {
        const labelParts = [a.cognome, a.nome].filter(Boolean).join(' ');
        const display = a.matricola ? `${labelParts} (${a.matricola})` : (labelParts || a.unit || a.turno);
        map.set(key, { key, display, cognome: a.cognome, nome: a.nome, matricola: a.matricola });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.display.localeCompare(b.display));
  }

  function findStudentAssignments(parsedData, query) {
    const all = parsedData.assignments || [];
    if (!parsedData.hasPeopleList && all.length > 0) {
      const cognome = normalizeText(query.cognome);
      const nome = normalizeText(query.nome);
      const matricola = normalizeText(query.matricola);
      return {
        status: 'personal',
        student: {
          cognome: cognome || 'Il mio',
          nome: nome || 'Calendario',
          matricola,
          anno: '',
        },
        assignments: all.map((a) => ({ ...a })),
      };
    }

    if (query.entityKey) {
      const byEntity = all.filter((a) => {
        const key = normalizeKey(`${a.cognome}|${a.nome}|${a.matricola}`) || a.id;
        return key === query.entityKey;
      });
      if (byEntity.length > 0) {
        const s = byEntity[0];
        return {
          status: 'exact',
          student: { cognome: s.cognome, nome: s.nome, matricola: s.matricola, anno: s.anno || '' },
          assignments: byEntity.map((a) => ({ ...a })),
        };
      }
    }

    const qMat = normalizeMatricola(query.matricola);
    const qCog = normalizeKey(query.cognome);
    const qNom = normalizeKey(query.nome);

    if (qMat) {
      const byMat = all.filter((a) => normalizeMatricola(a.matricola) === qMat);
      if (byMat.length > 0) {
        const sample = byMat[0];
        const cogMatch = !qCog || normalizeKey(sample.cognome) === qCog || normalizeKey(sample.cognome).includes(qCog);
        const nomMatch = !qNom || normalizeKey(sample.nome) === qNom || normalizeKey(sample.nome).includes(qNom);
        return {
          status: cogMatch && nomMatch ? 'exact' : 'matricola_mismatch_name',
          student: { cognome: sample.cognome, nome: sample.nome, matricola: sample.matricola, anno: sample.anno || '' },
          assignments: byMat.map((a) => ({ ...a })),
        };
      }
    }

    if (qCog || qNom) {
      const byName = all.filter((a) => {
        const cog = normalizeKey(a.cognome);
        const nom = normalizeKey(a.nome);
        const okCog = !qCog || cog === qCog || cog.includes(qCog);
        const okNom = !qNom || nom === qNom || nom.includes(qNom);
        return okCog && okNom;
      });
      if (byName.length > 0) {
        const sample = byName[0];
        return {
          status: 'name_only',
          student: { cognome: sample.cognome, nome: sample.nome, matricola: sample.matricola, anno: sample.anno || '' },
          assignments: byName.map((a) => ({ ...a })),
        };
      }
    }

    return { status: 'not_found', student: null, assignments: [] };
  }

  global.TurniParser = {
    parseTurniPdf,
    parseCsvTurni,
    parseJsonTurni,
    buildMatrixResult,
    buildDirectScheduleResult,
    buildCycleSchedule,
    parseQuickText,
    buildSampleCsv,
    findStudentAssignments,
    getRosterEntities,
    normalizeCode,
    isRestCode,
    MONTH_NAMES_IT,
    pad2,
    toISODate,
    addDaysISO,
  };
})(window);
