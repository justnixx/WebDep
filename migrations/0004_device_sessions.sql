-- Sessions created for a paired device (the mobile app, via POST /api/auth/device-token). They
-- live longer than a browser session and do not expire from idleness; the owner revokes them
-- from the sessions list.
ALTER TABLE sessions ADD COLUMN device BOOLEAN NOT NULL DEFAULT FALSE;
