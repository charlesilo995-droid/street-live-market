CREATE TABLE IF NOT EXISTS oda_orders (
  id TEXT PRIMARY KEY,
  shop_slug TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT DEFAULT '',
  delivery_method TEXT NOT NULL,
  delivery_address TEXT DEFAULT '',
  note TEXT DEFAULT '',
  items_json TEXT NOT NULL,
  subtotal INTEGER NOT NULL DEFAULT 0,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (shop_slug) REFERENCES oda_shops(slug) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_oda_orders_shop_created ON oda_orders(shop_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oda_orders_shop_status ON oda_orders(shop_slug, status);