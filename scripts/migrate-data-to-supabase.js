#!/usr/bin/env node
// Migriert eine lokale data.json nach Supabase (guild_configs + guild_runtime).
//
// Standard ist ein Dry-Run: Es wird nichts geschrieben.
//   node scripts/migrate-data-to-supabase.js [--file data.json]
//   node scripts/migrate-data-to-supabase.js --apply [--file data.json]
// Vorhandene Supabase-Zeilen werden nur mit --force überschrieben.
//
// Für --apply müssen SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY gesetzt sein.
// Vorher die produktive data.json von FadeHost sichern.
const fs = require('fs');
const { supabaseConfig } = require('../utils/env');
const { upsertRows, selectRows } = require('../utils/supabase');
const { isPlainObject, splitGuildData } = require('../utils/config-schema');

function parseArgs(argv) {
  const args = { apply: false, force: false, file: 'data.json' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--force') args.force = true;
    else if (argv[i] === '--dry-run') args.apply = false;
    else if (argv[i] === '--file' && argv[i + 1]) {
      args.file = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Unbekanntes Argument: ${argv[i]}`);
    }
  }
  return args;
}

function buildRows(data) {
  if (!isPlainObject(data)) throw new Error('data.json enthält kein JSON-Objekt');
  const configRows = [];
  const runtimeRows = [];
  for (const [guildId, guildData] of Object.entries(data)) {
    if (guildId.startsWith('_')) continue;
    if (!/^\d{15,22}$/.test(guildId)) {
      console.warn(`Überspringe Eintrag ohne gültige Guild-ID: ${guildId}`);
      continue;
    }
    const { config, runtime } = splitGuildData(guildData);
    configRows.push({
      guild_id: guildId,
      config,
      version: 1,
      updated_at: new Date().toISOString(),
      updated_by: 'migration-script',
    });
    runtimeRows.push({
      guild_id: guildId,
      runtime,
      version: 1,
      updated_at: new Date().toISOString(),
    });
  }
  if (isPlainObject(data._pending)) {
    runtimeRows.push({
      guild_id: '__global__',
      runtime: { pending: data._pending },
      version: 1,
      updated_at: new Date().toISOString(),
    });
  }
  return { configRows, runtimeRows };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.file)) {
    console.error(`Datei nicht gefunden: ${args.file}`);
    process.exitCode = 1;
    return;
  }
  const data = JSON.parse(fs.readFileSync(args.file, 'utf8'));
  const { configRows, runtimeRows } = buildRows(data);

  console.log(`Guild-Konfigurationen: ${configRows.length}`);
  configRows.forEach((row) => console.log(`  - ${row.guild_id}`));
  console.log(`Runtime-Zeilen: ${runtimeRows.length}`);

  if (!args.apply) {
    console.log('Dry-Run: Es wurde nichts geschrieben. Mit --apply wirklich migrieren.');
    return;
  }

  const { configured, url } = supabaseConfig();
  if (!configured) {
    console.error('SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY müssen gesetzt sein.');
    process.exitCode = 1;
    return;
  }
  console.log(`Ziel-Supabase: ${new URL(url).host}`);

  // Vorhandene Zeilen schützen: nur mit --force überschreiben und die
  // Version dabei erhöhen statt auf 1 zurückzusetzen.
  const [existingConfigs, existingRuntimes] = await Promise.all([
    selectRows('guild_configs', 'select=guild_id,version'),
    selectRows('guild_runtime', 'select=guild_id,version'),
  ]);
  const existingConfigVersion = new Map(existingConfigs.map((r) => [String(r.guild_id), r.version]));
  const existingRuntimeVersion = new Map(existingRuntimes.map((r) => [String(r.guild_id), r.version]));
  const conflicts = [
    ...configRows.filter((r) => existingConfigVersion.has(r.guild_id)).map((r) => r.guild_id),
    ...runtimeRows.filter((r) => existingRuntimeVersion.has(r.guild_id)).map((r) => r.guild_id),
  ];
  if (conflicts.length && !args.force) {
    console.error(
      `Abbruch: Für ${[...new Set(conflicts)].join(', ')} existieren bereits Supabase-Zeilen. `
      + 'Mit --force bewusst überschreiben.',
    );
    process.exitCode = 1;
    return;
  }
  for (const row of configRows) {
    row.version = (existingConfigVersion.get(row.guild_id) || 0) + 1;
  }
  for (const row of runtimeRows) {
    row.version = (existingRuntimeVersion.get(row.guild_id) || 0) + 1;
  }

  if (configRows.length) await upsertRows('guild_configs', configRows, 'guild_id');
  if (runtimeRows.length) await upsertRows('guild_runtime', runtimeRows, 'guild_id');
  console.log('Migration abgeschlossen.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Migration fehlgeschlagen:', err.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, buildRows };
