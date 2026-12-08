-- One "update the app" push per device per recommended build (forced app update).
CREATE TABLE IF NOT EXISTS app_update_reminders (
  token   TEXT PRIMARY KEY,
  build   INTEGER NOT NULL,
  lang    TEXT NOT NULL DEFAULT 'pt',
  due_at  TEXT NOT NULL,
  sent_at TEXT
);
