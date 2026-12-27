ALTER TABLE workflows ADD COLUMN schedule_checked_at INTEGER;
UPDATE workflows SET schedule_checked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000;
