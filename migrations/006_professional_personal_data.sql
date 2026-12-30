-- Dados cadastrais profissionais e documentos digitais
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS cpf TEXT;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS birth_date DATE;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS document_url TEXT;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS document_name TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_barbers_cpf_unique
  ON barbers(cpf)
  WHERE cpf IS NOT NULL;
