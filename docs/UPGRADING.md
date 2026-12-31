# Upgrading WebDep

## Before you upgrade

WebDep backs up its control database automatically before it applies new database migrations.
The dump is written to `data/backups/control-db/pre-upgrade-v<from>-to-v<to>-<time>.dump`
(the five newest are kept). If the backup can't be taken, the upgrade stops and nothing is
changed. Set `WEBDEP_SKIP_DB_BACKUP=1` only if you have your own backup.

Installs that use an external `DATABASE_URL` are not backed up automatically: back that
database up yourself first.

Update every VPS together (**Admin Panel › Nodes › Update Fleet**). A worker running an older
version shows **Update needed**; commands it doesn't understand fail with a message telling you
to update it instead of failing silently.

## Installing a newer PostgreSQL

PostgreSQL only opens data created by the same major version. WebDep reads the version of each
database (the panel's own and the ones you created) and starts it with the matching PostgreSQL, so
you can install a newer version next to the old one. New databases use the newest version.

Keep the old version installed while any database still uses it. If it is missing, WebDep changes
nothing and says which version to install. To see the version of the panel's own data:

```bash
cat data/control-pg/pgdata/PG_VERSION
```

### Moving the panel's data to the newer version

Open **Platform Settings › Panel Database** and choose **Move to PostgreSQL …**. WebDep backs the
database up, restarts, copies the data with `pg_upgrade` and compares the rows of every table. The
panel is unavailable meanwhile; your apps keep running. It needs free disk space for a second copy.

Both versions must be installed. The move is refused while a deployment, backup, restore, move to
another server or WebDep update is running.

If any step fails, the panel starts on the old version again and the card says why. If the old data
can't be put back in place, the panel names the folder it is in and never starts empty. After a
successful move the old data stays in `data/control-pg/pgdata-old-<version>`; delete that folder
once you are happy with the result.

Databases you created in the panel are not moved. Keep the old PostgreSQL installed for them.

## Rolling back

1. Stop WebDep.
2. Restore the dump taken before the upgrade (replace the port, user, and database with the
   values in `data/control-pg/conn.json`, and the file name with your dump):

   ```bash
   pg_restore --clean --if-exists -h 127.0.0.1 -p <port> -U <user> -d <database> data/backups/control-db/<dump file>
   ```

3. Start the older WebDep version.

An older build also starts on a database that a newer build already
migrated: migrations it doesn't know are ignored instead of stopping the panel. Restoring the
dump is still the safest way back, because the newer build may have stored data the older one
doesn't read.
