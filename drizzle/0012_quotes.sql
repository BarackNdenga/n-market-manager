-- Devis : migration additive. Un devis est une vente au statut « quote », sans effet sur le stock ni la comptabilité.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS quote_number text;
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS valid_until date;
