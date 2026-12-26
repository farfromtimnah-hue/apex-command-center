-- Facebook and Instagram leads are live (Meta approved and published Apex Lead
-- Sync, 2026-12-26). Turns off the COMING SOON answer in the help box. The row
-- stays; help_coming_soon.sql uses INSERT OR IGNORE, so running it again does
-- not bring the answer back. Safe to run twice.
UPDATE help_coming_soon SET active = 0 WHERE id = 'meta-leads';
