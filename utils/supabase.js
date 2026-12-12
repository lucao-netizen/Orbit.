// Minimaler Supabase-REST-Client (PostgREST) ohne zusätzliche Dependency.
// Wird nur serverseitig genutzt (Vercel-API und Bot auf FadeHost).
const { supabaseConfig } = require('./env');

class SupabaseError extends Error {
  constructor(message, status, body, code) {
    super(message);
    this.name = 'SupabaseError';
    this.status = status;
    this.body = body;
    this.code = code || null;
  }
}

async function supabaseFetch(path, options = {}, fetchImpl = fetch) {
  const { url, key, configured } = supabaseConfig();
  if (!configured) {
    throw new SupabaseError('Supabase ist nicht konfiguriert', 0, '');
  }
  const res = await fetchImpl(`${url}/rest/v1${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(10000),
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    // Details nur serverseitig loggen, niemals an Clients weitergeben.
    console.error(`[supabase] ${options.method || 'GET'} ${path} -> ${res.status}: ${String(text).slice(0, 500)}`);
    throw new SupabaseError(
      'Supabase-Anfrage fehlgeschlagen',
      res.status,
      text,
      data && typeof data === 'object' ? data.code : null,
    );
  }
  return data;
}

async function selectRows(table, query, fetchImpl) {
  // PostgREST liefert standardmäßig max. 1000 Zeilen: paginieren.
  const pageSize = 1000;
  const all = [];
  for (let offset = 0; ; offset += pageSize) {
    const separator = query ? '&' : '';
    const rows = await supabaseFetch(
      `/${table}?${query}${separator}limit=${pageSize}&offset=${offset}`,
      {},
      fetchImpl,
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

async function upsertRows(table, rows, onConflict, fetchImpl) {
  return supabaseFetch(`/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(rows),
  }, fetchImpl);
}

// Bedingtes Update (Compare-and-Swap), z. B. filter "guild_id=eq.X&version=eq.3".
// Gibt die aktualisierten Zeilen zurück; leer = Konflikt / Zeile fehlt.
async function updateRows(table, filter, row, fetchImpl) {
  const rows = await supabaseFetch(`/${table}?${filter}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(row),
  }, fetchImpl);
  return Array.isArray(rows) ? rows : [];
}

async function insertRows(table, rows, fetchImpl) {
  return supabaseFetch(`/${table}`, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(rows),
  }, fetchImpl);
}

async function deleteRows(table, filter, fetchImpl) {
  return supabaseFetch(`/${table}?${filter}`, { method: 'DELETE' }, fetchImpl);
}

module.exports = {
  SupabaseError,
  supabaseFetch,
  selectRows,
  upsertRows,
  updateRows,
  insertRows,
  deleteRows,
};
