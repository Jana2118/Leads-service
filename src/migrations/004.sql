ALTER TABLE leads ADD COLUMN received INTEGER NOT NULL DEFAULT 0;
UPDATE leads SET received = COALESCE(final_value, 0) WHERE payment = 'full';
