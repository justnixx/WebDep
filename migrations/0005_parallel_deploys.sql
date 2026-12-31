-- These two limits had no effect until now, so the values stored at install were never tried out.
-- Many builds side by side take longer each: give them room. Values someone changed are kept.
UPDATE settings SET value = '7200' WHERE key = 'step_timeout_s' AND value = '900';
UPDATE settings SET value = '14400' WHERE key = 'deploy_timeout_s' AND value = '1800';

-- Every deployment used to add an entry to the app's backups that only pointed at its release
-- folder. Backups are now only what someone made. The releases themselves stay.
DELETE FROM backups
WHERE note LIKE 'Auto-snapshot%'
  AND size_bytes = 5242880
  AND length(archive_path) = 0
  AND length(core_backup_path) = 0
  AND length(created_by) = 0
  AND NOT locked;
