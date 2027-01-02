-- Every database that others can reach has a certificate of its own. The key is stored encrypted.
ALTER TABLE databases ADD COLUMN tls_cert TEXT NOT NULL DEFAULT '';
ALTER TABLE databases ADD COLUMN tls_key TEXT NOT NULL DEFAULT '';
