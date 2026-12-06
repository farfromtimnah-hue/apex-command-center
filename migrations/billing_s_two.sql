-- Apex billing, run S-two (phases S4 to S6). NOT applied by any script: apply once, by hand,
-- before the Worker that reads it. Until it is applied every code path behaves as before it
-- (a failed read or write of the new column changes nothing for any business).
--
-- staff_on_at: set when Apex staff turn a business's access back on (phase S5). While it is set,
-- billing never turns that business off again. A staff turn off, or an owner requested cancel,
-- clears it.
ALTER TABLE billing_accounts ADD COLUMN staff_on_at TEXT;
