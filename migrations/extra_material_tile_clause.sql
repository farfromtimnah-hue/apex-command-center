-- RUN ONLY AFTER the Worker that fills {unused_tile_sentence} is deployed. The
-- older Worker does not know that placeholder.
-- C10-B (tile): the percent sentence is replaced by the approved small print and
-- the business's one chosen unused tile sentence. Only this row changes.
UPDATE contract_clause_options SET
  clause_text = replace(clause_text, '**Extra material.** The Estimate includes {overage_percent} percent extra for cuts and breakage. Contractor will leave {attic_stock_quantity} of unused tile with Owner for future repairs.', '**Extra material.** Prices may include extra material for cuts, fitting, breakage and waste, so the material ordered may be more than the measured area. {unused_tile_sentence}'),
  placeholders = replace(placeholders, 'overage_percent, attic_stock_quantity, ', 'unused_tile_sentence, '),
  pt_summary = replace(pt_summary, 'porcentagem de sobra para corte e quebra, e peças que ficam com o cliente para reparo futuro', 'o que acontece com a cerâmica que sobrar'),
  owner_description = replace(owner_description, 'and extra tile left for future repairs', 'and what happens to unused tile')
WHERE id = 'C10-B' AND version = 1 AND scope = 'apex';
INSERT OR IGNORE INTO contract_placeholders (field, version, meaning, source, sort_order)
VALUES ('unused_tile_sentence', 1, 'What happens to unused tile (chosen once in contract settings)', 'Settings', 200);
