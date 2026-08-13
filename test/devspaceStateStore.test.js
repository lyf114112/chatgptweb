const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const Database = require('better-sqlite3');

const devspaceStateStore = require('../server/modules/devspaceStateStore');

test('resolves DevSpace state database path without mutating config', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devspace-state-home-'));
  const env = {
    USERPROFILE: home,
    DEVSPACE_CONFIG_DIR: path.join(home, '.devspace'),
  };

  const paths = devspaceStateStore.getPaths({
    env,
    config: { stateDir: '~/custom-state' },
  });

  assert.strictEqual(paths.configDir, path.join(home, '.devspace'));
  assert.strictEqual(paths.stateDir, path.join(home, 'custom-state'));
  assert.strictEqual(paths.databasePath, path.join(home, 'custom-state', 'devspace.sqlite'));
});

test('reads OAuth store schema and counts without exposing token hashes', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspace-state-db-'));
  const databasePath = path.join(stateDir, 'devspace.sqlite');
  const db = new Database(databasePath);

  try {
    db.exec(`
      create table devspace_schema_migrations (
        version integer primary key,
        name text not null,
        applied_at text not null
      );
      insert into devspace_schema_migrations (version, name, applied_at)
        values (2, 'oauth-state', '2026-06-25T00:00:00.000Z');
      create table oauth_clients (
        client_id text primary key,
        client_json text not null,
        issued_at integer not null
      );
      create table oauth_access_tokens (
        token_hash text primary key,
        client_id text not null,
        scopes_json text not null,
        expires_at integer not null,
        resource text
      );
      create table oauth_refresh_tokens (
        token_hash text primary key,
        client_id text not null,
        scopes_json text not null,
        expires_at integer not null,
        resource text
      );
      insert into oauth_clients values ('client-1', '{}', 1);
      insert into oauth_access_tokens values ('access-token-hash-secret', 'client-1', '[]', 9999999999, null);
      insert into oauth_refresh_tokens values ('refresh-token-hash-secret', 'client-1', '[]', 9999999999, null);
    `);
  } finally {
    db.close();
  }

  const snapshot = devspaceStateStore.readStoreSnapshot({
    env: { USERPROFILE: stateDir, DEVSPACE_CONFIG_DIR: path.join(stateDir, '.devspace') },
    config: { stateDir },
  });
  const serialized = JSON.stringify(snapshot);

  assert.strictEqual(snapshot.exists, true);
  assert.strictEqual(snapshot.readable, true);
  assert.strictEqual(snapshot.oauthReady, true);
  assert.deepStrictEqual(snapshot.tokenCounts, {
    clients: 1,
    accessTokens: 1,
    refreshTokens: 1,
  });
  assert.ok(!serialized.includes('access-token-hash-secret'));
  assert.ok(!serialized.includes('refresh-token-hash-secret'));
});
