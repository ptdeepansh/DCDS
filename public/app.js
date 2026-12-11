let appState = null;
let activeSsId = null;
let activeSheetName = null;
let isBusy = false;
let progressTimer = null;
let columnFilters = {}; // { colIndex: "filterText" }
let filterPanelOpen = false;

function setControlsDisabled(disabled) {
  document.querySelectorAll('button').forEach((btn) => {
    if (!disabled && btn.id === 'optAdminRole' && appState?.currentUser?.role !== 'super_admin') {
      btn.disabled = true;
      return;
    }
    btn.disabled = disabled;
    btn.classList.toggle('opacity-60', disabled);
    btn.classList.toggle('cursor-not-allowed', disabled);
  });
}

function showLoader(title = 'Processing', sub = 'Please wait — auto-syncing with master spreadsheet...') {
  isBusy = true;
  setControlsDisabled(true);

  document.getElementById('actionLoaderTitle').textContent = title;
  document.getElementById('actionLoaderSub').textContent = sub;

  const bar = document.getElementById('actionProgressBar');
  const pct = document.getElementById('actionProgressPct');
  let current = 15;
  bar.style.width = '15%';
  pct.textContent = '15%';

  clearInterval(progressTimer);
  progressTimer = setInterval(() => {
    if (current < 90) {
      current += Math.max(2, Math.round((90 - current) * 0.18));
      bar.style.width = `${current}%`;
      pct.textContent = `${current}%`;
    }
  }, 260);

  const el = document.getElementById('actionLoader');
  el.classList.remove('hidden');
  el.classList.add('flex');
}

function hideLoader() {
  clearInterval(progressTimer);
  const bar = document.getElementById('actionProgressBar');
  const pct = document.getElementById('actionProgressPct');
  bar.style.width = '100%';
  pct.textContent = '100%';

  setTimeout(() => {
    const el = document.getElementById('actionLoader');
    el.classList.add('hidden');
    el.classList.remove('flex');
    isBusy = false;
    setControlsDisabled(false);
  }, 180);
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  const styles = type === 'error'
    ? 'bg-red-950 text-red-100 border-red-500/50'
    : 'bg-royal-900 text-white border-gold-500/50';
  const dot = type === 'error' ? 'bg-red-400' : 'bg-gold-400';

  toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl border shadow-xl text-xs font-semibold animate-fade-up ${styles}`;
  toast.innerHTML = `<span class="w-2 h-2 rounded-full ${dot} shrink-0"></span><span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s ease';
    setTimeout(() => toast.remove(), 320);
  }, 3600);
}

function dismissBootScreen(showLogin = true) {
  const boot = document.getElementById('renderBootScreen');
  boot.style.opacity = '0';
  setTimeout(() => {
    boot.classList.add('hidden');
    if (showLogin && !appState) {
      const login = document.getElementById('loginScreen');
      login.classList.remove('hidden');
      login.classList.add('flex');
    }
  }, 420);
}

function toggleLoginPassword() {
  const inp = document.getElementById('loginPassword');
  const btn = document.getElementById('togglePassBtn');
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.textContent = 'HIDE';
  } else {
    inp.type = 'password';
    btn.textContent = 'SHOW';
  }
}

function resetGrantModalFields() {
  document.getElementById('grantName').value = '';
  document.getElementById('grantEmail').value = '';
  document.getElementById('grantPhone').value = '';
  document.getElementById('grantNotes').value = '';
  document.getElementById('grantPassword').value = 'dcds@2026';
  document.getElementById('grantRole').value = 'viewer';
  document.getElementById('grantCanPrint').checked = false;
  document.getElementById('grantScopeType').value = 'spreadsheet';
  document.getElementById('grantSheetName').value = 'Sheet1';
  document.getElementById('grantCellRange').value = '';
  document.getElementById('grantSendEmail').checked = true;
  document.querySelectorAll('.grant-ss-cb').forEach((cb) => {
    cb.checked = false;
  });
  toggleScopeFields();
  toggleRangeInput();
}

// --- Initial Boot Sequence ---
(async function bootApp() {
  const slowTimer = setTimeout(() => {
    document.getElementById('bootSlowHint').classList.remove('hidden');
    document.getElementById('bootStatusText').textContent = 'Starting Render cloud container & loading database...';
  }, 2800);

  const savedUid = localStorage.getItem('dcds_user_id');
  try {
    if (savedUid) {
      document.getElementById('bootStatusText').textContent = 'Restoring authenticated workspace session...';
      const res = await fetch(`/api/state/${encodeURIComponent(savedUid)}?force=1`);
      clearTimeout(slowTimer);
      if (res.ok) {
        appState = await res.json();
        dismissBootScreen(false);
        renderApp();
        return;
      } else {
        localStorage.removeItem('dcds_user_id');
      }
    } else {
      await fetch('/api/state/__ping__').catch(() => {});
      clearTimeout(slowTimer);
    }
  } catch (_) {
    clearTimeout(slowTimer);
  }
  dismissBootScreen(true);
})();

// --- Auto-poll Google Sheet every 25s while tab is visible ---
setInterval(async () => {
  if (appState && !isBusy && document.visibilityState === 'visible') {
    const uid = localStorage.getItem('dcds_user_id');
    if (!uid) return;
    try {
      const res = await fetch(`/api/state/${encodeURIComponent(uid)}`);
      if (res.ok) {
        const fresh = await res.json();
        if (JSON.stringify(fresh.spreadsheets) !== JSON.stringify(appState.spreadsheets)) {
          appState = fresh;
          renderApp();
        }
      }
    } catch (_) {}
  }
}, 25000);

// --- Login Submit ---
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy) return;

  const identifier = document.getElementById('loginIdentifier').value;
  const password = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');

  showLoader('Authenticating', 'Verifying credentials & loading DCDS SheetVault...');
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password })
    });
    const data = await res.json();
    hideLoader();
    if (!res.ok) {
      errEl.textContent = data.error || 'Invalid credentials';
      errEl.classList.remove('hidden');
      return;
    }
    appState = data;
    localStorage.setItem('dcds_user_id', data.currentUser.id);
    renderApp();
    showToast(`Welcome back, ${data.currentUser.name}`);
  } catch (err) {
    hideLoader();
    errEl.textContent = 'Server unreachable. Please try again.';
    errEl.classList.remove('hidden');
  }
});

async function refreshState(force = false) {
  const uid = localStorage.getItem('dcds_user_id');
  if (!uid) return;
  const res = await fetch(`/api/state/${encodeURIComponent(uid)}${force ? '?force=1' : ''}`);
  if (res.ok) {
    appState = await res.json();
    renderApp();
  } else {
    logout();
  }
}

async function pullLiveFromSheet() {
  if (isBusy) return;
  showLoader('Refreshing Data', 'Pulling latest edits directly from Google Sheets...');
  try {
    await refreshState(true);
    hideLoader();
    showToast('Synced latest rows from Google Sheets');
  } catch (_) {
    hideLoader();
    showToast('Could not pull from Google Sheets', 'error');
  }
}

function logout() {
  if (isBusy) return;
  localStorage.removeItem('dcds_user_id');
  appState = null;
  columnFilters = {};
  document.getElementById('loginIdentifier').value = '';
  document.getElementById('loginPassword').value = '';
  document.getElementById('appScreen').classList.add('hidden');
  document.getElementById('appScreen').classList.remove('flex');
  const login = document.getElementById('loginScreen');
  login.classList.remove('hidden');
  login.classList.add('flex');
}

function canCurrentUserPrint() {
  const u = appState?.currentUser;
  if (!u) return false;
  if (u.role === 'super_admin') return true;
  if (u.role === 'admin' && Boolean(u.canPrint)) return true;
  return false;
}

function renderApp() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('loginScreen').classList.remove('flex');
  const appEl = document.getElementById('appScreen');
  appEl.classList.remove('hidden');
  appEl.classList.add('flex');

  const user = appState.currentUser;
  const isSuperAdmin = user.role === 'super_admin';
  const isAdminOrSuper = user.role === 'admin' || isSuperAdmin;

  const subLabel = `${user.id}${user.email ? ' • ' + user.email : ''}`;
  document.getElementById('userNameDisplay').textContent = user.name;
  document.getElementById('userIdDisplay').textContent = subLabel;
  document.getElementById('userNameDisplayMobile').textContent = user.name;
  document.getElementById('userIdDisplayMobile').textContent = user.id;
  document.getElementById('roleBadge').textContent = user.role.replace('_', ' ').toUpperCase();

  document.getElementById('btnNewSpreadsheet').classList.toggle('hidden', !isSuperAdmin);
  document.getElementById('btnGoogleSync').classList.toggle('hidden', !isSuperAdmin);
  document.getElementById('btnRefreshSheet').classList.toggle('hidden', !appState.isSynced);
  document.getElementById('btnGrantAccess').classList.toggle('hidden', !isAdminOrSuper);
  document.getElementById('btnPrintSheet').classList.toggle('hidden', !(canCurrentUserPrint() && appState.spreadsheets.length > 0));
  document.getElementById('superAdminStructureControls').classList.toggle('hidden', !isSuperAdmin);

  // Users & Access Control sidebar panel: ONLY visible to Admin & Super Admin
  const usersPanel = document.getElementById('usersDirectoryPanel');
  if (isAdminOrSuper && appState.users && appState.users.length > 0) {
    usersPanel.classList.remove('hidden');
    document.getElementById('userListContainer').innerHTML = appState.users.map(u => {
      const canChangePass =
        isSuperAdmin ||
        (user.role === 'admin' && u.role !== 'super_admin' && (u.role !== 'admin' || u.id === user.id));
      const canRevokeTarget =
        u.role !== 'super_admin' &&
        u.id !== user.id &&
        (isSuperAdmin || (user.role === 'admin' && u.role !== 'admin'));

      return `
        <div class="p-3 rounded-xl bg-ivory border border-slate-200 hover:border-gold-500/50 transition space-y-1.5">
          <div class="flex items-center justify-between gap-1">
            <span class="font-bold text-royal-950 truncate">${u.id} — ${u.name}</span>
            <span class="px-1.5 py-0.5 text-[10px] font-bold rounded bg-royal-900 text-gold-400 shrink-0">${u.role.toUpperCase()}</span>
          </div>
          ${u.email ? `<div class="text-[11px] text-slate-500 truncate">${u.email}</div>` : ''}
          ${u.phone ? `<div class="text-[11px] text-slate-500 truncate">${u.phone}</div>` : ''}
          ${u.role === 'admin' ? `
            <div class="text-[10px] font-bold ${u.canPrint ? 'text-emerald-700' : 'text-slate-400'}">
              Print Access: ${u.canPrint ? 'ENABLED' : 'DISABLED'}
            </div>
          ` : ''}
          <div class="text-[11px] text-slate-600 bg-white px-2.5 py-1 rounded-lg border border-slate-200 flex items-center justify-between">
            <span>Pass: <strong class="text-royal-900">${u.password || '••••••'}</strong></span>
          </div>
          <div class="flex items-center gap-1.5 pt-1 flex-wrap">
            ${isSuperAdmin ? `
              <button onclick="openEditUserModal('${u.id}')"
                class="flex-1 px-2 py-1 bg-royal-900 text-gold-400 hover:bg-royal-800 rounded-lg text-[11px] font-bold transition">
                Edit Details
              </button>
            ` : ''}
            ${canChangePass ? `
              <button onclick="promptChangePassword('${u.id}', '${u.name.replace(/'/g, "'")}')"
                class="flex-1 px-2 py-1 bg-gold-100 text-royal-900 border border-gold-500/40 hover:bg-gold-500 hover:text-royal-950 rounded-lg text-[11px] font-bold transition">
                Pass
              </button>
            ` : ''}
            ${canRevokeTarget ? `
              <button onclick="revokeUserAccess('${u.id}', '${u.name.replace(/'/g, "'")}')"
                class="px-2.5 py-1 bg-red-50 text-red-700 border border-red-200 hover:bg-red-600 hover:text-white rounded-lg text-[11px] font-bold transition">
                Revoke
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  } else {
    usersPanel.classList.add('hidden');
  }

  document.getElementById('ssCountBadge').textContent = appState.spreadsheets.length;
  const listEl = document.getElementById('spreadsheetList');
  if (!appState.spreadsheets.length) {
    listEl.innerHTML = `<p class="text-xs text-slate-400 italic py-2">No spreadsheets in database</p>`;
    document.getElementById('emptyState').classList.remove('hidden');
    document.getElementById('emptyStateHint').textContent = isSuperAdmin
      ? 'Click "+ New Spreadsheet" in the royal header bar to create your first spreadsheet or pull existing records from Google Sheets.'
      : 'Ask your Super Admin to create or assign a spreadsheet to your account.';
    document.getElementById('activeSpreadsheetView').classList.add('hidden');
    return;
  }

  document.getElementById('emptyState').classList.add('hidden');
  document.getElementById('activeSpreadsheetView').classList.remove('hidden');

  if (!activeSsId || !appState.spreadsheets.some(s => s.id === activeSsId)) {
    activeSsId = appState.spreadsheets[0].id;
  }

  listEl.innerHTML = appState.spreadsheets.map(ss => {
    const isActive = ss.id === activeSsId;
    return `
      <button onclick="selectSpreadsheet('${ss.id}')"
        class="w-full text-left px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all ${
          isActive
            ? 'bg-royal-900 text-white border border-gold-500/50 shadow-sm'
            : 'hover:bg-royal-50 text-royal-900 border border-transparent'
        }">
        <div class="truncate ${isActive ? 'text-gold-400 font-bold' : ''}">${ss.name}</div>
        <div class="text-[11px] font-normal ${isActive ? 'text-indigo-200' : 'text-slate-400'} truncate">${ss.sheets.length} sheet(s)</div>
      </button>
    `;
  }).join('');

  renderActiveSpreadsheet();
}

function selectSpreadsheet(id) {
  if (isBusy) return;
  activeSsId = id;
  activeSheetName = null;
  columnFilters = {};
  document.getElementById('gridSearchInput').value = '';
  renderApp();
}

function switchSheetTab(sheetName) {
  if (isBusy) return;
  activeSheetName = sheetName;
  columnFilters = {};
  document.getElementById('gridSearchInput').value = '';
  renderActiveSpreadsheet();
}

// --- Smart Search (Name / Phone Number) & Per-Column Filtering (Within Opened Sheet Tab Only) ---
function toggleColumnFilterPanel() {
  filterPanelOpen = !filterPanelOpen;
  document.getElementById('columnFiltersContainer').classList.toggle('hidden', !filterPanelOpen);
}

function setColumnFilter(colIdx, value) {
  const clean = String(value || '').trim();
  if (clean) {
    columnFilters[colIdx] = clean;
  } else {
    delete columnFilters[colIdx];
  }
  renderActiveSpreadsheet();
}

function resetAllFilters() {
  columnFilters = {};
  document.getElementById('gridSearchInput').value = '';
  renderActiveSpreadsheet();
}

function getFilteredRowsForSheet(sheet) {
  const rawQuery = (document.getElementById('gridSearchInput').value || '').trim().toLowerCase();
  const normalizedPhoneQuery = rawQuery.replace(/[\s\-()+]/g, '');

  // Identify Name & Phone columns (plus search across visible cells)
  const namePhoneIndices = [];
  sheet.columns.forEach((col, idx) => {
    const cLower = col.toLowerCase();
    if (cLower.includes('name') || cLower.includes('phone') || cLower.includes('mobile') || cLower.includes('contact')) {
      namePhoneIndices.push(idx);
    }
  });
  const searchCols = namePhoneIndices.length ? namePhoneIndices : sheet.columns.map((_, i) => i);

  return sheet.rows
    .map((row, originalIndex) => ({ row, originalIndex }))
    .filter(({ row }) => {
      // 1. Name / Phone Number search within opened tab
      if (rawQuery) {
        const matchesSearch = searchCols.some((cIdx) => {
          const val = String(row[cIdx] || '');
          if (val === '🔒 [RESTRICTED]') return false;
          const lowerVal = val.toLowerCase();
          if (lowerVal.includes(rawQuery)) return true;
          if (normalizedPhoneQuery.length >= 3) {
            const strippedVal = val.replace(/[\s\-()+]/g, '').toLowerCase();
            if (strippedVal.includes(normalizedPhoneQuery)) return true;
          }
          return false;
        });
        if (!matchesSearch) return false;
      }

      // 2. Per-column filters (e.g. Occupation, City, Availability, etc.)
      for (const [colIdxStr, filterVal] of Object.entries(columnFilters)) {
        const cIdx = parseInt(colIdxStr, 10);
        const cellVal = String(row[cIdx] || '');
        if (cellVal === '🔒 [RESTRICTED]') return false;
        if (!cellVal.toLowerCase().includes(filterVal.toLowerCase())) {
          return false;
        }
      }
      return true;
    });
}

function renderActiveSpreadsheet() {
  const user = appState.currentUser;
  const ss = appState.spreadsheets.find(s => s.id === activeSsId);
  if (!ss) return;

  document.getElementById('ssTitle').textContent = ss.name;
  document.getElementById('ssDesc').textContent = ss.description || '';

  let scopeMsg = 'Super Admin • Full Control & Auto-Sync Active';
  if (user.role === 'admin') {
    scopeMsg = `Admin Access • Assigned Spreadsheets Only • Edit/Delete Rows & Create Editors/Viewers${user.canPrint ? ' • Print Enabled' : ''}`;
  }
  if (user.role === 'editor') scopeMsg = `Editor Access (${user.scope?.type === 'range' ? 'Range ' + user.scope.cellRange : user.scope?.type}) • View & Append New Rows Only`;
  if (user.role === 'viewer') scopeMsg = `Viewer Access (${user.scope?.type === 'range' ? 'Range ' + user.scope.cellRange : user.scope?.type}) • Strict Read-Only`;
  document.getElementById('scopeBanner').textContent = scopeMsg;

  if (!activeSheetName || !ss.sheets.some(sh => sh.name === activeSheetName)) {
    activeSheetName = ss.sheets[0].name;
  }

  document.getElementById('sheetTabs').innerHTML = ss.sheets.map(sh => `
    <button onclick="switchSheetTab('${sh.name}')"
      class="px-4 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
        sh.name === activeSheetName
          ? 'bg-royal-900 text-gold-400 border border-gold-500/40 shadow-xs'
          : 'bg-white text-royal-800 border border-slate-200 hover:bg-royal-50'
      }">
      ${sh.name}
    </button>
  `).join('');

  const sheet = ss.sheets.find(sh => sh.name === activeSheetName);

  // Build dynamic per-column filter inputs with autocomplete suggestions from unique values in this tab
  const filterContainer = document.getElementById('columnFiltersContainer');
  filterContainer.innerHTML = sheet.columns.map((col, idx) => {
    const uniqueVals = [...new Set(
      sheet.rows
        .map(r => String(r[idx] || '').trim())
        .filter(v => v && v !== '🔒 [RESTRICTED]')
    )].slice(0, 40);

    const listId = `colFilterList_${idx}`;
    const currentVal = columnFilters[idx] || '';
    return `
      <div>
        <label class="block text-[10px] font-bold uppercase tracking-wider text-royal-800 mb-1">Filter ${col}</label>
        <input type="text" list="${listId}" value="${currentVal.replace(/"/g, '&quot;')}"
          oninput="setColumnFilter(${idx}, this.value)"
          placeholder="Any ${col}..."
          class="w-full px-3 py-1.5 bg-ivory border border-slate-300 rounded-xl text-xs text-royal-950 focus:border-royal-700 outline-none" />
        <datalist id="${listId}">
          ${uniqueVals.map(v => `<option value="${v.replace(/"/g, '&quot;')}"></option>`).join('')}
        </datalist>
      </div>
    `;
  }).join('');

  const activeFilterCount = Object.keys(columnFilters).length;
  const hasAnyFilter = activeFilterCount > 0 || Boolean((document.getElementById('gridSearchInput').value || '').trim());
  const countBadge = document.getElementById('activeFilterCountBadge');
  countBadge.textContent = activeFilterCount;
  countBadge.classList.toggle('hidden', activeFilterCount === 0);
  document.getElementById('btnResetFilters').classList.toggle('hidden', !hasAnyFilter);

  const filteredRows = getFilteredRowsForSheet(sheet);
  document.getElementById('rowCountBadge').textContent = hasAnyFilter
    ? `${filteredRows.length} of ${sheet.rows.length} record(s)`
    : `${sheet.rows.length} record(s)`;

  const isSuperAdmin = user.role === 'super_admin';
  const isAdminOrSuper = user.role === 'admin' || isSuperAdmin;
  const canAppend = user.role === 'editor' || isAdminOrSuper;
  const canEditExistingCells = isAdminOrSuper;
  const canDelete = isAdminOrSuper;

  const appendForm = document.getElementById('appendRowForm');
  if (canAppend) {
    appendForm.classList.remove('hidden');
    document.getElementById('appendInputsContainer').innerHTML = sheet.columns.map((col, idx) => `
      <div>
        <label class="block text-[11px] font-bold text-royal-800 mb-1">${col}</label>
        <input type="text" data-col-idx="${idx}" required placeholder="Enter ${col}"
          class="w-full px-3 py-2 sm:py-1.5 bg-ivory border border-slate-300 rounded-xl text-xs focus:border-royal-700 focus:ring-2 focus:ring-gold-500/30 outline-none" />
      </div>
    `).join('');
  } else {
    appendForm.classList.add('hidden');
  }

  const colLetter = (i) => String.fromCharCode(65 + i);
  document.getElementById('gridHead').innerHTML = `
    <tr>
      <th class="px-3.5 py-3 w-12 text-center border-r border-white/10 text-gold-400">#</th>
      ${sheet.columns.map((c, i) => `
        <th class="px-4 py-3 border-r border-white/10">
          <div class="flex items-center justify-between gap-2">
            <span><span class="text-gold-400 font-bold mr-1.5">${colLetter(i)}</span> ${c}</span>
            ${isSuperAdmin ? `
              <span class="inline-flex items-center gap-1">
                <button onclick="promptRenameColumn(${i}, '${c.replace(/'/g, "'")}')" title="Rename Column" class="text-indigo-200 hover:text-gold-400 text-xs px-1 transition">✎</button>
                <button onclick="removeColumn(${i}, '${c.replace(/'/g, "'")}')" title="Remove Column" class="text-indigo-200 hover:text-red-400 text-xs font-bold px-1 transition">×</button>
              </span>
            ` : ''}
          </div>
        </th>
      `).join('')}
      ${canDelete ? '<th class="px-4 py-3 text-right text-gold-400">Actions</th>' : ''}
    </tr>
  `;

  const bounds = sheet._rangeBounds || null;
  document.getElementById('gridBody').innerHTML = filteredRows.map(({ row, originalIndex: rIdx }) => {
    const cellsHtml = row.map((val, cIdx) => {
      const isRestricted = val === '🔒 [RESTRICTED]';
      const outOfBounds = bounds && (rIdx < bounds.r1 || rIdx > bounds.r2 || cIdx < bounds.c1 || cIdx > bounds.c2);
      const cellEditable = canEditExistingCells && !isRestricted && !outOfBounds;

      if (cellEditable) {
        return `
          <td class="p-0 border-r border-slate-200">
            <input type="text" value="${val.replace(/"/g, '&quot;')}"
              onchange="updateCell(${rIdx}, ${cIdx}, this.value, this)"
              class="cell-input w-full px-4 py-2.5 text-sm bg-transparent text-royal-950" />
          </td>
        `;
      }
      return `<td class="px-4 py-2.5 border-r border-slate-200 ${isRestricted ? 'text-slate-400 italic bg-slate-50/90' : 'text-royal-950'}">${val}</td>`;
    }).join('');

    return `
      <tr class="hover:bg-royal-50/60 transition-colors">
        <td class="px-3.5 py-2.5 text-center text-xs text-slate-400 border-r border-slate-200">${rIdx + 1}</td>
        ${cellsHtml}
        ${canDelete ? `
          <td class="px-4 py-2.5 text-right">
            <button onclick="deleteRow(${rIdx})" class="px-2.5 py-1 bg-red-50 text-red-700 hover:bg-red-600 hover:text-white rounded-lg text-xs font-bold transition">
              Delete
            </button>
          </td>` : ''}
      </tr>
    `;
  }).join('') || `<tr><td colspan="${sheet.columns.length + 2}" class="text-center py-10 text-xs text-slate-400">No matching records in this sheet tab.</td></tr>`;
}

// =========================================================================
// SELECTIVE PRINT / PDF EXPORT BUILDER (Super Admin & Permitted Admins Only)
// =========================================================================
function openPrintModal() {
  if (isBusy) return;
  if (!canCurrentUserPrint()) {
    return showToast('Print permission is restricted. Ask Super Admin to enable Print Access for your Admin account.', 'error');
  }
  const ss = appState.spreadsheets.find(s => s.id === activeSsId);
  if (!ss) return;

  document.getElementById('printTabScope').value = 'current';
  document.getElementById('printRowMode').value = 'filtered';
  document.getElementById('printCustomRangeInput').value = '';
  togglePrintRangeInput();
  populatePrintColumns();
  openModal('modalPrintBuilder');
}

function populatePrintColumns() {
  const ss = appState.spreadsheets.find(s => s.id === activeSsId);
  if (!ss) return;
  const sheet = ss.sheets.find(sh => sh.name === activeSheetName) || ss.sheets[0];
  const colLetter = (i) => String.fromCharCode(65 + i);

  document.getElementById('printColsCheckboxes').innerHTML = sheet.columns.map((col, idx) => `
    <label class="flex items-center gap-2 cursor-pointer py-0.5">
      <input type="checkbox" value="${idx}" class="print-col-cb accent-royal-900" checked />
      <span class="font-medium text-royal-900 truncate"><strong>${colLetter(idx)}:</strong> ${col}</span>
    </label>
  `).join('');
}

function toggleAllPrintCols(checked) {
  document.querySelectorAll('.print-col-cb').forEach(cb => { cb.checked = checked; });
}

function togglePrintRangeInput() {
  const mode = document.getElementById('printRowMode').value;
  const wrap = document.getElementById('printCustomRangeWrap');
  const label = document.getElementById('printCustomRangeLabel');
  const inp = document.getElementById('printCustomRangeInput');

  if (mode === 'row_range') {
    wrap.classList.remove('hidden');
    label.textContent = 'Row Numbers (e.g. 1-15 or 1,3,5-8)';
    inp.placeholder = '1-15';
  } else if (mode === 'cell_range') {
    wrap.classList.remove('hidden');
    label.textContent = 'Excel Cell Range (e.g. A1:C10)';
    inp.placeholder = 'A1:C10';
  } else {
    wrap.classList.add('hidden');
  }
}

function parseRowSelection(spec, totalRows) {
  const indices = new Set();
  String(spec || '').split(',').forEach(part => {
    const clean = part.trim();
    if (!clean) return;
    if (clean.includes('-')) {
      const [a, b] = clean.split('-').map(n => parseInt(n.trim(), 10));
      if (!isNaN(a) && !isNaN(b)) {
        const start = Math.max(1, Math.min(a, b));
        const end = Math.min(totalRows, Math.max(a, b));
        for (let i = start; i <= end; i++) indices.add(i - 1);
      }
    } else {
      const single = parseInt(clean, 10);
      if (!isNaN(single) && single >= 1 && single <= totalRows) {
        indices.add(single - 1);
      }
    }
  });
  return [...indices].sort((a, b) => a - b);
}

function parseCellRangeClient(rangeStr) {
  if (!rangeStr || !rangeStr.includes(':')) return null;
  const [start, end] = rangeStr.trim().toUpperCase().split(':');
  const colToIdx = (colStr) => {
    let idx = 0;
    for (let i = 0; i < colStr.length; i++) idx = idx * 26 + (colStr.charCodeAt(i) - 64);
    return idx - 1;
  };
  const sMatch = start.match(/^([A-Z]+)(\d+)$/);
  const eMatch = end.match(/^([A-Z]+)(\d+)$/);
  if (!sMatch || !eMatch) return null;
  return {
    c1: Math.min(colToIdx(sMatch[1]), colToIdx(eMatch[1])),
    r1: Math.min(parseInt(sMatch[2], 10) - 1, parseInt(eMatch[2], 10) - 1),
    c2: Math.max(colToIdx(sMatch[1]), colToIdx(eMatch[1])),
    r2: Math.max(parseInt(sMatch[2], 10) - 1, parseInt(eMatch[2], 10) - 1)
  };
}

function executeSelectivePrint() {
  if (!canCurrentUserPrint()) return;
  const ss = appState.spreadsheets.find(s => s.id === activeSsId);
  if (!ss) return;

  const tabScope = document.getElementById('printTabScope').value;
  const rowMode = document.getElementById('printRowMode').value;
  const customRangeRaw = document.getElementById('printCustomRangeInput').value.trim();

  let selectedColIndices = [...document.querySelectorAll('.print-col-cb:checked')].map(cb => parseInt(cb.value, 10));
  if (rowMode !== 'cell_range' && !selectedColIndices.length) {
    return showToast('Select at least one column to print.', 'error');
  }

  let cellBounds = null;
  if (rowMode === 'cell_range') {
    cellBounds = parseCellRangeClient(customRangeRaw);
    if (!cellBounds) {
      return showToast('Enter a valid cell range like A1:C10.', 'error');
    }
  }

  const targetSheets = tabScope === 'all_tabs'
    ? ss.sheets
    : [ss.sheets.find(sh => sh.name === activeSheetName) || ss.sheets[0]];

  const user = appState.currentUser;
  const nowStr = new Date().toLocaleString();

  const tablesHtml = targetSheets.map(sh => {
    let colsToRender = cellBounds
      ? sh.columns.map((_, i) => i).filter(i => i >= cellBounds.c1 && i <= cellBounds.c2)
      : selectedColIndices.filter(i => i < sh.columns.length);

    if (!colsToRender.length) colsToRender = sh.columns.map((_, i) => i);

    let rowsToRender = [];
    if (rowMode === 'filtered' && sh.name === activeSheetName) {
      rowsToRender = getFilteredRowsForSheet(sh);
    } else if (rowMode === 'row_range') {
      const picked = parseRowSelection(customRangeRaw, sh.rows.length);
      rowsToRender = picked.map(idx => ({ row: sh.rows[idx], originalIndex: idx }));
    } else if (rowMode === 'cell_range' && cellBounds) {
      for (let r = cellBounds.r1; r <= Math.min(cellBounds.r2, sh.rows.length - 1); r++) {
        if (r >= 0) rowsToRender.push({ row: sh.rows[r], originalIndex: r });
      }
    } else {
      rowsToRender = sh.rows.map((row, originalIndex) => ({ row, originalIndex }));
    }

    return `
      <div style="margin-bottom:22px;">
        <div style="font-weight:700;font-size:13px;color:#16123B;margin-bottom:6px;">
          Sheet Tab: ${sh.name} (${rowsToRender.length} record${rowsToRender.length === 1 ? '' : 's'})
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:42px;">#</th>
              ${colsToRender.map(cIdx => `<th>${sh.columns[cIdx]}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${rowsToRender.map(({ row, originalIndex }) => `
              <tr>
                <td>${originalIndex + 1}</td>
                ${colsToRender.map(cIdx => `<td>${row[cIdx] !== undefined ? row[cIdx] : ''}</td>`).join('')}
              </tr>
            `).join('') || `<tr><td colspan="${colsToRender.length + 1}" style="text-align:center;color:#64748B;">No records in selection</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
  }).join('');

  document.getElementById('printOutputArea').innerHTML = `
    <div style="border-bottom:2px solid #D4AF37;padding-bottom:10px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:flex-end;">
      <div>
        <div style="font-size:18px;font-weight:800;color:#16123B;">DCDS SheetVault</div>
        <div style="font-size:12px;color:#475569;margin-top:2px;">Spreadsheet: <strong>${ss.name}</strong></div>
      </div>
      <div style="text-align:right;font-size:11px;color:#475569;">
        <div>Printed by: <strong>${user.name} (${user.id})</strong></div>
        <div>Date &amp; Time: ${nowStr}</div>
      </div>
    </div>
    ${tablesHtml}
    <div style="margin-top:18px;padding-top:8px;border-top:1px solid #CBD5E1;font-size:10px;color:#64748B;display:flex;justify-content:space-between;">
      <span>DCDS SheetVault — Official Data Export</span>
      <span>Developed and managed by Digital Cielo (digitalcielo.com)</span>
    </div>
  `;

  closeModal('modalPrintBuilder');
  setTimeout(() => {
    window.print();
  }, 150);
}

// --- Super Admin: Edit User Details Modal ---
function openEditUserModal(targetUserId) {
  if (isBusy) return;
  const target = appState.users.find((u) => u.id === targetUserId);
  if (!target) return;

  document.getElementById('editUserId').value = target.id;
  document.getElementById('editUserName').value = target.name || '';
  document.getElementById('editUserEmail').value = target.email || '';
  document.getElementById('editUserPhone').value = target.phone || '';
  document.getElementById('editUserNotes').value = target.notes || '';
  document.getElementById('editUserPassword').value = target.password || '';
  document.getElementById('editSendEmail').checked = Boolean(target.email);

  const isTargetSuper = target.role === 'super_admin';
  document.getElementById('editUserRoleScopeSection').classList.toggle('hidden', isTargetSuper);

  if (!isTargetSuper) {
    document.getElementById('editUserRole').value = target.role;
    document.getElementById('editCanPrint').checked = Boolean(target.canPrint);
    const assignedIds = target.scope?.spreadsheetIds || [];
    document.getElementById('editSsCheckboxes').innerHTML = appState.spreadsheets.map((ss) => `
      <label class="flex items-center gap-2 cursor-pointer py-0.5">
        <input type="checkbox" value="${ss.id}" class="edit-ss-cb accent-royal-900" ${assignedIds.includes(ss.id) ? 'checked' : ''} />
        <span class="font-medium text-royal-900">${ss.name}</span>
      </label>
    `).join('');

    document.getElementById('editScopeType').value = target.scope?.type || 'spreadsheet';
    document.getElementById('editSheetName').value = target.scope?.sheetName || 'Sheet1';
    document.getElementById('editCellRange').value = target.scope?.cellRange || '';
    toggleEditScopeFields();
    toggleEditRangeInput();
  }

  openModal('modalEditUser');
}

function toggleEditScopeFields() {
  const role = document.getElementById('editUserRole').value;
  document.getElementById('editScopeGranularityBox').classList.toggle('hidden', role === 'admin');
  document.getElementById('editAdminPrintWrap').classList.toggle('hidden', role !== 'admin');
}

function toggleEditRangeInput() {
  const st = document.getElementById('editScopeType').value;
  document.getElementById('editSheetNameWrap').classList.toggle('hidden', st === 'spreadsheet');
  document.getElementById('editCellRangeWrap').classList.toggle('hidden', st !== 'range');
}

async function submitEditUser() {
  if (isBusy) return;
  const targetUserId = document.getElementById('editUserId').value;
  const name = document.getElementById('editUserName').value.trim();
  const password = document.getElementById('editUserPassword').value.trim();
  if (!name || !password) return showToast('Name and password are required.', 'error');

  const role = document.getElementById('editUserRole').value;
  const spreadsheetIds = [...document.querySelectorAll('.edit-ss-cb:checked')].map((cb) => cb.value);
  const scopeType = role === 'admin' ? 'spreadsheet' : document.getElementById('editScopeType').value;

  const payload = {
    actorId: appState.currentUser.id,
    name,
    email: document.getElementById('editUserEmail').value.trim(),
    phone: document.getElementById('editUserPhone').value.trim(),
    notes: document.getElementById('editUserNotes').value.trim(),
    password,
    role,
    canPrint: role === 'admin' ? document.getElementById('editCanPrint').checked : false,
    sendEmail: document.getElementById('editSendEmail').checked,
    scope: {
      type: scopeType,
      spreadsheetIds,
      sheetName: document.getElementById('editSheetName').value.trim() || 'Sheet1',
      cellRange: document.getElementById('editCellRange').value.trim().toUpperCase()
    }
  };

  closeModal('modalEditUser');
  showLoader('Updating User', `Saving changes & syncing ${targetUserId}...`);
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(targetUserId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data;
      renderApp();
      const emailSent = data.syncStatus?.emailResult?.sent;
      showToast(emailSent ? `Updated ${targetUserId} & emailed notification` : `Updated ${targetUserId} & synced`);
    } else {
      showToast(data.error || 'Could not update user', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while updating user', 'error');
  }
}

// Change Password (Admin & Super Admin)
async function promptChangePassword(targetUserId, targetName) {
  if (isBusy) return;
  const newPassword = prompt(`Enter new password for ${targetName} (${targetUserId}):`);
  if (!newPassword || !newPassword.trim()) return;
  showLoader('Updating Credentials', `Changing password for ${targetUserId}...`);
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(targetUserId)}/password`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, newPassword: newPassword.trim() })
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data;
      renderApp();
      showToast(`Password updated & auto-synced for ${targetUserId}`);
    } else {
      showToast(data.error || 'Could not change password', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while updating password', 'error');
  }
}

// Revoke Access + Automated Revocation Email
async function revokeUserAccess(targetUserId, targetName) {
  if (isBusy) return;
  if (!confirm(`Revoke access for ${targetName} (${targetUserId})? They will immediately lose access and receive a revocation email if Gmail is on file.`)) return;
  showLoader('Revoking Access', `Removing ${targetUserId} & sending revocation notice...`);
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(targetUserId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id })
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data;
      renderApp();
      const emailSent = data.syncStatus?.emailResult?.sent;
      showToast(emailSent ? `Revoked ${targetUserId} & sent revocation email` : `Access revoked for ${targetUserId}`);
    } else {
      showToast(data.error || 'Could not revoke access', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while revoking access', 'error');
  }
}

// Manual Push/Pull Sync with Google Sheets
async function syncWithGoogleSheet(direction) {
  if (isBusy) return;
  showLoader(
    direction === 'pull' ? 'Pulling Data' : 'Syncing SheetVault',
    direction === 'pull' ? 'Fetching latest records from Google Sheets...' : 'Pushing spreadsheets & user credentials to Google Sheets...'
  );
  try {
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, direction })
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data.state;
      renderApp();
      showToast(data.message);
    } else {
      showToast(data.error || 'Sync failed', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error during sync', 'error');
  }
}

document.getElementById('appendRowForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy) return;

  const inputs = [...document.querySelectorAll('#appendInputsContainer input')];
  const rowValues = inputs.map(inp => inp.value);
  showLoader('Appending Record', 'Saving row & auto-syncing to Google Sheet...');
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/sheets/${encodeURIComponent(activeSheetName)}/rows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, rowValues })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast('Row added & auto-synced to sheet');
    } else {
      const err = await res.json();
      showToast(err.error, 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while adding row', 'error');
  }
});

async function updateCell(rowIndex, colIndex, value, inputEl) {
  if (isBusy) return;
  showLoader('Saving Cell', 'Updating value & auto-syncing to Google Sheet...');
  if (inputEl) inputEl.disabled = true;

  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/sheets/${encodeURIComponent(activeSheetName)}/cell`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, rowIndex, colIndex, value })
    });
    hideLoader();
    if (inputEl) inputEl.disabled = false;
    if (res.ok) {
      appState = await res.json();
      showToast('Cell saved & auto-synced');
    } else {
      const err = await res.json();
      showToast(err.error, 'error');
      refreshState();
    }
  } catch (err) {
    hideLoader();
    if (inputEl) inputEl.disabled = false;
    showToast('Network error while saving cell', 'error');
  }
}

async function deleteRow(rowIndex) {
  if (isBusy) return;
  if (!confirm(`Delete row ${rowIndex + 1}?`)) return;
  showLoader('Deleting Record', 'Removing row & auto-syncing to Google Sheet...');
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/sheets/${encodeURIComponent(activeSheetName)}/rows/${rowIndex}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast('Row deleted & auto-synced');
    } else {
      const err = await res.json();
      showToast(err.error, 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while deleting row', 'error');
  }
}

function toggleNewSsColumns() {
  const mode = document.getElementById('newSsColumnMode').value;
  const wrap = document.getElementById('newSsCustomColsWrap');
  const label = document.getElementById('newSsCustomColsLabel');
  const input = document.getElementById('newSsExtraCols');

  if (mode === 'default') {
    wrap.classList.add('hidden');
  } else if (mode === 'default_more') {
    wrap.classList.remove('hidden');
    label.textContent = 'Extra Columns to Add After Name & Phone Number (Comma-separated) *';
    input.placeholder = 'e.g. Occupation, Area, Availability';
  } else if (mode === 'fresh') {
    wrap.classList.remove('hidden');
    label.textContent = 'Fresh Custom Columns (Comma-separated, no defaults) *';
    input.placeholder = 'e.g. Item Code, Stock Qty, Warehouse';
  }
}

async function createSpreadsheet() {
  if (isBusy) return;
  const name = document.getElementById('newSsName').value.trim();
  if (!name) return showToast('Spreadsheet name is required', 'error');
  const description = document.getElementById('newSsDesc').value.trim();
  const columnMode = document.getElementById('newSsColumnMode').value;
  const extraColumns = document.getElementById('newSsExtraCols').value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if ((columnMode === 'default_more' || columnMode === 'fresh') && !extraColumns.length) {
    return showToast('Please enter at least one column name.', 'error');
  }

  document.getElementById('newSsName').value = '';
  document.getElementById('newSsDesc').value = '';
  document.getElementById('newSsExtraCols').value = '';
  document.getElementById('newSsColumnMode').value = 'default';
  toggleNewSsColumns();
  closeModal('modalNewSpreadsheet');

  showLoader('Creating Spreadsheet', `Initializing "${name}" & auto-syncing...`);
  try {
    const res = await fetch('/api/spreadsheets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, name, description, columnMode, extraColumns })
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data;
      renderApp();
      showToast(`Created "${name}" & auto-synced`);
    } else {
      showToast(data.error || 'Could not create spreadsheet', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while creating spreadsheet', 'error');
  }
}

async function promptAddColumn() {
  if (isBusy) return;
  const colName = prompt('Enter new column header name:');
  if (!colName) return;
  showLoader('Updating Schema', `Adding column "${colName}" & auto-syncing...`);
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, action: 'add_column', sheetName: activeSheetName, newColumnName: colName })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast(`Column "${colName}" added & auto-synced`);
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while adding column', 'error');
  }
}

async function promptRenameColumn(colIndex, currentName) {
  if (isBusy) return;
  const newName = prompt(`Rename column "${currentName}" to:`, currentName);
  if (!newName || newName.trim() === currentName) return;
  showLoader('Renaming Column', `Updating "${currentName}" to "${newName.trim()}"...`);
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actorId: appState.currentUser.id,
        action: 'rename_column',
        sheetName: activeSheetName,
        colIndex,
        newColumnName: newName.trim()
      })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast('Column renamed & auto-synced');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while renaming column', 'error');
  }
}

async function removeColumn(colIndex, colName) {
  if (isBusy) return;
  if (!confirm(`Remove column "${colName}" and all data inside this column?`)) return;
  showLoader('Removing Column', `Deleting "${colName}" & auto-syncing...`);
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actorId: appState.currentUser.id,
        action: 'remove_column',
        sheetName: activeSheetName,
        colIndex
      })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast(`Column "${colName}" removed & auto-synced`);
    } else {
      const err = await res.json();
      showToast(err.error, 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while removing column', 'error');
  }
}

async function promptAddSheet() {
  if (isBusy) return;
  const sName = prompt('Enter new Sheet Tab name:');
  if (!sName) return;
  const customColsRaw = prompt(
    'Enter comma-separated columns for this tab (or leave blank to use Default: Name, Phone Number):',
    ''
  );
  const columns = customColsRaw
    ? customColsRaw.split(',').map(s => s.trim()).filter(Boolean)
    : [];

  showLoader('Adding Sheet Tab', `Creating tab "${sName}" & auto-syncing...`);
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, action: 'add_sheet', sheetName: sName, columns })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      renderApp();
      showToast(`Sheet tab "${sName}" created & auto-synced`);
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while adding sheet tab', 'error');
  }
}

async function deleteCurrentSpreadsheet() {
  if (isBusy) return;
  if (!confirm('Permanently delete this entire spreadsheet?')) return;
  showLoader('Deleting Spreadsheet', 'Removing spreadsheet & auto-syncing...');
  try {
    const res = await fetch(`/api/spreadsheets/${activeSsId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id })
    });
    hideLoader();
    if (res.ok) {
      appState = await res.json();
      activeSsId = null;
      renderApp();
      showToast('Spreadsheet deleted & auto-synced');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while deleting spreadsheet', 'error');
  }
}

function openGrantModal() {
  if (isBusy) return;
  if (!appState.spreadsheets.length) {
    return showToast('Create at least one spreadsheet before granting access.', 'error');
  }

  const actorRole = appState.currentUser.role;
  if (actorRole !== 'super_admin' && actorRole !== 'admin') {
    return showToast('Only Super Admin or Admin can create users.', 'error');
  }

  document.getElementById('grantUserId').value = appState.nextDcdsId;

  const optAdmin = document.getElementById('optAdminRole');
  optAdmin.disabled = actorRole !== 'super_admin';
  optAdmin.hidden = optAdmin.disabled;

  document.getElementById('grantSsCheckboxes').innerHTML = appState.spreadsheets.map(ss => `
    <label class="flex items-center gap-2 cursor-pointer py-0.5">
      <input type="checkbox" value="${ss.id}" class="grant-ss-cb accent-royal-900" checked />
      <span class="font-medium text-royal-900">${ss.name}</span>
    </label>
  `).join('');

  document.getElementById('grantName').value = '';
  document.getElementById('grantEmail').value = '';
  document.getElementById('grantPhone').value = '';
  document.getElementById('grantNotes').value = '';
  document.getElementById('grantPassword').value = 'dcds@2026';
  document.getElementById('grantRole').value = 'viewer';
  document.getElementById('grantCanPrint').checked = false;
  document.getElementById('grantScopeType').value = 'spreadsheet';
  document.getElementById('grantSheetName').value = 'Sheet1';
  document.getElementById('grantCellRange').value = '';
  document.getElementById('grantSendEmail').checked = true;

  toggleScopeFields();
  toggleRangeInput();
  openModal('modalGrantAccess');
}

function toggleScopeFields() {
  const role = document.getElementById('grantRole').value;
  const isSuper = appState?.currentUser?.role === 'super_admin';
  document.getElementById('scopeGranularityBox').classList.toggle('hidden', role === 'admin');
  document.getElementById('grantAdminPrintWrap').classList.toggle('hidden', !(role === 'admin' && isSuper));
}

function toggleRangeInput() {
  const st = document.getElementById('grantScopeType').value;
  document.getElementById('grantSheetNameWrap').classList.toggle('hidden', st === 'spreadsheet');
  document.getElementById('grantCellRangeWrap').classList.toggle('hidden', st !== 'range');
}

async function submitGrantAccess() {
  if (isBusy) return;
  const role = document.getElementById('grantRole').value;
  const spreadsheetIds = [...document.querySelectorAll('.grant-ss-cb:checked')].map(cb => cb.value);
  if (!spreadsheetIds.length) return showToast('Select at least one spreadsheet.', 'error');

  const scopeType = role === 'admin' ? 'spreadsheet' : document.getElementById('grantScopeType').value;
  const payload = {
    actorId: appState.currentUser.id,
    name: document.getElementById('grantName').value,
    email: document.getElementById('grantEmail').value,
    phone: document.getElementById('grantPhone').value,
    notes: document.getElementById('grantNotes').value,
    password: document.getElementById('grantPassword').value,
    role,
    canPrint: role === 'admin' ? document.getElementById('grantCanPrint').checked : false,
    sendEmail: document.getElementById('grantSendEmail').checked,
    scope: {
      type: scopeType,
      spreadsheetIds,
      sheetName: document.getElementById('grantSheetName').value.trim() || 'Sheet1',
      cellRange: document.getElementById('grantCellRange').value.trim().toUpperCase()
    }
  };

  closeModal('modalGrantAccess');
  resetGrantModalFields();

  showLoader('Generating User ID', 'Creating credentials, syncing & emailing notice...');
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data.state;
      document.getElementById('grantUserId').value = appState.nextDcdsId;
      renderApp();
      const emailSent = data.syncStatus?.emailResult?.sent;
      const emailTag = emailSent ? ' • Email sent!' : '';
      showToast(`Created ${data.createdUser.id} (${data.createdUser.role.toUpperCase()}) • Pass: ${data.createdUser.password}${emailTag}`);
    } else {
      showToast(data.error, 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while creating user', 'error');
  }
}

async function saveWebhook() {
  if (isBusy) return;
  const webhookUrl = document.getElementById('webhookInput').value;
  closeModal('modalGoogleSync');
  showLoader('Connecting Sheet', 'Testing Google Apps Script webhook...');
  try {
    const res = await fetch('/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorId: appState.currentUser.id, webhookUrl })
    });
    const data = await res.json();
    hideLoader();
    if (res.ok) {
      appState = data;
      renderApp();
      showToast('Google Sheets connected & auto-synced');
    } else {
      showToast(data.error || 'Webhook connection failed', 'error');
    }
  } catch (err) {
    hideLoader();
    showToast('Network error while saving webhook', 'error');
  }
}

function openModal(id) {
  if (isBusy) return;
  if (id === 'modalGoogleSync') {
    document.getElementById('webhookInput').value = appState.googleSheetWebhook || '';
  }
  const el = document.getElementById(id);
  el.classList.remove('hidden');
  el.classList.add('flex');
}

function closeModal(id) {
  if (isBusy) return;
  const el = document.getElementById(id);
  el.classList.add('hidden');
  el.classList.remove('flex');
}
