CREATE TABLE site_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  page_views INTEGER NOT NULL DEFAULT 0,
  unique_visitors INTEGER NOT NULL DEFAULT 0,
  since TEXT
);

INSERT INTO site_stats (id) VALUES (1);

CREATE TABLE site_stat_visitors (
  visitor_id TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TRIGGER site_stat_first_visit AFTER INSERT ON site_stat_visitors
BEGIN
  UPDATE site_stats SET unique_visitors = unique_visitors + 1 WHERE id = 1;
END;
