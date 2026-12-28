-- Business System social numbers (approved 2026-12-28). ADDITIVE ONLY: new
-- tables and their first rows. Nothing existing is read or changed, and every
-- statement can be run again safely.

-- One row per business per account. Tokens are sealed (tokenSeal) and never
-- sent to the browser. Apex's own channels have none here: they use a Worker secret.
CREATE TABLE IF NOT EXISTS social_connection (
    id               TEXT PRIMARY KEY,
    business_id      TEXT NOT NULL,
    network          TEXT NOT NULL,
    account_key      TEXT NOT NULL,
    language         TEXT,
    name             TEXT NOT NULL,
    handle           TEXT,
    account_id       TEXT,
    sealed_token     TEXT,
    sealed_refresh   TEXT,
    token_expires_at TEXT,
    scopes           TEXT,
    state            TEXT NOT NULL DEFAULT 'not_connected',
    unavailable      TEXT NOT NULL DEFAULT '',
    last_success_at  TEXT,
    last_attempt_at  TEXT,
    fail_since       TEXT,
    alerted_at       TEXT,
    last_manual_at   TEXT,
    last_error       TEXT,
    UNIQUE (business_id, network, account_key)
);

CREATE TABLE IF NOT EXISTS social_metric_daily (
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    metric        TEXT NOT NULL,
    breakdown     TEXT NOT NULL DEFAULT '',
    part          TEXT NOT NULL DEFAULT '',
    day           TEXT NOT NULL,
    value         REAL NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('daily', 'day_total', 'total')),
    source        TEXT NOT NULL CHECK (source IN ('api', 'hand')),
    fetched_at    TEXT NOT NULL,
    PRIMARY KEY (business_id, connection_id, metric, breakdown, part, day, source)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS social_post (
    id                TEXT PRIMARY KEY,
    business_id       TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    platform_post_id  TEXT NOT NULL,
    type              TEXT,
    published_at      TEXT,
    first_words       TEXT,
    thumbnail_url     TEXT,
    post_url          TEXT,
    text_refreshed_at TEXT,
    label_topic       TEXT,
    label_opening     TEXT,
    label_format      TEXT,
    label_length      TEXT,
    UNIQUE (business_id, connection_id, platform_post_id)
);

CREATE TABLE IF NOT EXISTS social_post_metric (
    business_id TEXT NOT NULL,
    post_id     TEXT NOT NULL,
    metric      TEXT NOT NULL,
    part        TEXT NOT NULL DEFAULT '',
    day         TEXT NOT NULL,
    value       REAL NOT NULL,
    source      TEXT NOT NULL CHECK (source IN ('api', 'hand')),
    fetched_at  TEXT NOT NULL,
    PRIMARY KEY (business_id, post_id, metric, part, day, source)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS social_job (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    job           TEXT NOT NULL,
    cursor        TEXT,
    tries         INTEGER NOT NULL DEFAULT 0,
    next_run_at   TEXT NOT NULL,
    last_error    TEXT,
    UNIQUE (business_id, connection_id, job)
);

-- Follower goals now, advice rules in stage 6. business_id '*' means every business.
CREATE TABLE IF NOT EXISTS social_rule (
    id           TEXT PRIMARY KEY,
    business_id  TEXT NOT NULL DEFAULT '*',
    kind         TEXT NOT NULL CHECK (kind IN ('goal', 'advice')),
    network      TEXT NOT NULL,
    inputs       TEXT NOT NULL,
    min_data     TEXT,
    threshold    REAL,
    sentence_pt  TEXT NOT NULL,
    sentence_en  TEXT NOT NULL,
    reached_pt   TEXT,
    reached_en   TEXT,
    grade        TEXT,
    source_url   TEXT,
    date_checked TEXT,
    review_by    TEXT,
    active       INTEGER NOT NULL DEFAULT 1,
    version      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS social_advice (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT,
    post_id       TEXT,
    rule_id       TEXT NOT NULL,
    rule_version  INTEGER,
    shown_at      TEXT NOT NULL,
    response      TEXT
);

CREATE TABLE IF NOT EXISTS social_marker (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT,
    day           TEXT NOT NULL,
    kind          TEXT NOT NULL,
    note          TEXT NOT NULL,
    created_at    TEXT NOT NULL
);

-- Rows written by social work, per UTC day, for the 10,000 a day stop.
CREATE TABLE IF NOT EXISTS social_usage (
    day          TEXT PRIMARY KEY,
    rows_written INTEGER NOT NULL DEFAULT 0
);

-- Apex's six channels.
INSERT OR IGNORE INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id) VALUES
    ('apex-instagram-pt', 'apex', 'instagram', 'pt', 'pt', '@apexbusinesssystem', 'apexbusinesssystem', NULL),
    ('apex-instagram-en', 'apex', 'instagram', 'en', 'en', '@apexbusinesssystem.en', 'apexbusinesssystem.en', NULL),
    ('apex-facebook-pt', 'apex', 'facebook', 'pt', 'pt', 'Apex Business System', NULL, NULL),
    ('apex-facebook-en', 'apex', 'facebook', 'en', 'en', 'Apex Business Systems', NULL, NULL),
    ('apex-youtube-pt', 'apex', 'youtube', 'pt', 'pt', 'Apex Business System BR', NULL, 'UCaKSUu2Xz_aXDnQ5tRr0jIA'),
    ('apex-youtube-en', 'apex', 'youtube', 'en', 'en', 'Apex Business System', NULL, 'UCBcPOoqW7t_Rn7skFw0UniQ');

-- Follower goals shown on the cards. Instagram 200 from the Instagram help page
-- saved 2026-12-25; Facebook 100 likes from Meta's insights reference.
INSERT OR IGNORE INTO social_rule (id, kind, network, inputs, threshold, sentence_pt, sentence_en, reached_pt, reached_en, grade, source_url, date_checked, review_by) VALUES
    ('goal-instagram-trial-reels', 'goal', 'instagram', 'followers_count', 200,
     'Até os reels de teste', 'To trial reels',
     'Passou de 200 seguidores: teste os reels de teste. Poste um corte novo (não um que já saiu). Ele aparece primeiro para quem não segue. Veja o resultado depois de 24 horas e leve o melhor para o perfil. A conta precisa ser profissional e pública.',
     'Past 200 followers: try trial reels. Post a new cut (not one you already shared). People who do not follow you see it first. Check it after 24 hours and move the winner to your profile. The account must be professional and public.',
     'Instagram help page', 'https://help.instagram.com/1013292530224018', '2026-12-25', '2027-06-28'),
    ('goal-facebook-page-numbers', 'goal', 'facebook', 'fan_count', 100,
     'Até os números da Página', 'To Page numbers',
     'Passou de 100 curtidas: o Facebook libera os números da Página.',
     'Past 100 likes: Facebook unlocks the Page numbers.',
     'official', 'https://developers.facebook.com/docs/graph-api/reference/insights/', '2026-12-28', '2027-06-28');
