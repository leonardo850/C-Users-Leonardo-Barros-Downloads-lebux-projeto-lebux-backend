-- Relaciona profissionais aos serviços que podem realizar
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS cpf TEXT;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS birth_date DATE;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS document_url TEXT;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS document_name TEXT;

CREATE TABLE IF NOT EXISTS barber_services (
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  PRIMARY KEY (barber_id, service_id)
);

CREATE INDEX IF NOT EXISTS idx_barber_services_service
  ON barber_services(service_id);

ALTER TABLE barber_services ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "barber_services_public_read" ON barber_services;
CREATE POLICY "barber_services_public_read"
  ON barber_services FOR SELECT
  USING (true);
