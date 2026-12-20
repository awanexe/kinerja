(function () {
  'use strict';

  // =========================================================================
  // A. KONSTANTA, PALET & STATE APLIKASI
  // =========================================================================

  const COLORS = {
    navy: '#142B4A',
    navySoft: 'rgba(20, 43, 74, 0.14)',
    teal: '#0D9488',
    tealSoft: 'rgba(13, 148, 136, 0.16)',
    slate: '#64748B',
    slateLight: '#CBD5E1',
    done: '#059669',
    onProgress: '#2563EB',
    pending: '#D97706',
    rejected: '#DC2626',
    unmapped: '#64748B',
    late: '#991B1B',
    series: [
      '#142B4A', '#0D9488', '#2563EB', '#D97706', '#059669',
      '#7C3AED', '#DC2626', '#0284C7', '#EA580C', '#475569'
    ]
  };

  const MONTH_NAMES = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  const VIEW_META = {
    dashboard: {
      title: 'Dashboard',
      subtitle: 'Ringkasan kinerja tim, beban kerja, dan kepatuhan SOP'
    },
    database: {
      title: 'Database Pekerjaan',
      subtitle: 'Eksplorasi seluruh data SK dan OPD secara read-only'
    },
    workload: {
      title: 'Analisis Beban Kerja',
      subtitle: 'Volume, pemerataan, dan perbandingan distribusi antarstaf'
    },
    sop: {
      title: 'Monitoring SOP',
      subtitle: 'Pengawasan ketepatan waktu, backlog aktif, dan keterlambatan'
    },
    individual: {
      title: 'Evaluasi Individu',
      subtitle: 'Profil penilaian terpisah berbasis data dibandingkan tim'
    },
    audit: {
      title: 'Audit & Anomali',
      subtitle: 'Deteksi otomatis duplikasi, anomali tanggal, dan konsistensi ejaan'
    },
    reports: {
      title: 'Laporan & PDF',
      subtitle: 'Rekapitulasi bulanan/tahunan serta ekspor dokumen PDF siap cetak'
    },
    settings: {
      title: 'Pengaturan',
      subtitle: 'Parameter batas SOP, kalender hari libur resmi, dan identitas laporan'
    }
  };

  const CATEGORY_LABELS = {
    duplikasi: 'Duplikasi',
    tanggal: 'Anomali Tanggal',
    konsistensi_entitas: 'Ejaan Staf/OPD',
    kelengkapan: 'Kelengkapan Data'
  };

  const state = {
    payload: null,
    activeView: 'dashboard',
    filters: {
      year: 'all',
      period: 'all',
      jenis: 'all',
      opd: 'all',
      staff: 'all'
    },
    filteredRecords: [],
    filteredAnomalies: [],
    analytics: null,
    recordByRow: {},
    db: {
      search: '',
      status: 'all',
      flag: 'all',
      sortKey: 'rowNumber',
      sortDir: 'asc',
      page: 1,
      pageSize: 25
    },
    workload: {
      opdSearch: ''
    },
    sop: {
      tab: 'overdue_active',
      search: '',
      chartMode: 'staff'
    },
    individual: {
      selectedStaff: '',
      historySearch: '',
      historyFilter: 'all'
    },
    audit: {
      category: 'all',
      severity: 'all',
      search: ''
    },
    reports: {
      scope: 'full_analytics',
      tab: 'monthly'
    },
    settingsDraftHolidays: [],
    charts: {},
    confirmCallback: null,
    sidebarPinned: false,
    isLoading: false
  };

  // =========================================================================
  // B. INISIALISASI & KOMUNIKASI BACKEND (/api/proxy -> GAS JSON API)
  // =========================================================================

  document.addEventListener('DOMContentLoaded', initApp);

  function initApp() {
    restoreSidebarPreference();
    bindEvents();
    refreshIcons();
    loadData(false);
  }

  /**
   * Helper standar untuk memanggil Google Apps Script melalui Vercel Proxy (/api/proxy).
   * Mengelola loading state opsional dan memastikan respons selalu divalidasi.
   */
  async function callBackend(action, payload, loadingMessage) {
    if (loadingMessage) {
      setLoading(true, loadingMessage);
    }
    try {
      const response = await fetch('/api/proxy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: action,
          payload: payload === undefined ? {} : payload
        })
      });

      const contentType = response.headers.get('content-type') || '';
      let json;
      if (contentType.indexOf('application/json') !== -1) {
        json = await response.json();
      } else {
        const rawText = await response.text();
        try {
          json = JSON.parse(rawText);
        } catch (parseErr) {
          throw new Error('Respons server bukan JSON valid (HTTP ' + response.status + ').');
        }
      }

      if (!response.ok || !json || json.status !== 'success') {
        throw new Error((json && json.message) || ('Permintaan "' + action + '" gagal (HTTP ' + response.status + ').'));
      }

      return json;
    } finally {
      if (loadingMessage) {
        setLoading(false);
      }
    }
  }

  async function loadData(forceRefresh) {
    hideGlobalError();
    updateSyncStatus('Menyinkronkan…', false);

    try {
      const res = await callBackend(
        'getInitialPayload',
        { forceRefresh: Boolean(forceRefresh) },
        forceRefresh ? 'Menyegarkan & memindai ulang Database Kerja…' : 'Memuat data dari Database Kerja…'
      );
      applyPayload(res.data);
      updateSyncStatus('Sinkron: ' + (res.data.meta.syncedLabel || '-'), true);
      if (forceRefresh) {
        showToast('Data berhasil disegarkan (' + res.data.meta.totalActiveRows + ' baris aktif).', 'success');
      }
    } catch (err) {
      showGlobalError(err.message || 'Tidak dapat memuat data dari spreadsheet.');
      updateSyncStatus('Gagal sinkron', false);
      showToast('Gagal memuat data: ' + (err.message || err), 'error');
    }
  }

  function applyPayload(payload) {
    state.payload = payload;
    state.recordByRow = {};
    (payload.records || []).forEach(function (r) {
      state.recordByRow[r.rowNumber] = r;
    });

    populateGlobalFilterOptions(payload.filterOptions);
    populateSettingsForm(payload.settings);
    renderDbHealth(payload);
    updateSidebarSopPill(payload.settings);

    recomputeAndRender();
  }

  // =========================================================================
  // C. REGISTRASI EVENT (SATU KALI, TANPA DUPLIKASI LISTENER)
  // =========================================================================

  function bindEvents() {
    // Sidebar & Mobile Drawer
    onClick('btn-pin-sidebar', toggleSidebarPin);
    onClick('btn-mobile-menu', openMobileSidebar);
    onClick('sidebar-backdrop', closeMobileSidebar);
    onClick('btn-toggle-filters', function () {
      const bar = el('global-filter-bar');
      if (bar) bar.classList.toggle('mobile-open');
    });

    // Navigasi menu
    document.querySelectorAll('.nav-item[data-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchView(btn.getAttribute('data-view'));
        closeMobileSidebar();
      });
    });

    // Delegasi tombol shortcut [data-goto-view] dan modal close
    document.addEventListener('click', function (ev) {
      const gotoBtn = ev.target.closest('[data-goto-view]');
      if (gotoBtn) {
        switchView(gotoBtn.getAttribute('data-goto-view'));
        return;
      }

      const closeBtn = ev.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.getAttribute('data-close-modal'));
        return;
      }

      const detailBtn = ev.target.closest('[data-detail-row]');
      if (detailBtn) {
        const rn = parseInt(detailBtn.getAttribute('data-detail-row'), 10);
        if (!isNaN(rn)) openRowDetailModal(rn);
        return;
      }

      const auditBtn = ev.target.closest('[data-audit-id]');
      if (auditBtn) {
        openAuditDetailModal(auditBtn.getAttribute('data-audit-id'));
        return;
      }

      const staffBtn = ev.target.closest('[data-select-staff]');
      if (staffBtn) {
        const staffName = staffBtn.getAttribute('data-select-staff');
        state.individual.selectedStaff = staffName;
        if (state.activeView !== 'individual') {
          switchView('individual');
        } else {
          renderIndividualView();
        }
        return;
      }

      const removeChipBtn = ev.target.closest('[data-clear-filter]');
      if (removeChipBtn) {
        const key = removeChipBtn.getAttribute('data-clear-filter');
        if (key && state.filters[key] !== undefined) {
          state.filters[key] = 'all';
          syncFilterControlsFromState();
          recomputeAndRender();
        }
        return;
      }

      const holDelBtn = ev.target.closest('[data-remove-holiday]');
      if (holDelBtn) {
        const d = holDelBtn.getAttribute('data-remove-holiday');
        state.settingsDraftHolidays = state.settingsDraftHolidays.filter(function (h) { return h.date !== d; });
        renderSettingsHolidays();
        return;
      }

      const pageBtn = ev.target.closest('[data-db-page]');
      if (pageBtn && !pageBtn.disabled) {
        state.db.page = parseInt(pageBtn.getAttribute('data-db-page'), 10) || 1;
        renderDatabaseTable();
        return;
      }

      // Klik luar backdrop modal untuk menutup
      if (ev.target.classList && ev.target.classList.contains('modal-backdrop')) {
        ev.target.classList.add('hidden');
      }
    });

    // Tutup modal dengan Escape
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ['modal-detail', 'modal-pdf', 'modal-confirm'].forEach(closeModal);
        closeMobileSidebar();
      }
    });

    // Topbar actions
    onClick('btn-refresh-data', function () { loadData(true); });
    onClick('btn-export-pdf-quick', function () { openPdfModal(); });
    onClick('btn-reset-filters', resetGlobalFilters);

    // Filter global
    ['year', 'period', 'jenis', 'opd', 'staff'].forEach(function (key) {
      const node = el('filter-' + key);
      if (node) {
        node.addEventListener('change', function () {
          state.filters[key] = node.value || 'all';
          state.db.page = 1;
          recomputeAndRender();
        });
      }
    });

    // Database view controls
    const dbSearch = el('db-search');
    if (dbSearch) {
      dbSearch.addEventListener('input', debounce(function () {
        state.db.search = dbSearch.value.trim().toLowerCase();
        state.db.page = 1;
        renderDatabaseTable();
      }, 180));
    }
    onChange('db-filter-status', function (v) { state.db.status = v; state.db.page = 1; renderDatabaseTable(); });
    onChange('db-filter-flag', function (v) { state.db.flag = v; state.db.page = 1; renderDatabaseTable(); });
    onChange('db-page-size', function (v) { state.db.pageSize = parseInt(v, 10) || 25; state.db.page = 1; renderDatabaseTable(); });
    onClick('btn-db-export-csv', exportDatabaseCsv);

    document.querySelectorAll('#db-table th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        const key = th.getAttribute('data-sort');
        if (state.db.sortKey === key) {
          state.db.sortDir = state.db.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.db.sortKey = key;
          state.db.sortDir = key === 'durationDays' ? 'desc' : 'asc';
        }
        renderDatabaseTable();
      });
    });

    // Workload view controls
    onClick('btn-workload-export-pdf', function () {
      openPdfModal('workload_staff');
    });
    const wlOpdSearch = el('wl-opd-search');
    if (wlOpdSearch) {
      wlOpdSearch.addEventListener('input', debounce(function () {
        state.workload.opdSearch = wlOpdSearch.value.trim().toLowerCase();
        renderWorkloadOpdTable();
      }, 180));
    }

    // Monitoring SOP view controls
    onClick('sop-chart-toggle-staff', function () {
      state.sop.chartMode = 'staff';
      toggleSegButtons('sop-chart-toggle-staff', 'sop-chart-toggle-jenis', true);
      renderSopCharts();
    });
    onClick('sop-chart-toggle-jenis', function () {
      state.sop.chartMode = 'jenis';
      toggleSegButtons('sop-chart-toggle-staff', 'sop-chart-toggle-jenis', false);
      renderSopCharts();
    });
    document.querySelectorAll('#sop-tabs .tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveTab('#sop-tabs .tab-btn', btn);
        state.sop.tab = btn.getAttribute('data-sop-tab');
        renderSopTable();
      });
    });
    const sopSearch = el('sop-search');
    if (sopSearch) {
      sopSearch.addEventListener('input', debounce(function () {
        state.sop.search = sopSearch.value.trim().toLowerCase();
        renderSopTable();
      }, 180));
    }
    onClick('btn-sop-export-csv', exportSopCsv);

    // Individual view controls
    onChange('ind-staff-select', function (v) {
      state.individual.selectedStaff = v;
      renderIndividualView();
    });
    onClick('btn-ind-export-pdf', function () {
      if (!state.individual.selectedStaff) {
        showToast('Pilih nama staf terlebih dahulu.', 'warning');
        return;
      }
      openPdfModal('individual_staff', state.individual.selectedStaff);
    });
    const indSearch = el('ind-history-search');
    if (indSearch) {
      indSearch.addEventListener('input', debounce(function () {
        state.individual.historySearch = indSearch.value.trim().toLowerCase();
        renderIndividualHistoryTable();
      }, 180));
    }
    onChange('ind-history-filter', function (v) {
      state.individual.historyFilter = v;
      renderIndividualHistoryTable();
    });

    // Audit view controls
    onClick('btn-audit-rerun', function () { loadData(true); });
    onClick('btn-audit-export-csv', exportAuditCsv);
    onClick('btn-audit-export-pdf', function () { openPdfModal('audit_anomaly'); });
    document.querySelectorAll('#audit-category-tabs .tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveTab('#audit-category-tabs .tab-btn', btn);
        state.audit.category = btn.getAttribute('data-audit-cat');
        renderAuditTable();
      });
    });
    onChange('audit-filter-severity', function (v) {
      state.audit.severity = v;
      renderAuditTable();
    });
    const auditSearch = el('audit-search');
    if (auditSearch) {
      auditSearch.addEventListener('input', debounce(function () {
        state.audit.search = auditSearch.value.trim().toLowerCase();
        renderAuditTable();
      }, 180));
    }

    // Reports & PDF view controls
    document.querySelectorAll('#report-scope-cards .scope-card').forEach(function (card) {
      card.addEventListener('click', function () {
        document.querySelectorAll('#report-scope-cards .scope-card').forEach(function (c) { c.classList.remove('active'); });
        card.classList.add('active');
        state.reports.scope = card.getAttribute('data-pdf-scope');
        toggleReportScopeOptions();
      });
    });
    document.querySelectorAll('#report-tabs .tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveTab('#report-tabs .tab-btn', btn);
        state.reports.tab = btn.getAttribute('data-report-tab');
        switchReportPane(state.reports.tab);
      });
    });
    onClick('btn-generate-pdf', function () {
      const scope = state.reports.scope;
      const targetStaff = scope === 'individual_staff' ? (val('report-target-staff') || state.individual.selectedStaff) : '';
      triggerPdfGeneration({
        scope: scope,
        paperSize: val('report-paper-size') || 'A4',
        orientation: val('report-orientation') || 'landscape',
        targetStaff: targetStaff,
        includeLateTable: checked('report-opt-late'),
        includeAuditSummary: checked('report-opt-audit'),
        includeMonthlyMatrix: checked('report-opt-monthly'),
        includeSignature: checked('report-opt-sig'),
        filters: Object.assign({}, state.filters)
      });
    });
    onClick('btn-print-view', function () { window.print(); });
    onClick('btn-report-export-csv', exportCurrentReportCsv);

    // Quick PDF Modal controls
    onChange('modal-pdf-scope', function (v) {
      const wrap = el('modal-pdf-staff-wrap');
      if (wrap) wrap.classList.toggle('hidden', v !== 'individual_staff');
    });
    onClick('btn-modal-pdf-confirm', function () {
      const scope = val('modal-pdf-scope') || 'full_analytics';
      const targetStaff = scope === 'individual_staff' ? val('modal-pdf-staff') : '';
      if (scope === 'individual_staff' && !targetStaff) {
        showToast('Pilih nama staf untuk Profil Evaluasi Individu.', 'warning');
        return;
      }
      closeModal('modal-pdf');
      triggerPdfGeneration({
        scope: scope,
        paperSize: val('modal-pdf-paper') || 'A4',
        orientation: val('modal-pdf-orientation') || 'landscape',
        targetStaff: targetStaff,
        includeLateTable: checked('modal-pdf-late'),
        includeAuditSummary: checked('modal-pdf-audit'),
        includeMonthlyMatrix: true,
        includeSignature: checked('modal-pdf-sig'),
        filters: Object.assign({}, state.filters)
      });
    });

    // Confirm Modal
    onClick('btn-confirm-yes', function () {
      const cb = state.confirmCallback;
      state.confirmCallback = null;
      closeModal('modal-confirm');
      if (typeof cb === 'function') cb();
    });

    // Settings view controls
    const settingsForm = el('settings-form');
    if (settingsForm) settingsForm.addEventListener('submit', handleSaveSettings);
    onChange('set-pending-policy', updatePendingBasisFieldState);
    onClick('btn-add-holiday', handleAddHoliday);
    onClick('btn-import-holidays', handleImportHolidaysBulk);
    onClick('btn-clear-holidays', function () {
      if (!state.settingsDraftHolidays.length) return;
      openConfirmModal(
        'Kosongkan Kalender Libur',
        'Hapus seluruh daftar hari libur resmi dari draf pengaturan? (Perubahan baru berlaku setelah tombol Simpan ditekan.)',
        function () {
          state.settingsDraftHolidays = [];
          renderSettingsHolidays();
        }
      );
    });
    onClick('btn-reset-settings', function () {
      openConfirmModal(
        'Kembalikan Pengaturan Default',
        'Seluruh parameter SOP, kebijakan Pending, dan daftar hari libur akan dikembalikan ke nilai bawaan (SOP 3 hari kerja, tanpa pengecualian Pending). Lanjutkan?',
        handleResetSettings
      );
    });
    onClick('btn-run-diagnostics', handleRunDiagnostics);
  }

  // =========================================================================
  // D. NAVIGASI, FILTER GLOBAL & MESIN ANALITIK KLIEN
  // =========================================================================

  function switchView(viewName) {
    if (!VIEW_META[viewName]) return;
    state.activeView = viewName;

    document.querySelectorAll('.nav-item[data-view]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
    });
    document.querySelectorAll('.view-section').forEach(function (sec) {
      sec.classList.toggle('active', sec.id === 'view-' + viewName);
    });

    setText('page-title', VIEW_META[viewName].title);
    setText('page-subtitle', VIEW_META[viewName].subtitle);

    if (state.payload) {
      renderActiveView();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function populateGlobalFilterOptions(opts) {
    if (!opts) return;
    fillSelect('filter-year', opts.years || [], 'Semua Tahun', state.filters.year, function (y) { return 'Tahun ' + y; });
    fillSelect('filter-jenis', opts.jenisList || [], 'Semua Jenis SK', state.filters.jenis);
    fillSelect('filter-opd', opts.opdList || [], 'Semua OPD', state.filters.opd);
    fillSelect('filter-staff', opts.staffList || [], 'Semua Staf', state.filters.staff);
    syncFilterControlsFromState();
  }

  function syncFilterControlsFromState() {
    ['year', 'period', 'jenis', 'opd', 'staff'].forEach(function (key) {
      const node = el('filter-' + key);
      if (node) node.value = state.filters[key] || 'all';
    });
  }

  function resetGlobalFilters() {
    state.filters = { year: 'all', period: 'all', jenis: 'all', opd: 'all', staff: 'all' };
    state.db.page = 1;
    syncFilterControlsFromState();
    recomputeAndRender();
  }

  function recomputeAndRender() {
    if (!state.payload) return;

    const allRecords = state.payload.records || [];
    const allAnomalies = state.payload.anomalies || [];

    state.filteredRecords = filterRecordsClient(allRecords, state.filters);
    state.filteredAnomalies = filterAnomaliesClient(allAnomalies, state.filteredRecords, state.filters);
    state.analytics = computeAnalyticsClient(state.filteredRecords, state.filteredAnomalies, state.payload.settings);

    // Pastikan staf terpilih valid
    const staffNames = state.analytics.staffList.map(function (s) { return s.name; });
    if (staffNames.length === 0) {
      state.individual.selectedStaff = '';
    } else if (state.filters.staff !== 'all' && staffNames.indexOf(state.filters.staff) >= 0) {
      state.individual.selectedStaff = state.filters.staff;
    } else if (staffNames.indexOf(state.individual.selectedStaff) < 0) {
      state.individual.selectedStaff = staffNames[0];
    }

    // Populate dropdown staf di Evaluasi Individu, Laporan, & Modal PDF
    fillSelect('ind-staff-select', staffNames, null, state.individual.selectedStaff);
    fillSelect('report-target-staff', staffNames, null, state.individual.selectedStaff);
    fillSelect('modal-pdf-staff', staffNames, null, state.individual.selectedStaff);

    updateNavBadges();
    renderActiveFilterChips();
    renderActiveView();
    refreshIcons();
  }

  function renderActiveView() {
    switch (state.activeView) {
      case 'dashboard': renderDashboardView(); break;
      case 'database': renderDatabaseView(); break;
      case 'workload': renderWorkloadView(); break;
      case 'sop': renderSopView(); break;
      case 'individual': renderIndividualView(); break;
      case 'audit': renderAuditView(); break;
      case 'reports': renderReportsView(); break;
      case 'settings': renderSettingsHolidays(); break;
    }
    refreshIcons();
  }

  function filterRecordsClient(records, f) {
    return records.filter(function (r) {
      if (f.year !== 'all' && String(r.entryYear || '') !== f.year) return false;
      if (f.period !== 'all') {
        if (!r.entryMonth) return false;
        const pts = f.period.split(':');
        const pVal = parseInt(pts[1], 10);
        if (pts[0] === 'm' && r.entryMonth !== pVal) return false;
        if (pts[0] === 'q' && Math.ceil(r.entryMonth / 3) !== pVal) return false;
        if (pts[0] === 's' && (r.entryMonth <= 6 ? 1 : 2) !== pVal) return false;
      }
      if (f.jenis !== 'all' && r.jenisSk !== f.jenis) return false;
      if (f.opd !== 'all' && r.opd !== f.opd) return false;
      if (f.staff !== 'all' && r.penanggungJawab !== f.staff) return false;
      return true;
    });
  }

  function filterAnomaliesClient(anomalies, filteredRecords, f) {
    const isAll = f.year === 'all' && f.period === 'all' && f.jenis === 'all' && f.opd === 'all' && f.staff === 'all';
    if (isAll) return anomalies.slice();

    const allowedRows = {};
    for (let i = 0; i < filteredRecords.length; i++) {
      allowedRows[filteredRecords[i].rowNumber] = true;
    }
    return anomalies.filter(function (a) {
      for (let j = 0; j < a.rowNumbers.length; j++) {
        if (allowedRows[a.rowNumbers[j]]) return true;
      }
      return false;
    });
  }

  function computeAnalyticsClient(records, anomalies, settings) {
    const total = records.length;
    let done = 0, rejected = 0, onProgress = 0, pending = 0, unmapped = 0;
    let evaluable = 0, compliant = 0, late = 0;
    let doneOntime = 0, doneLate = 0, activeOntime = 0, activeLate = 0;
    let dueSoon = 0, pendingExcluded = 0, unvalidated = 0;
    let durSum = 0, durCount = 0;

    const riskRows = {};
    for (let i = 0; i < anomalies.length; i++) {
      const a = anomalies[i];
      if (a.severity === 'high' || a.severity === 'medium') {
        for (let j = 0; j < a.rowNumbers.length; j++) riskRows[a.rowNumbers[j]] = true;
      }
    }
    let riskCount = 0;

    const staffAcc = {};
    const jenisAcc = {};
    const opdAcc = {};
    const monthly = MONTH_NAMES.map(function (label, idx) {
      return {
        month: idx + 1, label: label, short: MONTH_SHORT[idx],
        total: 0, done: 0, rejected: 0, onProgress: 0, pending: 0, unmapped: 0,
        evaluable: 0, compliant: 0, late: 0
      };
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

      if (r.isDueSoon) dueSoon++;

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
          durSum: 0, durCount: 0, unvalidated: 0, pendingExcluded: 0,
          jenisBreakdown: {}, opdBreakdown: {},
          monthlyTotal: new Array(12).fill(0),
          monthlyLate: new Array(12).fill(0)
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
        if (r.isPendingExcluded) {
          s.pendingExcluded++;
        } else {
          s.evaluable++;
          if (r.isLate) { s.late++; if (r.isCompleted) s.doneLate++; else s.activeLate++; }
          else s.compliant++;
        }
      } else {
        s.unvalidated++;
      }
      s.jenisBreakdown[r.jenisSk] = (s.jenisBreakdown[r.jenisSk] || 0) + 1;
      s.opdBreakdown[r.opd] = (s.opdBreakdown[r.opd] || 0) + 1;
      if (r.entryMonth >= 1 && r.entryMonth <= 12) {
        s.monthlyTotal[r.entryMonth - 1]++;
        if (r.isLate) s.monthlyLate[r.entryMonth - 1]++;
      }

      if (!jenisAcc[r.jenisSk]) {
        jenisAcc[r.jenisSk] = { name: r.jenisSk, total: 0, done: 0, backlog: 0, late: 0, evaluable: 0, compliant: 0 };
      }
      const j = jenisAcc[r.jenisSk];
      j.total++;
      if (r.status === 'Done') j.done++;
      if (r.isBacklog) j.backlog++;
      if (r.durationDays !== null && !r.isPendingExcluded) {
        j.evaluable++;
        if (r.isLate) j.late++; else j.compliant++;
      }

      if (!opdAcc[r.opd]) {
        opdAcc[r.opd] = { name: r.opd, total: 0, done: 0, backlog: 0, late: 0, evaluable: 0, compliant: 0 };
      }
      const o = opdAcc[r.opd];
      o.total++;
      if (r.status === 'Done') o.done++;
      if (r.isBacklog) o.backlog++;
      if (r.durationDays !== null && !r.isPendingExcluded) {
        o.evaluable++;
        if (r.isLate) o.late++; else o.compliant++;
      }

      if (r.entryMonth >= 1 && r.entryMonth <= 12) {
        const m = monthly[r.entryMonth - 1];
        m.total++;
        if (r.status === 'Done') m.done++;
        else if (r.status === 'Rejected') m.rejected++;
        else if (r.status === 'On Progress') m.onProgress++;
        else if (r.status === 'Pending') m.pending++;
        else m.unmapped++;
        if (r.durationDays !== null && !r.isPendingExcluded) {
          m.evaluable++;
          if (r.isLate) m.late++; else m.compliant++;
        }
      }
    }

    const staffList = Object.keys(staffAcc).map(function (k) {
      const s = staffAcc[k];
      return {
        name: s.name,
        total: s.total,
        sharePct: total ? (s.total / total) * 100 : null,
        done: s.done, rejected: s.rejected, onProgress: s.onProgress, pending: s.pending, unmapped: s.unmapped,
        backlog: s.backlog,
        completionPct: s.total ? (s.done / s.total) * 100 : null,
        sopPct: s.evaluable ? (s.compliant / s.evaluable) * 100 : null,
        avgDuration: s.durCount ? s.durSum / s.durCount : null,
        evaluable: s.evaluable, compliant: s.compliant, late: s.late,
        doneLate: s.doneLate, activeLate: s.activeLate,
        unvalidated: s.unvalidated, pendingExcluded: s.pendingExcluded,
        jenisBreakdown: s.jenisBreakdown, opdBreakdown: s.opdBreakdown,
        monthlyTotal: s.monthlyTotal, monthlyLate: s.monthlyLate
      };
    }).sort(function (a, b) { return b.total - a.total; });

    const jenisList = Object.keys(jenisAcc).map(function (k) {
      const j = jenisAcc[k];
      j.sharePct = total ? (j.total / total) * 100 : null;
      j.sopPct = j.evaluable ? (j.compliant / j.evaluable) * 100 : null;
      return j;
    }).sort(function (a, b) { return b.total - a.total; });

    const opdList = Object.keys(opdAcc).map(function (k) {
      const o = opdAcc[k];
      o.sharePct = total ? (o.total / total) * 100 : null;
      o.sopPct = o.evaluable ? (o.compliant / o.evaluable) * 100 : null;
      return o;
    }).sort(function (a, b) { return b.total - a.total; });

    lateRecords.sort(function (a, b) {
      if (a.isBacklog !== b.isBacklog) return a.isBacklog ? -1 : 1;
      return (b.durationDays || 0) - (a.durationDays || 0);
    });

    const totals = staffList.map(function (s) { return s.total; }).sort(function (a, b) { return a - b; });
    let medianLoad = 0;
    if (totals.length) {
      const mid = Math.floor(totals.length / 2);
      medianLoad = totals.length % 2 ? totals[mid] : (totals[mid - 1] + totals[mid]) / 2;
    }

    const anomalyCounts = {
      total: anomalies.length,
      duplikasi: 0, tanggal: 0, konsistensi_entitas: 0, kelengkapan: 0,
      high: 0, medium: 0, low: 0,
      byType: {}
    };
    anomalies.forEach(function (a) {
      if (anomalyCounts[a.category] !== undefined) anomalyCounts[a.category]++;
      if (anomalyCounts[a.severity] !== undefined) anomalyCounts[a.severity]++;
      anomalyCounts.byType[a.label] = (anomalyCounts.byType[a.label] || 0) + 1;
    });

    return {
      kpi: {
        total: total, done: done, rejected: rejected, onProgress: onProgress, pending: pending, unmapped: unmapped,
        backlog: onProgress + pending + unmapped,
        evaluable: evaluable, compliant: compliant, late: late,
        doneOntime: doneOntime, doneLate: doneLate, activeOntime: activeOntime, activeLate: activeLate,
        dueSoon: dueSoon, pendingExcluded: pendingExcluded, unvalidated: unvalidated,
        completionPct: total ? (done / total) * 100 : null,
        sopPct: evaluable ? (compliant / evaluable) * 100 : null,
        avgDuration: durCount ? durSum / durCount : null,
        avgPerStaff: staffList.length ? total / staffList.length : 0,
        dataQualityPct: total ? ((total - riskCount) / total) * 100 : null,
        rowsWithHighMedAnomaly: riskCount,
        medianLoad: medianLoad,
        maxLoad: totals.length ? totals[totals.length - 1] : 0,
        minLoad: totals.length ? totals[0] : 0,
        maxStaffName: staffList.length ? staffList[0].name : '—',
        staffCount: staffList.length,
        sopMaxDays: settings.sopMaxDays
      },
      staffList: staffList,
      jenisList: jenisList,
      opdList: opdList,
      monthly: monthly,
      lateRecords: lateRecords,
      anomalyCounts: anomalyCounts
    };
  }

  function updateNavBadges() {
    const sopBadge = el('nav-badge-sop');
    const auditBadge = el('nav-badge-audit');
    const lateActive = state.analytics ? state.analytics.kpi.activeLate : 0;
    const highMedAudit = state.analytics ? (state.analytics.anomalyCounts.high + state.analytics.anomalyCounts.medium) : 0;

    if (sopBadge) {
      sopBadge.textContent = String(lateActive);
      sopBadge.classList.toggle('hidden', lateActive === 0);
    }
    if (auditBadge) {
      auditBadge.textContent = String(highMedAudit);
      auditBadge.classList.toggle('hidden', highMedAudit === 0);
    }
  }

  function renderActiveFilterChips() {
    const wrap = el('active-filter-chips');
    if (!wrap) return;
    const items = [];
    if (state.filters.year !== 'all') items.push({ key: 'year', label: 'Tahun: ' + state.filters.year });
    if (state.filters.period !== 'all') items.push({ key: 'period', label: 'Periode: ' + formatPeriodLabel(state.filters.period) });
    if (state.filters.jenis !== 'all') items.push({ key: 'jenis', label: 'Jenis SK: ' + state.filters.jenis });
    if (state.filters.opd !== 'all') items.push({ key: 'opd', label: 'OPD: ' + state.filters.opd });
    if (state.filters.staff !== 'all') items.push({ key: 'staff', label: 'Staf: ' + state.filters.staff });

    if (!items.length) {
      wrap.innerHTML = '<span class="chip-muted">Menampilkan seluruh data (' + state.filteredRecords.length + ' baris SK)</span>';
    } else {
      wrap.innerHTML = items.map(function (it) {
        return '<span class="filter-chip">' + esc(it.label)
          + ' <button type="button" data-clear-filter="' + esc(it.key) + '" aria-label="Hapus filter">&times;</button></span>';
      }).join('') + '<span class="chip-muted">' + state.filteredRecords.length + ' baris cocok</span>';
    }

    const repBadge = el('report-active-filter-badge');
    if (repBadge) {
      repBadge.textContent = items.length ? items.map(function (x) { return x.label; }).join(' • ') : 'Semua Periode & Data';
    }
  }

  // =========================================================================
  // E. VIEW 1 — DASHBOARD
  // =========================================================================

  function renderDashboardView() {
    const a = state.analytics;
    const k = a.kpi;
    const settings = state.payload.settings;

    // Peringatan anomali / data belum tervalidasi
    const banner = el('dashboard-data-banner');
    if (banner) {
      const notes = [];
      if (k.unvalidated > 0) notes.push('<b>' + k.unvalidated + ' SK</b> belum memiliki tanggal valid sehingga dikecualikan dari perhitungan SOP.');
      if (a.anomalyCounts.duplikasi > 0) notes.push('Terdeteksi <b>' + a.anomalyCounts.duplikasi + ' indikasi duplikasi</b> data.');
      if (k.unmapped > 0) notes.push('<b>' + k.unmapped + ' baris</b> berstatus PROSES belum terklasifikasi.');
      if (notes.length) {
        banner.classList.remove('hidden');
        banner.innerHTML = '<i data-lucide="alert-circle"></i><div class="alert-body">'
          + notes.join(' ') + ' <button type="button" class="link-btn" data-goto-view="audit">Tinjau di Audit &amp; Anomali</button></div>';
      } else {
        banner.classList.add('hidden');
      }
    }

    setText('kpi-total', formatInt(k.total));
    setText('kpi-total-sub', k.unvalidated > 0 ? k.unvalidated + ' baris perlu validasi tanggal' : 'Seluruh baris memiliki tanggal valid');
    setText('kpi-completion', fmtPct(k.completionPct));
    setText('kpi-completion-sub', k.done + ' selesai (Done) • ' + k.rejected + ' ditolak');
    setText('kpi-sop-compliance', fmtPct(k.sopPct));
    setText('kpi-sop-sub', k.compliant + ' dari ' + k.evaluable + ' terukur (≤ ' + settings.sopMaxDays + ' HK)');
    setText('kpi-avg-duration', k.avgDuration !== null ? fmtNum(k.avgDuration) + ' HK' : '—');
    setText('kpi-avg-sub', settings.holidays.length + ' hari libur resmi dikecualikan');
    setText('kpi-late', formatInt(k.late));
    setText('kpi-late-sub', k.doneLate + ' selesai terlambat • ' + k.activeLate + ' aktif');
    setText('kpi-backlog', formatInt(k.backlog));
    setText('kpi-backlog-sub', k.onProgress + ' progres • ' + k.pending + ' pending');
    setText('kpi-staff-count', formatInt(k.staffCount));
    setText('kpi-staff-sub', 'Rata-rata ' + fmtNum(k.avgPerStaff) + ' SK / staf');
    setText('kpi-data-quality', fmtPct(k.dataQualityPct));
    setText('kpi-quality-sub', a.anomalyCounts.total + ' temuan (' + a.anomalyCounts.high + ' prioritas tinggi)');

    // Chart 1: Tren Bulanan + Rasio Kepatuhan SOP
    renderChart('chart-dash-trend', {
      type: 'bar',
      data: {
        labels: a.monthly.map(function (m) { return m.short; }),
        datasets: [
          {
            label: 'Selesai (Done)',
            data: a.monthly.map(function (m) { return m.done; }),
            backgroundColor: COLORS.done,
            borderRadius: 4,
            stack: 'vol',
            yAxisID: 'y'
          },
          {
            label: 'On Progress',
            data: a.monthly.map(function (m) { return m.onProgress; }),
            backgroundColor: COLORS.onProgress,
            stack: 'vol',
            yAxisID: 'y'
          },
          {
            label: 'Pending',
            data: a.monthly.map(function (m) { return m.pending; }),
            backgroundColor: COLORS.pending,
            stack: 'vol',
            yAxisID: 'y'
          },
          {
            label: 'Rejected',
            data: a.monthly.map(function (m) { return m.rejected; }),
            backgroundColor: COLORS.rejected,
            stack: 'vol',
            yAxisID: 'y'
          },
          {
            type: 'line',
            label: 'Kepatuhan SOP (%)',
            data: a.monthly.map(function (m) { return m.evaluable ? Number(((m.compliant / m.evaluable) * 100).toFixed(1)) : null; }),
            borderColor: COLORS.navy,
            backgroundColor: COLORS.navy,
            borderWidth: 2.5,
            pointRadius: 3.5,
            spanGaps: true,
            tension: 0.25,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          x: { grid: { display: false } },
          y: { beginAtZero: true, stacked: true, ticks: { precision: 0 }, title: { display: true, text: 'Jumlah SK', font: { size: 11 } } },
          y1: { beginAtZero: true, max: 100, position: 'right', grid: { drawOnChartArea: false }, ticks: { callback: function (v) { return v + '%'; } } }
        }
      }
    });

    // Chart 2: Distribusi Status Doughnut
    const statusItems = [
      { label: 'Done', count: k.done, color: COLORS.done },
      { label: 'On Progress', count: k.onProgress, color: COLORS.onProgress },
      { label: 'Pending', count: k.pending, color: COLORS.pending },
      { label: 'Rejected', count: k.rejected, color: COLORS.rejected }
    ];
    if (k.unmapped > 0) statusItems.push({ label: 'Belum Terklasifikasi', count: k.unmapped, color: COLORS.unmapped });

    renderChart('chart-dash-status', {
      type: 'doughnut',
      data: {
        labels: statusItems.map(function (x) { return x.label; }),
        datasets: [{
          data: statusItems.map(function (x) { return x.count; }),
          backgroundColor: statusItems.map(function (x) { return x.color; }),
          borderWidth: 2,
          borderColor: '#FFFFFF'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '64%',
        plugins: { legend: { display: false } }
      }
    });

    const legWrap = el('dash-status-legend');
    if (legWrap) {
      legWrap.innerHTML = statusItems.map(function (it) {
        const pct = k.total ? ((it.count / k.total) * 100).toFixed(1).replace('.', ',') + '%' : '0%';
        return '<div class="legend-item">'
          + '<span class="legend-dot" style="background:' + it.color + ';"></span>'
          + '<span class="legend-name">' + esc(it.label) + '</span>'
          + '<strong class="mono">' + it.count + ' <small>(' + pct + ')</small></strong></div>';
      }).join('');
    }

    // Chart 3: Jenis SK
    const topJenis = a.jenisList.slice(0, 8);
    renderChart('chart-dash-jenis', {
      type: 'bar',
      data: {
        labels: topJenis.map(function (x) { return truncate(x.name, 26); }),
        datasets: [{
          label: 'Jumlah SK',
          data: topJenis.map(function (x) { return x.total; }),
          backgroundColor: COLORS.navy,
          borderRadius: 4
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } }
      }
    });

    // Chart 4: Top 10 OPD
    const topOpd = a.opdList.slice(0, 10);
    renderChart('chart-dash-opd', {
      type: 'bar',
      data: {
        labels: topOpd.map(function (x) { return truncate(x.name, 28); }),
        datasets: [{
          label: 'Jumlah SK',
          data: topOpd.map(function (x) { return x.total; }),
          backgroundColor: COLORS.teal,
          borderRadius: 4
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } }
      }
    });

    // Chart 5: Perbandingan Beban & Keterlambatan Antarstaf (Drill-down)
    const staffs = a.staffList.slice(0, 15);
    renderChart('chart-dash-staff', {
      type: 'bar',
      data: {
        labels: staffs.map(function (s) { return truncate(s.name, 24); }),
        datasets: [
          { label: 'Total SK', data: staffs.map(function (s) { return s.total; }), backgroundColor: COLORS.navy, borderRadius: 4 },
          { label: 'Backlog Aktif', data: staffs.map(function (s) { return s.backlog; }), backgroundColor: COLORS.pending, borderRadius: 4 },
          { label: 'Terlambat SOP', data: staffs.map(function (s) { return s.late; }), backgroundColor: COLORS.late, borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        onClick: function (_evt, elements) {
          if (elements && elements.length > 0) {
            const idx = elements[0].index;
            if (staffs[idx]) {
              state.individual.selectedStaff = staffs[idx].name;
              switchView('individual');
            }
          }
        },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { precision: 0 } } }
      }
    });

    // Tabel Ringkas: Prioritas Keterlambatan SOP
    const lateWrap = el('dash-priority-late');
    if (lateWrap) {
      const topLate = a.lateRecords.slice(0, 6);
      if (!topLate.length) {
        lateWrap.innerHTML = '<div class="empty-inline">Tidak ada pekerjaan terlambat pada filter ini.</div>';
      } else {
        lateWrap.innerHTML = '<table class="data-table compact"><thead><tr>'
          + '<th>Judul Keputusan</th><th>Staf</th><th class="text-right">HK</th><th>Status</th><th></th></tr></thead><tbody>'
          + topLate.map(function (r) {
            return '<tr>'
              + '<td><strong>' + esc(truncate(r.judul || r.no || '(Tanpa Judul)', 42)) + '</strong><br><small class="muted">' + esc(r.opd) + '</small></td>'
              + '<td>' + esc(truncate(r.penanggungJawab, 20)) + '</td>'
              + '<td class="text-right mono text-danger"><strong>' + r.durationDays + '</strong></td>'
              + '<td>' + renderSopBadge(r) + '</td>'
              + '<td class="text-center"><button type="button" class="btn-icon" data-detail-row="' + r.rowNumber + '" title="Detail"><i data-lucide="eye"></i></button></td>'
              + '</tr>';
          }).join('') + '</tbody></table>';
      }
    }

    // Tabel Ringkas: Sorotan Audit
    const audWrap = el('dash-recent-audit');
    if (audWrap) {
      const topAud = state.filteredAnomalies.filter(function (x) { return x.severity === 'high' || x.severity === 'medium'; }).slice(0, 6);
      if (!topAud.length) {
        audWrap.innerHTML = '<div class="empty-inline">Tidak ada temuan audit prioritas tinggi/sedang pada filter ini.</div>';
      } else {
        audWrap.innerHTML = '<table class="data-table compact"><thead><tr>'
          + '<th>Prioritas</th><th>Temuan</th><th>Baris</th><th></th></tr></thead><tbody>'
          + topAud.map(function (f) {
            return '<tr>'
              + '<td>' + renderSeverityBadge(f.severity) + '</td>'
              + '<td><strong>' + esc(f.label) + '</strong><br><small class="muted">' + esc(truncate(f.description, 60)) + '</small></td>'
              + '<td class="mono">' + esc(f.rowNumbers.slice(0, 3).join(', ')) + (f.rowNumbers.length > 3 ? '…' : '') + '</td>'
              + '<td class="text-center"><button type="button" class="btn-icon" data-audit-id="' + esc(f.id) + '" title="Tinjau"><i data-lucide="external-link"></i></button></td>'
              + '</tr>';
          }).join('') + '</tbody></table>';
      }
    }
  }

  // =========================================================================
  // F. VIEW 2 — DATABASE PEKERJAAN (READ-ONLY)
  // =========================================================================

  function renderDatabaseView() {
    renderDatabaseTable();
  }

  function getFilteredDatabaseRows() {
    const q = state.db.search;
    const st = state.db.status;
    const flag = state.db.flag;

    let rows = state.filteredRecords.filter(function (r) {
      if (st !== 'all' && r.status !== st) return false;
      if (flag === 'late' && !r.isLate) return false;
      if (flag === 'ontime' && r.sopStatus !== 'ON_TIME') return false;
      if (flag === 'due_soon' && !r.isDueSoon) return false;
      if (flag === 'anomaly' && r.anomalyCount === 0) return false;
      if (q) {
        const hay = (r.no + ' ' + r.judul + ' ' + r.opd + ' ' + r.jenisSk + ' ' + r.penerima + ' ' + r.keterangan + ' ' + r.penanggungJawab + ' ' + r.prosesRaw).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    const key = state.db.sortKey;
    const dir = state.db.sortDir === 'desc' ? -1 : 1;
    rows = rows.slice().sort(function (a, b) {
      if (key === 'rowNumber' || key === 'durationDays') {
        const va = a[key] === null || a[key] === undefined ? -999999 : Number(a[key]);
        const vb = b[key] === null || b[key] === undefined ? -999999 : Number(b[key]);
        return (va - vb) * dir;
      }
      if (key === 'tglMasuk') {
        return String(a.tglMasukIso || '').localeCompare(String(b.tglMasukIso || '')) * dir;
      }
      if (key === 'tglKeluar') {
        return String(a.tglKeluarIso || '').localeCompare(String(b.tglKeluarIso || '')) * dir;
      }
      return String(a[key] || '').localeCompare(String(b[key] || ''), 'id', { sensitivity: 'base' }) * dir;
    });
    return rows;
  }

  function renderDatabaseTable() {
    const tbody = el('db-table-body');
    const info = el('db-result-info');
    const pagWrap = el('db-pagination');
    if (!tbody) return;

    // Tandai kolom sortir aktif
    document.querySelectorAll('#db-table th.sortable').forEach(function (th) {
      const k = th.getAttribute('data-sort');
      th.classList.remove('sort-asc', 'sort-desc');
      if (k === state.db.sortKey) {
        th.classList.add(state.db.sortDir === 'desc' ? 'sort-desc' : 'sort-asc');
      }
    });

    const rows = getFilteredDatabaseRows();
    const total = rows.length;
    const ps = state.db.pageSize;
    const totalPages = Math.max(1, Math.ceil(total / ps));
    if (state.db.page > totalPages) state.db.page = totalPages;

    const start = (state.db.page - 1) * ps;
    const pageRows = rows.slice(start, start + ps);

    if (info) {
      info.innerHTML = 'Menampilkan <strong>' + (total ? start + 1 : 0) + '–' + Math.min(start + ps, total) + '</strong> dari <strong>' + formatInt(total) + '</strong> baris SK'
        + (state.payload ? ' (Sheet: ' + esc(state.payload.meta.sheetName) + ')' : '');
    }

    if (!pageRows.length) {
      tbody.innerHTML = '<tr><td colspan="12" class="table-empty">Tidak ada data pekerjaan yang cocok dengan filter atau kata kunci pencarian.</td></tr>';
    } else {
      tbody.innerHTML = pageRows.map(function (r) {
        const anomalyMark = r.anomalyCount > 0
          ? ' <span class="badge-dot ' + esc(r.anomalySeverity) + '" title="' + r.anomalyCount + ' temuan audit"></span>'
          : '';
        return '<tr>'
          + '<td class="mono muted">' + r.rowNumber + anomalyMark + '</td>'
          + '<td class="mono">' + esc(r.no || '-') + '</td>'
          + '<td><div class="cell-title" title="' + esc(r.judul) + '">' + esc(truncate(r.judul || '(Judul Kosong)', 65)) + '</div>'
          + (r.penerima ? '<small class="muted">Penerima: ' + esc(truncate(r.penerima, 36)) + '</small>' : '') + '</td>'
          + '<td>' + esc(truncate(r.opd, 30)) + '</td>'
          + '<td><span class="chip-soft">' + esc(truncate(r.jenisSk, 22)) + '</span></td>'
          + '<td class="mono nowrap">' + esc(r.tglMasuk || '-') + '</td>'
          + '<td class="mono nowrap">' + esc(r.tglKeluar || '-') + '</td>'
          + '<td>' + renderStatusBadge(r.status) + (r.prosesRaw && r.prosesRaw.toLowerCase() !== r.status.toLowerCase() ? '<div class="cell-sub">' + esc(truncate(r.prosesRaw, 22)) + '</div>' : '') + '</td>'
          + '<td><button type="button" class="link-btn" data-select-staff="' + esc(r.penanggungJawab) + '">' + esc(truncate(r.penanggungJawab, 24)) + '</button></td>'
          + '<td class="text-right mono"><strong>' + (r.durationDays !== null ? r.durationDays : '—') + '</strong></td>'
          + '<td>' + renderSopBadge(r) + '</td>'
          + '<td class="text-center"><button type="button" class="btn-icon" data-detail-row="' + r.rowNumber + '" title="Lihat Detail"><i data-lucide="eye"></i></button></td>'
          + '</tr>';
      }).join('');
    }

    if (pagWrap) {
      pagWrap.innerHTML = ''
        + '<span class="muted">Halaman ' + state.db.page + ' dari ' + totalPages + '</span>'
        + '<div class="pag-btns">'
        + '<button type="button" class="btn btn-outline btn-sm" data-db-page="1" ' + (state.db.page <= 1 ? 'disabled' : '') + '>&laquo;</button>'
        + '<button type="button" class="btn btn-outline btn-sm" data-db-page="' + (state.db.page - 1) + '" ' + (state.db.page <= 1 ? 'disabled' : '') + '>Sebelumnya</button>'
        + '<button type="button" class="btn btn-outline btn-sm" data-db-page="' + (state.db.page + 1) + '" ' + (state.db.page >= totalPages ? 'disabled' : '') + '>Berikutnya</button>'
        + '<button type="button" class="btn btn-outline btn-sm" data-db-page="' + totalPages + '" ' + (state.db.page >= totalPages ? 'disabled' : '') + '>&raquo;</button>'
        + '</div>';
    }
    refreshIcons();
  }

  // =========================================================================
  // G. VIEW 3 — ANALISIS BEBAN KERJA
  // =========================================================================

  function renderWorkloadView() {
    const a = state.analytics;
    const k = a.kpi;

    setText('wl-total', formatInt(k.total));
    setText('wl-median', fmtNum(k.medianLoad));
    setText('wl-max', formatInt(k.maxLoad));
    setText('wl-max-name', k.maxStaffName);
    setText('wl-imbalance', k.minLoad > 0 ? fmtNum(k.maxLoad / k.minLoad) + '×' : (k.staffCount > 1 ? '∞' : '—'));
    setText('wl-backlog', formatInt(k.backlog));

    // Stacked bar komposisi staf
    const staffs = a.staffList.slice(0, 15);
    renderChart('chart-wl-staff-stack', {
      type: 'bar',
      data: {
        labels: staffs.map(function (s) { return truncate(s.name, 22); }),
        datasets: [
          { label: 'Done', data: staffs.map(function (s) { return s.done; }), backgroundColor: COLORS.done },
          { label: 'On Progress', data: staffs.map(function (s) { return s.onProgress; }), backgroundColor: COLORS.onProgress },
          { label: 'Pending', data: staffs.map(function (s) { return s.pending; }), backgroundColor: COLORS.pending },
          { label: 'Rejected', data: staffs.map(function (s) { return s.rejected; }), backgroundColor: COLORS.rejected }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        onClick: function (_evt, elements) {
          if (elements && elements.length > 0 && staffs[elements[0].index]) {
            state.individual.selectedStaff = staffs[elements[0].index].name;
            switchView('individual');
          }
        },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }
        }
      }
    });

    // Doughnut jenis SK
    const jTop = a.jenisList.slice(0, 8);
    const otherTotal = a.jenisList.slice(8).reduce(function (acc, x) { return acc + x.total; }, 0);
    const jLabels = jTop.map(function (x) { return truncate(x.name, 24); });
    const jData = jTop.map(function (x) { return x.total; });
    if (otherTotal > 0) { jLabels.push('Lainnya'); jData.push(otherTotal); }

    renderChart('chart-wl-jenis', {
      type: 'doughnut',
      data: {
        labels: jLabels,
        datasets: [{ data: jData, backgroundColor: COLORS.series, borderWidth: 2, borderColor: '#fff' }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '52%',
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } }
      }
    });

    // Tabel perbandingan staf
    const staffWrap = el('wl-staff-table');
    if (staffWrap) {
      if (!a.staffList.length) {
        staffWrap.innerHTML = '<div class="empty-inline">Belum ada data staf pada filter ini.</div>';
      } else {
        staffWrap.innerHTML = '<table class="data-table"><thead><tr>'
          + '<th>Penanggung Jawab</th><th class="text-right">Total</th><th style="min-width:130px;">Proporsi Beban</th>'
          + '<th class="text-right">Done</th><th class="text-right">Progres</th><th class="text-right">Pending</th>'
          + '<th class="text-right">Rejected</th><th class="text-right">Backlog</th><th class="text-right">Terlambat</th>'
          + '<th class="text-right">Avg HK</th><th class="text-right">Selesai %</th><th class="text-right">SOP %</th><th class="text-center">Aksi</th>'
          + '</tr></thead><tbody>'
          + a.staffList.map(function (s) {
            const barW = k.maxLoad ? Math.max(4, Math.round((s.total / k.maxLoad) * 100)) : 0;
            return '<tr>'
              + '<td><strong>' + esc(s.name) + '</strong></td>'
              + '<td class="text-right mono"><strong>' + s.total + '</strong></td>'
              + '<td><div class="bar-label mono">' + fmtPct(s.sharePct) + '</div><div class="mini-bar"><span style="width:' + barW + '%;background:#0D9488;"></span></div></td>'
              + '<td class="text-right mono text-success">' + s.done + '</td>'
              + '<td class="text-right mono text-blue">' + s.onProgress + '</td>'
              + '<td class="text-right mono text-warning">' + s.pending + '</td>'
              + '<td class="text-right mono text-danger">' + s.rejected + '</td>'
              + '<td class="text-right mono"><strong>' + s.backlog + '</strong></td>'
              + '<td class="text-right mono ' + (s.late > 0 ? 'text-danger' : 'text-success') + '"><strong>' + s.late + '</strong></td>'
              + '<td class="text-right mono">' + (s.avgDuration !== null ? fmtNum(s.avgDuration) : '—') + '</td>'
              + '<td class="text-right mono">' + fmtPct(s.completionPct) + '</td>'
              + '<td class="text-right mono">' + renderSopPctChip(s.sopPct) + '</td>'
              + '<td class="text-center"><button type="button" class="btn btn-outline btn-xs" data-select-staff="' + esc(s.name) + '">Profil</button></td>'
              + '</tr>';
          }).join('') + '</tbody></table>';
      }
    }

    // Matriks Staf x Jenis SK (maks 10 jenis teratas)
    const matWrap = el('wl-matrix-table');
    if (matWrap) {
      const topJ = a.jenisList.slice(0, 10).map(function (j) { return j.name; });
      if (!a.staffList.length || !topJ.length) {
        matWrap.innerHTML = '<div class="empty-inline">Tidak cukup data untuk membentuk matriks Staf × Jenis SK.</div>';
      } else {
        let maxCell = 1;
        a.staffList.forEach(function (s) {
          topJ.forEach(function (jn) {
            if ((s.jenisBreakdown[jn] || 0) > maxCell) maxCell = s.jenisBreakdown[jn];
          });
        });

        matWrap.innerHTML = '<table class="data-table matrix-table"><thead><tr><th>Penanggung Jawab</th>'
          + topJ.map(function (jn) { return '<th class="text-center">' + esc(truncate(jn, 18)) + '</th>'; }).join('')
          + '<th class="text-right">Total</th></tr></thead><tbody>'
          + a.staffList.map(function (s) {
            return '<tr><td><strong>' + esc(s.name) + '</strong></td>'
              + topJ.map(function (jn) {
                const v = s.jenisBreakdown[jn] || 0;
                const alpha = v > 0 ? Math.min(0.85, 0.14 + (v / maxCell) * 0.68).toFixed(2) : 0;
                const txtCol = v / maxCell > 0.55 ? '#FFFFFF' : '#142B4A';
                return '<td class="text-center mono" style="'
                  + (v > 0 ? 'background:rgba(13,148,136,' + alpha + ');color:' + txtCol + ';font-weight:700;' : 'color:#94A3B8;')
                  + '">' + v + '</td>';
              }).join('')
              + '<td class="text-right mono"><strong>' + s.total + '</strong></td></tr>';
          }).join('') + '</tbody></table>';
      }
    }

    renderWorkloadOpdTable();
  }

  function renderWorkloadOpdTable() {
    const wrap = el('wl-opd-table');
    if (!wrap || !state.analytics) return;
    const q = state.workload.opdSearch;
    const rows = state.analytics.opdList.filter(function (o) {
      return !q || o.name.toLowerCase().indexOf(q) !== -1;
    });
    if (!rows.length) {
      wrap.innerHTML = '<div class="empty-inline">Tidak ada Perangkat Daerah yang cocok.</div>';
      return;
    }
    const maxOpd = state.analytics.opdList[0] ? state.analytics.opdList[0].total : 1;
    wrap.innerHTML = '<table class="data-table"><thead><tr>'
      + '<th>#</th><th>Perangkat Daerah</th><th style="min-width:160px;">Volume</th>'
      + '<th class="text-right">Porsi</th><th class="text-right">Done</th><th class="text-right">Backlog</th>'
      + '<th class="text-right">Terlambat</th><th class="text-right">SOP %</th></tr></thead><tbody>'
      + rows.map(function (o, idx) {
        const w = maxOpd ? Math.max(3, Math.round((o.total / maxOpd) * 100)) : 0;
        return '<tr>'
          + '<td class="mono muted">' + (idx + 1) + '</td>'
          + '<td><strong>' + esc(o.name) + '</strong></td>'
          + '<td><div class="inline-bar"><strong class="mono">' + o.total + '</strong><div class="mini-bar"><span style="width:' + w + '%;background:#142B4A;"></span></div></div></td>'
          + '<td class="text-right mono">' + fmtPct(o.sharePct) + '</td>'
          + '<td class="text-right mono text-success">' + o.done + '</td>'
          + '<td class="text-right mono text-warning">' + o.backlog + '</td>'
          + '<td class="text-right mono ' + (o.late > 0 ? 'text-danger' : '') + '">' + o.late + '</td>'
          + '<td class="text-right mono">' + renderSopPctChip(o.sopPct) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  // =========================================================================
  // H. VIEW 4 — MONITORING SOP
  // =========================================================================

  function renderSopView() {
    const k = state.analytics.kpi;
    const s = state.payload.settings;

    const banner = el('sop-policy-banner');
    if (banner) {
      const pendingDesc = s.pendingPolicy === 'exclude_from_breach'
        ? 'Status <strong>Pending</strong> saat ini <strong>dikecualikan sementara</strong> dari keterlambatan sesuai dasar aturan: <em>"' + esc(s.pendingRuleBasis) + '"</em>.'
        : 'Status <strong>Pending tetap dihitung</strong> dalam durasi SOP (tidak menghentikan waktu otomatis tanpa dasar aturan tertulis).';
      banner.innerHTML = '<i data-lucide="scale"></i><div class="alert-body">'
        + 'Batas SOP aktif: <strong>' + s.sopMaxDays + ' hari kerja efektif</strong> ('
        + (s.countMode === 'inclusive' ? 'inklusif hari masuk' : 'H+N / selisih hari kerja')
        + '), mengecualikan Sabtu, Minggu, dan <strong>' + s.holidays.length + ' hari libur resmi</strong>. ' + pendingDesc + '</div>';
    }

    setText('sop-done-ontime', formatInt(k.doneOntime));
    setText('sop-done-late', formatInt(k.doneLate));
    setText('sop-active-ontime', formatInt(k.activeOntime));
    setText('sop-duesoon-sub', k.dueSoon + ' mendekati batas SOP');
    setText('sop-active-late', formatInt(k.activeLate));
    setText('sop-pending-note', k.pending + ' SK' + (k.pendingExcluded > 0 ? ' (' + k.pendingExcluded + ' dikecualikan)' : ' (waktu tetap berjalan)'));
    setText('sop-unvalidated', k.unvalidated + ' SK');

    renderSopCharts();
    renderSopTable();
  }

  function renderSopCharts() {
    const a = state.analytics;
    renderChart('chart-sop-trend', {
      type: 'line',
      data: {
        labels: a.monthly.map(function (m) { return m.short; }),
        datasets: [
          {
            label: 'Kepatuhan SOP (%)',
            data: a.monthly.map(function (m) { return m.evaluable ? Number(((m.compliant / m.evaluable) * 100).toFixed(1)) : null; }),
            borderColor: COLORS.teal,
            backgroundColor: COLORS.tealSoft,
            borderWidth: 2.5,
            fill: true,
            tension: 0.25,
            spanGaps: true
          },
          {
            label: 'Target 90%',
            data: a.monthly.map(function () { return 90; }),
            borderColor: COLORS.slate,
            borderDash: [5, 5],
            borderWidth: 1.5,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          y: { beginAtZero: true, max: 100, ticks: { callback: function (v) { return v + '%'; } } },
          x: { grid: { display: false } }
        }
      }
    });

    const list = state.sop.chartMode === 'staff' ? a.staffList.slice(0, 12) : a.jenisList.slice(0, 12);
    renderChart('chart-sop-breakdown', {
      type: 'bar',
      data: {
        labels: list.map(function (x) { return truncate(x.name, 22); }),
        datasets: [{
          label: 'Kepatuhan SOP (%)',
          data: list.map(function (x) { return x.sopPct !== null ? Number(x.sopPct.toFixed(1)) : 0; }),
          backgroundColor: list.map(function (x) {
            if (x.sopPct === null) return COLORS.slateLight;
            return x.sopPct >= 85 ? COLORS.done : (x.sopPct >= 65 ? COLORS.pending : COLORS.rejected);
          }),
          borderRadius: 4
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true, max: 100, ticks: { callback: function (v) { return v + '%'; } } },
          y: { grid: { display: false } }
        }
      }
    });
  }

  function getSopTabRecords() {
    const tab = state.sop.tab;
    const q = state.sop.search;
    return state.filteredRecords.filter(function (r) {
      let matchTab = false;
      if (tab === 'overdue_active') matchTab = r.sopStatus === 'LATE_ACTIVE';
      else if (tab === 'due_soon') matchTab = r.isDueSoon;
      else if (tab === 'done_late') matchTab = r.sopStatus === 'LATE_DONE';
      else if (tab === 'pending_watch') matchTab = r.status === 'Pending';
      else if (tab === 'unvalidated') matchTab = r.durationDays === null;

      if (!matchTab) return false;
      if (q) {
        const hay = (r.no + ' ' + r.judul + ' ' + r.opd + ' ' + r.jenisSk + ' ' + r.penanggungJawab).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function (a, b) {
      return (b.durationDays || -1) - (a.durationDays || -1);
    });
  }

  function renderSopTable() {
    const tbody = el('sop-table-body');
    if (!tbody) return;
    const rows = getSopTabRecords();
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="table-empty">Tidak ada data pekerjaan pada kategori tab ini.</td></tr>';
      return;
    }
    tbody.innerHTML = rows.slice(0, 150).map(function (r) {
      return '<tr>'
        + '<td class="mono muted">' + r.rowNumber + '</td>'
        + '<td class="mono">' + esc(r.no || '-') + '</td>'
        + '<td><div class="cell-title">' + esc(truncate(r.judul || '(Kosong)', 54)) + '</div></td>'
        + '<td>' + esc(truncate(r.opd, 26)) + '<div class="cell-sub">' + esc(truncate(r.jenisSk, 24)) + '</div></td>'
        + '<td class="mono nowrap">' + esc(r.tglMasuk || '-') + ' &rarr; ' + esc(r.tglKeluar || '<em>aktif</em>') + '</td>'
        + '<td><button type="button" class="link-btn" data-select-staff="' + esc(r.penanggungJawab) + '">' + esc(truncate(r.penanggungJawab, 22)) + '</button></td>'
        + '<td>' + renderStatusBadge(r.status) + '</td>'
        + '<td class="text-right mono ' + (r.isLate ? 'text-danger' : '') + '"><strong>' + (r.durationDays !== null ? r.durationDays + ' HK' : '—') + '</strong></td>'
        + '<td>' + renderSopBadge(r) + '</td>'
        + '<td class="text-center"><button type="button" class="btn-icon" data-detail-row="' + r.rowNumber + '"><i data-lucide="eye"></i></button></td>'
        + '</tr>';
    }).join('');
    refreshIcons();
  }

  // =========================================================================
  // I. VIEW 5 — EVALUASI INDIVIDU
  // =========================================================================

  function renderIndividualView() {
    const staffList = state.analytics.staffList;
    const pillWrap = el('ind-staff-selector');
    const emptyEl = el('ind-empty-state');
    const contentEl = el('ind-profile-content');

    if (pillWrap) {
      pillWrap.innerHTML = staffList.map(function (s) {
        const active = s.name === state.individual.selectedStaff ? 'active' : '';
        return '<button type="button" class="staff-pill ' + active + '" data-select-staff="' + esc(s.name) + '">'
          + esc(s.name) + ' <span class="pill-count">' + s.total + '</span></button>';
      }).join('');
    }

    const sel = el('ind-staff-select');
    if (sel && sel.value !== state.individual.selectedStaff) {
      sel.value = state.individual.selectedStaff;
    }

    const sp = staffList.find(function (s) { return s.name === state.individual.selectedStaff; });
    if (!sp) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (contentEl) contentEl.classList.add('hidden');
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');
    if (contentEl) contentEl.classList.remove('hidden');

    const k = state.analytics.kpi;
    const initials = sp.name.replace(/[^\w\s]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('') || 'ST';
    const rank = staffList.findIndex(function (s) { return s.name === sp.name; }) + 1;

    const hero = el('ind-profile-header');
    if (hero) {
      hero.innerHTML = '<div class="profile-avatar">' + esc(initials) + '</div>'
        + '<div class="profile-info">'
        + '<h2>' + esc(sp.name) + '</h2>'
        + '<p>Peringkat volume #' + rank + ' dari ' + staffList.length + ' staf • Pangsa beban ' + fmtPct(sp.sharePct)
        + ' • ' + sp.done + ' Done, ' + sp.onProgress + ' On Progress, ' + sp.pending + ' Pending, ' + sp.rejected + ' Rejected</p>'
        + '</div>'
        + '<div class="profile-badge-group">'
        + '<span class="profile-stat-chip">SOP Terukur: <strong>' + sp.evaluable + '/' + sp.total + '</strong></span>'
        + (sp.unvalidated > 0 ? '<span class="profile-stat-chip warn">Validasi Tanggal: <strong>' + sp.unvalidated + '</strong></span>' : '')
        + '</div>';
    }

    setText('ind-kpi-total', formatInt(sp.total));
    setHtml('ind-delta-total', formatDelta(sp.total - k.avgPerStaff, 'SK', 'vs rata-rata tim (' + fmtNum(k.avgPerStaff) + ')', 'neutral'));

    setText('ind-kpi-completion', fmtPct(sp.completionPct));
    setHtml('ind-delta-completion', (sp.completionPct !== null && k.completionPct !== null)
      ? formatDelta(sp.completionPct - k.completionPct, 'pp', 'vs tim ' + fmtPct(k.completionPct), 'higherBetter')
      : '<span class="muted">Data belum mencukupi</span>');

    setText('ind-kpi-sop', fmtPct(sp.sopPct));
    setHtml('ind-delta-sop', (sp.sopPct !== null && k.sopPct !== null)
      ? formatDelta(sp.sopPct - k.sopPct, 'pp', 'vs tim ' + fmtPct(k.sopPct), 'higherBetter')
      : '<span class="muted">Data belum mencukupi</span>');

    setText('ind-kpi-avg', sp.avgDuration !== null ? fmtNum(sp.avgDuration) + ' HK' : '—');
    setHtml('ind-delta-avg', (sp.avgDuration !== null && k.avgDuration !== null)
      ? formatDelta(sp.avgDuration - k.avgDuration, 'HK', 'vs tim ' + fmtNum(k.avgDuration) + ' HK', 'lowerBetter')
      : '<span class="muted">Data belum mencukupi</span>');

    setText('ind-kpi-late', formatInt(sp.late));
    setHtml('ind-delta-late', '<span class="' + (sp.late > 0 ? 'text-danger' : 'text-success') + '">' + sp.doneLate + ' selesai, ' + sp.activeLate + ' aktif</span>');

    setText('ind-kpi-backlog', formatInt(sp.backlog));
    setHtml('ind-delta-backlog', '<span class="muted">' + sp.onProgress + ' progres • ' + sp.pending + ' pending</span>');

    // Chart 1: Benchmark vs Tim
    const maxDurScale = Math.max(k.sopMaxDays * 2, sp.avgDuration || 0, k.avgDuration || 0, 1);
    const staffSpeedIdx = sp.avgDuration !== null ? Math.max(0, 100 - (sp.avgDuration / maxDurScale) * 100) : 0;
    const teamSpeedIdx = k.avgDuration !== null ? Math.max(0, 100 - (k.avgDuration / maxDurScale) * 100) : 0;
    const staffLoadIdx = k.maxLoad ? (sp.total / k.maxLoad) * 100 : 0;
    const teamLoadIdx = k.maxLoad ? (k.avgPerStaff / k.maxLoad) * 100 : 0;

    renderChart('chart-ind-benchmark', {
      type: 'bar',
      data: {
        labels: ['Penyelesaian %', 'Kepatuhan SOP %', 'Indeks Kecepatan', 'Indeks Beban'],
        datasets: [
          {
            label: truncate(sp.name, 16),
            data: [
              round1(sp.completionPct || 0),
              round1(sp.sopPct || 0),
              round1(staffSpeedIdx),
              round1(staffLoadIdx)
            ],
            backgroundColor: COLORS.teal,
            borderRadius: 4
          },
          {
            label: 'Rata-rata Tim',
            data: [
              round1(k.completionPct || 0),
              round1(k.sopPct || 0),
              round1(teamSpeedIdx),
              round1(teamLoadIdx)
            ],
            backgroundColor: COLORS.navy,
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } },
        scales: { y: { beginAtZero: true, max: 100 }, x: { grid: { display: false } } }
      }
    });

    // Chart 2: Jenis SK staf
    const jEntries = Object.keys(sp.jenisBreakdown).map(function (key) {
      return { name: key, total: sp.jenisBreakdown[key] };
    }).sort(function (a, b) { return b.total - a.total; }).slice(0, 6);

    renderChart('chart-ind-jenis', {
      type: 'doughnut',
      data: {
        labels: jEntries.map(function (x) { return truncate(x.name, 22); }),
        datasets: [{ data: jEntries.map(function (x) { return x.total; }), backgroundColor: COLORS.series, borderWidth: 2, borderColor: '#fff' }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '54%',
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } }
      }
    });

    // Chart 3: Tren bulanan staf
    renderChart('chart-ind-trend', {
      type: 'bar',
      data: {
        labels: MONTH_SHORT,
        datasets: [
          { label: 'Total SK', data: sp.monthlyTotal, backgroundColor: COLORS.navy, borderRadius: 3 },
          { label: 'Terlambat', data: sp.monthlyLate, backgroundColor: COLORS.late, borderRadius: 3 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } }
      }
    });

    // Catatan Diagnostik Berbasis Data (faktual, tanpa penilaian subjektif)
    const insights = [];
    if (sp.total === 0) {
      insights.push({ tone: 'neutral', text: 'Data tidak mencukupi untuk analisis individu pada filter periode ini.' });
    } else {
      if (k.medianLoad > 0) {
        if (sp.total > k.medianLoad * 1.25) {
          insights.push({ tone: 'info', text: 'Volume pekerjaan staf (' + sp.total + ' SK) lebih tinggi ' + Math.round(((sp.total / k.medianLoad) - 1) * 100) + '% dibandingkan median tim (' + fmtNum(k.medianLoad) + ' SK).' });
        } else if (sp.total < k.medianLoad * 0.75) {
          insights.push({ tone: 'neutral', text: 'Volume pekerjaan staf (' + sp.total + ' SK) berada di bawah median tim (' + fmtNum(k.medianLoad) + ' SK).' });
        } else {
          insights.push({ tone: 'neutral', text: 'Volume pekerjaan staf (' + sp.total + ' SK) relatif seimbang dengan median tim (' + fmtNum(k.medianLoad) + ' SK).' });
        }
      }
      if (sp.sopPct === null) {
        insights.push({ tone: 'warn', text: 'Belum ada SK yang memiliki tanggal valid untuk pengukuran kepatuhan SOP.' });
      } else if (sp.sopPct >= (k.sopPct || 0)) {
        insights.push({ tone: 'good', text: 'Kepatuhan SOP sebesar ' + fmtPct(sp.sopPct) + ' (' + sp.compliant + ' dari ' + sp.evaluable + ' SK terukur), di atas atau setara rata-rata tim (' + fmtPct(k.sopPct) + ').' });
      } else {
        insights.push({ tone: 'warn', text: 'Kepatuhan SOP sebesar ' + fmtPct(sp.sopPct) + ' berada ' + fmtNum((k.sopPct || 0) - sp.sopPct) + ' poin persentase di bawah rata-rata tim (' + fmtPct(k.sopPct) + ').' });
      }
      if (sp.activeLate > 0) {
        insights.push({ tone: 'danger', text: 'Terdapat ' + sp.activeLate + ' pekerjaan aktif (backlog) yang saat ini telah melewati batas ' + k.sopMaxDays + ' hari kerja efektif.' });
      }
      if (sp.pending > 0) {
        insights.push({ tone: 'warn', text: 'Terdapat ' + sp.pending + ' pekerjaan berstatus Pending yang perlu dipantau tindak lanjutnya.' });
      }
      if (sp.unvalidated > 0) {
        insights.push({ tone: 'neutral', text: sp.unvalidated + ' SK memerlukan kelengkapan/perbaikan tanggal agar dapat dievaluasi penuh.' });
      }
    }
    const insWrap = el('ind-insights');
    if (insWrap) {
      insWrap.innerHTML = insights.map(function (it) {
        return '<li class="insight-item ' + it.tone + '"><span class="ins-dot"></span><span>' + esc(it.text) + '</span></li>';
      }).join('');
    }

    // Top OPD staf
    const opdWrap = el('ind-opd-list');
    if (opdWrap) {
      const opds = Object.keys(sp.opdBreakdown).map(function (key) {
        return { name: key, total: sp.opdBreakdown[key] };
      }).sort(function (a, b) { return b.total - a.total; }).slice(0, 7);
      const mx = opds.length ? opds[0].total : 1;
      opdWrap.innerHTML = opds.map(function (o) {
        const w = Math.max(5, Math.round((o.total / mx) * 100));
        return '<div class="rank-row"><div class="rank-meta"><span>' + esc(truncate(o.name, 34)) + '</span><strong class="mono">' + o.total + '</strong></div>'
          + '<div class="mini-bar"><span style="width:' + w + '%;background:#0D9488;"></span></div></div>';
      }).join('') || '<div class="empty-inline">Tidak ada data OPD.</div>';
    }

    renderIndividualHistoryTable();
  }

  function renderIndividualHistoryTable() {
    const wrap = el('ind-history-table');
    if (!wrap) return;
    const staffName = state.individual.selectedStaff;
    const q = state.individual.historySearch;
    const f = state.individual.historyFilter;

    const rows = state.filteredRecords.filter(function (r) {
      if (r.penanggungJawab !== staffName) return false;
      if (f === 'late' && !r.isLate) return false;
      else if (f === 'backlog' && !r.isBacklog) return false;
      else if (f !== 'all' && f !== 'late' && f !== 'backlog' && r.status !== f) return false;
      if (q) {
        const hay = (r.no + ' ' + r.judul + ' ' + r.opd + ' ' + r.jenisSk).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function (a, b) {
      return String(b.tglMasukIso || '').localeCompare(String(a.tglMasukIso || ''));
    });

    if (!rows.length) {
      wrap.innerHTML = '<div class="empty-inline">Tidak ada riwayat SK yang cocok dengan filter.</div>';
      return;
    }

    wrap.innerHTML = '<table class="data-table"><thead><tr>'
      + '<th>NO.</th><th>Judul Keputusan</th><th>OPD / Jenis SK</th><th>Masuk &rarr; Keluar</th>'
      + '<th>Status</th><th class="text-right">Durasi</th><th>SOP</th><th class="text-center">Detail</th></tr></thead><tbody>'
      + rows.slice(0, 120).map(function (r) {
        return '<tr>'
          + '<td class="mono">' + esc(r.no || '-') + '</td>'
          + '<td><div class="cell-title">' + esc(truncate(r.judul || '-', 54)) + '</div></td>'
          + '<td>' + esc(truncate(r.opd, 26)) + '<div class="cell-sub">' + esc(truncate(r.jenisSk, 22)) + '</div></td>'
          + '<td class="mono nowrap">' + esc(r.tglMasuk || '-') + ' &rarr; ' + esc(r.tglKeluar || 'aktif') + '</td>'
          + '<td>' + renderStatusBadge(r.status) + '</td>'
          + '<td class="text-right mono">' + (r.durationDays !== null ? r.durationDays + ' HK' : '—') + '</td>'
          + '<td>' + renderSopBadge(r) + '</td>'
          + '<td class="text-center"><button type="button" class="btn-icon" data-detail-row="' + r.rowNumber + '"><i data-lucide="eye"></i></button></td>'
          + '</tr>';
      }).join('') + '</tbody></table>';
    refreshIcons();
  }

  // =========================================================================
  // J. VIEW 6 — AUDIT & ANOMALI OTOMATIS
  // =========================================================================

  function renderAuditView() {
    const a = state.analytics;
    const ac = a.anomalyCounts;

    setText('audit-quality-score', fmtPct(a.kpi.dataQualityPct));
    setText('audit-total-findings', formatInt(ac.total));
    setText('audit-severity-sub', ac.high + ' T / ' + ac.medium + ' S / ' + ac.low + ' R');
    setText('audit-dup-count', formatInt(ac.duplikasi));
    setText('audit-date-count', formatInt(ac.tanggal));
    setText('audit-entity-count', formatInt(ac.konsistensi_entitas));
    setText('audit-completeness-count', formatInt(ac.kelengkapan));

    renderChart('chart-audit-categories', {
      type: 'doughnut',
      data: {
        labels: ['Duplikasi', 'Anomali Tanggal', 'Ejaan Staf/OPD', 'Kelengkapan'],
        datasets: [{
          data: [ac.duplikasi, ac.tanggal, ac.konsistensi_entitas, ac.kelengkapan],
          backgroundColor: [COLORS.rejected, COLORS.pending, COLORS.onProgress, COLORS.slate],
          borderWidth: 2,
          borderColor: '#FFFFFF'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '58%',
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } }
      }
    });

    const typeEntries = Object.keys(ac.byType).map(function (key) {
      return { label: key, count: ac.byType[key] };
    }).sort(function (x, y) { return y.count - x.count; }).slice(0, 8);

    renderChart('chart-audit-types', {
      type: 'bar',
      data: {
        labels: typeEntries.map(function (x) { return truncate(x.label, 30); }),
        datasets: [{
          label: 'Jumlah Temuan',
          data: typeEntries.map(function (x) { return x.count; }),
          backgroundColor: COLORS.navy,
          borderRadius: 4
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } }
      }
    });

    renderAuditTable();
    renderAuditSimilarityPanel();
  }

  function getFilteredAuditList() {
    const cat = state.audit.category;
    const sev = state.audit.severity;
    const q = state.audit.search;

    return state.filteredAnomalies.filter(function (f) {
      if (cat !== 'all' && f.category !== cat) return false;
      if (sev !== 'all' && f.severity !== sev) return false;
      if (q) {
        const hay = (f.id + ' ' + f.label + ' ' + f.description + ' ' + (f.noList || []).join(' ') + ' baris ' + (f.rowNumbers || []).join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function renderAuditTable() {
    const tbody = el('audit-table-body');
    if (!tbody) return;
    const list = getFilteredAuditList();
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="table-empty">Tidak ditemukan temuan audit atau anomali pada filter ini.</td></tr>';
      return;
    }

    tbody.innerHTML = list.slice(0, 200).map(function (f) {
      const rowLabel = f.rowNumbers.slice(0, 5).join(', ') + (f.rowNumbers.length > 5 ? ' (+' + (f.rowNumbers.length - 5) + ')' : '');
      const noLabel = f.noList && f.noList.length ? f.noList.slice(0, 3).join(', ') : '-';
      return '<tr>'
        + '<td class="mono muted">' + esc(f.id) + '</td>'
        + '<td>' + renderSeverityBadge(f.severity) + '</td>'
        + '<td><strong>' + esc(f.label) + '</strong><div class="cell-sub">' + esc(CATEGORY_LABELS[f.category] || f.category) + '</div></td>'
        + '<td class="mono">' + esc(rowLabel) + '</td>'
        + '<td class="mono">' + esc(noLabel) + '</td>'
        + '<td>' + esc(f.description) + '</td>'
        + '<td class="muted">' + esc(f.suggestedCheck) + '</td>'
        + '<td class="text-center"><button type="button" class="btn-icon" data-audit-id="' + esc(f.id) + '" title="Bandingkan Baris"><i data-lucide="search"></i></button></td>'
        + '</tr>';
    }).join('');
    refreshIcons();
  }

  function renderAuditSimilarityPanel() {
    const wrap = el('audit-similarity-panel');
    if (!wrap || !state.payload) return;
    const sug = state.payload.entitySuggestions || { staffPairs: [], opdPairs: [] };
    const allPairs = (sug.staffPairs || []).concat(sug.opdPairs || []);

    if (!allPairs.length) {
      wrap.innerHTML = '<div class="empty-inline">Tidak terdeteksi pasangan nama staf atau OPD dengan kemiripan ejaan mencurigakan.</div>';
      return;
    }

    wrap.innerHTML = '<div class="sim-grid">'
      + allPairs.slice(0, 24).map(function (p) {
        const badge = p.entityType === 'staff' ? '<span class="badge badge-blue">Nama Staf</span>' : '<span class="badge badge-teal">Nama OPD</span>';
        return '<div class="sim-card">'
          + '<div class="sim-head">' + badge + '<strong class="mono">' + Math.round(p.score * 100) + '% mirip</strong></div>'
          + '<div class="sim-pair"><div><strong>' + esc(p.nameA) + '</strong><small>' + p.rowsA.length + ' baris</small></div>'
          + '<span class="sim-vs">vs</span>'
          + '<div><strong>' + esc(p.nameB) + '</strong><small>' + p.rowsB.length + ' baris</small></div></div>'
          + '</div>';
      }).join('') + '</div>';
  }

  // =========================================================================
  // K. VIEW 7 — LAPORAN & PDF
  // =========================================================================

  function renderReportsView() {
    toggleReportScopeOptions();
    const a = state.analytics;

    // 1. Rekap Bulanan
    const mWrap = el('report-monthly-table');
    if (mWrap) {
      const totals = { total: 0, done: 0, onProgress: 0, pending: 0, rejected: 0, late: 0, evaluable: 0, compliant: 0 };
      const body = a.monthly.map(function (m) {
        totals.total += m.total; totals.done += m.done; totals.onProgress += m.onProgress;
        totals.pending += m.pending; totals.rejected += m.rejected; totals.late += m.late;
        totals.evaluable += m.evaluable; totals.compliant += m.compliant;
        return '<tr><td><strong>' + esc(m.label) + '</strong></td>'
          + '<td class="text-right mono"><strong>' + m.total + '</strong></td>'
          + '<td class="text-right mono text-success">' + m.done + '</td>'
          + '<td class="text-right mono text-blue">' + m.onProgress + '</td>'
          + '<td class="text-right mono text-warning">' + m.pending + '</td>'
          + '<td class="text-right mono text-danger">' + m.rejected + '</td>'
          + '<td class="text-right mono text-danger"><strong>' + m.late + '</strong></td>'
          + '<td class="text-right mono">' + fmtPct(m.total ? (m.done / m.total) * 100 : null) + '</td>'
          + '<td class="text-right mono">' + renderSopPctChip(m.evaluable ? (m.compliant / m.evaluable) * 100 : null) + '</td></tr>';
      }).join('');
      const foot = '<tr class="row-total"><td>TOTAL</td>'
        + '<td class="text-right mono">' + totals.total + '</td>'
        + '<td class="text-right mono">' + totals.done + '</td>'
        + '<td class="text-right mono">' + totals.onProgress + '</td>'
        + '<td class="text-right mono">' + totals.pending + '</td>'
        + '<td class="text-right mono">' + totals.rejected + '</td>'
        + '<td class="text-right mono">' + totals.late + '</td>'
        + '<td class="text-right mono">' + fmtPct(totals.total ? (totals.done / totals.total) * 100 : null) + '</td>'
        + '<td class="text-right mono">' + fmtPct(totals.evaluable ? (totals.compliant / totals.evaluable) * 100 : null) + '</td></tr>';

      mWrap.innerHTML = '<table class="data-table"><thead><tr>'
        + '<th>Bulan</th><th class="text-right">Total</th><th class="text-right">Done</th><th class="text-right">On Prog.</th>'
        + '<th class="text-right">Pending</th><th class="text-right">Rejected</th><th class="text-right">Terlambat</th>'
        + '<th class="text-right">Selesai %</th><th class="text-right">SOP %</th></tr></thead><tbody>' + body + foot + '</tbody></table>';
    }

    // 2. Rekap Per Staf
    const sWrap = el('report-staff-table');
    if (sWrap) {
      sWrap.innerHTML = !a.staffList.length
        ? '<div class="empty-inline">Tidak ada data staf pada filter ini.</div>'
        : '<table class="data-table"><thead><tr>'
          + '<th>Penanggung Jawab</th><th class="text-right">Total</th><th class="text-right">Porsi</th><th class="text-right">Done</th>'
          + '<th class="text-right">Backlog</th><th class="text-right">Rejected</th><th class="text-right">Terlambat</th>'
          + '<th class="text-right">Avg HK</th><th class="text-right">Selesai %</th><th class="text-right">SOP %</th></tr></thead><tbody>'
          + a.staffList.map(function (s) {
            return '<tr><td><strong>' + esc(s.name) + '</strong></td>'
              + '<td class="text-right mono"><strong>' + s.total + '</strong></td>'
              + '<td class="text-right mono">' + fmtPct(s.sharePct) + '</td>'
              + '<td class="text-right mono text-success">' + s.done + '</td>'
              + '<td class="text-right mono text-warning">' + s.backlog + '</td>'
              + '<td class="text-right mono text-danger">' + s.rejected + '</td>'
              + '<td class="text-right mono text-danger"><strong>' + s.late + '</strong></td>'
              + '<td class="text-right mono">' + (s.avgDuration !== null ? fmtNum(s.avgDuration) : '—') + '</td>'
              + '<td class="text-right mono">' + fmtPct(s.completionPct) + '</td>'
              + '<td class="text-right mono">' + renderSopPctChip(s.sopPct) + '</td></tr>';
          }).join('') + '</tbody></table>';
    }

    // 3. Rekap Jenis SK
    const jWrap = el('report-jenis-table');
    if (jWrap) {
      jWrap.innerHTML = !a.jenisList.length
        ? '<div class="empty-inline">Tidak ada data Jenis SK pada filter ini.</div>'
        : '<table class="data-table"><thead><tr>'
          + '<th>Jenis SK</th><th class="text-right">Total</th><th class="text-right">Porsi</th>'
          + '<th class="text-right">Done</th><th class="text-right">Backlog</th><th class="text-right">Terlambat</th><th class="text-right">SOP %</th></tr></thead><tbody>'
          + a.jenisList.map(function (j) {
            return '<tr><td><strong>' + esc(j.name) + '</strong></td><td class="text-right mono">' + j.total + '</td>'
              + '<td class="text-right mono">' + fmtPct(j.sharePct) + '</td><td class="text-right mono text-success">' + j.done + '</td>'
              + '<td class="text-right mono text-warning">' + j.backlog + '</td><td class="text-right mono text-danger">' + j.late + '</td>'
              + '<td class="text-right mono">' + renderSopPctChip(j.sopPct) + '</td></tr>';
          }).join('') + '</tbody></table>';
    }

    // 4. Rekap OPD
    const oWrap = el('report-opd-table');
    if (oWrap) {
      oWrap.innerHTML = !a.opdList.length
        ? '<div class="empty-inline">Tidak ada data OPD pada filter ini.</div>'
        : '<table class="data-table"><thead><tr>'
          + '<th>Perangkat Daerah</th><th class="text-right">Total</th><th class="text-right">Porsi</th>'
          + '<th class="text-right">Done</th><th class="text-right">Backlog</th><th class="text-right">Terlambat</th><th class="text-right">SOP %</th></tr></thead><tbody>'
          + a.opdList.map(function (o) {
            return '<tr><td><strong>' + esc(o.name) + '</strong></td><td class="text-right mono">' + o.total + '</td>'
              + '<td class="text-right mono">' + fmtPct(o.sharePct) + '</td><td class="text-right mono text-success">' + o.done + '</td>'
              + '<td class="text-right mono text-warning">' + o.backlog + '</td><td class="text-right mono text-danger">' + o.late + '</td>'
              + '<td class="text-right mono">' + renderSopPctChip(o.sopPct) + '</td></tr>';
          }).join('') + '</tbody></table>';
    }
  }

  function toggleReportScopeOptions() {
    const staffWrap = el('report-staff-picker-wrap');
    if (staffWrap) {
      staffWrap.classList.toggle('hidden', state.reports.scope !== 'individual_staff');
    }
  }

  function switchReportPane(tabName) {
    ['monthly', 'staff', 'jenis', 'opd'].forEach(function (t) {
      const pane = el('report-pane-' + t);
      if (pane) {
        pane.classList.toggle('hidden', t !== tabName);
        pane.classList.toggle('active', t === tabName);
      }
    });
  }

  // =========================================================================
  // L. EKSPOR PDF SERVER-SIDE & CSV AMAN
  // =========================================================================

  function openPdfModal(defaultScope, defaultStaff) {
    const scopeSel = el('modal-pdf-scope');
    if (scopeSel) {
      scopeSel.value = defaultScope || (state.activeView === 'workload' ? 'workload_staff'
        : state.activeView === 'individual' ? 'individual_staff'
        : state.activeView === 'audit' ? 'audit_anomaly' : 'full_analytics');
    }
    const staffSel = el('modal-pdf-staff');
    if (staffSel && (defaultStaff || state.individual.selectedStaff)) {
      staffSel.value = defaultStaff || state.individual.selectedStaff;
    }
    const staffWrap = el('modal-pdf-staff-wrap');
    if (staffWrap && scopeSel) {
      staffWrap.classList.toggle('hidden', scopeSel.value !== 'individual_staff');
    }
    openModal('modal-pdf');
  }

  async function triggerPdfGeneration(options) {
    if (!state.payload) {
      showToast('Data belum selesai dimuat.', 'warning');
      return;
    }
    try {
      const res = await callBackend('generatePdfReport', options, 'Menyusun dokumen PDF di server…');
      const pdf = res.data || {};
      if (!pdf.base64) {
        throw new Error('Server tidak mengembalikan file PDF.');
      }
      downloadBase64File(pdf.base64, pdf.fileName || 'Laporan_SK.pdf', pdf.mimeType || 'application/pdf');
      showToast('PDF berhasil dibuat: ' + pdf.fileName + ' (' + formatBytes(pdf.sizeBytes || 0) + ').', 'success');
    } catch (err) {
      showToast('Gagal membuat PDF: ' + (err.message || err), 'error');
    }
  }

  function downloadBase64File(base64, fileName, mimeType) {
    const byteChars = atob(base64);
    const byteArrays = [];
    for (let offset = 0; offset < byteChars.length; offset += 8192) {
      const slice = byteChars.slice(offset, offset + 8192);
      const byteNumbers = new Array(slice.length);
      for (let i = 0; i < slice.length; i++) byteNumbers[i] = slice.charCodeAt(i);
      byteArrays.push(new Uint8Array(byteNumbers));
    }
    const blob = new Blob(byteArrays, { type: mimeType });
    triggerBlobDownload(blob, fileName);
  }

  function exportDatabaseCsv() {
    const rows = getFilteredDatabaseRows();
    const header = [
      'BARIS_SHEET', 'NO.', 'JUDUL KEPUTUSAN', 'PERANGKAT DAERAH', 'JENIS SK',
      'TANGGAL MASUK', 'TANGGAL KELUAR', 'PROSES', 'STATUS_KLASIFIKASI',
      'NAMA PENERIMA', 'KETERANGAN', 'PENANGGUNG JAWAB', 'DURASI_HK', 'STATUS_SOP', 'JML_ANOMALI'
    ];
    const data = rows.map(function (r) {
      return [
        r.rowNumber, r.no, r.judul, r.opdRaw, r.jenisSkRaw, r.tglMasuk, r.tglKeluar,
        r.prosesRaw, r.status, r.penerima, r.keterangan, r.penanggungJawabRaw,
        r.durationDays !== null ? r.durationDays : '', r.sopLabel, r.anomalyCount
      ];
    });
    downloadCsv('Database_Pekerjaan_SK.csv', header, data);
  }

  function exportSopCsv() {
    const rows = getSopTabRecords();
    const header = ['BARIS', 'NO.', 'JUDUL KEPUTUSAN', 'OPD', 'JENIS SK', 'TGL MASUK', 'TGL KELUAR', 'PENANGGUNG JAWAB', 'STATUS', 'DURASI_HK', 'KATEGORI_SOP'];
    const data = rows.map(function (r) {
      return [r.rowNumber, r.no, r.judul, r.opd, r.jenisSk, r.tglMasuk, r.tglKeluar, r.penanggungJawab, r.status, r.durationDays !== null ? r.durationDays : '', r.sopLabel];
    });
    downloadCsv('Monitoring_SOP_' + state.sop.tab + '.csv', header, data);
  }

  function exportAuditCsv() {
    const list = getFilteredAuditList();
    const header = ['ID', 'PRIORITAS', 'KATEGORI', 'TIPE', 'BARIS_SHEET', 'NO_SK', 'DESKRIPSI', 'SARAN_TINDAK_LANJUT'];
    const data = list.map(function (f) {
      return [f.id, f.severity.toUpperCase(), CATEGORY_LABELS[f.category] || f.category, f.label, f.rowNumbers.join('; '), (f.noList || []).join('; '), f.description, f.suggestedCheck];
    });
    downloadCsv('Audit_Anomali_SK.csv', header, data);
  }

  function exportCurrentReportCsv() {
    const a = state.analytics;
    const t = state.reports.tab;
    if (t === 'monthly') {
      downloadCsv('Rekap_Bulanan_SK.csv',
        ['BULAN', 'TOTAL', 'DONE', 'ON_PROGRESS', 'PENDING', 'REJECTED', 'TERLAMBAT', 'SELESAI_PCT', 'SOP_PCT'],
        a.monthly.map(function (m) {
          return [m.label, m.total, m.done, m.onProgress, m.pending, m.rejected, m.late, fmtPct(m.total ? (m.done / m.total) * 100 : null), fmtPct(m.evaluable ? (m.compliant / m.evaluable) * 100 : null)];
        })
      );
    } else if (t === 'staff') {
      downloadCsv('Rekap_Beban_Kerja_Staf_SK.csv',
        ['PENANGGUNG_JAWAB', 'TOTAL', 'PORSI_PCT', 'DONE', 'BACKLOG', 'REJECTED', 'TERLAMBAT', 'AVG_HK', 'SELESAI_PCT', 'SOP_PCT'],
        a.staffList.map(function (s) {
          return [s.name, s.total, fmtPct(s.sharePct), s.done, s.backlog, s.rejected, s.late, s.avgDuration !== null ? fmtNum(s.avgDuration) : '', fmtPct(s.completionPct), fmtPct(s.sopPct)];
        })
      );
    } else if (t === 'jenis') {
      downloadCsv('Rekap_Jenis_SK.csv',
        ['JENIS_SK', 'TOTAL', 'PORSI_PCT', 'DONE', 'BACKLOG', 'TERLAMBAT', 'SOP_PCT'],
        a.jenisList.map(function (j) { return [j.name, j.total, fmtPct(j.sharePct), j.done, j.backlog, j.late, fmtPct(j.sopPct)]; })
      );
    } else {
      downloadCsv('Rekap_OPD_SK.csv',
        ['PERANGKAT_DAERAH', 'TOTAL', 'PORSI_PCT', 'DONE', 'BACKLOG', 'TERLAMBAT', 'SOP_PCT'],
        a.opdList.map(function (o) { return [o.name, o.total, fmtPct(o.sharePct), o.done, o.backlog, o.late, fmtPct(o.sopPct)]; })
      );
    }
  }

  function downloadCsv(fileName, header, rows) {
    const lines = [header.map(csvCell).join(',')];
    rows.forEach(function (r) { lines.push(r.map(csvCell).join(',')); });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, fileName);
    showToast('File CSV diunduh: ' + fileName, 'success');
  }

  function csvCell(val) {
    let s = String(val === null || val === undefined ? '' : val);
    // Netralisasi potensi formula injection pada spreadsheet
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 300);
  }

  // =========================================================================
  // M. VIEW 8 — PENGATURAN & DIAGNOSTIK DATABASE
  // =========================================================================

  function populateSettingsForm(settings) {
    if (!settings) return;
    setVal('set-sop-max-days', settings.sopMaxDays);
    setVal('set-count-mode', settings.countMode);
    setVal('set-pending-policy', settings.pendingPolicy);
    setVal('set-pending-basis', settings.pendingRuleBasis || '');

    const kw = settings.statusKeywords || {};
    setVal('set-kw-done', (kw.done || []).join(', '));
    setVal('set-kw-rejected', (kw.rejected || []).join(', '));
    setVal('set-kw-pending', (kw.pending || []).join(', '));
    setVal('set-kw-progress', (kw.onProgress || []).join(', '));

    const meta = settings.reportMeta || {};
    setVal('set-org-name', meta.orgName || '');
    setVal('set-unit-name', meta.unitName || '');
    setVal('set-city', meta.city || '');
    setVal('set-signer-title', meta.signerTitle || '');
    setVal('set-signer-name', meta.signerName || '');
    setVal('set-signer-nip', meta.signerNip || '');

    state.settingsDraftHolidays = (settings.holidays || []).map(function (h) {
      return { date: h.date, label: h.label };
    });
    updatePendingBasisFieldState();
    renderSettingsHolidays();
  }

  function updatePendingBasisFieldState() {
    const policy = val('set-pending-policy');
    const basisEl = el('set-pending-basis');
    if (!basisEl) return;
    const needed = policy === 'exclude_from_breach';
    basisEl.disabled = !needed;
    basisEl.required = needed;
  }

  function handleAddHoliday() {
    const date = val('set-hol-date').trim();
    const label = val('set-hol-label').trim() || 'Hari Libur Resmi';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      showToast('Pilih tanggal hari libur yang valid terlebih dahulu.', 'warning');
      return;
    }
    if (state.settingsDraftHolidays.some(function (h) { return h.date === date; })) {
      showToast('Tanggal ' + date + ' sudah ada di daftar libur.', 'warning');
      return;
    }
    state.settingsDraftHolidays.push({ date: date, label: label });
    state.settingsDraftHolidays.sort(function (a, b) { return a.date.localeCompare(b.date); });
    setVal('set-hol-date', '');
    setVal('set-hol-label', '');
    renderSettingsHolidays();
  }

  function handleImportHolidaysBulk() {
    const txt = val('set-hol-bulk').trim();
    if (!txt) {
      showToast('Masukkan daftar tanggal pada kotak teks impor terlebih dahulu.', 'warning');
      return;
    }
    const existing = {};
    state.settingsDraftHolidays.forEach(function (h) { existing[h.date] = true; });
    let added = 0;
    txt.split(/\r?\n/).forEach(function (line) {
      const clean = line.trim();
      if (!clean) return;
      const parts = clean.split('|');
      const d = (parts[0] || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !existing[d]) {
        existing[d] = true;
        state.settingsDraftHolidays.push({ date: d, label: (parts[1] || 'Hari Libur Resmi').trim() });
        added++;
      }
    });
    state.settingsDraftHolidays.sort(function (a, b) { return a.date.localeCompare(b.date); });
    setVal('set-hol-bulk', '');
    renderSettingsHolidays();
    showToast(added + ' tanggal libur ditambahkan ke draf. Tekan Simpan Pengaturan untuk menerapkan.', added ? 'success' : 'warning');
  }

  function renderSettingsHolidays() {
    const wrap = el('set-holidays-list');
    const badge = el('set-holiday-count');
    const list = state.settingsDraftHolidays || [];
    if (badge) badge.textContent = list.length + ' Hari Libur';
    if (!wrap) return;
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-inline">Belum ada hari libur resmi yang didaftarkan (hanya akhir pekan Sabtu &amp; Minggu yang dikecualikan).</div>';
      return;
    }
    wrap.innerHTML = '<table class="data-table compact"><thead><tr><th>Tanggal</th><th>Keterangan</th><th class="text-right">Hapus</th></tr></thead><tbody>'
      + list.map(function (h) {
        return '<tr><td class="mono"><strong>' + esc(h.date) + '</strong></td><td>' + esc(h.label) + '</td>'
          + '<td class="text-right"><button type="button" class="btn-icon text-danger" data-remove-holiday="' + esc(h.date) + '" title="Hapus"><i data-lucide="trash-2"></i></button></td></tr>';
      }).join('') + '</tbody></table>';
    refreshIcons();
  }

  async function handleSaveSettings(ev) {
    ev.preventDefault();
    const policy = val('set-pending-policy');
    const basis = val('set-pending-basis').trim();
    if (policy === 'exclude_from_breach' && !basis) {
      showToast('Isi dasar aturan tertulis terlebih dahulu jika mengecualikan status Pending.', 'warning');
      return;
    }

    const newSettings = {
      sopMaxDays: parseInt(val('set-sop-max-days'), 10) || 3,
      countMode: val('set-count-mode') || 'exclusive_start',
      pendingPolicy: policy,
      pendingRuleBasis: basis,
      holidays: state.settingsDraftHolidays.slice(),
      statusKeywords: {
        done: val('set-kw-done').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
        rejected: val('set-kw-rejected').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
        pending: val('set-kw-pending').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
        onProgress: val('set-kw-progress').split(',').map(function (x) { return x.trim(); }).filter(Boolean)
      },
      reportMeta: {
        orgName: val('set-org-name').trim(),
        unitName: val('set-unit-name').trim(),
        city: val('set-city').trim(),
        signerTitle: val('set-signer-title').trim(),
        signerName: val('set-signer-name').trim(),
        signerNip: val('set-signer-nip').trim()
      }
    };

    try {
      const res = await callBackend('saveSettings', newSettings, 'Menyimpan parameter SOP & menghitung ulang seluruh metrik…');
      applyPayload(res.data);
      updateSyncStatus('Sinkron: ' + res.data.meta.syncedLabel, true);
      showToast(res.message || 'Pengaturan disimpan.', 'success');
    } catch (err) {
      showToast('Gagal menyimpan pengaturan: ' + (err.message || err), 'error');
    }
  }

  async function handleResetSettings() {
    try {
      const res = await callBackend('resetSettings', {}, 'Mengembalikan pengaturan default…');
      applyPayload(res.data);
      showToast(res.message || 'Pengaturan dikembalikan ke default.', 'success');
    } catch (err) {
      showToast('Gagal mereset: ' + (err.message || err), 'error');
    }
  }

  async function handleRunDiagnostics() {
    try {
      const res = await callBackend('runDatabaseDiagnostics', {}, 'Memeriksa header sheet Database Kerja…');
      renderDbHealth(res.data);
      showToast(res.data.message || 'Validasi selesai.', res.data.ok ? 'success' : 'warning');
    } catch (err) {
      showToast('Error diagnostik: ' + (err.message || err), 'error');
    }
  }

  function renderDbHealth(data) {
    const wrap = el('settings-db-health');
    if (!wrap || !data) return;
    const hs = data.headerStatus || {};
    const meta = data.meta || data;
    const details = hs.mappingDetail || [];
    const okBadge = hs.valid !== false
      ? '<span class="badge badge-done">10/10 Header Cocok</span>'
      : '<span class="badge badge-rejected">Ada Header Kurang</span>';

    wrap.innerHTML = '<div class="health-meta">'
      + '<div><strong>Spreadsheet:</strong> ' + esc(meta.spreadsheetName || '-') + '</div>'
      + '<div><strong>Sheet:</strong> ' + esc(meta.sheetName || '-') + '</div>'
      + '<div><strong>Zona Waktu:</strong> ' + esc(meta.timeZone || '-') + '</div>'
      + '<div><strong>Status:</strong> ' + okBadge + '</div>'
      + '</div>'
      + (details.length ? '<table class="data-table compact mt-12"><thead><tr><th>Header Wajib</th><th>Kolom</th><th>Header Asli Sheet</th><th>Status</th></tr></thead><tbody>'
        + details.map(function (d) {
          return '<tr><td class="mono"><strong>' + esc(d.header) + '</strong></td>'
            + '<td class="mono">' + esc(d.columnLetter || '-') + '</td>'
            + '<td>' + esc(d.rawHeader || '-') + '</td>'
            + '<td>' + (d.found ? '<span class="badge badge-done">Terhubung</span>' : '<span class="badge badge-rejected">Tidak Ditemukan</span>') + '</td></tr>';
        }).join('') + '</tbody></table>' : '');
  }

  function updateSidebarSopPill(settings) {
    const pill = el('sidebar-sop-pill');
    if (pill && settings) {
      pill.textContent = 'SOP: Maks. ' + settings.sopMaxDays + ' HK';
    }
  }

  // =========================================================================
  // N. MODAL DETAIL SK & AUDIT
  // =========================================================================

  function openRowDetailModal(rowNumber) {
    const r = state.recordByRow[rowNumber];
    if (!r) return;
    setText('modal-detail-title', (r.no ? 'SK #' + r.no + ' — ' : '') + truncate(r.judul || 'Detail Pekerjaan', 60));
    setText('modal-detail-sub', 'Sheet Database Kerja • Baris ' + r.rowNumber + ' • Penanggung Jawab: ' + r.penanggungJawab);

    const relAnomalies = (state.payload.anomalies || []).filter(function (a) {
      return a.rowNumbers.indexOf(rowNumber) >= 0;
    });

    const html = '<div class="detail-badges">'
      + renderStatusBadge(r.status) + ' ' + renderSopBadge(r)
      + (r.durationDays !== null ? ' <span class="badge badge-neutral mono">Durasi: ' + r.durationDays + ' HK (' + esc(r.durationBasis) + ')</span>' : '')
      + '</div>'
      + '<div class="detail-grid">'
      + detailField('NO.', r.no || '-')
      + detailField('JENIS SK', r.jenisSk)
      + detailField('PERANGKAT DAERAH', r.opd)
      + detailField('PENANGGUNG JAWAB', r.penanggungJawab)
      + detailField('TANGGAL MASUK', r.tglMasuk || '-')
      + detailField('TANGGAL KELUAR', r.tglKeluar || '(Belum ada)')
      + detailField('PROSES (NILAI ASLI)', r.prosesRaw || '(Kosong)')
      + detailField('NAMA PENERIMA', r.penerima || '-')
      + '</div>'
      + '<div class="detail-full"><strong>JUDUL KEPUTUSAN</strong><p>' + esc(r.judul || '(Kosong)') + '</p></div>'
      + '<div class="detail-full"><strong>KETERANGAN</strong><p>' + esc(r.keterangan || '-') + '</p></div>'
      + (relAnomalies.length
        ? '<div class="detail-full warn-box"><strong>Temuan Audit Terkait (' + relAnomalies.length + ')</strong><ul>'
          + relAnomalies.map(function (a) {
            return '<li>' + renderSeverityBadge(a.severity) + ' <strong>' + esc(a.label) + ':</strong> ' + esc(a.description) + '</li>';
          }).join('') + '</ul></div>'
        : '<div class="detail-full ok-box">Tidak ada temuan duplikasi maupun anomali pada baris ini.</div>');

    setHtml('modal-detail-body', html);
    openModal('modal-detail');
    refreshIcons();
  }

  function openAuditDetailModal(auditId) {
    const f = (state.payload.anomalies || []).find(function (x) { return x.id === auditId; });
    if (!f) return;
    setText('modal-detail-title', f.id + ' — ' + f.label);
    setText('modal-detail-sub', 'Kategori: ' + (CATEGORY_LABELS[f.category] || f.category) + ' • Terkait ' + f.rowNumbers.length + ' baris');

    const rowsHtml = f.rowNumbers.slice(0, 20).map(function (rn) {
      const r = state.recordByRow[rn];
      if (!r) return '';
      return '<tr>'
        + '<td class="mono"><strong>' + r.rowNumber + '</strong></td>'
        + '<td class="mono">' + esc(r.no || '-') + '</td>'
        + '<td>' + esc(truncate(r.judul || '(Kosong)', 48)) + '</td>'
        + '<td>' + esc(truncate(r.opd, 26)) + '</td>'
        + '<td class="mono nowrap">' + esc(r.tglMasuk || '-') + ' &rarr; ' + esc(r.tglKeluar || '-') + '</td>'
        + '<td>' + esc(r.penanggungJawab) + '</td>'
        + '<td>' + renderStatusBadge(r.status) + '</td></tr>';
    }).join('');

    const html = '<div class="detail-badges">' + renderSeverityBadge(f.severity) + ' <span class="badge badge-neutral">' + esc(f.type) + '</span></div>'
      + '<div class="detail-full"><strong>Deskripsi Temuan</strong><p>' + esc(f.description) + '</p></div>'
      + '<div class="detail-full ok-box"><strong>Tindak Lanjut Disarankan</strong><p>' + esc(f.suggestedCheck) + '</p></div>'
      + '<div class="table-wrap mt-12"><table class="data-table compact"><thead><tr>'
      + '<th>Baris</th><th>NO.</th><th>Judul Keputusan</th><th>OPD</th><th>Masuk &rarr; Keluar</th><th>Staf</th><th>Status</th></tr></thead><tbody>'
      + rowsHtml + '</tbody></table></div>'
      + (f.rowNumbers.length > 20 ? '<p class="muted mt-8">Menampilkan 20 dari ' + f.rowNumbers.length + ' baris terkait.</p>' : '');

    setHtml('modal-detail-body', html);
    openModal('modal-detail');
    refreshIcons();
  }

  function detailField(label, value) {
    return '<div class="detail-item"><span class="detail-label">' + esc(label) + '</span><span class="detail-val">' + esc(value) + '</span></div>';
  }

  // =========================================================================
  // O. HELPER CHART.JS, BADGE, SIDEBAR, MODAL, TOAST & UTILITAS
  // =========================================================================

  function renderChart(canvasId, config) {
    const canvas = el(canvasId);
    if (!canvas || typeof Chart === 'undefined') return;
    if (state.charts[canvasId]) {
      try { state.charts[canvasId].destroy(); } catch (ignore) {}
    }
    state.charts[canvasId] = new Chart(canvas.getContext('2d'), config);
  }

  function renderStatusBadge(status) {
    const map = {
      'Done': 'badge-done',
      'On Progress': 'badge-progress',
      'Pending': 'badge-pending',
      'Rejected': 'badge-rejected'
    };
    return '<span class="badge ' + (map[status] || 'badge-neutral') + '">' + esc(status) + '</span>';
  }

  function renderSopBadge(r) {
    const map = {
      ON_TIME: 'badge-done',
      DUE_SOON: 'badge-pending',
      LATE_DONE: 'badge-late',
      LATE_ACTIVE: 'badge-late',
      PENDING_PAUSED: 'badge-neutral',
      UNVALIDATED: 'badge-warning-soft'
    };
    return '<span class="badge ' + (map[r.sopStatus] || 'badge-neutral') + '">' + esc(r.sopLabel) + '</span>';
  }

  function renderSeverityBadge(sev) {
    if (sev === 'high') return '<span class="badge badge-late">Tinggi</span>';
    if (sev === 'medium') return '<span class="badge badge-pending">Sedang</span>';
    return '<span class="badge badge-neutral">Rendah</span>';
  }

  function renderSopPctChip(pct) {
    if (pct === null || pct === undefined || isNaN(pct)) return '<span class="muted">N/A</span>';
    const cls = pct >= 85 ? 'text-success' : (pct >= 65 ? 'text-warning' : 'text-danger');
    return '<strong class="' + cls + '">' + fmtPct(pct) + '</strong>';
  }

  function formatDelta(diff, unit, ctx, mode) {
    if (diff === null || diff === undefined || isNaN(diff)) return '';
    const abs = fmtNum(Math.abs(diff));
    const sign = diff > 0 ? '+' : (diff < 0 ? '−' : '');
    let cls = 'muted';
    if (mode === 'higherBetter') cls = diff >= 0 ? 'text-success' : 'text-danger';
    else if (mode === 'lowerBetter') cls = diff <= 0 ? 'text-success' : 'text-danger';
    return '<span class="' + cls + ' mono"><strong>' + sign + abs + (unit ? ' ' + unit : '') + '</strong></span> <small class="muted">' + esc(ctx) + '</small>';
  }

  function formatPeriodLabel(p) {
    if (!p || p === 'all') return 'Semua';
    const s = p.split(':');
    if (s[0] === 'm') return MONTH_NAMES[parseInt(s[1], 10) - 1] || p;
    if (s[0] === 'q') return 'Triwulan ' + s[1];
    if (s[0] === 's') return 'Semester ' + s[1];
    return p;
  }

  function restoreSidebarPreference() {
    try {
      state.sidebarPinned = localStorage.getItem('sk_bi_sidebar_pinned') === '1';
    } catch (ignore) {
      state.sidebarPinned = false;
    }
    const shell = el('app-shell');
    if (shell) shell.classList.toggle('sidebar-pinned', state.sidebarPinned);
  }

  function toggleSidebarPin() {
    state.sidebarPinned = !state.sidebarPinned;
    const shell = el('app-shell');
    if (shell) shell.classList.toggle('sidebar-pinned', state.sidebarPinned);
    try { localStorage.setItem('sk_bi_sidebar_pinned', state.sidebarPinned ? '1' : '0'); } catch (ignore) {}
  }

  function openMobileSidebar() {
    const sb = el('app-sidebar');
    const bd = el('sidebar-backdrop');
    if (sb) sb.classList.add('mobile-open');
    if (bd) bd.classList.add('visible');
  }

  function closeMobileSidebar() {
    const sb = el('app-sidebar');
    const bd = el('sidebar-backdrop');
    if (sb) sb.classList.remove('mobile-open');
    if (bd) bd.classList.remove('visible');
  }

  function openModal(id) {
    const m = el(id);
    if (m) m.classList.remove('hidden');
  }

  function closeModal(id) {
    const m = el(id);
    if (m) m.classList.add('hidden');
  }

  function openConfirmModal(title, message, onConfirm) {
    setText('modal-confirm-title', title);
    setText('modal-confirm-message', message);
    state.confirmCallback = onConfirm;
    openModal('modal-confirm');
  }

  function setLoading(show, msg) {
    state.isLoading = show;
    const ov = el('global-loader');
    if (ov) ov.classList.toggle('hidden', !show);
    if (msg) setText('loader-text', msg);
  }

  function updateSyncStatus(text, ok) {
    const wrap = el('sync-status');
    if (!wrap) return;
    wrap.className = 'sync-indicator ' + (ok ? 'is-ok' : 'is-busy');
    wrap.innerHTML = '<span class="sync-dot"></span><span>' + esc(text) + '</span>';
  }

  function showGlobalError(msg) {
    const b = el('global-error-banner');
    setText('global-error-text', msg);
    if (b) b.classList.remove('hidden');
  }

  function hideGlobalError() {
    const b = el('global-error-banner');
    if (b) b.classList.add('hidden');
  }

  function showToast(message, type) {
    const container = el('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(function () { toast.classList.add('show'); }, 15);
    setTimeout(function () {
      toast.classList.remove('show');
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 250);
    }, 4200);
  }

  function fillSelect(id, options, allLabel, selectedVal, labelFn) {
    const sel = el(id);
    if (!sel) return;
    let html = allLabel ? '<option value="all">' + esc(allLabel) + '</option>' : '';
    options.forEach(function (opt) {
      const lbl = labelFn ? labelFn(opt) : String(opt);
      html += '<option value="' + esc(String(opt)) + '">' + esc(lbl) + '</option>';
    });
    sel.innerHTML = html;
    if (selectedVal !== undefined && selectedVal !== null) {
      sel.value = String(selectedVal);
      if (sel.selectedIndex === -1 && allLabel) sel.value = 'all';
    }
  }

  function setActiveTab(selector, activeBtn) {
    document.querySelectorAll(selector).forEach(function (b) { b.classList.remove('active'); });
    activeBtn.classList.add('active');
  }

  function toggleSegButtons(idA, idB, aActive) {
    const a = el(idA), b = el(idB);
    if (a) a.classList.toggle('active', aActive);
    if (b) b.classList.toggle('active', !aActive);
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (ignore) {}
    }
  }

  function el(id) { return document.getElementById(id); }
  function val(id) { const n = el(id); return n ? String(n.value || '') : ''; }
  function checked(id) { const n = el(id); return Boolean(n && n.checked); }
  function setVal(id, v) { const n = el(id); if (n) n.value = v; }
  function setText(id, t) { const n = el(id); if (n) n.textContent = String(t === null || t === undefined ? '' : t); }
  function setHtml(id, h) { const n = el(id); if (n) n.innerHTML = h; }
  function onClick(id, fn) { const n = el(id); if (n) n.addEventListener('click', fn); }
  function onChange(id, fn) { const n = el(id); if (n) n.addEventListener('change', function () { fn(n.value); }); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function truncate(s, max) {
    const str = String(s || '');
    return str.length > max ? str.substring(0, max - 1) + '…' : str;
  }

  function fmtPct(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return v.toFixed(1).replace('.', ',') + '%';
  }

  function fmtNum(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return v.toFixed(1).replace('.', ',');
  }

  function formatInt(v) {
    return Number(v || 0).toLocaleString('id-ID');
  }

  function round1(v) {
    return Math.round(Number(v || 0) * 10) / 10;
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function debounce(fn, wait) {
    let timer = null;
    return function () {
      const ctx = this, args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, wait);
    };
  }
})();
