/**
 * =========================================================================
 * SK PERFORMANCE ANALYTICS — BACKEND JSON API (backend/Code.gs)
 * Arsitektur  : Pure JSON API (tanpa HtmlService), diakses via Vercel Proxy
 * Sumber Data : Spreadsheet aktif (container-bound) -> Sheet "Database Kerja"
 * Mode Data   : Read-Only (tidak membuat spreadsheet/sheet baru, tidak ubah header)
 * =========================================================================
 */

const APP_CONFIG = {
  APP_NAME: 'SK Performance Analytics',
  SHEET_NAME: 'Database Kerja',
  SETTINGS_PROP_KEY: 'SK_ANALYTICS_SETTINGS_V1',
  CACHE_PREFIX: 'SK_ANALYTICS_CACHE_V1_',
  CACHE_TTL_SECONDS: 300,
  MAX_CACHE_CHUNK_CHARS: 85000,
  MAX_CACHE_CHUNKS: 8,
  MAX_PDF_DETAIL_ROWS: 80,
  MAX_ENTITY_PAIRWISE: 180,
  REQUIRED_HEADERS: [
    'NO.',
    'JUDUL KEPUTUSAN',
    'PERANGKAT DAERAH',
    'JENIS SK',
    'TANGGAL MASUK',
    'TANGGAL KELUAR',
    'PROSES',
    'NAMA PENERIMA',
    'KETERANGAN',
    'PENANGGUNG JAWAB'
  ]
};

const DEFAULT_SETTINGS = {
  sopMaxDays: 3,
  countMode: 'exclusive_start', // 'exclusive_start' (H+N) | 'inclusive'
  pendingPolicy: 'count',       // 'count' | 'exclude_from_breach' (wajib dasar aturan)
  pendingRuleBasis: '',
  holidays: [],                 // [{ date: 'YYYY-MM-DD', label: '...' }]
  statusKeywords: {
    done: ['done', 'selesai', 'terbit', 'diserahkan', 'signed', 'ttd', 'paraf akhir', 'final', 'rampung'],
    rejected: ['reject', 'rejected', 'ditolak', 'tolak', 'batal', 'dibatalkan', 'dikembalikan'],
    pending: ['pending', 'tunda', 'tertunda', 'menunggu', 'hold', 'revisi opd', 'konfirmasi', 'tunggu'],
    onProgress: ['on progress', 'on progres', 'progress', 'progres', 'proses', 'draft', 'draf', 'telaah', 'verifikasi', 'koreksi', 'harmonisasi', 'berjalan', 'pengajuan']
  },
  reportMeta: {
    orgName: 'Pemerintah Daerah',
    unitName: 'Unit Pengelola Surat Keputusan',
    city: '',
    signerTitle: '',
    signerName: '',
    signerNip: ''
  }
};

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const MONTH_LOOKUP_ID = {
  januari: 1, jan: 1, january: 1,
  februari: 2, feb: 2, february: 2,
  maret: 3, mar: 3, march: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, jun: 6, june: 6,
  juli: 7, jul: 7, july: 7,
  agustus: 8, agu: 8, ags: 8, aug: 8, august: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, oct: 10, october: 10,
  november: 11, nov: 11,
  desember: 12, des: 12, dec: 12, december: 12
};

// =========================================================================
// A. WEB APP JSON API ENTRY POINT & ROUTER (doGet / doPost)
// =========================================================================

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function jsonSuccess_(data, message) {
  const out = { status: 'success', data: data };
  if (message) out.message = message;
  return jsonResponse_(out);
}

function jsonError_(message, code) {
  const out = { status: 'error', message: message || 'Terjadi kesalahan pada server.' };
  if (code) out.code = code;
  return jsonResponse_(out);
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || 'health').trim();

    if (action === 'health') {
      return jsonSuccess_({
        ok: true,
        app: APP_CONFIG.APP_NAME,
        sheetName: APP_CONFIG.SHEET_NAME,
        timestamp: new Date().toISOString()
      });
    }

    if (action === 'setupDatabase' || action === 'runDatabaseDiagnostics') {
      const diag = runDatabaseDiagnostics();
      if (!diag.ok) return jsonError_(diag.error);
      return jsonSuccess_(diag.data);
    }

    if (action === 'getInitialPayload') {
      const forceRefresh = params.forceRefresh === 'true' || params.forceRefresh === '1';
      const res = getInitialPayload(forceRefresh);
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_(res.data);
    }

    return jsonError_('Action GET tidak dikenal: ' + action, 'UNKNOWN_ACTION');
  } catch (err) {
    return jsonError_(err && err.message ? err.message : String(err), 'INTERNAL_ERROR');
  }
}

function doPost(e) {
  try {
    const rawContents = e && e.postData && e.postData.contents ? e.postData.contents : '';
    if (!rawContents) {
      return jsonError_('Request body kosong. Kirim JSON { action, payload }.', 'EMPTY_BODY');
    }

    let body;
    try {
      body = JSON.parse(rawContents);
    } catch (parseErr) {
      return jsonError_('Format JSON request tidak valid: ' + parseErr.message, 'INVALID_JSON');
    }

    const action = String((body && body.action) || '').trim();
    const payload = body ? body.payload : undefined;

    if (!action) {
      return jsonError_('Parameter "action" wajib diisi.', 'MISSING_ACTION');
    }

    return dispatchAction_(action, payload);
  } catch (err) {
    return jsonError_(err && err.message ? err.message : String(err), 'INTERNAL_ERROR');
  }
}

function dispatchAction_(action, payload) {
  switch (action) {
    case 'health':
      return jsonSuccess_({
        ok: true,
        app: APP_CONFIG.APP_NAME,
        sheetName: APP_CONFIG.SHEET_NAME,
        timestamp: new Date().toISOString()
      });

    case 'getInitialPayload': {
      const forceRefresh = Boolean(
        payload === true || (payload && typeof payload === 'object' && payload.forceRefresh)
      );
      const res = getInitialPayload(forceRefresh);
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_(res.data);
    }

    case 'getAnalyticsData': {
      const filters = payload && typeof payload === 'object' && payload.filters ? payload.filters : (payload || {});
      const res = getAnalyticsData(filters);
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_({
        filters: res.filters,
        analytics: res.analytics,
        recordCount: res.recordCount,
        anomalyCount: res.anomalyCount
      });
    }

    case 'saveSettings': {
      const res = saveSettings(payload || {});
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_(res.data, res.message);
    }

    case 'resetSettings': {
      const res = resetSettings();
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_(res.data, res.message);
    }

    case 'generatePdfReport': {
      const res = generatePdfReport(payload || {});
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_({
        fileName: res.fileName,
        mimeType: res.mimeType,
        base64: res.base64,
        sizeBytes: res.sizeBytes,
        generatedAt: res.generatedAt
      });
    }

    case 'runDatabaseDiagnostics':
    case 'setupDatabase': {
      const res = runDatabaseDiagnostics();
      if (!res.ok) return jsonError_(res.error);
      return jsonSuccess_(res.data);
    }

    default:
      return jsonError_('Action POST tidak dikenal: ' + action, 'UNKNOWN_ACTION');
  }
}

// =========================================================================
// B. INISIALISASI NON-DESTRUKTIF & DIAGNOSTIK DATABASE
// =========================================================================

/**
 * Validator non-destruktif: tidak membuat sheet baru, tidak mengubah header,
 * dan tidak menyentuh isi baris "Database Kerja".
 * Hanya menginisialisasi DocumentProperties jika pengaturan SOP belum tersimpan.
 */
function setupDatabase() {
  const ss = getActiveSpreadsheetSafe_();
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Makassar';
  const props = PropertiesService.getDocumentProperties();

  let settingsInitialized = false;
  if (!props.getProperty(APP_CONFIG.SETTINGS_PROP_KEY)) {
    props.setProperty(APP_CONFIG.SETTINGS_PROP_KEY, JSON.stringify(DEFAULT_SETTINGS));
    settingsInitialized = true;
  }

  const sheet = ss.getSheetByName(APP_CONFIG.SHEET_NAME);
  if (!sheet) {
    return {
      ok: false,
      message: 'Sheet "' + APP_CONFIG.SHEET_NAME + '" tidak ditemukan pada spreadsheet aktif "' + ss.getName() + '".',
      spreadsheetName: ss.getName(),
      spreadsheetId: ss.getId(),
      timeZone: tz,
      sheetName: APP_CONFIG.SHEET_NAME,
      sheetExists: false,
      rowCount: 0,
      headerStatus: { valid: false, missingHeaders: APP_CONFIG.REQUIRED_HEADERS.slice(), extraHeaders: [], mappingDetail: [] },
      settingsInitialized: settingsInitialized
    };
  }

  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const rawHeaders = lastRow >= 1 ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];
  const headerInfo = inspectHeaders_(rawHeaders);
  const valid = headerInfo.missingHeaders.length === 0;

  return {
    ok: valid,
    message: valid
      ? 'Koneksi dan seluruh 10 header asli sheet "' + APP_CONFIG.SHEET_NAME + '" tervalidasi.'
      : 'Ditemukan header yang belum cocok: ' + headerInfo.missingHeaders.join(', '),
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    timeZone: tz,
    sheetName: APP_CONFIG.SHEET_NAME,
    sheetExists: true,
    rowCount: Math.max(0, lastRow - 1),
    headerStatus: {
      valid: valid,
      missingHeaders: headerInfo.missingHeaders,
      extraHeaders: headerInfo.extraHeaders,
      mappingDetail: headerInfo.mappingDetail
    },
    settingsInitialized: settingsInitialized
  };
}

function runDatabaseDiagnostics() {
  try {
    return { ok: true, data: setupDatabase() };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

// =========================================================================
// C. HANDLER API (DIPANGGIL MELALUI doGet / doPost ROUTER)
// =========================================================================

function getInitialPayload(forceRefresh) {
  try {
    if (!forceRefresh) {
      const cached = readChunkedCache_();
      if (cached) {
        cached.meta.fromCache = true;
        return { ok: true, data: cached };
      }
    }
    const payload = buildPayload_(Boolean(forceRefresh));
    return { ok: true, data: payload };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function getAnalyticsData(filters) {
  try {
    const cleanFilters = sanitizeFilters_(filters || {});
    let payload = readChunkedCache_();
    if (!payload) payload = buildPayload_(false);

    const filteredRecords = filterRecordsServer_(payload.records, cleanFilters);
    const filteredAnomalies = filterAnomaliesServer_(payload.anomalies, payload.records, cleanFilters);
    const analytics = computeAnalyticsServer_(filteredRecords, filteredAnomalies, payload.settings);

    return {
      ok: true,
      filters: cleanFilters,
      analytics: analytics,
      recordCount: filteredRecords.length,
      anomalyCount: filteredAnomalies.length
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function saveSettings(newSettings) {
  const lock = LockService.getDocumentLock();
  try {
    if (!lock.tryLock(10000)) {
      throw new Error('Sistem sedang memproses penyimpanan lain. Silakan coba beberapa saat lagi.');
    }

    const rawInput = newSettings && typeof newSettings === 'object' ? newSettings : {};
    if (rawInput.pendingPolicy === 'exclude_from_breach' && !String(rawInput.pendingRuleBasis || '').trim()) {
      throw new Error('Dasar aturan tertulis wajib diisi jika status Pending dikecualikan dari waktu SOP.');
    }

    const normalized = validateAndNormalizeSettings_(rawInput);
    PropertiesService.getDocumentProperties().setProperty(
      APP_CONFIG.SETTINGS_PROP_KEY,
      JSON.stringify(normalized)
    );

    clearPayloadCache_();
    const payload = buildPayload_(true);
    return {
      ok: true,
      message: 'Pengaturan SOP & kalender libur berhasil disimpan. Seluruh metrik telah dihitung ulang.',
      data: payload
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function resetSettings() {
  const lock = LockService.getDocumentLock();
  try {
    if (!lock.tryLock(10000)) {
      throw new Error('Sistem sedang sibuk. Silakan coba kembali.');
    }
    PropertiesService.getDocumentProperties().setProperty(
      APP_CONFIG.SETTINGS_PROP_KEY,
      JSON.stringify(DEFAULT_SETTINGS)
    );
    clearPayloadCache_();
    const payload = buildPayload_(true);
    return {
      ok: true,
      message: 'Seluruh parameter SOP dikembalikan ke standar default.',
      data: payload
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function generatePdfReport(options) {
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const validScopes = ['full_analytics', 'workload_staff', 'individual_staff', 'audit_anomaly'];
    const scope = validScopes.indexOf(opts.scope) >= 0 ? opts.scope : 'full_analytics';
    const paperSize = opts.paperSize === 'F4' ? 'F4' : 'A4';
    const orientation = opts.orientation === 'portrait' ? 'portrait' : 'landscape';
    const filters = sanitizeFilters_(opts.filters || {});
    const targetStaff = String(opts.targetStaff || '').trim();

    if (scope === 'individual_staff' && !targetStaff) {
      throw new Error('Pilih nama staf terlebih dahulu untuk mengekspor Profil Evaluasi Individu.');
    }

    let payload = readChunkedCache_();
    if (!payload) payload = buildPayload_(false);

    const filteredRecords = filterRecordsServer_(payload.records, filters);
    const filteredAnomalies = filterAnomaliesServer_(payload.anomalies, payload.records, filters);
    const analytics = computeAnalyticsServer_(filteredRecords, filteredAnomalies, payload.settings);

    const flags = {
      includeLateTable: opts.includeLateTable !== false,
      includeAuditSummary: opts.includeAuditSummary !== false,
      includeMonthlyMatrix: opts.includeMonthlyMatrix !== false,
      includeSignature: opts.includeSignature === true
    };

    const html = buildPdfHtmlDocument_({
      scope: scope,
      paperSize: paperSize,
      orientation: orientation,
      filters: filters,
      targetStaff: targetStaff,
      flags: flags,
      payload: payload,
      filteredRecords: filteredRecords,
      filteredAnomalies: filteredAnomalies,
      analytics: analytics
    });

    const tz = payload.meta.timeZone || 'Asia/Makassar';
    const stamp = Utilities.formatDate(new Date(), tz, 'yyyyMMdd_HHmm');
    const prefixMap = {
      full_analytics: 'Analisis_Kinerja_SK',
      workload_staff: 'Beban_Kerja_Staf_SK',
      individual_staff: 'Evaluasi_Individu_' + (slugify_(targetStaff) || 'Staf'),
      audit_anomaly: 'Audit_Anomali_SK'
    };
    const fileName = prefixMap[scope] + '_' + stamp + '.pdf';

    const pdfBlob = Utilities.newBlob(html, 'text/html', prefixMap[scope] + '.html').getAs('application/pdf');
    pdfBlob.setName(fileName);
    const bytes = pdfBlob.getBytes();

    return {
      ok: true,
      fileName: fileName,
      mimeType: 'application/pdf',
      base64: Utilities.base64Encode(bytes),
      sizeBytes: bytes.length,
      generatedAt: Utilities.formatDate(new Date(), tz, 'dd MMM yyyy HH:mm')
    };
  } catch (err) {
    return { ok: false, error: 'Gagal membuat file PDF: ' + (err.message || String(err)) };
  }
}

// =========================================================================
// D. CORE DATA LOADER & RECORD BUILDER (SINGLE BATCH READ)
// =========================================================================

function buildPayload_(skipCacheWrite) {
  const ss = getActiveSpreadsheetSafe_();
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Makassar';
  const todayIso = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const settings = loadSettings_();
  const holidaySet = buildHolidaySet_(settings.holidays);

  const sheet = ss.getSheetByName(APP_CONFIG.SHEET_NAME);
  if (!sheet) {
    throw new Error('Sheet "' + APP_CONFIG.SHEET_NAME + '" tidak ditemukan pada spreadsheet "' + ss.getName() + '".');
  }

  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow < 1) {
    throw new Error('Sheet "' + APP_CONFIG.SHEET_NAME + '" masih kosong dan belum memiliki baris header.');
  }

  // Pembacaan batch tunggal agar efisien dan tidak mengubah data sumber
  const dataRange = sheet.getRange(1, 1, lastRow, lastCol);
  const rawValues = dataRange.getValues();
  const displayValues = dataRange.getDisplayValues();

  const rawHeaders = displayValues[0] || [];
  const headerInfo = inspectHeaders_(rawHeaders);
  if (headerInfo.missingHeaders.length > 0) {
    throw new Error(
      'Header wajib tidak lengkap pada "' + APP_CONFIG.SHEET_NAME + '". Tidak ditemukan: ' +
      headerInfo.missingHeaders.join(', ')
    );
  }

  const colIdx = headerInfo.indexMap;
  const records = [];
  let emptyRowsSkipped = 0;

  const yearsSet = {};
  const jenisSet = {};
  const opdSet = {};
  const staffSet = {};

  for (let r = 1; r < displayValues.length; r++) {
    const rowDisp = displayValues[r];
    const rowRaw = rawValues[r];

    if (isRowCompletelyEmpty_(rowDisp, colIdx)) {
      emptyRowsSkipped++;
      continue;
    }

    const rowNumber = r + 1;
    const no = getCellText_(rowDisp, colIdx['NO.']);
    const judul = getCellText_(rowDisp, colIdx['JUDUL KEPUTUSAN']);
    const opdRaw = getCellText_(rowDisp, colIdx['PERANGKAT DAERAH']);
    const jenisSkRaw = getCellText_(rowDisp, colIdx['JENIS SK']);
    const prosesRaw = getCellText_(rowDisp, colIdx['PROSES']);
    const penerima = getCellText_(rowDisp, colIdx['NAMA PENERIMA']);
    const keterangan = getCellText_(rowDisp, colIdx['KETERANGAN']);
    const pjRaw = getCellText_(rowDisp, colIdx['PENANGGUNG JAWAB']);

    const opd = opdRaw || '(Tidak Diisi)';
    const jenisSk = jenisSkRaw || '(Tidak Diisi)';
    const penanggungJawab = pjRaw || '(Belum Ditugaskan)';

    const masukIdx = colIdx['TANGGAL MASUK'];
    const keluarIdx = colIdx['TANGGAL KELUAR'];
    const parsedMasuk = parseSpreadsheetDate_(rowRaw[masukIdx], rowDisp[masukIdx], tz);
    const parsedKeluar = parseSpreadsheetDate_(rowRaw[keluarIdx], rowDisp[keluarIdx], tz);

    const statusInfo = classifyStatus_(prosesRaw, settings.statusKeywords);
    const status = statusInfo.status;
    const isCompleted = status === 'Done' || status === 'Rejected';
    const isBacklog = !isCompleted;

    const entryYear = parsedMasuk.state === 'valid' ? parseInt(parsedMasuk.iso.slice(0, 4), 10) : null;
    const entryMonth = parsedMasuk.state === 'valid' ? parseInt(parsedMasuk.iso.slice(5, 7), 10) : null;

    // Hitung durasi hari kerja efektif berdasarkan aturan bisnis
    let durationDays = null;
    let durationBasis = 'unvalidated';
    if (parsedMasuk.state !== 'valid') {
      durationBasis = 'missing_entry';
    } else if (parsedMasuk.iso > todayIso) {
      durationBasis = 'future_entry';
    } else if (parsedKeluar.state === 'valid') {
      if (parsedKeluar.iso < parsedMasuk.iso) {
        durationBasis = 'invalid_order';
      } else {
        durationDays = calculateWorkingDays_(parsedMasuk.iso, parsedKeluar.iso, holidaySet, settings.countMode);
        durationBasis = 'actual';
      }
    } else if (isCompleted) {
      // Tidak mengasumsikan tanggal selesai hari ini bila kosong pada SK selesai
      durationBasis = 'missing_exit_date';
    } else {
      durationDays = calculateWorkingDays_(parsedMasuk.iso, todayIso, holidaySet, settings.countMode);
      durationBasis = 'aging';
    }

    const canExcludePending = status === 'Pending' &&
      settings.pendingPolicy === 'exclude_from_breach' &&
      String(settings.pendingRuleBasis || '').trim() !== '';

    let isLate = false;
    let isDueSoon = false;
    let sopStatus = 'UNVALIDATED';
    let sopLabel = 'Perlu Validasi';

    if (durationDays !== null) {
      if (canExcludePending) {
        sopStatus = 'PENDING_PAUSED';
        sopLabel = 'Pending (Dikecualikan)';
      } else if (durationDays > settings.sopMaxDays) {
        isLate = true;
        sopStatus = isCompleted ? 'LATE_DONE' : 'LATE_ACTIVE';
        sopLabel = isCompleted ? 'Selesai Terlambat' : 'Backlog Terlambat';
      } else if (!isCompleted && durationDays >= Math.max(1, settings.sopMaxDays - 1)) {
        isDueSoon = true;
        sopStatus = 'DUE_SOON';
        sopLabel = 'Mendekati Batas';
      } else {
        sopStatus = 'ON_TIME';
        sopLabel = isCompleted ? 'Tepat Waktu' : 'Dalam Batas SOP';
      }
    } else if (durationBasis === 'invalid_order') {
      sopLabel = 'Tanggal Terbalik';
    } else if (durationBasis === 'missing_exit_date') {
      sopLabel = 'Tgl Keluar Kosong';
    } else if (durationBasis === 'future_entry') {
      sopLabel = 'Tgl Masuk Masa Depan';
    } else if (durationBasis === 'missing_entry') {
      sopLabel = 'Tgl Masuk Invalid';
    }

    if (entryYear) yearsSet[entryYear] = true;
    jenisSet[jenisSk] = true;
    opdSet[opd] = true;
    staffSet[penanggungJawab] = true;

    records.push({
      rowNumber: rowNumber,
      no: no,
      judul: judul,
      opd: opd,
      opdRaw: opdRaw,
      jenisSk: jenisSk,
      jenisSkRaw: jenisSkRaw,
      tglMasuk: parsedMasuk.state === 'valid' ? formatIsoToShortId_(parsedMasuk.iso) : getCellText_(rowDisp, masukIdx),
      tglMasukIso: parsedMasuk.iso,
      tglMasukState: parsedMasuk.state,
      tglKeluar: parsedKeluar.state === 'valid' ? formatIsoToShortId_(parsedKeluar.iso) : getCellText_(rowDisp, keluarIdx),
      tglKeluarIso: parsedKeluar.iso,
      tglKeluarState: parsedKeluar.state,
      prosesRaw: prosesRaw,
      status: status,
      statusMatched: statusInfo.matched,
      penerima: penerima,
      keterangan: keterangan,
      penanggungJawab: penanggungJawab,
      penanggungJawabRaw: pjRaw,
      entryYear: entryYear,
      entryMonth: entryMonth,
      durationDays: durationDays,
      durationBasis: durationBasis,
      isCompleted: isCompleted,
      isBacklog: isBacklog,
      isPendingExcluded: canExcludePending,
      isLate: isLate,
      isDueSoon: isDueSoon,
      sopStatus: sopStatus,
      sopLabel: sopLabel,
      anomalyCount: 0,
      anomalySeverity: '',
      anomalyIds: []
    });
  }

  // Jalankan Deteksi Duplikasi & Audit Anomali Otomatis
  const auditResult = runAnomalyAudit_(records, todayIso);
  attachAnomalyFlagsToRecords_(records, auditResult.findings);

  const now = new Date();
  const payload = {
    meta: {
      spreadsheetName: ss.getName(),
      sheetName: APP_CONFIG.SHEET_NAME,
      timeZone: tz,
      todayIso: todayIso,
      syncedAt: now.toISOString(),
      syncedLabel: Utilities.formatDate(now, tz, 'dd MMM yyyy HH:mm'),
      totalRawRows: Math.max(0, displayValues.length - 1),
      totalActiveRows: records.length,
      emptyRowsSkipped: emptyRowsSkipped,
      fromCache: false
    },
    headerStatus: {
      valid: true,
      missingHeaders: headerInfo.missingHeaders,
      extraHeaders: headerInfo.extraHeaders,
      mappingDetail: headerInfo.mappingDetail
    },
    settings: settings,
    filterOptions: {
      years: Object.keys(yearsSet).map(Number).sort(function(a, b) { return b - a; }),
      jenisList: Object.keys(jenisSet).sort(localeCompareId_),
      opdList: Object.keys(opdSet).sort(localeCompareId_),
      staffList: Object.keys(staffSet).sort(localeCompareId_)
    },
    records: records,
    anomalies: auditResult.findings,
    entitySuggestions: auditResult.entitySuggestions
  };

  if (!skipCacheWrite) {
    writeChunkedCache_(payload);
  }
  return payload;
}

// =========================================================================
// E. MESIN DETEKSI DUPLIKASI & AUDIT ANOMALI OTOMATIS (READ-ONLY)
// =========================================================================

function runAnomalyAudit_(records, todayIso) {
  const findings = [];
  let seq = 1;

  function addFinding(item) {
    const id = 'AUD-' + String(seq++).padStart(4, '0');
    findings.push({
      id: id,
      category: item.category,
      type: item.type,
      label: item.label,
      severity: item.severity,
      rowNumbers: item.rowNumbers,
      years: item.years || [],
      noList: item.noList || [],
      description: item.description,
      suggestedCheck: item.suggestedCheck
    });
  }

  // 1. Grouping Duplikasi
  const exactMap = {};
  const noByYearMap = {};
  const titleOpdMap = {};

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const normTitle = normalizeKey_(r.judul);
    const normOpd = normalizeKey_(r.opdRaw);
    const normJenis = normalizeKey_(r.jenisSkRaw);
    const normNo = normalizeKey_(r.no);

    if (normTitle && normOpd && r.tglMasukIso) {
      const exactKey = normTitle + '|' + normOpd + '|' + normJenis + '|' + r.tglMasukIso;
      if (!exactMap[exactKey]) exactMap[exactKey] = [];
      exactMap[exactKey].push(r);
    }

    if (normNo && normNo !== '0' && normNo !== 'n a' && normNo !== 'na') {
      const yKey = (r.entryYear || 'ALL') + '|' + normNo;
      if (!noByYearMap[yKey]) noByYearMap[yKey] = [];
      noByYearMap[yKey].push(r);
    }

    if (normTitle && normOpd) {
      const toKey = normTitle + '|' + normOpd;
      if (!titleOpdMap[toKey]) titleOpdMap[toKey] = [];
      titleOpdMap[toKey].push(r);
    }
  }

  const exactClaimedRows = {};
  Object.keys(exactMap).forEach(function(k) {
    const grp = exactMap[k];
    if (grp.length < 2) return;
    const rows = grp.map(function(x) { exactClaimedRows[x.rowNumber] = true; return x.rowNumber; });
    addFinding({
      category: 'duplikasi',
      type: 'DUP_EXACT_ROW',
      label: 'Duplikasi Entri Identik',
      severity: 'high',
      rowNumbers: rows,
      years: uniqueArray_(grp.map(function(x) { return x.entryYear; }).filter(Boolean)),
      noList: uniqueArray_(grp.map(function(x) { return x.no; }).filter(Boolean)),
      description: grp.length + ' baris memiliki Judul, OPD, Jenis SK, dan Tanggal Masuk identik ("' + truncateText_(grp[0].judul, 70) + '").',
      suggestedCheck: 'Periksa apakah terjadi input ganda pada sheet Database Kerja.'
    });
  });

  Object.keys(noByYearMap).forEach(function(k) {
    const grp = noByYearMap[k];
    if (grp.length < 2) return;
    addFinding({
      category: 'duplikasi',
      type: 'DUP_NO',
      label: 'Nomor Urut (NO.) Ganda',
      severity: 'high',
      rowNumbers: grp.map(function(x) { return x.rowNumber; }),
      years: uniqueArray_(grp.map(function(x) { return x.entryYear; }).filter(Boolean)),
      noList: [grp[0].no],
      description: 'Kolom NO. "' + grp[0].no + '" tercatat ' + grp.length + ' kali pada periode yang sama.',
      suggestedCheck: 'Pastikan setiap entri memiliki nomor registrasi unik.'
    });
  });

  Object.keys(titleOpdMap).forEach(function(k) {
    const grp = titleOpdMap[k];
    if (grp.length < 2) return;
    const allExact = grp.every(function(x) { return exactClaimedRows[x.rowNumber]; });
    if (allExact) return;
    addFinding({
      category: 'duplikasi',
      type: 'DUP_TITLE_OPD',
      label: 'Judul & OPD Berulang',
      severity: 'medium',
      rowNumbers: grp.map(function(x) { return x.rowNumber; }),
      years: uniqueArray_(grp.map(function(x) { return x.entryYear; }).filter(Boolean)),
      noList: uniqueArray_(grp.map(function(x) { return x.no; }).filter(Boolean)),
      description: 'Judul "' + truncateText_(grp[0].judul, 65) + '" dari OPD "' + grp[0].opd + '" muncul ' + grp.length + ' kali pada tanggal berbeda.',
      suggestedCheck: 'Pastikan apakah ini pengajuan ulang resmi atau duplikasi pencatatan.'
    });
  });

  // 2. Audit Tanggal & Kelengkapan per Baris
  const staffMap = {};
  const opdMap = {};

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const yr = r.entryYear ? [r.entryYear] : [];
    const noArr = r.no ? [r.no] : [];

    if (r.tglMasukState === 'empty') {
      addFinding({
        category: 'tanggal', type: 'DATE_MISSING_ENTRY', label: 'Tanggal Masuk Kosong', severity: 'high',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Baris ' + r.rowNumber + ' tidak memiliki TANGGAL MASUK sehingga durasi SOP tidak dapat dihitung.',
        suggestedCheck: 'Lengkapi TANGGAL MASUK pada sheet sumber.'
      });
    } else if (r.tglMasukState === 'invalid') {
      addFinding({
        category: 'tanggal', type: 'DATE_INVALID_ENTRY', label: 'Format Tanggal Masuk Invalid', severity: 'high',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'TANGGAL MASUK "' + r.tglMasuk + '" tidak dapat dibaca sebagai tanggal valid.',
        suggestedCheck: 'Ubah menjadi format tanggal standar spreadsheet (YYYY-MM-DD atau DD/MM/YYYY).'
      });
    } else if (r.tglMasukIso > todayIso) {
      addFinding({
        category: 'tanggal', type: 'DATE_FUTURE_ENTRY', label: 'Tanggal Masuk Masa Depan', severity: 'medium',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'TANGGAL MASUK (' + r.tglMasuk + ') melebihi tanggal hari ini.',
        suggestedCheck: 'Periksa kemungkinan salah ketik tahun atau bulan.'
      });
    }

    if (r.tglKeluarState === 'invalid') {
      addFinding({
        category: 'tanggal', type: 'DATE_INVALID_EXIT', label: 'Format Tanggal Keluar Invalid', severity: 'medium',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'TANGGAL KELUAR "' + r.tglKeluar + '" tidak dapat dibaca sebagai tanggal valid.',
        suggestedCheck: 'Perbaiki format sel TANGGAL KELUAR di spreadsheet.'
      });
    } else if (r.tglKeluarState === 'valid') {
      if (r.tglMasukState === 'valid' && r.tglKeluarIso < r.tglMasukIso) {
        addFinding({
          category: 'tanggal', type: 'DATE_ORDER_INVALID', label: 'Tanggal Keluar Mendahului Masuk', severity: 'high',
          rowNumbers: [r.rowNumber], years: yr, noList: noArr,
          description: 'TANGGAL KELUAR (' + r.tglKeluar + ') lebih awal daripada TANGGAL MASUK (' + r.tglMasuk + ').',
          suggestedCheck: 'Koreksi urutan tanggal masuk/keluar pada baris tersebut.'
        });
      }
      if (r.tglKeluarIso > todayIso) {
        addFinding({
          category: 'tanggal', type: 'DATE_FUTURE_EXIT', label: 'Tanggal Keluar Masa Depan', severity: 'medium',
          rowNumbers: [r.rowNumber], years: yr, noList: noArr,
          description: 'TANGGAL KELUAR (' + r.tglKeluar + ') melewati tanggal hari ini.',
          suggestedCheck: 'Periksa kemungkinan salah input tahun/tanggal.'
        });
      }
      if (r.isBacklog) {
        addFinding({
          category: 'tanggal', type: 'DATE_EXIT_ON_ACTIVE', label: 'Tanggal Keluar Terisi Saat Aktif', severity: 'low',
          rowNumbers: [r.rowNumber], years: yr, noList: noArr,
          description: 'Status masih "' + r.status + '" tetapi TANGGAL KELUAR sudah terisi (' + r.tglKeluar + ').',
          suggestedCheck: 'Pastikan status kolom PROSES sudah diperbarui bila dokumen telah selesai.'
        });
      }
    } else if (r.isCompleted) {
      addFinding({
        category: 'tanggal', type: 'DATE_MISSING_EXIT_DONE', label: 'SK Selesai Tanpa Tanggal Keluar', severity: 'medium',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Status "' + r.status + '" namun TANGGAL KELUAR kosong sehingga kepatuhan SOP tidak bisa dinilai.',
        suggestedCheck: 'Isi TANGGAL KELUAR agar durasi penyelesaian dapat terhitung akurat.'
      });
    }

    if (!r.penanggungJawabRaw) {
      addFinding({
        category: 'kelengkapan', type: 'MISSING_STAFF', label: 'Penanggung Jawab Kosong', severity: 'high',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Kolom PENANGGUNG JAWAB kosong pada baris ' + r.rowNumber + '.',
        suggestedCheck: 'Tetapkan nama penanggung jawab agar beban kerja teralokasi benar.'
      });
    }
    if (!r.judul) {
      addFinding({
        category: 'kelengkapan', type: 'MISSING_TITLE', label: 'Judul Keputusan Kosong', severity: 'high',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Kolom JUDUL KEPUTUSAN kosong pada baris ' + r.rowNumber + '.',
        suggestedCheck: 'Lengkapi judul SK untuk kejelasan audit dan laporan.'
      });
    }
    if (!r.opdRaw) {
      addFinding({
        category: 'kelengkapan', type: 'MISSING_OPD', label: 'Perangkat Daerah Kosong', severity: 'medium',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Kolom PERANGKAT DAERAH kosong pada baris ' + r.rowNumber + '.',
        suggestedCheck: 'Lengkapi nama OPD pengusul SK.'
      });
    }
    if (!r.jenisSkRaw) {
      addFinding({
        category: 'kelengkapan', type: 'MISSING_JENIS', label: 'Jenis SK Kosong', severity: 'low',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Kolom JENIS SK kosong pada baris ' + r.rowNumber + '.',
        suggestedCheck: 'Isi kategori jenis SK agar distribusi akurat.'
      });
    }
    if (!r.no) {
      addFinding({
        category: 'kelengkapan', type: 'MISSING_NO', label: 'Nomor Urut (NO.) Kosong', severity: 'low',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Kolom NO. kosong pada baris ' + r.rowNumber + '.',
        suggestedCheck: 'Lengkapi nomor registrasi baris.'
      });
    }
    if (!r.statusMatched) {
      addFinding({
        category: 'kelengkapan', type: 'UNMAPPED_PROSES', label: 'Status PROSES Belum Terpetakan', severity: 'medium',
        rowNumbers: [r.rowNumber], years: yr, noList: noArr,
        description: 'Nilai kolom PROSES "' + (r.prosesRaw || '(kosong)') + '" tidak cocok dengan kata kunci 4 status standar.',
        suggestedCheck: 'Sesuaikan penulisan PROSES atau tambahkan kata kunci di menu Pengaturan.'
      });
    }

    if (r.penanggungJawabRaw) {
      if (!staffMap[r.penanggungJawabRaw]) staffMap[r.penanggungJawabRaw] = { rows: [], years: [] };
      staffMap[r.penanggungJawabRaw].rows.push(r.rowNumber);
      if (r.entryYear) staffMap[r.penanggungJawabRaw].years.push(r.entryYear);
    }
    if (r.opdRaw) {
      if (!opdMap[r.opdRaw]) opdMap[r.opdRaw] = { rows: [], years: [] };
      opdMap[r.opdRaw].rows.push(r.rowNumber);
      if (r.entryYear) opdMap[r.opdRaw].years.push(r.entryYear);
    }
  }

  // 3. Kemiripan Ejaan Staf & OPD
  const staffPairs = detectSimilarEntities_(staffMap, 'staff', 0.80);
  const opdPairs = detectSimilarEntities_(opdMap, 'opd', 0.84);

  staffPairs.forEach(function(p) {
    addFinding({
      category: 'konsistensi_entitas',
      type: 'SIMILAR_STAFF',
      label: 'Kemiripan Nama Staf',
      severity: p.score >= 0.94 ? 'medium' : 'low',
      rowNumbers: uniqueArray_(p.rowsA.concat(p.rowsB)),
      years: uniqueArray_(p.yearsA.concat(p.yearsB)),
      noList: [],
      description: 'Variasi nama staf mirip (' + Math.round(p.score * 100) + '%): "' + p.nameA + '" (' + p.rowsA.length + ' SK) vs "' + p.nameB + '" (' + p.rowsB.length + ' SK).',
      suggestedCheck: 'Seragamkan penulisan di kolom PENANGGUNG JAWAB bila merujuk orang yang sama.'
    });
  });

  opdPairs.forEach(function(p) {
    addFinding({
      category: 'konsistensi_entitas',
      type: 'SIMILAR_OPD',
      label: 'Kemiripan Nama OPD',
      severity: p.score >= 0.95 ? 'medium' : 'low',
      rowNumbers: uniqueArray_(p.rowsA.concat(p.rowsB)),
      years: uniqueArray_(p.yearsA.concat(p.yearsB)),
      noList: [],
      description: 'Variasi nama OPD mirip (' + Math.round(p.score * 100) + '%): "' + p.nameA + '" (' + p.rowsA.length + ' SK) vs "' + p.nameB + '" (' + p.rowsB.length + ' SK).',
      suggestedCheck: 'Seragamkan penulisan di kolom PERANGKAT DAERAH bila merujuk instansi yang sama.'
    });
  });

  const weight = { high: 0, medium: 1, low: 2 };
  findings.sort(function(a, b) {
    if (weight[a.severity] !== weight[b.severity]) return weight[a.severity] - weight[b.severity];
    return (a.rowNumbers[0] || 0) - (b.rowNumbers[0] || 0);
  });

  return {
    findings: findings,
    entitySuggestions: { staffPairs: staffPairs, opdPairs: opdPairs }
  };
}

function attachAnomalyFlagsToRecords_(records, findings) {
  const rank = { '': 0, low: 1, medium: 2, high: 3 };
  const rowIndex = {};
  for (let i = 0; i < records.length; i++) {
    rowIndex[records[i].rowNumber] = records[i];
  }
  for (let i = 0; i < findings.length; i++) {
    const f = findings[i];
    for (let j = 0; j < f.rowNumbers.length; j++) {
      const rec = rowIndex[f.rowNumbers[j]];
      if (!rec) continue;
      rec.anomalyCount++;
      rec.anomalyIds.push(f.id);
      if (rank[f.severity] > rank[rec.anomalySeverity]) {
        rec.anomalySeverity = f.severity;
      }
    }
  }
}

function detectSimilarEntities_(entityMap, kind, threshold) {
  const keys = Object.keys(entityMap).slice(0, APP_CONFIG.MAX_ENTITY_PAIRWISE);
  const normed = keys.map(function(k) {
    return kind === 'staff' ? normalizePersonName_(k) : normalizeOpdName_(k);
  });
  const pairs = [];

  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const na = normed[i];
      const nb = normed[j];
      if (!na || !nb) continue;
      let score = 0;
      if (na === nb) {
        score = 0.99;
      } else if (Math.min(na.length, nb.length) >= 4) {
        score = similarityRatio_(na, nb);
      }
      if (score >= threshold) {
        pairs.push({
          entityType: kind,
          nameA: keys[i],
          nameB: keys[j],
          rowsA: entityMap[keys[i]].rows,
          rowsB: entityMap[keys[j]].rows,
          yearsA: entityMap[keys[i]].years,
          yearsB: entityMap[keys[j]].years,
          score: Math.round(score * 1000) / 1000
        });
      }
    }
  }

  pairs.sort(function(a, b) { return b.score - a.score; });
  return pairs.slice(0, 60);
}

// =========================================================================
// F. SERVER-SIDE ANALYTICS ENGINE (UNTUK API & GENERATOR PDF)
// =========================================================================

function sanitizeFilters_(filters) {
  return {
    year: filters.year && filters.year !== 'all' ? String(filters.year) : 'all',
    period: filters.period && filters.period !== 'all' ? String(filters.period) : 'all',
    jenis: filters.jenis && filters.jenis !== 'all' ? String(filters.jenis) : 'all',
    opd: filters.opd && filters.opd !== 'all' ? String(filters.opd) : 'all',
    staff: filters.staff && filters.staff !== 'all' ? String(filters.staff) : 'all'
  };
}

function filterRecordsServer_(records, filters) {
  return records.filter(function(r) {
    if (filters.year !== 'all' && String(r.entryYear || '') !== filters.year) return false;
    if (filters.period !== 'all') {
      if (!r.entryMonth) return false;
      const parts = filters.period.split(':');
      const pVal = parseInt(parts[1], 10);
      if (parts[0] === 'm' && r.entryMonth !== pVal) return false;
      if (parts[0] === 'q' && Math.ceil(r.entryMonth / 3) !== pVal) return false;
      if (parts[0] === 's' && (r.entryMonth <= 6 ? 1 : 2) !== pVal) return false;
    }
    if (filters.jenis !== 'all' && r.jenisSk !== filters.jenis) return false;
    if (filters.opd !== 'all' && r.opd !== filters.opd) return false;
    if (filters.staff !== 'all' && r.penanggungJawab !== filters.staff) return false;
    return true;
  });
}

function filterAnomaliesServer_(anomalies, allRecords, filters) {
  const isAll = filters.year === 'all' && filters.period === 'all' &&
    filters.jenis === 'all' && filters.opd === 'all' && filters.staff === 'all';
  if (isAll) return anomalies;

  const filtered = filterRecordsServer_(allRecords, filters);
  const allowed = {};
  for (let i = 0; i < filtered.length; i++) allowed[filtered[i].rowNumber] = true;

  return anomalies.filter(function(a) {
    for (let j = 0; j < a.rowNumbers.length; j++) {
      if (allowed[a.rowNumbers[j]]) return true;
    }
    return false;
  });
}

function computeAnalyticsServer_(records, anomalies, settings) {
  const total = records.length;
  let done = 0, rejected = 0, onProgress = 0, pending = 0, unmapped = 0;
  let evaluable = 0, compliant = 0, late = 0;
  let doneOntime = 0, doneLate = 0, activeOntime = 0, activeLate = 0;
  let pendingExcluded = 0, unvalidated = 0, durSum = 0, durCount = 0;

  const riskRows = {};
  anomalies.forEach(function(a) {
    if (a.severity === 'high' || a.severity === 'medium') {
      a.rowNumbers.forEach(function(rn) { riskRows[rn] = true; });
    }
  });
  let riskCount = 0;

  const staffAcc = {}, jenisAcc = {}, opdAcc = {};
  const monthlyAcc = MONTH_NAMES_ID.map(function(label, idx) {
    return { month: idx + 1, label: label, total: 0, done: 0, rejected: 0, onProgress: 0, pending: 0, unmapped: 0, evaluable: 0, compliant: 0, late: 0 };
  });
  const lateRecords = [];

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (riskRows[r.rowNumber]) riskCount++;

    if (r.status === 'Done') done++;
    else if (r.status === 'Rejected') rejected++;
    else if (r.status === 'On Progress') onProgress++;
    else if (r.status === 'Pending') pending++;
    else unmapped++;

    if (r.durationDays !== null) {
      durSum += r.durationDays;
      durCount++;
      if (r.isPendingExcluded) {
        pendingExcluded++;
      } else {
        evaluable++;
        if (r.isLate) {
          late++;
          lateRecords.push(r);
          if (r.isCompleted) doneLate++; else activeLate++;
        } else {
          compliant++;
          if (r.isCompleted) doneOntime++; else activeOntime++;
        }
      }
    } else {
      unvalidated++;
    }

    if (!staffAcc[r.penanggungJawab]) {
      staffAcc[r.penanggungJawab] = {
        name: r.penanggungJawab, total: 0, done: 0, rejected: 0, onProgress: 0, pending: 0, unmapped: 0,
        backlog: 0, evaluable: 0, compliant: 0, late: 0, doneLate: 0, activeLate: 0,
        durSum: 0, durCount: 0, unvalidated: 0, jenisBreakdown: {}, opdBreakdown: {}
      };
    }
    const s = staffAcc[r.penanggungJawab];
    s.total++;
    if (r.status === 'Done') s.done++;
    else if (r.status === 'Rejected') s.rejected++;
    else if (r.status === 'On Progress') { s.onProgress++; s.backlog++; }
    else if (r.status === 'Pending') { s.pending++; s.backlog++; }
    else { s.unmapped++; s.backlog++; }
    if (r.durationDays !== null) {
      s.durSum += r.durationDays;
      s.durCount++;
      if (!r.isPendingExcluded) {
        s.evaluable++;
        if (r.isLate) { s.late++; if (r.isCompleted) s.doneLate++; else s.activeLate++; }
        else s.compliant++;
      }
    } else {
      s.unvalidated++;
    }
    s.jenisBreakdown[r.jenisSk] = (s.jenisBreakdown[r.jenisSk] || 0) + 1;
    s.opdBreakdown[r.opd] = (s.opdBreakdown[r.opd] || 0) + 1;

    if (!jenisAcc[r.jenisSk]) jenisAcc[r.jenisSk] = { name: r.jenisSk, total: 0, done: 0, backlog: 0, late: 0, evaluable: 0, compliant: 0 };
    const j = jenisAcc[r.jenisSk];
    j.total++;
    if (r.status === 'Done') j.done++;
    if (r.isBacklog) j.backlog++;
    if (r.durationDays !== null && !r.isPendingExcluded) { j.evaluable++; if (r.isLate) j.late++; else j.compliant++; }

    if (!opdAcc[r.opd]) opdAcc[r.opd] = { name: r.opd, total: 0, done: 0, backlog: 0, late: 0, evaluable: 0, compliant: 0 };
    const o = opdAcc[r.opd];
    o.total++;
    if (r.status === 'Done') o.done++;
    if (r.isBacklog) o.backlog++;
    if (r.durationDays !== null && !r.isPendingExcluded) { o.evaluable++; if (r.isLate) o.late++; else o.compliant++; }

    if (r.entryMonth >= 1 && r.entryMonth <= 12) {
      const m = monthlyAcc[r.entryMonth - 1];
      m.total++;
      if (r.status === 'Done') m.done++;
      else if (r.status === 'Rejected') m.rejected++;
      else if (r.status === 'On Progress') m.onProgress++;
      else if (r.status === 'Pending') m.pending++;
      else m.unmapped++;
      if (r.durationDays !== null && !r.isPendingExcluded) { m.evaluable++; if (r.isLate) m.late++; else m.compliant++; }
    }
  }

  const staffList = Object.keys(staffAcc).map(function(k) {
    const s = staffAcc[k];
    return {
      name: s.name, total: s.total, sharePct: total ? (s.total / total) * 100 : null,
      done: s.done, rejected: s.rejected, onProgress: s.onProgress, pending: s.pending, unmapped: s.unmapped, backlog: s.backlog,
      completionPct: s.total ? (s.done / s.total) * 100 : null,
      sopPct: s.evaluable ? (s.compliant / s.evaluable) * 100 : null,
      avgDuration: s.durCount ? s.durSum / s.durCount : null,
      evaluable: s.evaluable, compliant: s.compliant, late: s.late, doneLate: s.doneLate, activeLate: s.activeLate,
      unvalidated: s.unvalidated, jenisBreakdown: s.jenisBreakdown, opdBreakdown: s.opdBreakdown
    };
  }).sort(function(a, b) { return b.total - a.total; });

  const jenisList = Object.keys(jenisAcc).map(function(k) {
    const j = jenisAcc[k];
    j.sharePct = total ? (j.total / total) * 100 : null;
    j.sopPct = j.evaluable ? (j.compliant / j.evaluable) * 100 : null;
    return j;
  }).sort(function(a, b) { return b.total - a.total; });

  const opdList = Object.keys(opdAcc).map(function(k) {
    const o = opdAcc[k];
    o.sharePct = total ? (o.total / total) * 100 : null;
    o.sopPct = o.evaluable ? (o.compliant / o.evaluable) * 100 : null;
    return o;
  }).sort(function(a, b) { return b.total - a.total; });

  lateRecords.sort(function(a, b) {
    if (a.isBacklog !== b.isBacklog) return a.isBacklog ? -1 : 1;
    return (b.durationDays || 0) - (a.durationDays || 0);
  });

  const sortedTotals = staffList.map(function(s) { return s.total; }).sort(function(a, b) { return a - b; });
  let medianLoad = 0;
  if (sortedTotals.length > 0) {
    const mid = Math.floor(sortedTotals.length / 2);
    medianLoad = sortedTotals.length % 2 ? sortedTotals[mid] : (sortedTotals[mid - 1] + sortedTotals[mid]) / 2;
  }

  return {
    kpi: {
      total: total, done: done, rejected: rejected, onProgress: onProgress, pending: pending, unmapped: unmapped,
      backlog: onProgress + pending + unmapped, evaluable: evaluable, compliant: compliant, late: late,
      doneOntime: doneOntime, doneLate: doneLate, activeOntime: activeOntime, activeLate: activeLate,
      pendingExcluded: pendingExcluded, unvalidated: unvalidated,
      completionPct: total ? (done / total) * 100 : null,
      sopPct: evaluable ? (compliant / evaluable) * 100 : null,
      avgDuration: durCount ? durSum / durCount : null,
      dataQualityPct: total ? ((total - riskCount) / total) * 100 : null,
      rowsWithHighMedAnomaly: riskCount,
      medianLoad: medianLoad,
      maxLoad: sortedTotals.length ? sortedTotals[sortedTotals.length - 1] : 0,
      minLoad: sortedTotals.length ? sortedTotals[0] : 0,
      staffCount: staffList.length,
      sopMaxDays: settings.sopMaxDays
    },
    staffList: staffList,
    jenisList: jenisList,
    opdList: opdList,
    monthly: monthlyAcc,
    lateRecords: lateRecords,
    anomalyCounts: {
      total: anomalies.length,
      duplikasi: anomalies.filter(function(a) { return a.category === 'duplikasi'; }).length,
      tanggal: anomalies.filter(function(a) { return a.category === 'tanggal'; }).length,
      konsistensi_entitas: anomalies.filter(function(a) { return a.category === 'konsistensi_entitas'; }).length,
      kelengkapan: anomalies.filter(function(a) { return a.category === 'kelengkapan'; }).length,
      high: anomalies.filter(function(a) { return a.severity === 'high'; }).length,
      medium: anomalies.filter(function(a) { return a.severity === 'medium'; }).length,
      low: anomalies.filter(function(a) { return a.severity === 'low'; }).length
    }
  };
}

// =========================================================================
// G. GENERATOR DOKUMEN HTML -> PDF (LAYOUT TABEL STABIL UNTUK GAS)
// =========================================================================

function buildPdfHtmlDocument_(ctx) {
  const scope = ctx.scope, orientation = ctx.orientation, paperSize = ctx.paperSize;
  const filters = ctx.filters, targetStaff = ctx.targetStaff, flags = ctx.flags;
  const payload = ctx.payload, filteredRecords = ctx.filteredRecords;
  const filteredAnomalies = ctx.filteredAnomalies, analytics = ctx.analytics;
  const kpi = analytics.kpi;
  const meta = payload.settings.reportMeta || {};
  const tz = payload.meta.timeZone || 'Asia/Makassar';
  const generatedLabel = Utilities.formatDate(new Date(), tz, 'dd MMMM yyyy HH:mm');

  const pageDims = paperSize === 'F4'
    ? (orientation === 'landscape' ? '330mm 215mm' : '215mm 330mm')
    : (orientation === 'landscape' ? '297mm 210mm' : '210mm 297mm');

  const scopeTitles = {
    full_analytics: 'LAPORAN ANALISIS KINERJA & KEPATUHAN SOP SK',
    workload_staff: 'LAPORAN ANALISIS BEBAN KERJA & EVALUASI STAF',
    individual_staff: 'PROFIL EVALUASI KINERJA INDIVIDU STAF',
    audit_anomaly: 'LAPORAN AUDIT DUPLIKASI & ANOMALI DATA'
  };

  const policyNote = 'SOP maks. ' + payload.settings.sopMaxDays + ' hari kerja efektif (' +
    (payload.settings.countMode === 'inclusive' ? 'inklusif hari masuk' : 'H+N / selisih hari kerja') +
    ', akhir pekan & ' + (payload.settings.holidays || []).length + ' hari libur resmi dikecualikan; status Pending: ' +
    (payload.settings.pendingPolicy === 'exclude_from_breach'
      ? 'dikecualikan sementara sesuai dasar aturan "' + escapeHtml_(payload.settings.pendingRuleBasis) + '"'
      : 'tetap dihitung dalam waktu SOP') + ').';

  let body = '<table class="doc-header" cellspacing="0" cellpadding="0"><tr>'
    + '<td style="width:70%;vertical-align:top;">'
    + '<div class="doc-org">' + escapeHtml_(meta.orgName || 'Pemerintah Daerah') + ' &bull; ' + escapeHtml_(meta.unitName || 'Unit Pengelola SK') + '</div>'
    + '<div class="doc-title">' + escapeHtml_(scopeTitles[scope]) + '</div>'
    + '<div class="doc-sub">Sumber: Sheet "' + escapeHtml_(payload.meta.sheetName) + '" (' + escapeHtml_(payload.meta.spreadsheetName) + ')</div></td>'
    + '<td style="width:30%;vertical-align:top;text-align:right;">'
    + '<div class="badge-navy">SK PERFORMANCE ANALYTICS</div>'
    + '<div class="doc-meta-r">Dicetak: ' + escapeHtml_(generatedLabel) + '</div>'
    + '<div class="doc-meta-r">Filter: ' + escapeHtml_(formatFilterSummaryId_(filters)) + '</div></td>'
    + '</tr></table>'
    + '<div class="policy-box"><strong>Aturan Evaluasi Aktif:</strong> ' + policyNote + '</div>';

  if (scope === 'full_analytics' || scope === 'workload_staff') {
    body += '<div class="sec-t">1. Ringkasan Indikator Kinerja Utama</div>'
      + '<table class="kpi-t" cellspacing="5" cellpadding="0"><tr>'
      + pdfKpi_('TOTAL PEKERJAAN', String(kpi.total), 'SK sesuai filter')
      + pdfKpi_('PENYELESAIAN (DONE)', fmtPct_(kpi.completionPct), kpi.done + ' selesai | ' + kpi.rejected + ' ditolak')
      + pdfKpi_('KEPATUHAN SOP', fmtPct_(kpi.sopPct), kpi.compliant + ' / ' + kpi.evaluable + ' terukur', kpi.sopPct !== null && kpi.sopPct >= 80 ? '#059669' : '#D97706')
      + pdfKpi_('RATA-RATA DURASI', fmtNum_(kpi.avgDuration) + (kpi.avgDuration !== null ? ' HK' : ''), 'Hari kerja efektif')
      + '</tr><tr>'
      + pdfKpi_('TERLAMBAT SOP', String(kpi.late), kpi.doneLate + ' selesai, ' + kpi.activeLate + ' aktif', kpi.late > 0 ? '#DC2626' : '#059669')
      + pdfKpi_('BACKLOG AKTIF', String(kpi.backlog), kpi.onProgress + ' progres, ' + kpi.pending + ' pending')
      + pdfKpi_('BEBAN STAF', kpi.staffCount + ' staf', 'Median: ' + fmtNum_(kpi.medianLoad) + ' | Maks: ' + kpi.maxLoad)
      + pdfKpi_('KUALITAS DATA', fmtPct_(kpi.dataQualityPct), analytics.anomalyCounts.total + ' temuan audit', kpi.dataQualityPct !== null && kpi.dataQualityPct < 90 ? '#D97706' : '#0D9488')
      + '</tr></table>';

    body += '<div class="sec-t">2. Perbandingan Beban Kerja &amp; Evaluasi Antarstaf</div>'
      + pdfStaffTable_(analytics.staffList, kpi.maxLoad);

    let nextSec = 3;
    if (scope === 'workload_staff' && analytics.staffList.length && analytics.jenisList.length) {
      const topJenis = analytics.jenisList.slice(0, 8).map(function(j) { return j.name; });
      body += '<div class="sec-t">' + (nextSec++) + '. Matriks Distribusi Staf &times; Jenis SK</div>'
        + '<table class="dt" cellspacing="0" cellpadding="3"><thead><tr><th style="text-align:left;">Penanggung Jawab</th>';
      topJenis.forEach(function(jn) { body += '<th style="text-align:center;">' + escapeHtml_(truncate_(jn, 18)) + '</th>'; });
      body += '<th style="text-align:right;">Total</th></tr></thead><tbody>';
      analytics.staffList.forEach(function(s, idx) {
        body += '<tr class="' + (idx % 2 ? 'z' : '') + '"><td style="font-weight:bold;">' + escapeHtml_(s.name) + '</td>';
        topJenis.forEach(function(jn) {
          const v = s.jenisBreakdown[jn] || 0;
          body += '<td style="text-align:center;' + (v ? 'background:#ECFDF5;color:#065F46;font-weight:bold;' : 'color:#94A3B8;') + '">' + v + '</td>';
        });
        body += '<td style="text-align:right;font-weight:bold;">' + s.total + '</td></tr>';
      });
      body += '</tbody></table>';
    }

    body += '<div class="sec-t">' + (nextSec++) + '. Distribusi Jenis SK &amp; Top 12 Perangkat Daerah</div>'
      + '<table style="width:100%;border-collapse:collapse;"><tr>'
      + '<td style="width:49%;vertical-align:top;">' + pdfBarTable_('Jenis SK', analytics.jenisList.slice(0, 12), '#142B4A') + '</td>'
      + '<td style="width:2%;"></td>'
      + '<td style="width:49%;vertical-align:top;">' + pdfBarTable_('Top 12 Perangkat Daerah', analytics.opdList.slice(0, 12), '#0D9488') + '</td>'
      + '</tr></table>';

    if (flags.includeMonthlyMatrix && scope === 'full_analytics') {
      body += '<div class="sec-t">' + (nextSec++) + '. Rekapitulasi Bulanan (Januari &ndash; Desember)</div>'
        + '<table class="dt" cellspacing="0" cellpadding="3"><thead><tr>'
        + '<th style="text-align:left;">Bulan</th><th style="text-align:right;">Total</th><th style="text-align:right;">Done</th>'
        + '<th style="text-align:right;">On Prog.</th><th style="text-align:right;">Pending</th><th style="text-align:right;">Rejected</th>'
        + '<th style="text-align:right;">Terlambat</th><th style="text-align:right;">SOP (%)</th></tr></thead><tbody>';
      analytics.monthly.forEach(function(m, idx) {
        body += '<tr class="' + (idx % 2 ? 'z' : '') + '"><td>' + escapeHtml_(m.label) + '</td>'
          + '<td style="text-align:right;font-weight:bold;">' + m.total + '</td>'
          + '<td style="text-align:right;color:#059669;">' + m.done + '</td>'
          + '<td style="text-align:right;color:#2563EB;">' + m.onProgress + '</td>'
          + '<td style="text-align:right;color:#D97706;">' + m.pending + '</td>'
          + '<td style="text-align:right;color:#DC2626;">' + m.rejected + '</td>'
          + '<td style="text-align:right;color:#991B1B;font-weight:bold;">' + m.late + '</td>'
          + '<td style="text-align:right;">' + fmtPct_(m.evaluable ? (m.compliant / m.evaluable) * 100 : null) + '</td></tr>';
      });
      body += '</tbody></table>';
    }

    if (flags.includeLateTable) {
      const cap = Math.min(analytics.lateRecords.length, APP_CONFIG.MAX_PDF_DETAIL_ROWS);
      body += '<div class="sec-t">Daftar Pekerjaan Terlambat Prioritas (' + analytics.lateRecords.length + ' temuan)</div>';
      body += cap === 0
        ? '<div class="empty-n">Tidak ada pekerjaan terlambat pada filter periode ini.</div>'
        : pdfRecordsTable_(analytics.lateRecords.slice(0, cap))
          + (analytics.lateRecords.length > cap ? '<div class="fn">Menampilkan ' + cap + ' dari ' + analytics.lateRecords.length + ' baris teratas.</div>' : '');
    }

    if (flags.includeAuditSummary) {
      body += '<div class="sec-t">Ringkasan Audit Duplikasi &amp; Anomali Data</div>'
        + '<table class="kpi-t" cellspacing="5" cellpadding="0"><tr>'
        + pdfKpi_('TOTAL TEMUAN', String(analytics.anomalyCounts.total), 'T:' + analytics.anomalyCounts.high + ' | S:' + analytics.anomalyCounts.medium + ' | R:' + analytics.anomalyCounts.low)
        + pdfKpi_('DUPLIKASI', String(analytics.anomalyCounts.duplikasi), 'No./Judul/Entri ganda', analytics.anomalyCounts.duplikasi > 0 ? '#DC2626' : '#059669')
        + pdfKpi_('ANOMALI TANGGAL', String(analytics.anomalyCounts.tanggal), 'Kosong/invalid/terbalik')
        + pdfKpi_('EJAAN & LENGKAP', String(analytics.anomalyCounts.konsistensi_entitas + analytics.anomalyCounts.kelengkapan), 'Ejaan mirip & kolom kosong')
        + '</tr></table>';
    }
  } else if (scope === 'individual_staff') {
    const sp = analytics.staffList.find(function(s) { return s.name === targetStaff; });
    const sRecs = filteredRecords.filter(function(r) { return r.penanggungJawab === targetStaff; });
    if (!sp) {
      body += '<div class="empty-n">Tidak ditemukan data untuk staf "' + escapeHtml_(targetStaff) + '" pada filter ini.</div>';
    } else {
      body += '<div class="prof-ban"><div class="prof-n">' + escapeHtml_(sp.name) + '</div>'
        + '<div class="prof-s">Pangsa Beban Tim: ' + fmtPct_(sp.sharePct) + ' &bull; ' + sp.total + ' dari ' + kpi.total + ' SK terfilter</div></div>'
        + '<div class="sec-t">1. Profil Kinerja Individu vs Rata-rata Tim</div>'
        + '<table class="kpi-t" cellspacing="5" cellpadding="0"><tr>'
        + pdfKpi_('TOTAL SK', String(sp.total), 'Median tim: ' + fmtNum_(kpi.medianLoad))
        + pdfKpi_('PENYELESAIAN', fmtPct_(sp.completionPct), 'Tim: ' + fmtPct_(kpi.completionPct))
        + pdfKpi_('KEPATUHAN SOP', fmtPct_(sp.sopPct), 'Tim: ' + fmtPct_(kpi.sopPct), sp.sopPct !== null && sp.sopPct >= 80 ? '#059669' : '#D97706')
        + pdfKpi_('RATA-RATA DURASI', fmtNum_(sp.avgDuration) + (sp.avgDuration !== null ? ' HK' : ''), 'Tim: ' + fmtNum_(kpi.avgDuration) + ' HK')
        + '</tr><tr>'
        + pdfKpi_('ON PROGRESS', String(sp.onProgress), 'Berjalan')
        + pdfKpi_('PENDING', String(sp.pending), 'Tertunda')
        + pdfKpi_('TERLAMBAT', String(sp.late), sp.doneLate + ' selesai, ' + sp.activeLate + ' aktif', sp.late > 0 ? '#DC2626' : '#059669')
        + pdfKpi_('PERLU VALIDASI', String(sp.unvalidated), 'Tanggal tidak valid/kosong')
        + '</tr></table>';

      const jArr = Object.keys(sp.jenisBreakdown).map(function(k) {
        return { name: k, total: sp.jenisBreakdown[k], sharePct: sp.total ? (sp.jenisBreakdown[k] / sp.total) * 100 : null };
      }).sort(function(a, b) { return b.total - a.total; });
      const oArr = Object.keys(sp.opdBreakdown).map(function(k) {
        return { name: k, total: sp.opdBreakdown[k], sharePct: sp.total ? (sp.opdBreakdown[k] / sp.total) * 100 : null };
      }).sort(function(a, b) { return b.total - a.total; });

      body += '<div class="sec-t">2. Komposisi Jenis SK &amp; OPD Dilayani</div>'
        + '<table style="width:100%;border-collapse:collapse;"><tr>'
        + '<td style="width:49%;vertical-align:top;">' + pdfBarTable_('Jenis SK', jArr.slice(0, 10), '#142B4A') + '</td>'
        + '<td style="width:2%;"></td>'
        + '<td style="width:49%;vertical-align:top;">' + pdfBarTable_('OPD Terbanyak', oArr.slice(0, 10), '#0D9488') + '</td>'
        + '</tr></table>';

      const cap = Math.min(sRecs.length, APP_CONFIG.MAX_PDF_DETAIL_ROWS);
      body += '<div class="sec-t">3. Rincian Riwayat Pekerjaan (' + sRecs.length + ' SK)</div>'
        + pdfRecordsTable_(sRecs.slice(0, cap))
        + (sRecs.length > cap ? '<div class="fn">Menampilkan ' + cap + ' dari ' + sRecs.length + ' SK.</div>' : '');
    }
  } else if (scope === 'audit_anomaly') {
    body += '<div class="sec-t">1. Ringkasan Kualitas Data &amp; Audit</div>'
      + '<table class="kpi-t" cellspacing="5" cellpadding="0"><tr>'
      + pdfKpi_('KUALITAS DATA', fmtPct_(kpi.dataQualityPct), kpi.rowsWithHighMedAnomaly + ' baris berisiko / ' + kpi.total)
      + pdfKpi_('TOTAL TEMUAN', String(analytics.anomalyCounts.total), 'T:' + analytics.anomalyCounts.high + ' | S:' + analytics.anomalyCounts.medium + ' | R:' + analytics.anomalyCounts.low)
      + pdfKpi_('DUPLIKASI', String(analytics.anomalyCounts.duplikasi), 'No./Judul/Entri identik', analytics.anomalyCounts.duplikasi > 0 ? '#DC2626' : '#059669')
      + pdfKpi_('TANGGAL & EJAAN', String(analytics.anomalyCounts.tanggal + analytics.anomalyCounts.konsistensi_entitas), 'Tgl:' + analytics.anomalyCounts.tanggal + ' | Ejaan:' + analytics.anomalyCounts.konsistensi_entitas)
      + '</tr></table>';

    const cap = Math.min(filteredAnomalies.length, 100);
    body += '<div class="sec-t">2. Daftar Temuan Audit (' + filteredAnomalies.length + ' temuan)</div>';
    if (cap === 0) {
      body += '<div class="empty-n">Tidak ditemukan duplikasi maupun anomali data pada cakupan filter ini.</div>';
    } else {
      body += '<table class="dt" cellspacing="0" cellpadding="3"><thead><tr>'
        + '<th style="width:9%;">Prioritas</th><th style="width:16%;">Tipe</th><th style="width:12%;">Baris</th>'
        + '<th style="width:36%;">Deskripsi</th><th style="width:27%;">Tindak Lanjut</th></tr></thead><tbody>';
      filteredAnomalies.slice(0, cap).forEach(function(a, idx) {
        const lbl = a.severity === 'high' ? 'TINGGI' : (a.severity === 'medium' ? 'SEDANG' : 'RENDAH');
        const col = a.severity === 'high' ? '#991B1B' : (a.severity === 'medium' ? '#92400E' : '#334155');
        const bg = a.severity === 'high' ? '#FEE2E2' : (a.severity === 'medium' ? '#FEF3C7' : '#E2E8F0');
        body += '<tr class="' + (idx % 2 ? 'z' : '') + '">'
          + '<td><span style="padding:1px 4px;border-radius:2px;font-size:6.5px;font-weight:bold;background:' + bg + ';color:' + col + ';">' + lbl + '</span></td>'
          + '<td>' + escapeHtml_(a.label) + '</td>'
          + '<td style="font-family:monospace;">Baris ' + escapeHtml_(a.rowNumbers.slice(0, 8).join(', ')) + (a.rowNumbers.length > 8 ? '…' : '') + '</td>'
          + '<td>' + escapeHtml_(a.description) + '</td>'
          + '<td>' + escapeHtml_(a.suggestedCheck) + '</td></tr>';
      });
      body += '</tbody></table>';
      if (filteredAnomalies.length > cap) {
        body += '<div class="fn">Menampilkan ' + cap + ' dari ' + filteredAnomalies.length + ' temuan prioritas tertinggi.</div>';
      }
    }
  }

  if (flags.includeSignature) {
    const cityDate = (meta.city ? escapeHtml_(meta.city) + ', ' : '') + Utilities.formatDate(new Date(), tz, 'dd MMMM yyyy');
    body += '<table class="sig-t" cellspacing="0" cellpadding="0"><tr><td style="width:62%;"></td>'
      + '<td style="width:38%;text-align:center;">'
      + '<div style="font-size:8.5px;color:#334155;">' + cityDate + '</div>'
      + '<div style="font-size:8.5px;font-weight:bold;color:#142B4A;margin-top:2px;">' + escapeHtml_(meta.signerTitle || 'Pejabat Penandatangan') + '</div>'
      + '<div style="height:46px;"></div>'
      + '<div style="font-size:9px;font-weight:bold;text-decoration:underline;color:#0F172A;">' + escapeHtml_(meta.signerName || '(......................................)') + '</div>'
      + (meta.signerNip ? '<div style="font-size:8px;color:#475569;margin-top:2px;">NIP. ' + escapeHtml_(meta.signerNip) + '</div>' : '')
      + '</td></tr></table>';
  }

  return '<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><style>'
    + '@page{size:' + pageDims + ';margin:11mm;}'
    + 'body{font-family:Arial,Helvetica,sans-serif;color:#0F172A;font-size:8.5px;line-height:1.35;margin:0;padding:0;}'
    + '.doc-header{width:100%;border-bottom:3px solid #142B4A;padding-bottom:7px;margin-bottom:7px;}'
    + '.doc-org{font-size:8px;font-weight:bold;color:#0D9488;text-transform:uppercase;letter-spacing:.5px;}'
    + '.doc-title{font-size:13.5px;font-weight:bold;color:#142B4A;margin-top:2px;}'
    + '.doc-sub{font-size:7.6px;color:#64748B;margin-top:2px;}'
    + '.badge-navy{display:inline-block;background:#142B4A;color:#fff;padding:3px 7px;font-size:6.8px;font-weight:bold;border-radius:3px;}'
    + '.doc-meta-r{font-size:7.2px;color:#475569;margin-top:3px;}'
    + '.policy-box{background:#F1F5F9;border-left:3px solid #0D9488;padding:4px 8px;font-size:7.4px;color:#334155;margin-bottom:8px;}'
    + '.sec-t{font-size:9.5px;font-weight:bold;color:#142B4A;border-bottom:1px solid #CBD5E1;padding-bottom:2px;margin:10px 0 5px;text-transform:uppercase;page-break-after:avoid;}'
    + '.kpi-t{width:100%;border-collapse:separate;margin:0 -2px 3px;}'
    + '.kpi-c{width:25%;background:#F8FAFC;border:1px solid #CBD5E1;border-top:3px solid #142B4A;padding:5px 7px;vertical-align:top;}'
    + '.kpi-l{font-size:6.5px;font-weight:bold;color:#64748B;}'
    + '.kpi-v{font-size:13px;font-weight:bold;color:#142B4A;margin:2px 0;}'
    + '.kpi-s{font-size:6.8px;color:#475569;}'
    + '.dt{width:100%;border-collapse:collapse;font-size:7.3px;margin-bottom:5px;}'
    + '.dt thead th{background:#142B4A;color:#fff;font-weight:bold;padding:4px 3px;border:1px solid #142B4A;font-size:7px;}'
    + '.dt tbody td{padding:3.5px 3px;border:1px solid #CBD5E1;vertical-align:top;}'
    + '.dt tbody tr{page-break-inside:avoid;}'
    + '.dt tr.z td{background:#F8FAFC;}'
    + '.bw{width:100%;height:5px;background:#E2E8F0;border-radius:2px;overflow:hidden;margin-top:2px;}'
    + '.bf{height:5px;border-radius:2px;}'
    + '.prof-ban{background:#142B4A;color:#fff;padding:7px 10px;border-radius:3px;margin-bottom:6px;}'
    + '.prof-n{font-size:12.5px;font-weight:bold;}'
    + '.prof-s{font-size:7.6px;color:#99F6E4;margin-top:2px;}'
    + '.empty-n{background:#F8FAFC;border:1px dashed #CBD5E1;padding:9px;text-align:center;color:#64748B;font-size:7.8px;}'
    + '.fn{font-size:6.8px;color:#64748B;font-style:italic;margin-top:2px;}'
    + '.sig-t{width:100%;margin-top:18px;page-break-inside:avoid;}'
    + '</style></head><body>' + body + '</body></html>';
}

function pdfKpi_(label, val, sub, color) {
  const c = color || '#142B4A';
  return '<td class="kpi-c" style="border-top-color:' + c + ';">'
    + '<div class="kpi-l">' + escapeHtml_(label) + '</div>'
    + '<div class="kpi-v" style="color:' + c + ';">' + escapeHtml_(val) + '</div>'
    + '<div class="kpi-s">' + escapeHtml_(sub) + '</div></td>';
}

function pdfStaffTable_(list, maxLoad) {
  if (!list || !list.length) return '<div class="empty-n">Belum ada data staf pada cakupan filter ini.</div>';
  let h = '<table class="dt" cellspacing="0" cellpadding="3"><thead><tr>'
    + '<th style="text-align:left;width:23%;">Penanggung Jawab</th><th style="text-align:right;width:7%;">Total</th>'
    + '<th style="text-align:left;width:13%;">Proporsi</th><th style="text-align:right;width:7%;">Done</th>'
    + '<th style="text-align:right;width:7%;">Prog.</th><th style="text-align:right;width:7%;">Pend.</th>'
    + '<th style="text-align:right;width:7%;">Rej.</th><th style="text-align:right;width:7%;">Lambat</th>'
    + '<th style="text-align:right;width:7%;">Avg HK</th><th style="text-align:right;width:7%;">Done%</th>'
    + '<th style="text-align:right;width:8%;">SOP%</th></tr></thead><tbody>';
  list.forEach(function(s, i) {
    const w = maxLoad > 0 ? Math.max(4, Math.round((s.total / maxLoad) * 100)) : 0;
    const sc = s.sopPct === null ? '#64748B' : (s.sopPct >= 85 ? '#059669' : (s.sopPct >= 65 ? '#D97706' : '#DC2626'));
    h += '<tr class="' + (i % 2 ? 'z' : '') + '"><td style="font-weight:bold;">' + escapeHtml_(s.name) + '</td>'
      + '<td style="text-align:right;font-weight:bold;">' + s.total + '</td>'
      + '<td><div style="font-size:6.5px;color:#475569;">' + fmtPct_(s.sharePct) + '</div><div class="bw"><div class="bf" style="width:' + w + '%;background:#0D9488;"></div></div></td>'
      + '<td style="text-align:right;color:#059669;">' + s.done + '</td>'
      + '<td style="text-align:right;color:#2563EB;">' + s.onProgress + '</td>'
      + '<td style="text-align:right;color:#D97706;">' + s.pending + '</td>'
      + '<td style="text-align:right;color:#DC2626;">' + s.rejected + '</td>'
      + '<td style="text-align:right;font-weight:bold;color:' + (s.late > 0 ? '#991B1B' : '#059669') + ';">' + s.late + '</td>'
      + '<td style="text-align:right;">' + fmtNum_(s.avgDuration) + '</td>'
      + '<td style="text-align:right;">' + fmtPct_(s.completionPct) + '</td>'
      + '<td style="text-align:right;font-weight:bold;color:' + sc + ';">' + fmtPct_(s.sopPct) + '</td></tr>';
  });
  return h + '</tbody></table>';
}

function pdfBarTable_(title, items, colorHex) {
  const maxV = items.length ? items[0].total : 1;
  let h = '<table class="dt" cellspacing="0" cellpadding="3"><thead><tr>'
    + '<th style="text-align:left;width:64%;">' + escapeHtml_(title) + '</th>'
    + '<th style="text-align:right;width:14%;">Jml</th><th style="text-align:right;width:22%;">Porsi</th></tr></thead><tbody>';
  if (!items.length) return h + '<tr><td colspan="3" style="text-align:center;color:#64748B;">Tidak ada data</td></tr></tbody></table>';
  items.forEach(function(it, i) {
    const w = maxV > 0 ? Math.max(3, Math.round((it.total / maxV) * 100)) : 0;
    h += '<tr class="' + (i % 2 ? 'z' : '') + '"><td>' + escapeHtml_(truncate_(it.name, 42))
      + '<div class="bw"><div class="bf" style="width:' + w + '%;background:' + colorHex + ';"></div></div></td>'
      + '<td style="text-align:right;font-weight:bold;">' + it.total + '</td>'
      + '<td style="text-align:right;">' + fmtPct_(it.sharePct) + '</td></tr>';
  });
  return h + '</tbody></table>';
}

function pdfRecordsTable_(rows) {
  let h = '<table class="dt" cellspacing="0" cellpadding="2.5"><thead><tr>'
    + '<th style="width:7%;">NO.</th><th style="width:27%;">Judul Keputusan</th><th style="width:15%;">OPD</th>'
    + '<th style="width:11%;">Jenis SK</th><th style="width:9%;">Masuk</th><th style="width:9%;">Keluar</th>'
    + '<th style="width:10%;">Staf</th><th style="width:5%;text-align:right;">HK</th><th style="width:7%;">Status</th></tr></thead><tbody>';
  rows.forEach(function(r, i) {
    const c = r.status === 'Done' ? '#059669' : (r.status === 'Rejected' ? '#DC2626' : (r.status === 'Pending' ? '#D97706' : '#2563EB'));
    h += '<tr class="' + (i % 2 ? 'z' : '') + '"><td>' + escapeHtml_(r.no || '-') + '</td>'
      + '<td>' + escapeHtml_(truncate_(r.judul || '-', 62)) + '</td>'
      + '<td>' + escapeHtml_(truncate_(r.opd || '-', 26)) + '</td>'
      + '<td>' + escapeHtml_(truncate_(r.jenisSk || '-', 18)) + '</td>'
      + '<td>' + escapeHtml_(r.tglMasuk || '-') + '</td>'
      + '<td>' + escapeHtml_(r.tglKeluar || '-') + '</td>'
      + '<td>' + escapeHtml_(truncate_(r.penanggungJawab || '-', 18)) + '</td>'
      + '<td style="text-align:right;font-weight:bold;color:' + (r.isLate ? '#991B1B' : '#0F172A') + ';">' + (r.durationDays !== null ? r.durationDays : '-') + '</td>'
      + '<td style="color:' + c + ';font-weight:bold;">' + escapeHtml_(r.status) + (r.isLate ? ' (T)' : '') + '</td></tr>';
  });
  return h + '</tbody></table>';
}

// =========================================================================
// H. WORKING DAYS, DATE PARSER, HEADER VALIDATOR & SETTINGS
// =========================================================================

function getActiveSpreadsheetSafe_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Tidak dapat mengakses spreadsheet aktif. Pastikan script ini terpasang (container-bound) melalui Extensions > Apps Script di spreadsheet Database Kerja.');
  }
  return ss;
}

function inspectHeaders_(rawHeaders) {
  const normMap = {};
  rawHeaders.forEach(function(h, i) {
    const clean = normalizeHeader_(h);
    if (clean && normMap[clean] === undefined) normMap[clean] = i;
  });

  const indexMap = {}, missingHeaders = [], mappingDetail = [], matched = {};
  APP_CONFIG.REQUIRED_HEADERS.forEach(function(req) {
    const idx = normMap[normalizeHeader_(req)];
    if (idx !== undefined) {
      indexMap[req] = idx;
      matched[idx] = true;
      mappingDetail.push({ header: req, columnIndex: idx + 1, columnLetter: colNumberToLetter_(idx + 1), rawHeader: String(rawHeaders[idx] || '').trim(), found: true });
    } else {
      indexMap[req] = -1;
      missingHeaders.push(req);
      mappingDetail.push({ header: req, columnIndex: null, columnLetter: '-', rawHeader: '', found: false });
    }
  });

  const extraHeaders = [];
  rawHeaders.forEach(function(h, i) {
    const t = String(h || '').trim();
    if (t && !matched[i]) extraHeaders.push(t);
  });

  return { indexMap: indexMap, missingHeaders: missingHeaders, extraHeaders: extraHeaders, mappingDetail: mappingDetail };
}

function isRowCompletelyEmpty_(rowDisp, colIdx) {
  return APP_CONFIG.REQUIRED_HEADERS.every(function(h) {
    const i = colIdx[h];
    return i < 0 || String(rowDisp[i] || '').trim() === '';
  });
}

function getCellText_(rowDisp, idx) {
  return (idx < 0 || idx >= rowDisp.length) ? '' : String(rowDisp[idx] || '').replace(/\s+/g, ' ').trim();
}

function parseSpreadsheetDate_(rawVal, displayVal, tz) {
  const disp = String(displayVal || '').trim();
  if ((rawVal === '' || rawVal === null || rawVal === undefined) && disp === '') return { state: 'empty', iso: '' };

  if (Object.prototype.toString.call(rawVal) === '[object Date]' && !isNaN(rawVal.getTime())) {
    return { state: 'valid', iso: Utilities.formatDate(rawVal, tz, 'yyyy-MM-dd') };
  }
  if (typeof rawVal === 'number' && rawVal > 20000 && rawVal < 80000) {
    const dt = new Date(Math.round((rawVal - 25569) * 86400 * 1000));
    if (!isNaN(dt.getTime())) return { state: 'valid', iso: Utilities.formatDate(dt, tz, 'yyyy-MM-dd') };
  }

  let txt = disp || String(rawVal || '').trim();
  if (!txt || txt === '-' || txt === '—') return { state: 'empty', iso: '' };

  txt = txt.replace(/^(senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s*[,.-]?\s*/i, '').trim();

  let m = txt.match(/^(\d{4})[-\/\.](\d{1,2})[-\/\.](\d{1,2})(?:\s.*)?$/);
  if (m) {
    const iso = formatValidatedIso_(+m[1], +m[2], +m[3]);
    return iso ? { state: 'valid', iso: iso } : { state: 'invalid', iso: '' };
  }
  m = txt.match(/^(\d{1,2})[-\/\.](\d{1,2})[-\/\.](\d{2,4})(?:\s.*)?$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y < 50 ? 2000 : 1900;
    let d = +m[1], mo = +m[2];
    if (mo > 12 && d <= 12) { const tmp = d; d = mo; mo = tmp; }
    const iso = formatValidatedIso_(y, mo, d);
    return iso ? { state: 'valid', iso: iso } : { state: 'invalid', iso: '' };
  }
  m = txt.match(/^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})$/);
  if (m && MONTH_LOOKUP_ID[m[2].toLowerCase()]) {
    const iso = formatValidatedIso_(+m[3], MONTH_LOOKUP_ID[m[2].toLowerCase()], +m[1]);
    return iso ? { state: 'valid', iso: iso } : { state: 'invalid', iso: '' };
  }
  return { state: 'invalid', iso: '' };
}

function formatValidatedIso_(y, m, d) {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function formatIsoToShortId_(iso) {
  if (!iso) return '';
  const p = iso.split('-');
  return p.length === 3 ? (p[2] + '/' + p[1] + '/' + p[0]) : iso;
}

function calculateWorkingDays_(startIso, endIso, holidaySet, countMode) {
  if (!startIso || !endIso || endIso < startIso) return null;
  const s = startIso.split('-').map(Number);
  const e = endIso.split('-').map(Number);
  const cur = new Date(Date.UTC(s[0], s[1] - 1, s[2]));
  const end = new Date(Date.UTC(e[0], e[1] - 1, e[2]));
  if (countMode === 'exclusive_start') cur.setUTCDate(cur.getUTCDate() + 1);

  let count = 0, guard = 0;
  while (cur.getTime() <= end.getTime() && guard < 10000) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const iso = cur.getUTCFullYear() + '-' + String(cur.getUTCMonth() + 1).padStart(2, '0') + '-' + String(cur.getUTCDate()).padStart(2, '0');
      if (!holidaySet[iso]) count++;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard++;
  }
  return count;
}

function classifyStatus_(prosesRaw, kwCfg) {
  const txt = String(prosesRaw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!txt) return { status: 'Belum Terklasifikasi', matched: false };
  const order = [
    { key: 'rejected', label: 'Rejected' },
    { key: 'done', label: 'Done' },
    { key: 'pending', label: 'Pending' },
    { key: 'onProgress', label: 'On Progress' }
  ];
  for (let i = 0; i < order.length; i++) {
    const kws = (kwCfg && Array.isArray(kwCfg[order[i].key])) ? kwCfg[order[i].key] : DEFAULT_SETTINGS.statusKeywords[order[i].key];
    for (let j = 0; j < kws.length; j++) {
      const kw = String(kws[j] || '').toLowerCase().trim();
      if (kw && txt.indexOf(kw) !== -1) return { status: order[i].label, matched: true };
    }
  }
  return { status: 'Belum Terklasifikasi', matched: false };
}

function loadSettings_() {
  const raw = PropertiesService.getDocumentProperties().getProperty(APP_CONFIG.SETTINGS_PROP_KEY);
  if (!raw) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  try { return validateAndNormalizeSettings_(JSON.parse(raw)); }
  catch (err) { return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)); }
}

function validateAndNormalizeSettings_(input) {
  const src = input && typeof input === 'object' ? input : {};
  let maxDays = parseInt(src.sopMaxDays, 10);
  if (isNaN(maxDays) || maxDays < 1 || maxDays > 60) maxDays = DEFAULT_SETTINGS.sopMaxDays;
  const countMode = src.countMode === 'inclusive' ? 'inclusive' : 'exclusive_start';
  const pendingRuleBasis = String(src.pendingRuleBasis || '').trim().slice(0, 300);
  const pendingPolicy = (src.pendingPolicy === 'exclude_from_breach' && pendingRuleBasis) ? 'exclude_from_breach' : 'count';

  const seen = {}, holidays = [];
  (Array.isArray(src.holidays) ? src.holidays : []).forEach(function(h) {
    const d = String(typeof h === 'string' ? h : (h && h.date || '')).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const p = d.split('-').map(Number);
    const iso = formatValidatedIso_(p[0], p[1], p[2]);
    if (!iso || seen[iso]) return;
    seen[iso] = true;
    holidays.push({ date: iso, label: String(typeof h === 'string' ? 'Hari Libur Resmi' : (h.label || 'Hari Libur Resmi')).trim().slice(0, 120) });
  });
  holidays.sort(function(a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });

  const kwIn = src.statusKeywords && typeof src.statusKeywords === 'object' ? src.statusKeywords : {};
  function cleanKw(arr, fb) {
    const list = typeof arr === 'string' ? arr.split(',') : (Array.isArray(arr) ? arr : fb);
    const out = uniqueArray_(list.map(function(x) { return String(x || '').toLowerCase().trim(); }).filter(Boolean));
    return out.length ? out : fb.slice();
  }
  const mIn = src.reportMeta && typeof src.reportMeta === 'object' ? src.reportMeta : {};
  return {
    sopMaxDays: maxDays, countMode: countMode, pendingPolicy: pendingPolicy, pendingRuleBasis: pendingRuleBasis, holidays: holidays,
    statusKeywords: {
      done: cleanKw(kwIn.done, DEFAULT_SETTINGS.statusKeywords.done),
      rejected: cleanKw(kwIn.rejected, DEFAULT_SETTINGS.statusKeywords.rejected),
      pending: cleanKw(kwIn.pending, DEFAULT_SETTINGS.statusKeywords.pending),
      onProgress: cleanKw(kwIn.onProgress, DEFAULT_SETTINGS.statusKeywords.onProgress)
    },
    reportMeta: {
      orgName: String(mIn.orgName || DEFAULT_SETTINGS.reportMeta.orgName).trim().slice(0, 120),
      unitName: String(mIn.unitName || DEFAULT_SETTINGS.reportMeta.unitName).trim().slice(0, 120),
      city: String(mIn.city || '').trim().slice(0, 80),
      signerTitle: String(mIn.signerTitle || '').trim().slice(0, 120),
      signerName: String(mIn.signerName || '').trim().slice(0, 120),
      signerNip: String(mIn.signerNip || '').trim().slice(0, 40)
    }
  };
}

function buildHolidaySet_(holidays) {
  const set = {};
  (holidays || []).forEach(function(h) { if (h && h.date) set[h.date] = true; });
  return set;
}

// =========================================================================
// I. STRING, SIMILARITY, FORMAT & CHUNKED CACHE UTILITIES
// =========================================================================

function normalizeHeader_(s) { return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim(); }
function normalizeKey_(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim(); }
function normalizePersonName_(s) {
  return String(s || '').toLowerCase().replace(/[.,]/g, ' ')
    .replace(/\b(sh|mh|s\s*h|m\s*h|sstp|s\s*stp|msi|m\s*si|ssos|s\s*sos|skom|s\s*kom|sip|s\s*ip|map|m\s*ap|se|mm|drs|dra|ir|h|hj|spd|mpd|st|mt)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}
function normalizeOpdName_(s) {
  return String(s || '').toLowerCase().replace(/\b(dan|&)\b/g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function similarityRatio_(a, b) {
  const mx = Math.max(a.length, b.length);
  return mx === 0 ? 1 : (mx - levenshtein_(a, b)) / mx;
}
function levenshtein_(a, b) {
  const al = a.length, bl = b.length;
  if (!al) return bl;
  if (!bl) return al;
  const prev = new Array(bl + 1), curr = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= bl; j++) {
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    }
    for (let j = 0; j <= bl; j++) prev[j] = curr[j];
  }
  return prev[bl];
}
function colNumberToLetter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - m) / 26); }
  return s;
}
function uniqueArray_(arr) {
  const seen = {}, out = [];
  for (let i = 0; i < arr.length; i++) {
    const k = String(arr[i]);
    if (!seen[k]) { seen[k] = true; out.push(arr[i]); }
  }
  return out;
}
function localeCompareId_(a, b) { return String(a || '').localeCompare(String(b || ''), 'id', { sensitivity: 'base' }); }
function truncate_(s, mx) { const t = String(s || ''); return t.length > mx ? t.substring(0, mx - 1) + '…' : t; }
function truncateText_(s, mx) { return truncate_(s, mx); }
function slugify_(s) { return String(s || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32); }
function escapeHtml_(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtPct_(v) { return (v === null || v === undefined || isNaN(v)) ? 'N/A' : v.toFixed(1).replace('.', ',') + '%'; }
function fmtNum_(v) { return (v === null || v === undefined || isNaN(v)) ? 'N/A' : v.toFixed(1).replace('.', ','); }
function formatFilterSummaryId_(f) {
  const p = [f.year === 'all' ? 'Semua Tahun' : 'Tahun ' + f.year];
  if (f.period !== 'all') {
    const sp = f.period.split(':');
    if (sp[0] === 'm') p.push(MONTH_NAMES_ID[+sp[1] - 1] || f.period);
    else if (sp[0] === 'q') p.push('Triwulan ' + sp[1]);
    else if (sp[0] === 's') p.push('Semester ' + sp[1]);
  }
  if (f.jenis !== 'all') p.push('Jenis: ' + f.jenis);
  if (f.opd !== 'all') p.push('OPD: ' + f.opd);
  if (f.staff !== 'all') p.push('Staf: ' + f.staff);
  return p.join(' | ');
}

function writeChunkedCache_(payload) {
  try {
    const json = JSON.stringify(payload);
    const chunks = Math.ceil(json.length / APP_CONFIG.MAX_CACHE_CHUNK_CHARS);
    if (chunks > APP_CONFIG.MAX_CACHE_CHUNKS) return;
    const map = {};
    map[APP_CONFIG.CACHE_PREFIX + 'COUNT'] = String(chunks);
    for (let i = 0; i < chunks; i++) {
      map[APP_CONFIG.CACHE_PREFIX + i] = json.substr(i * APP_CONFIG.MAX_CACHE_CHUNK_CHARS, APP_CONFIG.MAX_CACHE_CHUNK_CHARS);
    }
    CacheService.getDocumentCache().putAll(map, APP_CONFIG.CACHE_TTL_SECONDS);
  } catch (ignore) {}
}
function readChunkedCache_() {
  try {
    const cache = CacheService.getDocumentCache();
    const count = parseInt(cache.get(APP_CONFIG.CACHE_PREFIX + 'COUNT'), 10);
    if (!count || count < 1) return null;
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(APP_CONFIG.CACHE_PREFIX + i);
    const parts = cache.getAll(keys);
    let json = '';
    for (let i = 0; i < count; i++) {
      if (parts[keys[i]] === undefined || parts[keys[i]] === null) return null;
      json += parts[keys[i]];
    }
    return JSON.parse(json);
  } catch (ignore) { return null; }
}
function clearPayloadCache_() {
  try {
    const keys = [APP_CONFIG.CACHE_PREFIX + 'COUNT'];
    for (let i = 0; i < APP_CONFIG.MAX_CACHE_CHUNKS; i++) keys.push(APP_CONFIG.CACHE_PREFIX + i);
    CacheService.getDocumentCache().removeAll(keys);
  } catch (ignore) {}
}