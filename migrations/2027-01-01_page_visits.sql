-- Page visit counter, second table (2027-01-01). ADD ONLY. Same rules as site_visit_daily:
-- one number per day, channel, page and language. No name, no address, no browser text.
-- Pages: link (Instagram link pages), pay_page (the direct pay link), join_page (the regular join page), affiliate (the affiliate page).
CREATE TABLE IF NOT EXISTS site_page_visit_daily (
  day      TEXT NOT NULL,   -- America/New_York, YYYY-MM-DD
  channel  TEXT NOT NULL,   -- website, signin, ig, igbr, fb, fbbr, yt, ytbr, li
  page     TEXT NOT NULL CHECK (page IN ('link', 'pay_page', 'join_page', 'affiliate')),
  language TEXT NOT NULL CHECK (language IN ('en', 'pt')),
  count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, channel, page, language)
) WITHOUT ROWID;
