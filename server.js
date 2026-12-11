const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'database.json');
const ENV_WEBHOOK = (process.env.GOOGLE_SHEET_WEBHOOK || '').trim();

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DEFAULT_DB = {
  googleSheetWebhook: '',
  firstLoginSynced: false,
  users: [
    {
      id: 'DCDS001',
      name: 'Super Admin (Owner)',
      email: 'superadmin@digitalcielo.com',
      phone: '',
      notes: 'System Owner',
      password: 'admin123',
      role: 'super_admin',
      canPrint: true,
      scope: { type: 'all' }
    }
  ],
  spreadsheets: []
};

let memoryDB = null;
let lastPullTimestamp = 0;

function getWebhookUrl(db) {
  return (ENV_WEBHOOK || (db && db.googleSheetWebhook) || '').trim();
}

async function pullFromGoogleSheets(webhookUrl) {
  if (!webhookUrl || !webhookUrl.startsWith('https://')) return null;
  try {
    const resp = await fetch(webhookUrl, { method: 'GET', redirect: 'follow' });
    const text = await resp.text();
    const remoteData = JSON.parse(text);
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

async function pushToGoogleSheets(webhookUrl, data, emailNotice = null) {
  if (!webhookUrl || !webhookUrl.startsWith('https://')) {
    return { ok: false, error: 'Missing or invalid Google Sheet Webhook URL.' };
  }
  try {
    const resp = await fetch(webhookUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'syncAll', payload: data, emailNotice })
    });
    const text = await resp.text();
    let resJson = null;
    try {
      resJson = JSON.parse(text);
    } catch (_) {
      return {
        ok: false,
        error: 'Google Apps Script returned non-JSON (verify Web App access is set to "Anyone").'
      };
    }
    if (resJson && resJson.ok) {
      lastPullTimestamp = Date.now();
      return { ok: true, emailResult: resJson.emailResult || null };
    }
    return { ok: false, error: (resJson && resJson.error) || 'Unknown Google Apps Script error.' };
  } catch (err) {
    console.error('Google Sheets push error:', err.message);
    return { ok: false, error: err.message };
  }
}

async function initDB() {
  let savedWebhook = ENV_WEBHOOK;
  if (!savedWebhook && fs.existsSync(DB_FILE)) {
    try {
      savedWebhook = (JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).googleSheetWebhook || '').trim();
    } catch (_) {}
  }

  const remoteData = await pullFromGoogleSheets(savedWebhook);
  if (remoteData) {
    memoryDB = remoteData;
    lastPullTimestamp = Date.now();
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

async function syncFromSheetIfStale(force = false) {
  const db = readDB();
  const webhookUrl = getWebhookUrl(db);
  if (!webhookUrl) return db;
  if (!force && Date.now() - lastPullTimestamp < 12000) return db;

  const remoteData = await pullFromGoogleSheets(webhookUrl);
  if (remoteData) {
    memoryDB = remoteData;
    lastPullTimestamp = Date.now();
    fs.writeFileSync(DB_FILE, JSON.stringify(memoryDB, null, 2), 'utf8');
    return memoryDB;
  }
  return db;
}

async function writeDB(data, emailNotice = null) {
  if (ENV_WEBHOOK && !data.googleSheetWebhook) {
    data.googleSheetWebhook = ENV_WEBHOOK;
  }
  memoryDB = data;
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');

  const targetWebhook = getWebhookUrl(data);
  if (targetWebhook) {
    return await pushToGoogleSheets(targetWebhook, data, emailNotice);
  }
  return { ok: true, skipped: true };
}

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

function getPortalOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return host ? `${proto}://${host}` : '';
}

function formatSpreadsheetNames(db, ids) {
  if (!Array.isArray(ids) || !ids.length) return 'Assigned Spreadsheets';
  return ids
    .map((id) => {
      const found = db.spreadsheets.find((s) => s.id === id);
      return found ? found.name : id;
    })
    .join(', ');
}

function filterStateForUser(db, user, syncStatus = null) {
  const nextId = getNextDcdsId(db.users);
  const activeWebhook = getWebhookUrl(db);

  if (user.role === 'super_admin') {
    return {
      currentUser: { ...user, canPrint: true },
      nextDcdsId: nextId,
      googleSheetWebhook: activeWebhook,
      isSynced: Boolean(activeWebhook),
      syncStatus,
      users: db.users,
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
    currentUser: {
      ...user,
      canPrint: user.role === 'admin' && Boolean(user.canPrint)
    },
    nextDcdsId: nextId,
    isSynced: Boolean(activeWebhook),
    syncStatus,
    users: visibleUsers,
    spreadsheets: filteredSpreadsheets
  };
}

// --- API ROUTES ---

app.post('/api/login', async (req, res) => {
  const { identifier, password } = req.body;
  const db = await syncFromSheetIfStale(false);
  const cleanId = String(identifier || '').trim().toLowerCase();
  const user = db.users.find(
    (u) =>
      (u.id.toLowerCase() === cleanId || (u.email && u.email.toLowerCase() === cleanId)) &&
      u.password === password
  );
  if (!user) {
    return res.status(401).json({ error: 'Invalid DCDS ID / Gmail or Password' });
  }

  let syncResult = null;
  if (!db.firstLoginSynced && getWebhookUrl(db)) {
    db.firstLoginSynced = true;
    syncResult = await writeDB(db);
  }

  res.json(filterStateForUser(db, user, syncResult));
});

app.get('/api/state/:userId', async (req, res) => {
  if (req.params.userId === '__ping__') {
    return res.json({ ok: true });
  }
  const forcePull = req.query.force === '1';
  const db = await syncFromSheetIfStale(forcePull);
  const user = db.users.find((u) => u.id === req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found or access revoked' });
  res.json(filterStateForUser(db, user));
});

app.post('/api/sync', async (req, res) => {
  const { actorId, direction } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor) {
    return res.status(403).json({ error: 'Unauthorized user.' });
  }
  const targetWebhook = getWebhookUrl(db);
  if (!targetWebhook) {
    return res.status(400).json({ error: 'No Google Sheet Webhook URL configured.' });
  }

  if (direction === 'pull') {
    const remoteData = await pullFromGoogleSheets(targetWebhook);
    if (!remoteData) {
      return res.status(502).json({ error: 'Could not pull data from Google Sheets.' });
    }
    memoryDB = remoteData;
    lastPullTimestamp = Date.now();
    fs.writeFileSync(DB_FILE, JSON.stringify(memoryDB, null, 2), 'utf8');
    const refreshedActor = memoryDB.users.find((u) => u.id === actorId) || actor;
    return res.json({
      message: 'Pulled latest edits from Google Sheets.',
      state: filterStateForUser(memoryDB, refreshedActor, { ok: true })
    });
  }

  const pushRes = await pushToGoogleSheets(targetWebhook, db);
  if (!pushRes.ok) {
    return res.status(502).json({ error: 'Sync failed: ' + pushRes.error });
  }
  res.json({
    message: 'Synced all spreadsheets and users to Google Sheets.',
    state: filterStateForUser(db, actor, pushRes)
  });
});

// Create New Spreadsheet (Super Admin Only)
app.post('/api/spreadsheets', async (req, res) => {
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
  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Delete Spreadsheet (Super Admin Only)
app.delete('/api/spreadsheets/:ssId', async (req, res) => {
  const { actorId } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can delete spreadsheets.' });
  }
  db.spreadsheets = db.spreadsheets.filter((s) => s.id !== req.params.ssId);
  db.users.forEach((u) => {
    if (u.scope && Array.isArray(u.scope.spreadsheetIds)) {
      u.scope.spreadsheetIds = u.scope.spreadsheetIds.filter((id) => id !== req.params.ssId);
    }
  });
  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Add, Rename, or Remove Column / Add Sheet Tab (Super Admin Only)
app.post('/api/spreadsheets/:ssId/structure', async (req, res) => {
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

  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Append Row (Super Admin, Admin, and Editor)
app.post('/api/spreadsheets/:ssId/sheets/:sheetName/rows', async (req, res) => {
  const { actorId, rowValues } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role === 'viewer') {
    return res.status(403).json({ error: 'Viewers are read-only and cannot append rows.' });
  }
  if (actor.role !== 'super_admin' && !(actor.scope?.spreadsheetIds || []).includes(req.params.ssId)) {
    return res.status(403).json({ error: 'You do not have access to this spreadsheet.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });
  const sh = ss.sheets.find((s) => s.name === req.params.sheetName);
  if (!sh) return res.status(404).json({ error: 'Sheet not found' });

  if (actor.role === 'editor' && actor.scope?.sheetName && actor.scope.sheetName !== req.params.sheetName) {
    return res.status(403).json({ error: 'You can only append rows to your assigned sheet tab.' });
  }

  const normalizedRow = sh.columns.map((_, i) => String((rowValues && rowValues[i]) || '').trim());
  sh.rows.push(normalizedRow);
  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Update Single Cell (ONLY Super Admin & Admin)
app.put('/api/spreadsheets/:ssId/sheets/:sheetName/cell', async (req, res) => {
  const { actorId, rowIndex, colIndex, value } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
    return res.status(403).json({ error: 'Only Admin and Super Admin can edit existing cells. Editors can only append new rows.' });
  }
  if (actor.role === 'admin' && !(actor.scope?.spreadsheetIds || []).includes(req.params.ssId)) {
    return res.status(403).json({ error: 'This spreadsheet is not assigned to your Admin account.' });
  }
  const ss = db.spreadsheets.find((s) => s.id === req.params.ssId);
  if (!ss) return res.status(404).json({ error: 'Spreadsheet not found' });
  const sh = ss.sheets.find((s) => s.name === req.params.sheetName);
  if (!sh || !sh.rows[rowIndex]) return res.status(404).json({ error: 'Row not found' });

  sh.rows[rowIndex][colIndex] = String(value ?? '').trim();
  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Delete Row (ONLY Admin & Super Admin)
app.delete('/api/spreadsheets/:ssId/sheets/:sheetName/rows/:rowIndex', async (req, res) => {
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
    const syncRes = await writeDB(db);
    return res.json(filterStateForUser(db, actor, syncRes));
  }
  res.json(filterStateForUser(db, actor));
});

// Grant Access / Create User
// - Super Admin: can create Admin (with optional canPrint), Editor, or Viewer
// - Admin: can ONLY create Editor or Viewer
app.post('/api/users', async (req, res) => {
  const { actorId, name, email, phone, notes, password, role, canPrint, scope, sendEmail } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
    return res.status(403).json({ error: 'Only Super Admin or Admin can create users and grant access.' });
  }

  let assignedRole = role;
  if (actor.role === 'admin') {
    if (role !== 'editor' && role !== 'viewer') {
      return res.status(403).json({ error: 'Admins can only create Editor and Viewer accounts.' });
    }
    const adminAllowed = actor.scope?.spreadsheetIds || [];
    const requestedIds = (scope && scope.spreadsheetIds) || [];
    const validIds = requestedIds.filter((id) => adminAllowed.includes(id));
    if (!validIds.length) {
      return res.status(403).json({ error: 'Select spreadsheets assigned to your Admin account.' });
    }
    scope.spreadsheetIds = validIds;
  } else {
    if (!['admin', 'editor', 'viewer'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role selected.' });
    }
  }

  const autoId = getNextDcdsId(db.users);
  const cleanEmail = String(email || '').trim();
  const cleanName = String(name || cleanEmail || autoId).trim();
  const cleanPass = String(password || 'dcds@2026').trim();

  const newUser = {
    id: autoId,
    name: cleanName,
    email: cleanEmail,
    phone: String(phone || '').trim(),
    notes: String(notes || '').trim(),
    password: cleanPass,
    role: assignedRole,
    canPrint: assignedRole === 'admin' && actor.role === 'super_admin' ? Boolean(canPrint) : false,
    scope: scope || { type: 'spreadsheet', spreadsheetIds: [] }
  };

  db.users.push(newUser);

  const emailNotice =
    sendEmail !== false && cleanEmail
      ? {
          type: 'granted',
          to: cleanEmail,
          name: cleanName,
          userId: autoId,
          password: cleanPass,
          roleLabel: assignedRole.replace('_', ' ').toUpperCase(),
          spreadsheets: formatSpreadsheetNames(db, newUser.scope.spreadsheetIds),
          actorName: actor.name,
          portalUrl: getPortalOrigin(req)
        }
      : null;

  const syncRes = await writeDB(db, emailNotice);
  res.json({ createdUser: newUser, syncStatus: syncRes, state: filterStateForUser(db, actor, syncRes) });
});

// Edit Full User Profile & Access Details (Super Admin Only — includes Print Access toggle for Admins)
app.put('/api/users/:targetUserId', async (req, res) => {
  const { actorId, name, email, phone, notes, password, role, canPrint, scope, sendEmail } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can edit user details.' });
  }
  const target = db.users.find((u) => u.id === req.params.targetUserId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  if (name !== undefined && String(name).trim()) target.name = String(name).trim();
  if (email !== undefined) target.email = String(email).trim();
  if (phone !== undefined) target.phone = String(phone).trim();
  if (notes !== undefined) target.notes = String(notes).trim();
  if (password !== undefined && String(password).trim()) target.password = String(password).trim();

  if (target.role !== 'super_admin' && role && ['admin', 'editor', 'viewer'].includes(role)) {
    target.role = role;
  }
  if (target.role === 'super_admin') {
    target.canPrint = true;
  } else if (target.role === 'admin') {
    target.canPrint = Boolean(canPrint);
  } else {
    target.canPrint = false;
  }
  if (target.role !== 'super_admin' && scope) {
    target.scope = scope;
  }

  const emailNotice =
    sendEmail && target.email
      ? {
          type: 'updated',
          to: target.email,
          name: target.name,
          userId: target.id,
          password: target.password,
          roleLabel: target.role.replace('_', ' ').toUpperCase(),
          spreadsheets: target.role === 'super_admin' ? 'ALL SPREADSHEETS' : formatSpreadsheetNames(db, target.scope?.spreadsheetIds),
          actorName: actor.name,
          portalUrl: getPortalOrigin(req)
        }
      : null;

  const syncRes = await writeDB(db, emailNotice);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Change User Password (Admin & Super Admin)
app.put('/api/users/:targetUserId/password', async (req, res) => {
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
  const syncRes = await writeDB(db);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Revoke User Access / Delete User + Automated Revocation Email (Admin & Super Admin)
app.delete('/api/users/:targetUserId', async (req, res) => {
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

  const emailNotice = target.email
    ? {
        type: 'revoked',
        to: target.email,
        name: target.name,
        userId: target.id,
        roleLabel: target.role.replace('_', ' ').toUpperCase(),
        actorName: actor.name
      }
    : null;

  db.users = db.users.filter((u) => u.id !== req.params.targetUserId);
  const syncRes = await writeDB(db, emailNotice);
  res.json(filterStateForUser(db, actor, syncRes));
});

// Save Google Sheets Webhook URL & Immediately Sync (Super Admin Only)
app.post('/api/webhook', async (req, res) => {
  const { actorId, webhookUrl } = req.body;
  const db = readDB();
  const actor = db.users.find((u) => u.id === actorId);
  if (!actor || actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can configure Google Sheets sync.' });
  }
  const cleanUrl = String(webhookUrl || '').trim();
  db.googleSheetWebhook = cleanUrl;
  db.firstLoginSynced = true;
  const syncRes = await writeDB(db);
  if (cleanUrl && !syncRes.ok) {
    return res.status(502).json({ error: 'Saved URL, but test sync failed: ' + syncRes.error });
  }
  res.json(filterStateForUser(db, actor, syncRes));
});

initDB().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DCDS SheetVault Server running at http://0.0.0.0:${PORT}`);
  });
});
