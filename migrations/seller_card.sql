-- A salesperson's own digital business card (Apple Wallet and web card).
-- One unguessable token per salesperson, made the first time the card is created.
-- Run once. The Worker answers "not available yet" until this is applied.
ALTER TABLE gm_seller_profiles ADD COLUMN card_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_gm_seller_profiles_card_token ON gm_seller_profiles(card_token);
