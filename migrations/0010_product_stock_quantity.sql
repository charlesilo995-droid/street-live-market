ALTER TABLE oda_products ADD COLUMN stock_quantity INTEGER DEFAULT NULL CHECK (stock_quantity IS NULL OR stock_quantity >= 0);
