/**
 * pdfParser.js
 * Parser basato su coordinate X/Y (PDF.js) per estrarre:
 *  1. Schema Turni mensile (1°..5° Turno + Giornaliero, giorni 1..31, sospensioni)
 *  2. Assegnazioni studenti su più strutture ospedaliere e più periodi di tirocinio
 */
(function (global) {
  'use strict';

  const MONTHS_IT = {
    GENNAIO: 1,
    FEBBRAIO: 2,
    MARZO: 3,
    APRILE: 4,
    MAGGIO: 5,
    GIUGNO: 6,
    LUGLIO: 7,
    AGOSTO: 8,
    SETTEMBRE: 9,
    OTTOBRE: 10,
    NOVEMBRE: 11,
    DICEMBRE: 12,
  };

  const MONTH_NAMES_IT = [
    '', 'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ];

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
    const digits = (str || '').replace(/\D/g, '');
    return digits.replace(/^0+/, '') || digits;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toISODate(year, month, day) {
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  /**
   * Estrae gli item di testo di una pagina PDF normalizzando coordinate X/Y.
   */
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
      items.push({
        str,
        x,
        y,
        width,
        centerX: x + width / 2,
        isRotated,
      });
    }
    return items;
  }

  /**
   * Raggruppa gli item in righe visive ordinando dall'alto verso il basso (Y decrescente).
   */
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
    const m = norm.match(/^(GENNAIO|FEBBRAIO|MARZO|APRILE|MAGGIO|GIUGNO|LUGLIO|AGOSTO|SETTEMBRE|OTTOBRE|NOVEMBRE|DICEMBRE)\s+(20\d{2})$/);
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
      const hasAnyData = ['1', '2', '3', '4', '5'].some((t) => Object.keys(monthObj.turni[t]).length > 0);
      if (!hasAnyData) continue;

      for (let d = 1; d <= monthObj.daysInMonth; d++) {
        const anyShift = ['1', '2', '3', '4', '5', 'GIORNALIERO'].some((t) => Boolean(monthObj.turni[t][d]));
        if (!anyShift) {
          let label = 'Sospensione attività';
          if (monthObj.month === 12 || monthObj.month === 1) {
            label = 'Sospensione per festività natalizie';
          } else if (monthObj.month === 3 || monthObj.month === 4) {
            label = 'Sospensione per vacanza pasquale';
          } else if (monthObj.month === 8) {
            label = 'Sospensione per vacanza estiva';
          }
          monthObj.suspensions[d] = label;
          suspensionsMap[toISODate(monthObj.year, monthObj.month, d)] = label;
        }
      }
    }
  }

  /**
   * Parsa una pagina dello Schema Turni (griglia mesi x giorni).
   */
  function parseSchedulePage(items, scheduleMap) {
    const horizontalItems = items.filter((it) => !it.isRotated);
    const rows = clusterRows(horizontalItems, 3.5);

    let currentMonth = null;
    let dayColumns = null; // [{ day, x }]

    for (const row of rows) {
      // Controlla se la riga contiene un'intestazione mese (es. "OTTOBRE 2026")
      let foundMonth = parseMonthHeader(row.text);
      if (!foundMonth) {
        for (const it of row.items) {
          const hm = parseMonthHeader(it.str);
          if (hm) {
            foundMonth = hm;
            break;
          }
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
            turni: {
              '1': {},
              '2': {},
              '3': {},
              '4': {},
              '5': {},
              GIORNALIERO: {},
            },
            suspensions: {},
          };
        }
        currentMonth = scheduleMap[key];
        dayColumns = null;
        continue;
      }

      if (!currentMonth) continue;

      // Controlla se è una riga intestazione giorni (contiene TURNO / MATRICOLA + numeri 1..31)
      const dayTokens = row.items.filter((it) => /^\d{1,2}$/.test(it.str) && parseInt(it.str, 10) >= 1 && parseInt(it.str, 10) <= 31);
      const hasHeaderWords = /\b(TURNO|MATRICOLA)\b/i.test(row.text);
      if (hasHeaderWords && dayTokens.length >= 10) {
        dayColumns = dayTokens.map((it) => ({
          day: parseInt(it.str, 10),
          x: it.centerX,
        }));
        continue;
      }

      if (!dayColumns || dayColumns.length === 0) continue;

      // Controlla se la riga corrisponde a 1°..5° TURNO o GIORNALIERO
      const firstCell = row.items[0];
      if (!firstCell) continue;
      let turnoKey = parseShiftRowLabel(firstCell.str);
      // Alcuni PDF separano "1°" e "TURNO" in due item vicini
      if (!turnoKey && row.items.length >= 2) {
        const combined = `${row.items[0].str} ${row.items[1].str}`;
        turnoKey = parseShiftRowLabel(combined);
      }
      if (!turnoKey) continue;

      const minDayX = dayColumns[0].x - 14;
      for (const it of row.items) {
        if (it.centerX < minDayX) continue;
        const code = it.str.trim().toUpperCase();
        if (!/^[MPN]$/.test(code)) continue;

        // Trova la colonna giorno più vicina per coordinata X
        let bestCol = null;
        let bestDist = Infinity;
        for (const col of dayColumns) {
          const dist = Math.abs(it.centerX - col.x);
          if (dist < bestDist) {
            bestDist = dist;
            bestCol = col;
          }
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
    if (!m[3] && m1 > m2) {
      startYear = endYear - 1;
    }

    return {
      startDate: toISODate(startYear, m1, d1),
      endDate: toISODate(endYear, m2, d2),
      label: `${d1} ${MONTH_NAMES_IT[m1].slice(0, 3)} ${startYear} – ${d2} ${MONTH_NAMES_IT[m2].slice(0, 3)} ${endYear}`,
    };
  }

  function detectHospitalBanner(rows) {
    for (const row of rows) {
      const upper = normalizeText(row.text).toUpperCase();
      // Ignora intestazione standard di ateneo presente su tutte le pagine
      if (upper.includes('SEDE FORMATIVA:') || upper.includes('CORSO DI LAUREA IN INFERMIERISTICA -')) {
        continue;
      }
      if (upper.startsWith('ASSEGNAZIONI ')) {
        return normalizeText(row.text).replace(/^ASSEGNAZIONI\s+/i, '').trim();
      }
      if (upper === 'ISMETT') {
        return 'ISMETT';
      }
      if (upper === 'SAMOT' || upper.includes('SAMOT ASSISTENZA DOMICILIARE')) {
        return 'SAMOT - Assistenza Domiciliare';
      }
      if (upper.includes('ASSEGNAZIONE STUDENTI') && upper.includes('GIACCONE')) {
        return 'A.O.U. Policlinico "P. Giaccone"';
      }
    }
    return null;
  }

  /**
   * Individua le colonne della tabella assegnazioni dalla riga intestazione.
   */
  function detectAssignmentColumns(rows) {
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const upper = normalizeText(row.text).toUpperCase();
      if (!upper.includes('COGNOME') || !upper.includes('NOME') || !upper.includes('MATRICOLA')) {
        continue;
      }
      const cols = {
        headerRowIndex: idx,
        headerY: row.y,
        cognome: null,
        nome: null,
        matricola: null,
        anno: null,
        periods: [], // [{ uoX, uoWidth, turnoX, turnoWidth }]
      };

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

      // Se "ANNO DI CORSO" o "UNITÀ OPERATIVA" sono divisi in 2 token, ricava almeno 3 coppie
      // Associa ogni TURNO all'UNITA OPERATIVA immediatamente alla sua sinistra
      turnoHeaders.sort((a, b) => a.x - b.x);
      uoHeaders.sort((a, b) => a.x - b.x);

      // Deduplica eventuali token "UNITÀ" e "OPERATIVA" vicini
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
        cols.periods.push({
          index: p,
          uo,
          turno: t,
        });
      }

      if (cols.cognome && cols.nome && cols.matricola && cols.periods.length >= 1) {
        return cols;
      }
    }
    return null;
  }

  /**
   * Estrae gli intervalli di date dei 3 periodi di tirocinio dalla banda sopra l'intestazione.
   */
  function extractPeriodsFromBand(rows, columns) {
    const bandItems = [];
    for (let i = 0; i < columns.headerRowIndex; i++) {
      const r = rows[i];
      if (r.y <= columns.headerY) continue;
      for (const it of r.items) {
        bandItems.push(it);
      }
    }
    if (!bandItems.length) return null;

    // Cerca le coordinate X di separazione tra i 3 periodi usando le colonne UO/TURNO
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
      if (u.includes('SEDE FORMATIVA') || u.includes('PARLAVECCHIO') || u.includes('ROBERTO LATINA') || u.includes('GIUSEPPE D')) {
        continue;
      }
      for (const z of zones) {
        if (it.centerX >= z.left && it.centerX < z.right) {
          z.items.push(it);
          break;
        }
      }
    }

    const parsedPeriods = zones.map((z, idx) => {
      z.items.sort((a, b) => b.y - a.y || a.x - b.x);
      const joined = z.items.map((it) => it.str).join(' ');
      const parsed = parseItalianPeriodString(joined);
      return parsed || {
        startDate: null,
        endDate: null,
        label: `Periodo ${idx + 1}`,
      };
    });

    const hasValidDates = parsedPeriods.some((p) => p.startDate && p.endDate);
    return hasValidDates ? parsedPeriods : null;
  }

  function classifyCellColumn(item, cols) {
    const cx = item.centerX;
    const cogNomeMid = (cols.cognome.centerX + cols.nome.centerX) / 2;
    const nomeMatMid = (cols.nome.centerX + cols.matricola.centerX) / 2;
    const matAnnoMid = cols.anno
      ? (cols.matricola.centerX + cols.anno.centerX) / 2
      : cols.matricola.x + cols.matricola.width + 18;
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

      if (cx < turnoLeft) {
        return { type: 'uo', periodIndex: p };
      }
      if (cx < turnoRight) {
        return { type: 'turno', periodIndex: p };
      }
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

  /**
   * Parsa una pagina delle Assegnazioni Studenti.
   */
  function parseAssignmentsPage(items, ctx, assignments) {
    const rows = clusterRows(items.filter((it) => !it.isRotated), 3.2);
    const banner = detectHospitalBanner(rows);
    const cols = detectAssignmentColumns(rows);

    if (cols) {
      ctx.columns = cols;
      const periods = extractPeriodsFromBand(rows, cols);
      if (periods) {
        ctx.periods = periods;
      }
      if (banner) {
        ctx.hospital = banner;
      } else if (periods) {
        ctx.hospital = 'A.O.U. Policlinico "P. Giaccone"';
      }
    } else if (banner) {
      ctx.hospital = banner;
    }

    if (!ctx.columns) return;

    const startIdx = cols ? cols.headerRowIndex + 1 : 0;

    for (let i = startIdx; i < rows.length; i++) {
      const row = rows[i];
      const upper = normalizeText(row.text).toUpperCase();
      // Salta firme in fondo o intestazioni
      if (
        upper.includes('DIRETTORE DELLA DIDATTICA') ||
        upper.includes('TUTOR DIDATTICI') ||
        upper.includes('DOTT.') ||
        upper.includes('PROF.') ||
        upper.includes('VIA PARLAVECCHIO') ||
        upper.includes('CDLINFERMIERISTICA') ||
        upper.includes('PERIODO DI TIROCINIO') ||
        upper.includes('SCUOLA DI MEDICINA')
      ) {
        continue;
      }

      const cells = {
        cognome: [],
        nome: [],
        matricola: [],
        anno: [],
        periods: ctx.periods.map(() => ({ uo: [], turno: [] })),
      };

      for (const it of row.items) {
        const target = classifyCellColumn(it, ctx.columns);
        if (target.type === 'cognome') cells.cognome.push(it.str);
        else if (target.type === 'nome') cells.nome.push(it.str);
        else if (target.type === 'matricola') cells.matricola.push(it.str);
        else if (target.type === 'anno') cells.anno.push(it.str);
        else if (target.type === 'uo' && cells.periods[target.periodIndex]) {
          cells.periods[target.periodIndex].uo.push(it.str);
        } else if (target.type === 'turno' && cells.periods[target.periodIndex]) {
          cells.periods[target.periodIndex].turno.push(it.str);
        }
      }

      const cognome = normalizeText(cells.cognome.join(' '));
      const nome = normalizeText(cells.nome.join(' '));
      const matricola = cells.matricola.join('').replace(/\s+/g, '');

      // Una riga studente valida ha una matricola numerica di almeno 5 cifre
      if (!/^\d{5,9}$/.test(matricola) || !cognome || !nome) {
        continue;
      }

      const anno = normalizeText(cells.anno.join(' ')) || '3° ANNO';

      for (let p = 0; p < cells.periods.length; p++) {
        const uo = normalizeText(cells.periods[p].uo.join(' '));
        let turno = normalizeTurnoValue(cells.periods[p].turno.join(' '));
        if (!uo && !turno) continue;

        // Caso speciale: SAMOT senza colonna turno compilata (es. pag. 13) -> H12
        if (!turno && uo.toUpperCase().includes('SAMOT')) {
          turno = 'H12';
        }

        const periodMeta = ctx.periods[p] || { startDate: null, endDate: null, label: `Periodo ${p + 1}` };
        assignments.push({
          id: `${matricola}-${p}-${assignments.length}`,
          cognome,
          nome,
          matricola,
          anno,
          hospital: ctx.hospital || 'Sede non specificata',
          periodIndex: p + 1,
          periodLabel: periodMeta.label,
          startDate: periodMeta.startDate,
          endDate: periodMeta.endDate,
          unit: uo || 'Reparto non specificato',
          turno: turno || 'GIORNALIERO',
          enabled: true,
        });
      }
    }
  }

  function isSchedulePage(items) {
    const joined = normalizeText(items.map((it) => it.str).join(' ')).toUpperCase();
    return (
      joined.includes('SCHEMA TURNI') ||
      joined.includes('GIORNALIERO') ||
      /[1-5]\s*[°º]?\s*TURNO/.test(joined)
    );
  }

  function isAssignmentsPage(items) {
    const joined = normalizeText(items.map((it) => it.str).join(' ')).toUpperCase();
    return (
      joined.includes('MATRICOLA') &&
      (joined.includes('UNITA OPERATIVA') ||
        joined.includes('UNITÀ OPERATIVA') ||
        /\d+\s*[°º]\s*ANNO/.test(joined))
    ) || /\b\d{6,7}\b/.test(joined);
  }

  /**
   * Carica e parsa un File / ArrayBuffer PDF tramite PDF.js.
   */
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
      const loadingTask = global.pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        disableWorker: !isHttp,
      });
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      // Fallback senza worker in caso di restrizioni CORS/file://
      const loadingTask = global.pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        disableWorker: true,
      });
      pdfDoc = await loadingTask.promise;
    }

    const scheduleMap = {};
    const suspensionsMap = {};
    const assignments = [];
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

      if (isSchedulePage(items)) {
        parseSchedulePage(items, scheduleMap);
      } else if (isAssignmentsPage(items)) {
        parseAssignmentsPage(items, ctx, assignments);
      }
    }

    detectSuspensions(scheduleMap, suspensionsMap);

    // Ordina i mesi cronologicamente
    const months = Object.values(scheduleMap).sort((a, b) => a.key.localeCompare(b.key));
    const uniqueStudents = new Map();
    const hospitalsSet = new Set();

    for (const a of assignments) {
      const matKey = normalizeMatricola(a.matricola);
      if (!uniqueStudents.has(matKey)) {
        uniqueStudents.set(matKey, {
          cognome: a.cognome,
          nome: a.nome,
          matricola: a.matricola,
          anno: a.anno,
        });
      }
      hospitalsSet.add(a.hospital);
    }

    return {
      pageCount: pdfDoc.numPages,
      months,
      scheduleByKey: scheduleMap,
      suspensionsMap,
      assignments,
      studentCount: uniqueStudents.size,
      hospitals: Array.from(hospitalsSet),
    };
  }

  /**
   * Cerca uno studente per Cognome, Nome e Matricola con tolleranza su accenti, maiuscole e zeri iniziali.
   */
  function findStudentAssignments(parsedData, query) {
    const qMat = normalizeMatricola(query.matricola);
    const qCog = normalizeKey(query.cognome);
    const qNom = normalizeKey(query.nome);

    const all = parsedData.assignments || [];

    // 1. Corrispondenza esatta per matricola
    if (qMat) {
      const byMat = all.filter((a) => normalizeMatricola(a.matricola) === qMat);
      if (byMat.length > 0) {
        const sample = byMat[0];
        const cogMatch = !qCog || normalizeKey(sample.cognome) === qCog || normalizeKey(sample.cognome).includes(qCog);
        const nomMatch = !qNom || normalizeKey(sample.nome) === qNom || normalizeKey(sample.nome).includes(qNom);
        return {
          status: cogMatch && nomMatch ? 'exact' : 'matricola_mismatch_name',
          student: {
            cognome: sample.cognome,
            nome: sample.nome,
            matricola: sample.matricola,
            anno: sample.anno,
          },
          assignments: byMat.map((a) => ({ ...a })),
        };
      }
    }

    // 2. Fallback per cognome + nome
    if (qCog && qNom) {
      const byName = all.filter(
        (a) => normalizeKey(a.cognome) === qCog && normalizeKey(a.nome) === qNom
      );
      if (byName.length > 0) {
        const sample = byName[0];
        return {
          status: 'name_only',
          student: {
            cognome: sample.cognome,
            nome: sample.nome,
            matricola: sample.matricola,
            anno: sample.anno,
          },
          assignments: byName.map((a) => ({ ...a })),
        };
      }
    }

    return { status: 'not_found', student: null, assignments: [] };
  }

  global.TurniParser = {
    parseTurniPdf,
    findStudentAssignments,
    MONTH_NAMES_IT,
    pad2,
    toISODate,
  };
})(window);
