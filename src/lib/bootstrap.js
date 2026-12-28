const bcrypt = require('bcryptjs');
const supabase = require('./supabase');

function generateDemoCnpj() {
  const base = Array.from({ length: 8 }, () => Math.floor(Math.random() * 10)).concat([0, 0, 0, 1]);
  const digit = (numbers, weights) => {
    const remainder = numbers.reduce((sum, number, index) => sum + number * weights[index], 0) % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = digit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = digit([...base, first], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return [...base, first, second].join('');
}

function validateEnvironment({ env = process.env } = {}) {
  const required = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'JWT_SECRET'];
  const missing = required.filter((key) => !env[key]);

  if (missing.length) {
    throw new Error(`Variáveis de ambiente ausentes: ${missing.join(', ')}`);
  }

  if (env.NODE_ENV !== 'test' && !env.FRONTEND_URL) {
    console.warn('FRONTEND_URL não definido. Usando fallback local.');
  }

  return true;
}

function getDemoSeedConfig({ env = process.env } = {}) {
  const enabled = env.ENABLE_DEMO_SEED === 'true';

  return {
    enabled,
    admin: {
      email: env.DEMO_ADMIN_EMAIL || 'lebuxapp@gmail.com',
      password: env.DEMO_ADMIN_PASSWORD || '',
      name: env.DEMO_ADMIN_NAME || 'Admin Lebux',
    },
    company: {
      email: env.DEMO_COMPANY_EMAIL || 'empresa@lebux.com',
      password: env.DEMO_COMPANY_PASSWORD || 'Empresa@123',
      cnpj: env.DEMO_COMPANY_CNPJ || '12345678000190',
      name: env.DEMO_COMPANY_NAME || 'Barbearia do Leonardo',
    },
    shopCompany: {
      email: env.DEMO_SHOP_COMPANY_EMAIL || 'contato.barbearia-do-correa@lebux.com',
      password: env.DEMO_SHOP_COMPANY_PASSWORD || 'Empresa@123',
      name: env.DEMO_SHOP_COMPANY_NAME || 'Barbearia do Correa',
    },
  };
}

async function ensureSeedUsers() {
  const config = getDemoSeedConfig();
  if (!config.enabled) {
    return { skipped: true };
  }

  if (!config.admin.password || !config.company.password) {
    console.warn('Seed demo desativado: senhas demo não configuradas.');
    return { skipped: true };
  }

  const adminEmail = config.admin.email;
  const companyEmail = config.company.email;

  const adminPassword = config.admin.password;
  const companyPassword = config.company.password;

  const { data: existingAdmin } = await supabase
    .from('users')
    .select('*')
    .eq('email', adminEmail)
    .single();

  if (!existingAdmin) {
    const hashed = await bcrypt.hash(adminPassword, 12);
    await supabase.from('users').insert({
      name: config.admin.name,
      email: adminEmail,
      password_hash: hashed,
    });
  }

  const { data: existingCompany } = await supabase
    .from('users')
    .select('*')
    .eq('email', companyEmail)
    .single();

  if (!existingCompany) {
    const hashed = await bcrypt.hash(companyPassword, 12);
    const { data: newUser, error } = await supabase
      .from('users')
      .insert({
        name: config.company.name,
        email: companyEmail,
        password_hash: hashed,
        cnpj: config.company.cnpj,
        role: 'company',
      })
      .select('*')
      .single();

    if (error) {
      console.error('Erro ao criar usuário empresa:', error);
      return { skipped: false, error };
    }

    const { data: firstShop } = await supabase
      .from('barbershops')
      .select('id')
      .limit(1)
      .single();

    if (firstShop) {
      await supabase
        .from('barbershops')
        .update({ owner_id: newUser.id })
        .eq('id', firstShop.id);
      console.log(`✅ Barbearia "${firstShop.id}" vinculada à empresa`);
    }
  } else {
    const hashed = await bcrypt.hash(companyPassword, 12);
    await supabase
      .from('users')
      .update({
        password_hash: hashed,
        cnpj: config.company.cnpj,
        role: 'company',
      })
      .eq('id', existingCompany.id);
  }

  const shopCompanyEmail = config.shopCompany.email;
  const shopCompanyPassword = config.shopCompany.password;
  const { data: existingShopCompany } = await supabase
    .from('users')
    .select('*')
    .eq('email', shopCompanyEmail)
    .single();

  const shopCompanyHash = await bcrypt.hash(shopCompanyPassword, 12);
  if (!existingShopCompany) {
    const { data: shopCompany, error: shopCompanyError } = await supabase
      .from('users')
      .insert({
        name: config.shopCompany.name,
        email: shopCompanyEmail,
        password_hash: shopCompanyHash,
        cnpj: generateDemoCnpj(),
        role: 'company',
      })
      .select('*')
      .single();

    if (shopCompanyError) {
      console.error('Erro ao criar usuário da barbearia do Correa:', shopCompanyError);
    } else {
      const { data: correaShop } = await supabase
        .from('barbershops')
        .select('id')
        .eq('name', config.shopCompany.name)
        .limit(1)
        .single();

      if (correaShop) {
        await supabase
          .from('barbershops')
          .update({ owner_id: shopCompany.id })
          .eq('id', correaShop.id);
      }
    }
  } else {
    await supabase
      .from('users')
      .update({
        password_hash: shopCompanyHash,
        role: 'company',
        cnpj: existingShopCompany.cnpj || generateDemoCnpj(),
      })
      .eq('id', existingShopCompany.id);
  }

  return { skipped: false };
}

module.exports = {
  validateEnvironment,
  getDemoSeedConfig,
  ensureSeedUsers,
};
