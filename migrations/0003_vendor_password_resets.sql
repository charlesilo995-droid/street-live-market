CREATE TABLE IF NOT EXISTS vendor_password_resets (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vendor_password_resets_email
  ON vendor_password_resets(email);
