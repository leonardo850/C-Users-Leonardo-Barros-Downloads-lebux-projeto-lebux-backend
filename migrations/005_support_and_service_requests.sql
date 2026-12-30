-- Central de ajuda e solicitações de serviços
-- A conta com role = 'admin' será usada como suporte principal.

CREATE TABLE IF NOT EXISTS service_requests (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  barbershop_id UUID REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT DEFAULT 'outro',
  suggested_price DECIMAL(10,2),
  suggested_duration INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','approved','rejected')),
  admin_notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_service_requests_company
  ON service_requests(company_id, created_at DESC);

ALTER TABLE service_requests ENABLE ROW LEVEL SECURITY;
