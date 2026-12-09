const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'database.json');
const ENV_WEBHOOK = process.env.GOOGLE_SHEET_WEBHOOK || '';

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Clean Initial Database (Only Super Admin DCDS001, zero dummy spreadsheets)
const DEFAULT_DB = {
  googleSheetWebhook: '',
  users: [
    {
      id: 'DCDS001',
      name: 'Super Admin (Owner)',
      email: 'superadmin@digitalcielo.com',
      password: 'admin123',
      role: 'super_admin',
      scope: { type: 'all' }
    }
  ],
  spreadsheets: []
};

let memoryDB = null;

async function pullFromGoogleSheets(webhookUrl) {
  if (!webhookUrl || !webhookUrl.startsWith('https://')) return null;
  try {
    const resp = await fetch(webhookUrl);
    const remoteData = await resp.json();
    if (
      remoteData &&
      !remoteData.empty &&
      Array.isArray(remoteData.users) &&
      Array.isArray(remoteData.spreadsheets)
    ) {
      remoteData.googleSheetWebhook = webhookUrl;
      return remoteData;
    }
  } catch (err) {
    console.error('Google Sheets pull warning:', err.message);
  }
  return null;
}

async function pushToGoogleSheets(webhookUrl, data) {
  if (!webhookUrl || !webhookUrl.startsWith('https://')) return false;
  try {
    const resp = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'syncAll', payload: data })
    });
    const resJson = await resp.json();
    return Boolean(resJson && resJson.ok);
  } catch (err) {
    console.error('Google Sheets push warning:', err.message);
    return false;
  }
}

// Load database from Google Sheets on server startup (if configured)
async function initDB() {
  let savedWebhook = ENV_WEBHOOK;
  if (!savedWebhook && fs.existsSync(DB_FILE)) {
    try {
      savedWebhook = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).googleSheetWebhook || '';
    } catch (_) {}
  }

  const remoteData = await pullFromGoogleSheets(savedWebhook);
  if (remoteData) {
    memoryDB = remoteData;
    fs.writeFileSync(DB_FILE, JSON.stringify(memoryDB, null, 2), 'utf8');
    console.log('Loaded live database from Google Sheets successfully.');
    return;
  }

  if (fs.existsSync(DB_FILE)) {
    memoryDB = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } else {
    memoryDB = JSON.parse(JSON.stringify(DEFAULT_DB));
    if (ENV_WEBHOOK) memoryDB.googleSheetWebhook = ENV_WEBHOOK;
    fs.writeFileSync(DB_FILE, JSON.stringify(memoryDB, null, 2), 'utf8');
  }
}

function readDB() {
  if (!memoryDB) {
    memoryDB = fs.existsSync(DB_FILE)
      ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
      : JSON.parse(JSON.stringify(DEFAULT_DB));
  }
  return memoryDB;
}

function writeDB(data) {
  if (ENV_WEBHOOK && !data.googleSheetWebhook) {
    data.googleSheetWebhook = ENV_WEBHOOK;
  }
  memoryDB = data;
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');

  const targetWebhook = ENV_WEBHOOK || data.googleSheetWebhook;
  if (targetWebhook && targetWebhook.startsWith('https://')) {
    pushToGoogleSheets(targetWebhook, data);
  }
}

// Helper: Generate next DCDS ID (+1 from highest existing ID)
function getNextDcdsId(users) {
  let maxNum = 0;
  users.forEach((u) => {
    const match = String(u.id).match(/^DCDS(\d+)$/i);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > maxNum) maxNum = num;
    }
  });
  const nextNum = maxNum + 1;
  return 'DCDS' + String(nextNum).padStart(3, '0');
}

// Helper: Parse Excel-style cell range e.g. "A1:B4"
function parseRange(rangeStr) {
  if (!rangeStr || !rangeStr.includes(':')) return null;
  const [start, end] = rangeStr.trim().toUpperCase().split(':');
  const colToIdx = (colStr) => {
    let idx = 0;
    for (let i = 0; i < colStr.length; i++) {
      idx = idx * 26 + (colStr.charCodeAt(i) - 64);
    }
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

// Filter database response based on authenticated user's role & scope
function filterStateForUser(db, user) {
  const nextId = getNextDcdsId(db.users);
  const activeWebhook = ENV_WEBHOOK || db.googleSheetWebhook || '';

  if (user.role === 'super_admin') {
    return {
      currentUser: user,
      nextDcdsId: nextId,
      googleSheetWebhook: activeWebhook,
      isSynced: Boolean(activeWebhook),
      users: db.users, // Full user list with passwords for Super Admin
      spreadsheets: db.spreadsheets
    };
  }

  const allowedIds = user.scope?.spreadsheetIds || [];
  const filteredSpreadsheets = db.spreadsheets
    .filter((ss) => allowedIds.includes(ss.id))
    .map((ss) => {
      if (user.role === 'admin' || user.scope?.type === 'spreadsheet') {
        return ss;
      }
      const targetSheet = user.scope?.sheetName;
      const rangeBounds = user.scope?.type === 'range' ? parseRange(user.scope?.cellRange) : null;

      return {
        ...ss,
        sheets: ss.sheets
          .filter((sh) => !targetSheet || sh.name === targetSheet)
          .map((sh) => {
            if (!rangeBounds) return sh;
            const maskedRows = sh.rows.map((row, rIdx) =>
              row.map((val, cIdx) => {
                const inRow = rIdx >= rangeBounds.r1 && rIdx <= rangeBounds.r2;
                const inCol = cIdx >= rangeBounds.c1 && cIdx <= rangeBounds.c2;
                return inRow && inCol ? val : '🔒 [RESTRICTED]';
              })
            );
            return { ...sh, rows: maskedRows, _rangeBounds: rangeBounds };
          })
      };
    });

  // Only Admin (and Super Admin above) can view users & passwords; Editors/Viewers receive []
  let visibleUsers = [];
  if (user.role === 'admin') {
    visibleUsers = db.users.filter(
      (u) =>
        u.role !== 'super_admin' &&
        (u.id === user.id ||
          (u.scope?.spreadsheetIds || []).some((id) => allowedIds.includes(id)))
    );
  }

  return {
    currentUser: user,
    nextDcdsId: nextId,
    isSynced: Boolean(activeWebhook),
    users: visibleUsers,
    spreadsheets: filteredSpreadsheets
  };
}

// --- API ROUTES ---

// Login Endpoint (Accepts DCDS ID or Gmail + Password)
app.post('/api/login', (req, res) => {
  const { identifier, password } = req.body;
  const db = readDB();
  const cleanId = String(identifier || '').trim().toLowerCase();
  const user = db.users.find(
    (u) =>
      (u.id.toLowerCase() === cleanId || (u.email && u.email.toLowerCase() === cleanId)) &&
      u.password === password
  );
  if (!user) {
    return res.status(401).json({ error: 'Invalid DCDS ID / Gmail or Password' });
  }
  res.json(filterStateForUser(db, user));
});

// Get State for Logged-in User
app.get('/api/state/:userId', (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found or access revoked' });
  res.json(filterStateForUser(db, user));
});

// Manual Two-Way Sync with Google Sheets (Admin & Super Admin)
app.post('/api/sync', async (req, res) => {
  const { actorId, direction } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
    return res.status(403).json({ error: 'Only Admin or Super Admin can trigger spreadsheet sync.' });
  }
  const targetWebhook = ENV_WEBHOOK || db.googleSheetWebhook;
  if (!targetWebhook) {
    return res.status(400).json({ error: 'No Google Sheet Webhook URL configured yet.' });
  }

  if (direction === 'pull') {
    const remoteData = await pullFromGoogleSheets(targetWebhook);
    if (!remoteData) {
      return res.status(502).json({ error: 'Could not pull data from Google Sheets (or sheet is empty).' });
    }
    memoryDB = remoteData;
    fs.writeFileSync(DB_FILE, JSON.stringify(memoryDB, null, 2), 'utf8');
    const refreshedActor = memoryDB.users.find((u) => u.id === actorId) || actor;
    return res.json({ message: 'Pulled latest data from Google Sheets.', state: filterStateForUser(memoryDB, refreshedActor) });
  }

  const ok = await pushToGoogleSheets(targetWebhook, db);
  if (!ok) {
    return res.status(502).json({ error: 'Failed to push data to Google Sheets.' });
  }
  res.json({ message: 'Synced all spreadsheets and users to Google Sheets.', state: filterStateForUser(db, actor) });
});

// Create New Spreadsheet (Super Admin Only)
app.post('/api/spreadsheets', (req, res) => {
  const { actorId, name, description, columnMode, extraColumns } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can create spreadsheets.' });
  }

  const cleanCustom = Array.isArray(extraColumns)
    ? extraColumns.map((c) => String(c).trim()).filter(Boolean)
    : [];

  let columns = [];
  if (columnMode === 'fresh') {
    if (!cleanCustom.length) {
      return res.status(400).json({ error: 'Enter at least one column name for a Fresh spreadsheet.' });
    }
    columns = cleanCustom;
  } else if (columnMode === 'default_more') {
    columns = ['Name', 'Phone Number', ...cleanCustom];
  } else {
    columns = ['Name', 'Phone Number'];
  }

  const newSs = {
    id: 'ss_' + Date.now(),
    name: String(name || 'Untitled Spreadsheet').trim(),
    description: String(description || '').trim(),
    sheets: [
      {
        name: 'Sheet1',
        columns,
        rows: []
      }
    ]
  };
  db.spreadsheets.push(newSs);
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Delete Spreadsheet (Super Admin Only)
app.delete('/api/spreadsheets/:ssId', (req, res) => {
  const { actorId } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can delete spreadsheets.' });
  }
  db.spreadsheets = db.spreadsheets.filter((s) => s.id !== req.params.ssId);
  // Clean up revoked spreadsheet ID from user scopes
  db.users.forEach((u) => {
    if (u.scope && Array.isArray(u.scope.spreadsheetIds)) {
      u.scope.spreadsheetIds = u.scope.spreadsheetIds.filter((id) => id !== req.params.ssId);
    }
  });
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Add, Rename, or Remove Column / Add Sheet Tab (Super Admin Only)
app.post('/api/spreadsheets/:ssId/structure', (req, res) => {
  const { actorId, action, sheetName, newColumnName, colIndex, columns } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can modify sheet structure.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });

  if (action === 'add_sheet' && sheetName) {
    const customTabCols = Array.isArray(columns)
      ? columns.map((c) => String(c).trim()).filter(Boolean)
      : [];
    ss.sheets.push({
      name: String(sheetName).trim(),
      columns: customTabCols.length ? customTabCols : ['Name', 'Phone Number'],
      rows: []
    });
  } else if (action === 'add_column' && sheetName && newColumnName) {
    const sh = ss.sheets.find((s) => s.name === sheetName);
    if (sh) {
      sh.columns.push(String(newColumnName).trim());
      sh.rows.forEach((r) => r.push(''));
    }
  } else if (action === 'remove_column' && sheetName && typeof colIndex === 'number') {
    const sh = ss.sheets.find((s) => s.name === sheetName);
    if (sh && colIndex >= 0 && colIndex < sh.columns.length) {
      if (sh.columns.length <= 1) {
        return res.status(400).json({ error: 'At least one column must remain in the sheet.' });
      }
      sh.columns.splice(colIndex, 1);
      sh.rows.forEach((r) => r.splice(colIndex, 1));
    }
  } else if (action === 'rename_column' && sheetName && typeof colIndex === 'number' && newColumnName) {
    const sh = ss.sheets.find((s) => s.name === sheetName);
    if (sh && sh.columns[colIndex] !== undefined) {
      sh.columns[colIndex] = String(newColumnName).trim();
    }
  }

  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Append Row (Super Admin, Admin, Editor)
app.post('/api/spreadsheets/:ssId/sheets/:sheetName/rows', (req, res) => {
  const { actorId, rowValues } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role === 'viewer') {
    return res.status(403).json({ error: 'Viewers cannot append rows.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });
  const sh = ss.sheets.find((s) => s.name === req.params.sheetName);
  if (!sh) return res.status(404).json({ error: 'Sheet not found' });

  const normalizedRow = sh.columns.map((_, i) => String((rowValues && rowValues[i]) || '').trim());
  sh.rows.push(normalizedRow);
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Update Single Cell (Super Admin, Admin, Editor within allowed bounds)
app.put('/api/spreadsheets/:ssId/sheets/:sheetName/cell', (req, res) => {
  const { actorId, rowIndex, colIndex, value } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role === 'viewer') {
    return res.status(403).json({ error: 'Viewers cannot edit cells.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });
  const sh = ss.sheets.find((s) => s.name === req.params.sheetName);
  if (!sh || !sh.rows[rowIndex]) return res.status(404).json({ error: 'Row not found' });

  if (actor.role === 'editor' && actor.scope?.type === 'range') {
    const b = parseRange(actor.scope.cellRange);
    if (b && (rowIndex < b.r1 || rowIndex > b.r2 || colIndex < b.c1 || colIndex > b.c2)) {
      return res.status(403).json({ error: 'Cell outside your assigned Editor range.' });
    }
  }

  sh.rows[rowIndex][colIndex] = String(value ?? '').trim();
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Delete Row (ONLY Admin & Super Admin)
app.delete('/api/spreadsheets/:ssId/sheets/:sheetName/rows/:rowIndex', (req, res) => {
  const { actorId } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'admin' && actor.role !== 'super_admin')) {
    return res.status(403).json({ error: 'Delete permission is restricted strictly to Admin and Super Admin.' });
  }
  if (actor.role === 'admin' && !(actor.scope?.spreadsheetIds || []).includes(req.params.ssId)) {
    return res.status(403).json({ error: 'This spreadsheet is not assigned to your Admin account.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });
  const sh = ss.sheets.find((s) => s.name === req.params.sheetName);
  if (!sh) return res.status(404).json({ error: 'Sheet not found' });

  const idx = parseInt(req.params.rowIndex, 10);
  if (idx >= 0 && idx < sh.rows.length) {
    sh.rows.splice(idx, 1);
    writeDB(db);
  }
  res.json(filterStateForUser(db, actor));
});

// Grant Access / Create User with Auto-Incrementing DCDS ID (Super Admin & Editor)
app.post('/api/users', (req, res) => {
  const { actorId, name, email, password, role, scope } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'editor')) {
    return res.status(403).json({ error: 'Only Super Admin or Editor can grant access.' });
  }
  const assignedRole = actor.role === 'editor' && (role === 'admin' || role === 'super_admin') ? 'viewer' : role;
  const autoId = getNextDcdsId(db.users);

  const newUser = {
    id: autoId,
    name: String(name || email || autoId).trim(),
    email: String(email || '').trim(),
    password: String(password || 'dcds@2026').trim(),
    role: assignedRole,
    scope: scope || { type: 'spreadsheet', spreadsheetIds: [] }
  };

  db.users.push(newUser);
  writeDB(db);
  res.json({ createdUser: newUser, state: filterStateForUser(db, actor) });
});

// Change User Password (ONLY Admin & Super Admin)
app.put('/api/users/:targetUserId/password', (req, res) => {
  const { actorId, newPassword } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
    return res.status(403).json({ error: 'Only Admin or Super Admin can change passwords.' });
  }
  const target = db.users.find((u) => u.id === req.params.targetUserId);
  if (!target) return res.status(404).json({ error: 'Target user not found.' });

  if (actor.role === 'admin') {
    if (target.role === 'super_admin' || (target.role === 'admin' && target.id !== actor.id)) {
      return res.status(403).json({ error: 'Admin cannot change passwords of Super Admin or other Admins.' });
    }
  }

  const cleanPass = String(newPassword || '').trim();
  if (!cleanPass) return res.status(400).json({ error: 'Password cannot be empty.' });

  target.password = cleanPass;
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Revoke User Access / Delete User (ONLY Admin & Super Admin)
app.delete('/api/users/:targetUserId', (req, res) => {
  const { actorId } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
    return res.status(403).json({ error: 'Only Admin or Super Admin can revoke user access.' });
  }
  const target = db.users.find((u) => u.id === req.params.targetUserId);
  if (!target) return res.status(404).json({ error: 'User not found.' });
  if (target.role === 'super_admin' || target.id === actor.id) {
    return res.status(403).json({ error: 'Cannot revoke Super Admin or your own active account.' });
  }
  if (actor.role === 'admin' && target.role === 'admin') {
    return res.status(403).json({ error: 'Only Super Admin can revoke another Admin.' });
  }

  db.users = db.users.filter((u) => u.id !== req.params.targetUserId);
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

// Save Google Sheets Webhook URL (Super Admin Only)
app.post('/api/webhook', async (req, res) => {
  const { actorId, webhookUrl } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can configure Google Sheets sync.' });
  }
  const cleanUrl = String(webhookUrl || '').trim();
  db.googleSheetWebhook = cleanUrl;
  writeDB(db);
  res.json(filterStateForUser(db, actor));
});

initDB().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DCDS RBAC Spreadsheet Server running at http://0.0.0.0:${PORT}`);
  });
});
