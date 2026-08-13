const fs = require('fs');
const os = require('os');
const path = require('path');
const configManager = require('./configManager');

const REQUIRED_OAUTH_TABLES = [
  'oauth_clients',
  'oauth_access_tokens',
  'oauth_refresh_tokens',
];

function homeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir();
}

function expandHomePath(value, env = process.env) {
  if (!value) return value;
  if (value === '~') return homeDir(env);
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir(env), value.slice(2));
  }
  return value;
}

function defaultConfigDir(env = process.env) {
  return path.join(homeDir(env), '.devspace');
}

function defaultStateDir(env = process.env) {
  return path.join(homeDir(env), '.local', 'share', 'devspace');
}

function readConfigSafe(configPath) {
  try {
    if (!fs.existsSync(configPath)) return {};
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

function getPaths(options = {}) {
  const env = options.env || process.env;
  const configDir = path.resolve(expandHomePath(env.DEVSPACE_CONFIG_DIR || configManager.getDevSpaceDir?.() || defaultConfigDir(env), env));
  const configPath = path.join(configDir, 'config.json');
  const authPath = path.join(configDir, 'auth.json');
  const config = options.config || readConfigSafe(configPath);
  const stateDir = path.resolve(expandHomePath(env.DEVSPACE_STATE_DIR || config.stateDir || defaultStateDir(env), env));

  return {
    configDir,
    configPath,
    authPath,
    stateDir,
    databasePath: path.join(stateDir, 'devspace.sqlite'),
  };
}

function loadBetterSqlite() {
  try {
    const Database = require('better-sqlite3');
    return { ok: true, Database, version: require('better-sqlite3/package.json').version };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
      version: null,
    };
  }
}

function tableExists(db, tableName) {
  const row = db.prepare("select name from sqlite_master where type = 'table' and name = ?").get(tableName);
  return Boolean(row);
}

function countTable(db, tableName) {
  if (!tableExists(db, tableName)) return null;
  return db.prepare(`select count(*) as count from ${tableName}`).get().count;
}

function readStoreSnapshot(options = {}) {
  const paths = getPaths(options);
  const sqlite = loadBetterSqlite();
  const exists = fs.existsSync(paths.databasePath);
  const snapshot = {
    paths,
    sqliteAvailable: sqlite.ok,
    sqliteVersion: sqlite.version,
    exists,
    readable: false,
    oauthReady: false,
    migrations: [],
    tokenCounts: null,
    error: sqlite.ok ? null : sqlite.error,
  };

  if (!sqlite.ok || !exists) return snapshot;

  let db;
  try {
    db = new sqlite.Database(paths.databasePath, { readonly: true, fileMustExist: true });
    const tables = db.prepare("select name from sqlite_master where type = 'table'").all().map(row => row.name);
    const tableSet = new Set(tables);
    const hasMigrationTable = tableSet.has('devspace_schema_migrations');

    snapshot.readable = true;
    snapshot.oauthReady = REQUIRED_OAUTH_TABLES.every(table => tableSet.has(table));
    snapshot.migrations = hasMigrationTable
      ? db.prepare('select version, name, applied_at from devspace_schema_migrations order by version').all()
      : [];
    snapshot.tokenCounts = {
      clients: countTable(db, 'oauth_clients'),
      accessTokens: countTable(db, 'oauth_access_tokens'),
      refreshTokens: countTable(db, 'oauth_refresh_tokens'),
    };
  } catch (err) {
    snapshot.error = err && err.message ? err.message : String(err);
  } finally {
    if (db) db.close();
  }

  return snapshot;
}

function checkPersistenceSupport(options = {}) {
  const runtimeFiles = [
    'dist/db/client.js',
    'dist/db/migrations.js',
    'dist/oauth-store.js',
    'dist/oauth-provider.js',
  ].map(file => path.join(__dirname, '..', '..', 'node_modules', '@waishnav', 'devspace', file));
  const missingRuntimeFiles = runtimeFiles.filter(file => !fs.existsSync(file));
  const snapshot = readStoreSnapshot(options);
  const oauthMigration = snapshot.migrations.find(migration => migration.name === 'oauth-state' || migration.version === 2);

  return {
    ok: snapshot.sqliteAvailable && missingRuntimeFiles.length === 0,
    sqliteAvailable: snapshot.sqliteAvailable,
    sqliteVersion: snapshot.sqliteVersion,
    runtimeSupportsOAuth: missingRuntimeFiles.length === 0,
    missingRuntimeFiles,
    databaseExists: snapshot.exists,
    databaseReadable: snapshot.readable,
    oauthReady: snapshot.exists ? snapshot.oauthReady : null,
    oauthMigrationApplied: snapshot.exists ? Boolean(oauthMigration) : null,
    paths: snapshot.paths,
    tokenCounts: snapshot.tokenCounts,
    error: snapshot.error,
  };
}

module.exports = {
  REQUIRED_OAUTH_TABLES,
  defaultStateDir,
  getPaths,
  readStoreSnapshot,
  checkPersistenceSupport,
};
