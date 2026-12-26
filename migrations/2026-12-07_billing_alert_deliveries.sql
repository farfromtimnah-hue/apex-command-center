-- Security pass 2026-12-07. NOT APPLIED. Apply before or after the Worker
-- deploy: without it the Worker keeps the old behaviour (one delivered push
-- marks the alert sent for everyone, no backup message).
--
-- Staff alerts tracked per person, and one backup message through the Telegram
-- alert the app already uses when a staff person was not reached by push.
CREATE TABLE IF NOT EXISTS billing_alert_deliveries (
  alert_id   TEXT NOT NULL,
  user_email TEXT NOT NULL,
  pushed_at  TEXT NOT NULL,
  PRIMARY KEY (alert_id, user_email)
);
ALTER TABLE billing_alerts ADD COLUMN backup_at TEXT;
