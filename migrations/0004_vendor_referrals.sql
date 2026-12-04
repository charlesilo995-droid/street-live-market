ALTER TABLE vendor_accounts ADD COLUMN referred_by_shop_slug TEXT;
CREATE INDEX IF NOT EXISTS idx_vendor_accounts_referred_by ON vendor_accounts(referred_by_shop_slug);
