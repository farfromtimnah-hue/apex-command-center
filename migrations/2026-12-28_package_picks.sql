-- TEMPORARY (2026-12-28): choices made on the package page p/escolha-*.html.
-- One row per phone. No personal data. Drop with the page and its route.
CREATE TABLE IF NOT EXISTS package_picks (
    page_id     TEXT NOT NULL,
    device      TEXT NOT NULL,
    picks       TEXT NOT NULL,
    seq         INTEGER NOT NULL,
    window_hour TEXT NOT NULL,
    writes      INTEGER NOT NULL DEFAULT 1,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (page_id, device)
);
