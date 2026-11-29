/**
 * The database engines WebDep can run, and how each one is shown in the panel.
 */

export const DB_ENGINES = {
  postgres: {
    id: 'postgres',
    label: 'PostgreSQL',
    cluster: 'PostgreSQL Cluster',
    instance: 'PostgreSQL Instance',
    icon: 'postgres',
    port: 5432,
    cli: 'psql',
    server: true,
    logFile: 'postgresql.log',
    nameLabel: 'Database Name',
    namePlaceholder: 'Database name',
    superLabel: 'Superuser Privileges',
    steps: [
      'Initializing cluster via initdb with SCRAM-SHA-256 credentials',
      'Configuring pg_hba.conf client auth and UFW firewall rules',
      'Spawning isolated PostgreSQL process container via pg_ctl',
    ],
  },
  mariadb: {
    id: 'mariadb',
    label: 'MariaDB / MySQL',
    cluster: 'MariaDB Server',
    instance: 'MariaDB Instance',
    icon: 'mariadb',
    port: 3306,
    cli: 'mariadb',
    server: true,
    logFile: 'mariadb.log',
    nameLabel: 'Database Name',
    namePlaceholder: 'Database name',
    superLabel: 'Administrator (all privileges on the server)',
    steps: [
      'Initializing the data directory via mariadb-install-db',
      'Applying the account and client-host rules and UFW firewall rules',
      'Spawning isolated MariaDB server process',
    ],
  },
  redis: {
    id: 'redis',
    label: 'Redis / Valkey',
    cluster: 'Redis Server',
    instance: 'Redis Instance',
    icon: 'redis',
    port: 6379,
    cli: 'redis-cli',
    server: true,
    logFile: 'redis.log',
    nameLabel: 'Database Number (0-15)',
    namePlaceholder: '0',
    superLabel: 'Admin commands (CONFIG, FLUSHALL, ...)',
    steps: [
      'Writing the Redis configuration with a hashed password and access rules',
      'Binding to the allowed networks and configuring UFW firewall rules',
      'Spawning isolated Redis server process',
    ],
  },
  sqlite: {
    id: 'sqlite',
    label: 'SQLite',
    cluster: 'SQLite File',
    instance: 'SQLite File',
    icon: 'sqlite',
    port: 0,
    cli: 'sqlite3',
    server: false,
    logFile: '',
    nameLabel: 'File Name',
    namePlaceholder: 'File name (without extension)',
    superLabel: '',
    steps: [
      'Creating the database file',
      'Applying file permissions',
      'Opening the file for the first time',
    ],
  },
};

export const DB_ENGINE_ORDER = ['postgres', 'mariadb', 'redis', 'sqlite'];

/** Display facts for an engine id (or for a database record). Unknown or empty means PostgreSQL. */
export function engineMeta(engineOrDb) {
  const raw = typeof engineOrDb === 'object' && engineOrDb ? engineOrDb.engine : engineOrDb;
  const id = String(raw || 'postgres').toLowerCase();
  const alias = { mysql: 'mariadb', valkey: 'redis', sqlite3: 'sqlite', postgresql: 'postgres' };
  return DB_ENGINES[alias[id] || id] || DB_ENGINES.postgres;
}

if (typeof window !== 'undefined') {
  window.dbEngineMeta = engineMeta;
  window.DB_ENGINES = DB_ENGINES;
}
