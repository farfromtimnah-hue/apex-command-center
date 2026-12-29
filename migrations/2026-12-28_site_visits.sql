-- First party visit counter for the join pages. Additive only: two new tables.
-- Daily counts and nothing else: no name, no IP address, no browser or device
-- text, no web address. Apply once, on release day, BEFORE the Worker that
-- reads it: the second statement records that day as the start of counting.
CREATE TABLE IF NOT EXISTS site_visit_daily (
  day      TEXT NOT NULL,   -- America/New_York, YYYY-MM-DD
  channel  TEXT NOT NULL,   -- website, signin, ig, igbr, fb, fbbr, yt, ytbr, li
  step     TEXT NOT NULL CHECK (step IN ('join', 'pay')),
  language TEXT NOT NULL CHECK (language IN ('en', 'pt')),
  count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, channel, step, language)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS site_visit_start (
  id  INTEGER PRIMARY KEY CHECK (id = 1),
  day TEXT NOT NULL
);
INSERT OR IGNORE INTO site_visit_start (id, day) VALUES (1, date('now', '-5 hours'));
