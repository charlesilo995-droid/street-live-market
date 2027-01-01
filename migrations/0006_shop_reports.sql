CREATE TABLE IF NOT EXISTS oda_shop_reports (
  id TEXT PRIMARY KEY,
  shop_slug TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (shop_slug) REFERENCES oda_shops(slug) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_oda_shop_reports_shop_created
  ON oda_shop_reports(shop_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oda_shop_reports_status_created
  ON oda_shop_reports(status, created_at DESC);
