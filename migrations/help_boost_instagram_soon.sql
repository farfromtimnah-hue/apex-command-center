-- Learn (Aprenda): "Boost on Instagram" is coming soon. The Facebook boost works; the Instagram post combination is UNPROVEN on
-- Meta's ad creative page (no example), so it is not built yet and the help box must say so plainly.
-- Add-only and safe to run twice: INSERT OR IGNORE into the existing help_coming_soon table (migrations/help_coming_soon.sql).
-- Apply (coordinator only, after Nicole's yes, never by a build): the database session applies this file.

INSERT OR IGNORE INTO help_coming_soon (id, name_en, name_pt, aliases, description_en, text_en, text_pt, active, created_at) VALUES
('boost-instagram', 'Boost on Instagram', 'Impulsionar no Instagram',
 'boost on instagram, boost instagram post, impulsionar no instagram, promote instagram post',
 'Turn a published Instagram post into a paused ad.',
 'Boost on Instagram is coming soon to Apex. Boosting a published Facebook post already works. It is not available yet for Instagram posts, so there is nothing to set up today.',
 'Impulsionar no Instagram está chegando ao Apex. Impulsionar um post publicado no Facebook já funciona. Ainda não está disponível para posts do Instagram, então não há nada para configurar hoje.',
 1, '2027-01-02T00:00:00Z');
