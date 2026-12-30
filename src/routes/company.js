const express = require('express');
const crypto = require('crypto');
const supabase = require('../lib/supabase');
const authMiddleware = require('../middleware/auth');
const { isValidCnpj, isValidUuid } = require('../lib/validation');
const { mapBookingError, validateBookingInput } = require('../lib/booking');

const router = express.Router();

function isValidCpf(value) {
  const cpf = String(value || '').replace(/\D/g, '');
  if (!/^\d{11}$/.test(cpf) || /^([0-9])\1{10}$/.test(cpf)) return false;

  const calculateDigit = (base, factor) => {
    const total = [...base].reduce((sum, digit, index) => sum + Number(digit) * (factor - index), 0);
    const remainder = (total * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };

  const first = calculateDigit(cpf.slice(0, 9), 10);
  const second = calculateDigit(cpf.slice(0, 10), 11);
  return cpf[9] === String(first) && cpf[10] === String(second);
}

// Middleware para verificar se é empresa
async function companyMiddleware(req, res, next) {
  const { data: user, error } = await supabase
    .from('users')
    .select('cnpj')
    .eq('id', req.user.id)
    .single();

  const isCompany = !error && user && isValidCnpj(user.cnpj);
  if (!isCompany) {
    return res.status(403).json({ error: 'Acesso permitido apenas para empresas' });
  }
  next();
}

// Identidade da administração Lebux usada pela Central de Ajuda
const SUPPORT_ADMIN = {
  name: 'LebuxApp',
  email: 'lebuxapp@gmail.com',
  phone: null,
};

router.get('/support', authMiddleware, async (req, res) => {
  const { data: admin } = await supabase
    .from('users')
    .select('name,email,phone,role')
    .eq('role', 'admin')
    .order('created_at', { ascending: true })
    .limit(1)
    .single();

  res.json({
    support: admin
      ? { name: admin.name || SUPPORT_ADMIN.name, email: admin.email || SUPPORT_ADMIN.email, phone: admin.phone || null }
      : SUPPORT_ADMIN,
  });
});

// Catálogo padrão disponível para todas as barbearias
const SERVICE_CATALOG = [
  { id: 'corte_classico', name: 'Corte Clássico', price: 30, duration_minutes: 30, category: 'corte' },
  { id: 'corte_moderno', name: 'Corte Moderno', price: 35, duration_minutes: 30, category: 'corte' },
  { id: 'corte_degrade', name: 'Corte Degradê', price: 35, duration_minutes: 35, category: 'corte' },
  { id: 'corte_feminino', name: 'Corte Feminino', price: 40, duration_minutes: 40, category: 'corte_feminino' },
  { id: 'barba_completa', name: 'Barba Completa', price: 25, duration_minutes: 25, category: 'barba' },
  { id: 'barba_tradicional', name: 'Barba Tradicional', price: 22, duration_minutes: 25, category: 'barba' },
  { id: 'sobrancelha', name: 'Sobrancelha', price: 15, duration_minutes: 15, category: 'sobrancelha' },
  { id: 'pigmentacao', name: 'Pigmentação', price: 70, duration_minutes: 60, category: 'pigmento' },
  { id: 'combo_corte_barba', name: 'Corte + Barba', price: 50, duration_minutes: 50, category: 'combo' },
];

// GET /api/company/services/catalog — catálogo Lebux
router.get('/services/catalog', authMiddleware, companyMiddleware, async (req, res) => {
  res.json({ catalog: SERVICE_CATALOG });
});

// GET /api/company/services — serviços disponíveis e ativos da barbearia
router.get('/services', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shops } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);
  const shopIds = (shops || []).map(shop => shop.id);
  if (!shopIds.length) return res.json({ services: [] });

  const { data, error } = await supabase
    .from('services')
    .select('*')
    .in('barbershop_id', shopIds)
    .eq('active', true)
    .order('name');

  if (error) return res.status(500).json({ error: 'Erro ao buscar serviços da empresa' });
  res.json({ services: data || [] });
});

// POST /api/company/services/select — vincula serviços do catálogo à barbearia
router.post('/services/select', authMiddleware, companyMiddleware, async (req, res) => {
  const { barbershop_id, catalog_ids, custom_services } = req.body;
  const { data: shop, error: shopError } = await supabase
    .from('barbershops')
    .select('id')
    .eq('id', barbershop_id)
    .eq('owner_id', req.user.id)
    .single();

  if (shopError || !shop) return res.status(403).json({ error: 'Barbearia não pertence à sua empresa' });

  const selectedIds = Array.isArray(catalog_ids) ? [...new Set(catalog_ids)] : [];
  const selectedCatalog = SERVICE_CATALOG.filter(item => selectedIds.includes(item.id));

  const customRows = Array.isArray(custom_services) ? custom_services
    .map(item => ({
      barbershop_id: shop.id,
      name: String(item.name || '').trim(),
      description: String(item.description || '').trim() || null,
      price: Math.max(0, Number(item.price) || 0),
      duration_minutes: Math.max(1, Number(item.duration_minutes) || 30),
      category: String(item.category || 'outro'),
      active: true,
    }))
    .filter(item => item.name && item.price > 0) : [];

  const rows = selectedCatalog.map(item => ({
    barbershop_id: shop.id,
    name: item.name,
    price: item.price,
    duration_minutes: item.duration_minutes,
    category: item.category,
    active: true,
  })).concat(customRows);

  if (!rows.length) return res.status(400).json({ error: 'Selecione pelo menos um serviço' });

  const names = rows.map(row => row.name);
  const { data: existing } = await supabase
    .from('services')
    .select('name')
    .eq('barbershop_id', shop.id)
    .in('name', names);

  const existingNames = new Set((existing || []).map(item => item.name));
  const newRows = rows.filter(row => !existingNames.has(row.name));

  if (newRows.length) {
    const { error } = await supabase.from('services').insert(newRows);
    if (error) return res.status(500).json({ error: 'Erro ao cadastrar serviços' });
  }

  res.status(201).json({ message: 'Serviços atualizados!' });
});

// POST /api/company/services/request — solicitar um novo serviço à Lebux
router.post('/services/request', authMiddleware, companyMiddleware, async (req, res) => {
  const { barbershop_id, name, description, category, suggested_price, suggested_duration } = req.body;
  const serviceName = String(name || '').trim();
  if (!serviceName) return res.status(400).json({ error: 'Informe o nome do serviço solicitado' });
  if (serviceName.length > 120) return res.status(400).json({ error: 'Nome do serviço muito longo' });

  const { data: shop, error: shopError } = await supabase
    .from('barbershops')
    .select('id')
    .eq('id', barbershop_id)
    .eq('owner_id', req.user.id)
    .single();

  if (shopError || !shop) return res.status(403).json({ error: 'Barbearia não pertence à sua empresa' });

  const { data, error } = await supabase
    .from('service_requests')
    .insert({
      company_id: req.user.id,
      barbershop_id: shop.id,
      name: serviceName,
      description: String(description || '').trim() || null,
      category: String(category || 'outro'),
      suggested_price: suggested_price == null ? null : Math.max(0, Number(suggested_price) || 0),
      suggested_duration: suggested_duration == null ? null : Math.max(1, Number(suggested_duration) || 30),
    })
    .select('*')
    .single();

  if (error) return res.status(500).json({ error: 'Erro ao enviar solicitação de serviço' });
  res.status(201).json({ request: data, message: 'Solicitação enviada à equipe Lebux!' });
});

// GET /api/company/professionals — profissionais da barbearia da empresa
router.get('/professionals', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shops, error: shopsError } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);

  if (shopsError) return res.status(500).json({ error: 'Erro ao buscar profissionais' });
  if (!shops?.length) return res.json({ professionals: [] });

  const shopIds = shops.map(shop => shop.id);
  const { data: barbers, error } = await supabase
    .from('barbers')
    .select('*')
    .in('barbershop_id', shopIds)
    .eq('active', true)
    .order('name');

  if (error) return res.status(500).json({ error: 'Erro ao buscar profissionais' });

  const barberIds = (barbers || []).map(barber => barber.id);
  let links = [];
  if (barberIds.length) {
    const { data: serviceLinks, error: linksError } = await supabase
      .from('barber_services')
      .select('barber_id, service_id')
      .in('barber_id', barberIds);
    if (linksError) return res.status(500).json({ error: 'Erro ao buscar serviços dos profissionais' });
    links = serviceLinks || [];
  }

  const professionals = (barbers || []).map(barber => ({
    ...barber,
    service_ids: links.filter(link => link.barber_id === barber.id).map(link => link.service_id),
  }));

  res.json({ professionals });
});

// POST /api/company/professionals — cadastrar profissional e seus serviços
router.post('/professionals', authMiddleware, companyMiddleware, async (req, res) => {
  const { name, bio, cpf, birth_date, document_data, document_name, document_type, barbershop_id, service_ids } = req.body;
  const professionalName = String(name || '').trim();

  if (!professionalName) return res.status(400).json({ error: 'Informe o nome do profissional' });
  if (professionalName.length > 120) return res.status(400).json({ error: 'Nome do profissional muito longo' });
  if (bio != null && String(bio).length > 500) return res.status(400).json({ error: 'Descrição muito longa' });

  const cpfNormalized = String(cpf || '').replace(/\D/g, '');
  if (!isValidCpf(cpfNormalized)) return res.status(400).json({ error: 'Informe um CPF válido com 11 dígitos' });

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birth_date || ''))) {
    return res.status(400).json({ error: 'Informe uma data de nascimento válida' });
  }

  if (new Date(`${birth_date}T12:00:00`) >= new Date()) {
    return res.status(400).json({ error: 'A data de nascimento não pode ser futura' });
  }

  const { data: shop, error: shopError } = await supabase
    .from('barbershops')
    .select('id')
    .eq('id', barbershop_id)
    .eq('owner_id', req.user.id)
    .single();

  if (shopError || !shop) return res.status(403).json({ error: 'Barbearia não pertence à sua empresa' });

  const ids = Array.isArray(service_ids) ? [...new Set(service_ids.map(String))] : [];
  if (ids.length) {
    const { data: validServices, error: servicesError } = await supabase
      .from('services')
      .select('id')
      .eq('barbershop_id', shop.id)
      .in('id', ids);
    if (servicesError) return res.status(500).json({ error: 'Erro ao validar serviços' });
    if ((validServices || []).length !== ids.length) {
      return res.status(400).json({ error: 'Um ou mais serviços não pertencem a esta barbearia' });
    }
  }

  let documentUrl = null;
  let safeDocumentName = null;

  if (document_data) {
    if (!/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,/i.test(document_data)) {
      return res.status(400).json({ error: 'Documento deve ser JPG, PNG, WEBP ou PDF' });
    }

    const base64 = document_data.split(',')[1] || '';
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > 8 * 1024 * 1024) {
      return res.status(400).json({ error: 'Documento deve ter até 8 MB' });
    }

    const extension = document_type?.includes('pdf') ? 'pdf'
      : document_type?.includes('png') ? 'png'
      : document_type?.includes('webp') ? 'webp'
      : 'jpg';
    const filePath = `${req.user.id}/${crypto.randomUUID()}.${extension}`;

    await supabase.storage.createBucket('professional-documents', { public: false }).catch(() => null);
    const { error: uploadError } = await supabase.storage
      .from('professional-documents')
      .upload(filePath, bytes, {
        contentType: document_type || 'application/octet-stream',
        upsert: false,
      });

    if (uploadError) return res.status(500).json({ error: 'Erro ao armazenar documento digital' });
    documentUrl = filePath;
    safeDocumentName = String(document_name || 'documento').trim().slice(0, 180);
  }

  const { data: barber, error } = await supabase
    .from('barbers')
    .insert({
      barbershop_id: shop.id,
      name: professionalName,
      bio: String(bio || '').trim() || null,
      cpf: cpfNormalized,
      birth_date,
      document_url: documentUrl,
      document_name: safeDocumentName,
      active: true,
    })
    .select('*')
    .single();

  if (error) return res.status(500).json({ error: 'Erro ao cadastrar profissional' });

  if (ids.length) {
    const { error: linkError } = await supabase
      .from('barber_services')
      .insert(ids.map(service_id => ({ barber_id: barber.id, service_id })));
    if (linkError) {
      await supabase.from('barbers').delete().eq('id', barber.id);
      return res.status(500).json({ error: 'Erro ao vincular serviços ao profissional' });
    }
  }

  res.status(201).json({ professional: { ...barber, service_ids: ids }, message: 'Profissional cadastrado!' });
});

// DELETE /api/company/professionals/:id — remover profissional da empresa
router.delete('/professionals/:id', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shops } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);

  const shopIds = (shops || []).map(shop => shop.id);
  const { data: barber, error: barberError } = await supabase
    .from('barbers')
    .select('id')
    .eq('id', req.params.id)
    .in('barbershop_id', shopIds)
    .single();

  if (barberError || !barber) return res.status(404).json({ error: 'Profissional não encontrado' });

  const { error } = await supabase.from('barbers').delete().eq('id', barber.id);
  if (error) return res.status(500).json({ error: 'Erro ao remover profissional' });
  res.json({ message: 'Profissional removido!' });
});

// GET /api/company/barbershops — barbearias da empresa logada
router.get('/barbershops', authMiddleware, companyMiddleware, async (req, res) => {
  const { data, error } = await supabase
    .from('barbershops')
    .select('id, name, address, city, phone, is_open, rating')
    .eq('owner_id', req.user.id);

  if (error) return res.status(500).json({ error: 'Erro ao buscar barbearias' });
  res.json({ barbershops: data });
});

// GET /api/company/clients?search= — clientes com histórico nas barbearias da empresa
router.get('/clients', authMiddleware, companyMiddleware, async (req, res) => {
  const { search } = req.query;

  const { data: shops } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);

  if (!shops?.length) return res.json({ clients: [] });
  const shopIds = shops.map(s => s.id);

  let query = supabase
    .from('appointments')
    .select(`
      user_id,
      users!inner (id, name, email, phone),
      barbershops!inner (name)
    `)
    .in('barbershop_id', shopIds);

  const { data: appointments, error } = await query.limit(5000);
  if (error) return res.status(500).json({ error: 'Erro ao buscar clientes' });

  const searchTerm = String(search || '').trim().slice(0, 100).toLocaleLowerCase('pt-BR');
  const clientMap = {};
  for (const apt of appointments) {
    if (searchTerm && !`${apt.users?.name || ''} ${apt.users?.email || ''}`.toLocaleLowerCase('pt-BR').includes(searchTerm)) continue;
    const uid = apt.user_id;
    if (!clientMap[uid]) {
      clientMap[uid] = {
        id: uid,
        name: apt.users?.name || 'Desconhecido',
        email: apt.users?.email || '',
        phone: apt.users?.phone || '',
        total_appointments: 0,
        barbershops: new Set(),
      };
    }
    clientMap[uid].total_appointments++;
    if (apt.barbershops?.name) clientMap[uid].barbershops.add(apt.barbershops.name);
  }

  const clients = Object.values(clientMap).map(c => ({
    ...c,
    barbershops: Array.from(c.barbershops),
  }));

  res.json({ clients });
});

// GET /api/company/appointments — todos agendamentos das barbearias da empresa
router.get('/appointments', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shops } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);

  if (!shops?.length) return res.json({ appointments: [] });
  const shopIds = shops.map(s => s.id);

  const { data, error } = await supabase
    .from('appointments')
    .select(`
      *,
      users (id, name, email, phone),
      barbershops (name, address),
      services (name, price, duration_minutes)
    `)
    .in('barbershop_id', shopIds)
    .order('date', { ascending: false });

  if (error) return res.status(500).json({ error: 'Erro ao buscar agendamentos' });
  res.json({ appointments: data });
});

// POST /api/company/appointments — empresa agenda para um cliente
router.post('/appointments', authMiddleware, companyMiddleware, async (req, res) => {
  const { user_id, barbershop_id, service_id, barber_id, date, start_time, notes } = req.body;

  const validationError = validateBookingInput({ barbershop_id, service_id, barber_id, date, start_time });
  if (validationError) return res.status(400).json({ error: validationError });
  if (!isValidUuid(user_id)) return res.status(400).json({ error: 'Cliente inválido' });
  if (notes != null && (typeof notes !== 'string' || notes.length > 1000)) {
    return res.status(400).json({ error: 'Observações devem ter no máximo 1000 caracteres' });
  }

  const { data: appointmentId, error: bookingError } = await supabase.rpc('create_appointment_atomic', {
    p_user_id: user_id,
    p_barbershop_id: barbershop_id,
    p_service_id: service_id,
    p_barber_id: barber_id || null,
    p_date: date,
    p_start_time: start_time,
    p_notes: notes || null,
    p_owner_id: req.user.id,
  });

  if (bookingError) {
    const mapped = mapBookingError(bookingError);
    return res.status(mapped.status).json({ error: mapped.error });
  }

  const { data, error } = await supabase
    .from('appointments')
    .select(`
      *,
      users (id, name, email, phone),
      barbershops (name, address),
      services (name, price, duration_minutes)
    `)
    .eq('id', appointmentId)
    .single();

  if (error) return res.status(500).json({ error: 'Agendamento criado, mas não foi possível carregar os detalhes' });
  res.status(201).json({ appointment: data, message: `Agendamento criado para ${data.users?.name || 'cliente'}!` });
});

// GET /api/company/reports — resumo/dashboard
router.get('/reports', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shops } = await supabase
    .from('barbershops')
    .select('id')
    .eq('owner_id', req.user.id);

  if (!shops?.length) {
    return res.json({ total_barbershops: 0, total_clients: 0, total_appointments: 0, total_revenue: 0, appointments_today: 0 });
  }

  const shopIds = shops.map(s => s.id);

  const today = new Date().toISOString().split('T')[0];

  const { data: appointments, error } = await supabase
    .from('appointments')
    .select('price, date, status')
    .in('barbershop_id', shopIds);

  if (error) return res.status(500).json({ error: 'Erro ao gerar relatório' });

  const total_appointments = appointments?.length || 0;
  const total_revenue = (appointments || [])
    .filter(a => a.status !== 'cancelled')
    .reduce((sum, a) => sum + parseFloat(a.price || 0), 0);
  const appointments_today = (appointments || []).filter(a => a.date === today).length;

  const uniqueClients = new Set();
  const { data: apts } = await supabase
    .from('appointments')
    .select('user_id')
    .in('barbershop_id', shopIds);
  (apts || []).forEach(a => uniqueClients.add(a.user_id));

  res.json({
    total_barbershops: shops.length,
    total_clients: uniqueClients.size,
    total_appointments,
    total_revenue: total_revenue.toFixed(2),
    appointments_today,
  });
});

// GET /api/company/hours/:shop_id — horários de funcionamento
router.get('/hours/:shop_id', authMiddleware, companyMiddleware, async (req, res) => {
  const { data: shop, error: shopError } = await supabase
    .from('barbershops')
    .select('id')
    .eq('id', req.params.shop_id)
    .eq('owner_id', req.user.id)
    .single();

  if (shopError || !shop) return res.status(403).json({ error: 'Barbearia não pertence à sua empresa' });

  const { data: hours, error } = await supabase
    .from('business_hours')
    .select('*')
    .eq('barbershop_id', req.params.shop_id)
    .order('day_of_week');

  if (error) return res.status(500).json({ error: 'Erro ao buscar horários da barbearia' });

  if (!hours?.length) return res.json({ hours: defaultHours() });
  res.json({ hours });
});

// PUT /api/company/hours/:shop_id — atualizar horários
router.put('/hours/:shop_id', authMiddleware, companyMiddleware, async (req, res) => {
  const { hours } = req.body;
  if (!Array.isArray(hours) || hours.length !== 7) {
    return res.status(400).json({ error: 'Informe exatamente os horários dos sete dias da semana' });
  }

  const days = new Set();
  for (const hour of hours) {
    const day = Number(hour?.day_of_week);
    const openTime = hour?.open_time || '09:00';
    const closeTime = hour?.close_time || '19:00';
    if (!Number.isInteger(day) || day < 0 || day > 6 || days.has(day)) {
      return res.status(400).json({ error: 'Cada dia da semana deve aparecer uma única vez' });
    }
    days.add(day);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(openTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(closeTime)) {
      return res.status(400).json({ error: 'Horário de abertura ou fechamento inválido' });
    }
    if (hour.is_open !== false && openTime >= closeTime) {
      return res.status(400).json({ error: 'O fechamento deve ocorrer depois da abertura' });
    }
  }

  // Verificar se a barbearia pertence à empresa
  const { data: shop } = await supabase
    .from('barbershops')
    .select('id')
    .eq('id', req.params.shop_id)
    .eq('owner_id', req.user.id)
    .single();

  if (!shop) return res.status(403).json({ error: 'Barbearia não pertence à sua empresa' });

  const records = hours.map(h => ({
    barbershop_id: req.params.shop_id,
    day_of_week: h.day_of_week,
    is_open: h.is_open !== false,
    open_time: h.open_time || '09:00',
    close_time: h.close_time || '19:00',
  }));

  const { data: savedHours, error } = await supabase.rpc('replace_business_hours', {
    p_shop_id: req.params.shop_id,
    p_owner_id: req.user.id,
    p_hours: records.map(({ day_of_week, is_open, open_time, close_time }) => ({ day_of_week, is_open, open_time, close_time })),
  });
  if (error) return res.status(500).json({ error: 'Erro ao salvar horários' });

  res.json({ hours: savedHours || records, message: 'Horários atualizados!' });
});

function defaultHours() {
  return [
    { day_of_week: 0, is_open: false, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 1, is_open: true, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 2, is_open: true, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 3, is_open: true, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 4, is_open: true, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 5, is_open: true, open_time: '09:00', close_time: '19:00' },
    { day_of_week: 6, is_open: true, open_time: '09:00', close_time: '13:00' },
  ];
}

module.exports = router;
