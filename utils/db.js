// Bot-Store: Supabase als gemeinsame Datenbasis mit dem Dashboard,
// mit sicherem Fallback auf die lokale data.json.
//
// - Ohne SUPABASE_URL / serverseitigen Supabase-Key läuft der Bot wie
//   bisher rein lokal (data.json) und geht nicht kaputt.
// - Mit Supabase lädt der Bot Konfiguration (guild_configs) und
//   Laufzeitdaten (guild_runtime), pollt Dashboard-Änderungen und
//   schreibt eigene Änderungen per Compare-and-Swap (version) zurück,
//   damit Dashboard und Bot sich nicht gegenseitig überschreiben.
// - Die lokale data.json bleibt als Journal/Backup aktuell: save()
//   schreibt sie sofort, Supabase folgt debounced. Der zuletzt mit
//   Supabase synchronisierte Stand wird in data.json unter _meta
//   festgehalten, damit beim Start ein Drei-Wege-Merge (Sync-Stand /
//   lokal / Supabase) Dashboard- und Command-Änderungen zusammenführt,
//   statt eine Seite pauschal zu überschreiben. Ohne Sync-Stand
//   (alte data.json aus der Zeit vor der Web-Konfiguration) werden
//   Nicht-Default-Werte beider Seiten zusammengeführt, damit früher
//   per Slash-Command gesetzte Konfiguration erkannt und hochgeladen
//   wird und Dashboard-Defaults sie nicht verdrängen.
// - Liegt lokal eine data.json mit Guilds vor, die in Supabase noch
//   fehlen, werden sie beim Start einmalig hochgeladen (Migration).
//   Trotzdem vorher die produktive data.json auf FadeHost sichern.
const fs = require('fs');
const path = require('path');
const { supabaseConfig } = require('./env');
const { selectRows, upsertRows, updateRows, supabaseFetch } = require('./supabase');
const {
  isPlainObject,
  splitGuildData,
  mergeGuildData,
  normalizeGuildRuntime,
  looksLikeLegacyDashboardConfig,
  defaultGuildConfig,
  defaultGuildRuntime,
} = require('./config-schema');

const FILE = process.env.DATA_FILE || './data.json';
const GLOBAL_RUNTIME_ID = '__global__';
let localWriteBlocked = false;

function loadLocal() {
  try {
    if (!fs.existsSync(FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return isPlainObject(parsed) ? parsed : {};
  } catch (err) {
    // Korrupte Datei sichern und nicht leer überschreiben.
    localWriteBlocked = true;
    try {
      const backup = `${FILE}.corrupt-${Date.now()}`;
      fs.copyFileSync(FILE, backup);
      console.error(`[store] ${FILE} ist korrupt, Backup unter ${backup}. Lokales Schreiben pausiert.`);
    } catch {
      console.error(`[store] ${FILE} konnte nicht gelesen werden:`, err.message);
    }
    return {};
  }
}

const db = loadLocal();
const preexistingGuildIds = new Set(
  Object.keys(db).filter((key) => !key.startsWith('_')),
);
const initializedGuilds = new Set();
const snapshots = new Map(); // guildId -> { configJson, runtimeJson, version, runtimeVersion }
let mode = 'local'; // local | supabase | supabase-config-only
let schemaMigrated = true;
let pollTimer = null;
let retryTimer = null;
let saveTimer = null;
let flushChain = Promise.resolve();
let polling = false;
let botGuildIds = [];

function meta() {
  if (!isPlainObject(db._meta)) db._meta = { guilds: {} };
  if (!isPlainObject(db._meta.guilds)) db._meta.guilds = {};
  return db._meta;
}

function ensureGuild(gid) {
  const id = String(gid);
  const isNew = !isPlainObject(db[id]);
  if (isNew) db[id] = {};
  if (!initializedGuilds.has(id)) {
    const { config, runtime } = splitGuildData(db[id]);
    db[id] = mergeGuildData(config, runtime);
    initializedGuilds.add(id);
    // Nur lesend angelegte Guilds (z. B. cfg() pro Nachricht) dürfen keine
    // Default-Zeile nach Supabase schreiben: Snapshot = Default setzen.
    // Polling ersetzt sie, falls das Dashboard schon etwas gespeichert hat.
    if (isNew && !preexistingGuildIds.has(id) && mode !== 'local' && !snapshots.has(id)) {
      snapshotGuild(id, null, null);
    }
  }
  return db[id];
}

const cfg = (gid) => ensureGuild(gid);
const pending = () => (db._pending ??= {});

function guildIds() {
  return Object.keys(db).filter((key) => !key.startsWith('_'));
}

function snapshotGuild(gid, version = null, runtimeVersion = null) {
  const { config, runtime } = splitGuildData(db[gid]);
  snapshots.set(String(gid), {
    configJson: JSON.stringify(config),
    runtimeJson: JSON.stringify(runtime),
    version,
    runtimeVersion,
  });
}

function writeLocalFile() {
  if (localWriteBlocked) return;
  const dir = path.dirname(path.resolve(FILE));
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

// Objektidentität erhalten, damit Handler mit cfg()-Referenz über awaits
// hinweg keine Mutationen auf veralteten Objekten verlieren.
function assignInPlace(target, source) {
  for (const key of Object.keys(target)) {
    if (!(key in source)) delete target[key];
  }
  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value) && isPlainObject(target[key])) {
      assignInPlace(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Drei-Wege-Merge: base = letzter bekannter Stand, local = Bot,
// remote = Dashboard. Ändern beide dieselbe Stelle, gewinnt remote.
function threeWayMerge(base, local, remote) {
  if (deepEqual(local, base)) return remote;
  if (deepEqual(remote, base) || deepEqual(local, remote)) return local;
  if (isPlainObject(base) && isPlainObject(local) && isPlainObject(remote)) {
    const out = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    for (const key of keys) {
      out[key] = threeWayMerge(base[key], local[key], remote[key]);
    }
    return out;
  }
  return remote;
}

// Erster Sync ohne bekannten gemeinsamen Stand (z. B. alte data.json mit
// Slash-Command-Konfiguration trifft auf eine Dashboard-Zeile): Werte, die
// vom Default abweichen, gewinnen gegen Defaults der anderen Seite. So
// verdrängen Dashboard-Defaults keine echte Bot-Konfiguration und eine
// leere lokale Guild keine Dashboard-Einstellungen. Ändern beide Seiten
// denselben Wert unterschiedlich, gewinnt deterministisch Supabase
// (Dashboard), damit gespeicherte Dashboard-Änderungen nicht von einer
// veralteten data.json überschrieben werden.
function mergeNonDefault(local, remote, defaults) {
  if (deepEqual(local, remote)) return local;
  if (isPlainObject(local) && isPlainObject(remote)) {
    const out = {};
    const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
    for (const key of keys) {
      out[key] = mergeNonDefault(
        local[key],
        remote[key],
        isPlainObject(defaults) ? defaults[key] : undefined,
      );
    }
    return out;
  }
  if (deepEqual(remote, defaults)) return local;
  if (deepEqual(local, defaults)) return remote;
  if (Array.isArray(local) && Array.isArray(remote)) {
    const seen = new Set();
    return [...local, ...remote].filter((item) => {
      const key = JSON.stringify(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return remote;
}

// Zuletzt mit Supabase synchronisierten Stand in data.json festhalten.
// Er ist die Basis für den Drei-Wege-Merge beim nächsten Start und
// unterscheidet echte lokale Änderungen von einem nur veralteten Stand.
function persistSyncBase(gid, config, runtime) {
  const guildMeta = meta().guilds[String(gid)] ||= {};
  if (config !== undefined) guildMeta.syncedConfig = config;
  if (runtime !== undefined) guildMeta.syncedRuntime = runtime;
}

async function insertRowReturning(table, row) {
  const rows = await supabaseFetch(`/${table}`, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify([row]),
  });
  return Array.isArray(rows) ? rows[0] : null;
}

// Eine Zeile per CAS schreiben. Gibt { version } oder { conflictRow } zurück.
async function casWrite(table, gid, payload, snapVersion, extra) {
  if (!schemaMigrated && table === 'guild_configs') {
    await upsertRows(table, [{ guild_id: gid, ...payload }], 'guild_id');
    return { version: null };
  }
  const now = new Date().toISOString();
  if (Number.isInteger(snapVersion)) {
    const rows = await updateRows(
      table,
      `guild_id=eq.${encodeURIComponent(gid)}&version=eq.${snapVersion}`,
      { ...payload, version: snapVersion + 1, updated_at: now, ...extra },
    );
    if (rows.length) return { version: rows[0].version };
  } else {
    try {
      const row = await insertRowReturning(table, {
        guild_id: gid, ...payload, version: 1, updated_at: now, ...extra,
      });
      return { version: row?.version ?? 1 };
    } catch (err) {
      if (err.status !== 409) throw err;
      // Zeile existiert inzwischen: unten als Konflikt behandeln.
    }
  }
  const select = table === 'guild_configs'
    ? 'select=guild_id,config,version,updated_at'
    : 'select=guild_id,runtime,version,updated_at';
  const rows = await selectRows(table, `${select}&guild_id=eq.${encodeURIComponent(gid)}`);
  if (!rows[0]) {
    // Weder Update noch Zeile gefunden (z. B. Zeile gelöscht oder
    // guild_id-Spalte mit falschem Typ): nicht als Erfolg werten, sonst
    // ginge die Änderung still verloren. Aufrufer setzt die Version
    // zurück und versucht es als Insert erneut.
    console.error(`[store] ${table}-Zeile für Guild ${gid} nicht gefunden, Schreibversuch wird wiederholt`);
    return { missing: true };
  }
  return { conflictRow: rows[0] };
}

async function flushOnce() {
  if (mode === 'local') {
    writeLocalFile();
    return;
  }
  const nowIso = new Date().toISOString();
  let localDirty = false;

  for (const gid of guildIds()) {
    ensureGuild(gid);
    const { config, runtime } = splitGuildData(db[gid]);
    const configJson = JSON.stringify(config);
    const runtimeJson = JSON.stringify(runtime);
    const snap = snapshots.get(gid) || {};
    const configChanged = snap.configJson !== configJson;
    const runtimeChanged = snap.runtimeJson !== runtimeJson;
    if (!configChanged && !runtimeChanged) continue;

    // Journal zuerst: lokale Datei + Zeitstempel für Reconciliation.
    const guildMeta = meta().guilds[gid] ||= {};
    if (configChanged) guildMeta.configSavedAt = nowIso;
    if (runtimeChanged) guildMeta.runtimeSavedAt = nowIso;
    localDirty = true;

    if (configChanged) {
      const result = await casWrite(
        'guild_configs', gid, { config }, snap.version, { updated_by: 'orbit-bot' },
      );
      if (result.missing) {
        snapshots.set(gid, { ...snap, version: null });
        scheduleSave();
      } else if (result.conflictRow) {
        const remote = splitGuildData(mergeGuildData(result.conflictRow.config, null)).config;
        // Ohne bekannten Sync-Stand Nicht-Defaults zusammenführen, damit
        // eine gerade erst angelegte Dashboard-Zeile mit Defaults die
        // lokale Bot-Konfiguration nicht verdrängt.
        const merged = snap.configJson
          ? threeWayMerge(JSON.parse(snap.configJson), config, remote)
          : mergeNonDefault(config, remote, defaultGuildConfig());
        const currentRuntime = splitGuildData(db[gid]).runtime;
        assignInPlace(db[gid], mergeGuildData(merged, currentRuntime));
        snapshots.set(gid, {
          ...snap,
          configJson: JSON.stringify(remote),
          version: result.conflictRow.version ?? null,
        });
        persistSyncBase(gid, remote, undefined);
        console.warn(`[store] Config-Konflikt für Guild ${gid} gemerged, schreibe erneut`);
        scheduleSave();
      } else {
        snapshots.set(gid, {
          ...(snapshots.get(gid) || {}),
          configJson,
          version: result.version ?? snap.version ?? null,
        });
        persistSyncBase(gid, config, undefined);
      }
    }

    if (runtimeChanged && mode === 'supabase') {
      const currentSnap = snapshots.get(gid) || {};
      const result = await casWrite(
        'guild_runtime', gid, { runtime }, currentSnap.runtimeVersion, {},
      );
      if (result.missing) {
        snapshots.set(gid, { ...currentSnap, runtimeVersion: null });
        scheduleSave();
      } else if (result.conflictRow) {
        const remote = normalizeGuildRuntime(result.conflictRow.runtime);
        const merged = currentSnap.runtimeJson
          ? threeWayMerge(JSON.parse(currentSnap.runtimeJson), runtime, remote)
          : mergeNonDefault(runtime, remote, defaultGuildRuntime());
        const currentConfig = splitGuildData(db[gid]).config;
        assignInPlace(db[gid], mergeGuildData(currentConfig, merged));
        snapshots.set(gid, {
          ...currentSnap,
          runtimeJson: JSON.stringify(remote),
          runtimeVersion: result.conflictRow.version ?? null,
        });
        persistSyncBase(gid, undefined, remote);
        console.warn(`[store] Runtime-Konflikt für Guild ${gid} gemerged, schreibe erneut`);
        scheduleSave();
      } else {
        snapshots.set(gid, {
          ...(snapshots.get(gid) || {}),
          runtimeJson,
          runtimeVersion: result.version ?? currentSnap.runtimeVersion ?? null,
        });
        persistSyncBase(gid, undefined, runtime);
      }
    } else if (runtimeChanged && mode === 'supabase-config-only') {
      // Laufzeitdaten bleiben lokal, bis die guild_runtime-Migration läuft.
      snapshots.set(gid, { ...(snapshots.get(gid) || {}), runtimeJson });
    }
  }

  // Globale Laufzeitdaten (ausstehende Bewertungen)
  const pendingJson = JSON.stringify(db._pending || {});
  const pendingSnap = snapshots.get(GLOBAL_RUNTIME_ID) || {};
  if (pendingSnap.runtimeJson !== pendingJson) {
    meta().pendingSavedAt = nowIso;
    localDirty = true;
    if (mode === 'supabase') {
      const result = await casWrite(
        'guild_runtime',
        GLOBAL_RUNTIME_ID,
        { runtime: { pending: db._pending || {} } },
        pendingSnap.runtimeVersion,
        {},
      );
      if (result.missing) {
        snapshots.set(GLOBAL_RUNTIME_ID, { ...pendingSnap, runtimeVersion: null });
        scheduleSave();
      } else if (result.conflictRow) {
        const remotePending = result.conflictRow.runtime?.pending || {};
        db._pending = { ...remotePending, ...(db._pending || {}) };
        snapshots.set(GLOBAL_RUNTIME_ID, {
          configJson: null,
          runtimeJson: JSON.stringify(remotePending),
          version: null,
          runtimeVersion: result.conflictRow.version ?? null,
        });
        scheduleSave();
      } else {
        snapshots.set(GLOBAL_RUNTIME_ID, {
          configJson: null,
          runtimeJson: pendingJson,
          version: null,
          runtimeVersion: result.version ?? pendingSnap.runtimeVersion ?? null,
        });
      }
    } else {
      snapshots.set(GLOBAL_RUNTIME_ID, {
        ...pendingSnap, configJson: null, runtimeJson: pendingJson,
      });
    }
  }

  if (localDirty) {
    try { writeLocalFile(); } catch (err) {
      console.error('[store] Lokales Backup konnte nicht geschrieben werden:', err.message);
    }
  }
}

function flushStore() {
  // Alle Flushes (Save-Timer, Polling, Init, Shutdown) serialisieren.
  flushChain = flushChain.then(flushOnce);
  return flushChain;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushStore().catch((err) => {
      console.error('[store] Supabase-Schreiben fehlgeschlagen, wird erneut versucht:', err.message);
      scheduleSave();
    });
  }, 400);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

function save() {
  // Journal sofort lokal schreiben, Supabase debounced hinterher.
  try {
    writeLocalFile();
  } catch (err) {
    console.error('[store] data.json konnte nicht geschrieben werden:', err.message);
  }
  if (mode !== 'local') scheduleSave();
}

async function pollSupabase() {
  if (polling || mode === 'local') return;
  polling = true;
  try {
    const rows = await selectRows(
      'guild_configs',
      schemaMigrated
        ? 'select=guild_id,config,version,updated_at'
        : 'select=guild_id,config',
    );
    let adopted = false;
    for (const row of rows) {
      if (typeof row.guild_id === 'number') {
        console.error('[store] guild_configs.guild_id ist eine Zahl statt Text. '
          + 'Bitte SQL-Migration 20261213_guild_id_text.sql ausführen, sonst gehen Snowflake-IDs kaputt.');
      }
      const gid = String(row.guild_id);
      const { config: remoteConfig } = splitGuildData(mergeGuildData(row.config, null));
      const remoteJson = JSON.stringify(remoteConfig);
      const snap = snapshots.get(gid);
      if (snap?.configJson === remoteJson) continue;

      const local = splitGuildData(ensureGuild(gid));
      const localDirty = snap?.configJson
        && JSON.stringify(local.config) !== snap.configJson;
      let nextConfig;
      if (looksLikeLegacyDashboardConfig(row.config)
        && JSON.stringify(local.config) !== remoteJson) {
        // Alte flache Dashboard-Zeile: echte Bot-Konfiguration bleibt
        // maßgeblich und wird unten per Flush hochgeladen.
        nextConfig = local.config;
      } else if (localDirty) {
        nextConfig = threeWayMerge(JSON.parse(snap.configJson), local.config, remoteConfig);
      } else if (!snap?.configJson) {
        // Noch kein Sync-Stand für diese Guild: Nicht-Defaults beider
        // Seiten zusammenführen statt lokal zu überschreiben.
        nextConfig = mergeNonDefault(local.config, remoteConfig, defaultGuildConfig());
      } else {
        nextConfig = remoteConfig;
      }
      assignInPlace(db[gid], mergeGuildData(nextConfig, local.runtime));
      initializedGuilds.add(gid);
      snapshots.set(gid, {
        configJson: remoteJson,
        runtimeJson: snap?.runtimeJson ?? JSON.stringify(local.runtime),
        version: row.version ?? null,
        runtimeVersion: snap?.runtimeVersion ?? null,
      });
      persistSyncBase(gid, remoteConfig, undefined);
      adopted = true;
      console.log(`[store] Dashboard-Konfiguration für Guild ${gid} übernommen`);
    }
    if (adopted) {
      // Journal aktuell halten, damit ein Neustart nicht mit veraltetem
      // lokalen Stand gegen die Dashboard-Änderung antritt.
      try { writeLocalFile(); } catch (err) {
        console.error('[store] Lokales Backup konnte nicht geschrieben werden:', err.message);
      }
    }
    await flushStore().catch((err) => {
      console.error('[store] Supabase-Schreiben fehlgeschlagen:', err.message);
    });
    await writeHeartbeat();
  } catch (err) {
    console.error('[store] Supabase-Polling fehlgeschlagen:', err.message);
  } finally {
    polling = false;
  }
}

async function writeHeartbeat() {
  if (mode === 'local') return;
  try {
    await upsertRows('bot_status', [{
      id: 'orbit',
      guild_ids: botGuildIds,
      last_seen_at: new Date().toISOString(),
      version: process.env.npm_package_version || null,
    }], 'id');
  } catch (err) {
    // bot_status ist optional (Phase-1-Migration). Kein Grund, den Bot zu stoppen.
    console.warn('[store] Heartbeat konnte nicht geschrieben werden:', err.message);
  }
}

function setBotGuildIds(ids) {
  botGuildIds = Array.isArray(ids) ? ids.map(String) : [];
}

function isMissingColumnError(err) {
  return err?.code === '42703'
    || /column .* does not exist/i.test(String(err?.body || ''));
}

function isMissingTableError(err) {
  return err?.code === '42P01' || err?.code === 'PGRST205' || err?.status === 404;
}

function scheduleReinit() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    initStore().catch((err) => {
      console.error('[store] Supabase-Re-Init fehlgeschlagen:', err.message);
      scheduleReinit();
    });
  }, 60000);
  if (typeof retryTimer.unref === 'function') retryTimer.unref();
}

async function initStore() {
  const { configured, legacyKeyName } = supabaseConfig();
  if (!configured) {
    mode = 'local';
    console.log('[store] Supabase nicht konfiguriert, nutze lokale data.json');
    return { mode };
  }
  if (legacyKeyName) {
    console.warn('[store] SUPABASE_KEY wird als Alt-Name genutzt. Bitte SUPABASE_SERVICE_ROLE_KEY setzen.');
  }

  let configRows;
  let runtimeRows = [];
  let runtimeAvailable = true;
  try {
    configRows = await selectRows(
      'guild_configs',
      'select=guild_id,config,version,updated_at',
    );
    schemaMigrated = true;
  } catch (err) {
    if (!isMissingColumnError(err)) {
      console.error('[store] Supabase nicht erreichbar, Fallback auf lokale data.json:', err.message);
      mode = 'local';
      scheduleReinit();
      return { mode };
    }
    // Altes Schema ohne version-Spalte: trotzdem Konfiguration laden.
    schemaMigrated = false;
    try {
      configRows = await selectRows('guild_configs', 'select=guild_id,config');
      console.warn('[store] guild_configs ohne Phase-1-Spalten. Bitte SQL-Migration ausführen.');
    } catch (err2) {
      console.error('[store] Supabase nicht erreichbar, Fallback auf lokale data.json:', err2.message);
      mode = 'local';
      scheduleReinit();
      return { mode };
    }
  }
  try {
    runtimeRows = await selectRows(
      'guild_runtime',
      'select=guild_id,runtime,version,updated_at',
    );
  } catch (err) {
    if (!isMissingTableError(err) && !isMissingColumnError(err)) {
      console.error('[store] guild_runtime nicht lesbar, Fallback auf lokale data.json:', err.message);
      mode = 'local';
      scheduleReinit();
      return { mode };
    }
    runtimeAvailable = false;
    console.warn('[store] guild_runtime fehlt. Laufzeitdaten bleiben lokal, bis die SQL-Migration läuft.');
  }

  mode = runtimeAvailable ? 'supabase' : 'supabase-config-only';
  const runtimeByGuild = new Map(runtimeRows.map((row) => [String(row.guild_id), row]));
  const supabaseGuildIds = new Set();
  const guildMeta = meta().guilds;

  for (const row of configRows) {
    if (typeof row.guild_id === 'number') {
      console.error('[store] guild_configs.guild_id ist eine Zahl statt Text. '
        + 'Bitte SQL-Migration 20261213_guild_id_text.sql ausführen, sonst gehen Snowflake-IDs kaputt.');
    }
    const gid = String(row.guild_id);
    supabaseGuildIds.add(gid);
    const runtimeRow = runtimeByGuild.get(gid);
    // Jeder vorhandene lokale Stand zählt, auch wenn die Guild erst im
    // Local-Modus (Supabase vorübergehend nicht erreichbar) per Command
    // konfiguriert wurde. Reine Default-Guilds verlieren im Merge unten
    // gegen echte Dashboard-Werte.
    const local = isPlainObject(db[gid]) ? splitGuildData(db[gid]) : null;
    const remoteConfig = splitGuildData(mergeGuildData(row.config, null)).config;
    const legacyRow = looksLikeLegacyDashboardConfig(row.config);
    if (legacyRow && local) {
      console.warn(`[store] Legacy-Dashboard-Zeile für Guild ${gid} erkannt, lokale Bot-Konfiguration bleibt maßgeblich`);
    }

    // Reconciliation statt pauschalem Überschreiben:
    // - Legacy-Zeile: lokale Bot-Konfiguration gewinnt.
    // - Bekannter Sync-Stand: Drei-Wege-Merge, sodass Command-Änderungen
    //   aus der Offline-Zeit und Dashboard-Änderungen beide überleben.
    // - Kein Sync-Stand (alte data.json): Nicht-Default-Werte beider
    //   Seiten zusammenführen, damit früher per Command gesetzte
    //   Konfiguration erkannt wird und Dashboard-Defaults sie nicht
    //   verdrängen; bei echtem Konflikt gewinnt das Dashboard.
    let config;
    if (!local) {
      config = remoteConfig;
    } else if (legacyRow) {
      config = local.config;
    } else if (isPlainObject(guildMeta[gid]?.syncedConfig)) {
      const base = splitGuildData(mergeGuildData(guildMeta[gid].syncedConfig, null)).config;
      config = threeWayMerge(base, local.config, remoteConfig);
    } else {
      config = mergeNonDefault(local.config, remoteConfig, defaultGuildConfig());
      if (JSON.stringify(local.config) !== JSON.stringify(remoteConfig)) {
        console.warn(`[store] Guild ${gid}: lokale und Dashboard-Konfiguration ohne Sync-Stand zusammengeführt`);
      }
    }

    let runtime;
    let runtimeSnapshotJson;
    if (runtimeRow) {
      const remoteRuntime = normalizeGuildRuntime(runtimeRow.runtime);
      if (!local) {
        runtime = remoteRuntime;
      } else if (isPlainObject(guildMeta[gid]?.syncedRuntime)) {
        runtime = threeWayMerge(
          normalizeGuildRuntime(guildMeta[gid].syncedRuntime),
          local.runtime,
          remoteRuntime,
        );
      } else {
        runtime = mergeNonDefault(local.runtime, remoteRuntime, defaultGuildRuntime());
      }
      runtimeSnapshotJson = JSON.stringify(remoteRuntime);
      persistSyncBase(gid, remoteConfig, remoteRuntime);
    } else {
      runtime = local ? local.runtime : null;
      // Keine Runtime-Zeile: Upload erzwingen statt als gespeichert zu gelten.
      runtimeSnapshotJson = null;
      persistSyncBase(gid, remoteConfig, undefined);
    }

    db[gid] = mergeGuildData(config, runtime);
    initializedGuilds.add(gid);
    snapshots.set(gid, {
      configJson: JSON.stringify(remoteConfig),
      runtimeJson: runtimeSnapshotJson,
      version: row.version ?? null,
      runtimeVersion: runtimeRow?.version ?? null,
    });
  }

  const globalRuntime = runtimeByGuild.get(GLOBAL_RUNTIME_ID);
  const remotePending = isPlainObject(globalRuntime?.runtime?.pending)
    ? globalRuntime.runtime.pending
    : null;
  if (remotePending) {
    // Ausstehende Bewertungen beider Seiten behalten statt eine zu löschen.
    db._pending = { ...remotePending, ...(isPlainObject(db._pending) ? db._pending : {}) };
  }
  snapshots.set(GLOBAL_RUNTIME_ID, {
    configJson: null,
    runtimeJson: globalRuntime ? JSON.stringify(remotePending || {}) : null,
    version: null,
    runtimeVersion: globalRuntime?.version ?? null,
  });

  // Lokale Guilds, die in Supabase fehlen, einmalig migrieren. Der Flush
  // unten schreibt auch Legacy-/Reconciliation- und Runtime-Uploads.
  const localOnly = guildIds().filter((gid) => !supabaseGuildIds.has(gid));
  if (localOnly.length) {
    console.log(`[store] Migriere ${localOnly.length} lokale Guild(s) nach Supabase`);
    for (const gid of localOnly) {
      ensureGuild(gid);
      snapshots.delete(gid);
    }
  }
  await flushStore().catch((err) => {
    console.error('[store] Initiales Schreiben nach Supabase fehlgeschlagen:', err.message);
    scheduleSave();
  });
  // Zusammengeführten Stand und Sync-Basis ins Journal schreiben, damit
  // ein Neustart nicht wieder mit veralteter data.json startet.
  try { writeLocalFile(); } catch (err) {
    console.error('[store] Lokales Backup konnte nicht geschrieben werden:', err.message);
  }

  if (pollTimer) clearInterval(pollTimer);
  const pollMs = Math.min(
    60000,
    Math.max(3000, Number(process.env.SUPABASE_POLL_MS) || 10000),
  );
  pollTimer = setInterval(pollSupabase, pollMs);
  if (typeof pollTimer.unref === 'function') pollTimer.unref();

  console.log(`[store] Supabase aktiv (${mode}), ${configRows.length} Guild-Konfiguration(en) geladen`);
  await writeHeartbeat();
  return { mode };
}

function storeStatus() {
  return { mode, guilds: guildIds().length };
}

module.exports = {
  db,
  save,
  cfg,
  pending,
  initStore,
  flushStore,
  pollSupabase,
  setBotGuildIds,
  storeStatus,
  threeWayMerge,
  mergeNonDefault,
};
