CREATE TABLE IF NOT EXISTS oda_vendor_verifications (
  shop_slug TEXT PRIMARY KEY,
  business_type TEXT NOT NULL,
  website TEXT NOT NULL DEFAULT '',
  social_profile TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  admin_note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (shop_slug) REFERENCES oda_shops(slug) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_oda_vendor_verifications_status
  ON oda_vendor_verifications(status, submitted_at DESC);
