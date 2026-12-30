const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const supabase = require('./lib/supabase');
const authRoutes = require('./routes/auth');
const barbershopRoutes = require('./routes/barbershops');
const appointmentRoutes = require('./routes/appointments');
const serviceRoutes = require('./routes/services');
const companyRoutes = require('./routes/company');
const { validateEnvironment, ensureSeedUsers } = require('./lib/bootstrap');

const app = express();

app.use(cors({
  origin: (origin, callback) => {
    const configuredOrigins = String(process.env.CORS_ORIGINS || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    const allowedOrigins = [
      'https://lebux.vercel.app',
      'https://frontend-lebux.vercel.app',
      ...configuredOrigins,
      /^http:\/\/localhost:\d+$/,
      /^http:\/\/127\.0\.0\.1:\d+$/
    ];
    const isVercelPreview = /^https:\/\/[a-z0-9-]+-lebux(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin || '');
    if (!origin || isVercelPreview || allowedOrigins.some(a => a instanceof RegExp ? a.test(origin) : a === origin)) {
      callback(null, true);
    } else {
      callback(new Error('CORS not allowed'));
    }
  },
  credentials: true
}));

app.use(express.json({ limit: '10mb' }));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: 'Muitas requisições. Tente novamente em 15 minutos.' }
});
app.use('/api/', limiter);

app.use('/api/auth', authRoutes);
app.use('/api/barbershops', barbershopRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/company', companyRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok', app: 'Lebux API' }));

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Erro interno do servidor' });
});

const PORT = process.env.PORT || 3001;

try {
  validateEnvironment();
} catch (error) {
  console.error(error.message);
  if (process.env.NODE_ENV !== 'test') {
    process.exit(1);
  }
}

ensureSeedUsers()
  .catch(err => console.error('Erro ao garantir usuários seed:', err));

// Aquecer a conexão com o Supabase para a primeira requisição não demorar (edge frio)
(async () => {
  try {
    await supabase.from('barbershops').select('id').limit(1);
    console.log('Conexão com o Supabase aquecida');
  } catch (err) {
    console.error('Falha ao aquecer conexão Supabase:', err.message);
  }
})();

app.listen(PORT, () => console.log(`🚀 Lebux API rodando na porta ${PORT}`));
