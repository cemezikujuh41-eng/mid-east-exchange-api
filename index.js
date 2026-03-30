const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = 'https://mezvbnvfthnvzgpwjejq.supabase.co';
const SERVICE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1lenZibnZmdGhudnpncHdqZWpxIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NDUxMDEzNywiZXhwIjoyMDkwMDg2MTM3fQ.x-eaefov6tJfUQ86tgTS2OXO5jjCKEnEjOcpP_6ogj8';
const JWT_SECRET = process.env.JWT_SECRET || 'mid-east-exchange-secret-2026';

const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

// CORS
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  next();
});
app.use(express.json());

// Supabase REST helpers (bypasses RLS)
async function sbGet(table, query) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
  });
  return r.json();
}
async function sbUpdate(table, id, body) {
  return fetch(`${SUPABASE_URL}/rest/v1/${table}?id=eq.${id}`, {
    method: 'PATCH',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(body)
  });
}
async function sbInsert(table, data) {
  return fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(data)
  }).then(r => r.json());
}

// JWT (using jsonwebtoken)
const jwt = require('jsonwebtoken');
function authUser(req) {
  const t = req.headers.authorization?.replace('Bearer ', '');
  if (!t) return null;
  try { return jwt.verify(t, JWT_SECRET); } catch { return null; }
}

// Health
app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: '用户名和密码必填' });

    const { data: authData, error } = await supabase.auth.signInWithPassword({
      email: `${username}@mid-east-exchange.com`, password
    });
    if (error || !authData?.user) return res.status(401).json({ error: '用户名或密码错误' });

    const users = await sbGet('users', `id=eq.${authData.user.id}&select=*`);
    const user = users?.[0];
    if (!user) return res.status(500).json({ error: '用户信息获取失败' });

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({
      token,
      user: { id: user.id, username: user.username, usdt: user.usdt, irr: user.irr, sar: user.sar, aed: user.aed, kwd: user.kwd, qar: user.qar, egp: user.egp, iqd: user.iqd, jod: user.jod, omr: user.omr, is_admin: user.is_admin || false }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password, phone, ref } = req.body;
    if (!username || !password) return res.status(400).json({ error: '用户名和密码必填' });
    if (password.length < 6) return res.status(400).json({ error: '密码至少6位' });

    const exist = await sbGet('users', `username=eq.${username}&select=id`);
    if (exist?.length) return res.status(400).json({ error: '用户名已存在' });

    const { data: authData, error } = await supabase.auth.signUp({
      email: `${username}@mid-east-exchange.com`, password, options: { data: { username } }
    });
    if (error) return res.status(400).json({ error: error.message });

    await new Promise(r => setTimeout(r, 1000));
    const token = jwt.sign({ id: authData.user?.id || authData.id, username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: authData.user?.id || authData.id, username, usdt: 0 } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Auth middleware
function authMw(req, res, next) {
  const u = authUser(req);
  if (!u) return res.status(401).json({ error: '请先登录' });
  req.user = u;
  next();
}
function adminMw(req, res, next) {
  if (req.user.username !== 'a2022120') return res.status(403).json({ error: '无权限' });
  next();
}

// Balance
app.get('/api/users/balance', authMw, async (req, res) => {
  const users = await sbGet('users', `id=eq.${req.user.id}&select=id,username,usdt,irr,sar,aed,kwd,qar,egp,iqd,jod,omr,total_reward,is_admin`);
  res.json(users?.[0] || { error: '用户不存在' });
});

// User orders
app.get('/api/users/orders', authMw, async (req, res) => {
  const table = req.query.table;
  const valid = ['topups', 'u2l_orders', 'l2u_orders', 'withdraws'];
  if (!valid.includes(table)) return res.status(400).json({ error: '无效的表名' });
  const data = await sbGet(table, `user_id=eq.${req.user.id}&order=created_at.desc&limit=50`);
  res.json(data || []);
});

// Submit topup
app.post('/api/orders/topup', authMw, async (req, res) => {
  const { amount } = req.body;
  if (!amount || amount < 1) return res.status(400).json({ error: '金额无效' });
  await sbInsert('topups', { user_id: req.user.id, amount, status: '待审核', created_at: new Date().toISOString() });
  res.json({ success: true });
});

// Submit u2l
app.post('/api/orders/u2l', authMw, async (req, res) => {
  const { amount, currency, speed, submit_rate, fee } = req.body;
  if (!amount || amount < 100) return res.status(400).json({ error: '最低100U' });
  const users = await sbGet('users', `id=eq.${req.user.id}&select=usdt`);
  if (!users?.[0] || users[0].usdt < amount) return res.status(400).json({ error: 'USDT不足' });
  await sbInsert('u2l_orders', { user_id: req.user.id, amount, currency: currency || 'IRR', speed: speed || '24h', submit_rate: submit_rate || 435934.6, fee: fee || 0.03, status: '待审核', created_at: new Date().toISOString() });
  res.json({ success: true });
});

// Submit l2u
app.post('/api/orders/l2u', authMw, async (req, res) => {
  const { amount, currency, speed, submit_rate, fee } = req.body;
  if (!amount || amount < 100) return res.status(400).json({ error: '最低100' });
  const fld = (currency || 'IRR').toLowerCase();
  const users = await sbGet('users', `id=eq.${req.user.id}&select=${fld}`);
  if (!users?.[0] || (users[0][fld] || 0) < amount) return res.status(400).json({ error: currency + '余额不足' });
  await sbInsert('l2u_orders', { user_id: req.user.id, amount, currency: currency || 'IRR', speed: speed || '24h', submit_rate: submit_rate || 435934.6, fee: fee || 0.03, status: '待审核', created_at: new Date().toISOString() });
  res.json({ success: true });
});

// Submit withdraw
app.post('/api/orders/withdraw', authMw, async (req, res) => {
  const { amount, address } = req.body;
  if (!amount || amount < 10) return res.status(400).json({ error: '最低10U' });
  if (!address || !address.startsWith('T')) return res.status(400).json({ error: '地址无效' });
  const users = await sbGet('users', `id=eq.${req.user.id}&select=usdt`);
  if (!users?.[0] || users[0].usdt < amount) return res.status(400).json({ error: 'USDT不足' });
  const pending = await sbGet('withdraws', `user_id=eq.${req.user.id}&status=eq.待处理&select=id&limit=1`);
  if (pending?.length) return res.status(400).json({ error: '已有待处理提现' });
  await sbInsert('withdraws', { user_id: req.user.id, amount, address, status: '待处理', created_at: new Date().toISOString() });
  res.json({ success: true });
});

// Admin: get orders
app.get('/api/admin/orders/:table', authMw, adminMw, async (req, res) => {
  const table = req.params.table;
  const valid = ['topups', 'u2l_orders', 'l2u_orders', 'withdraws'];
  if (!valid.includes(table)) return res.status(400).json({ error: '无效的表名' });
  const status = table === 'withdraws' ? '待处理' : '待审核';
  const orders = await sbGet(table, `status=eq.${status}&order=created_at.desc`);
  if (orders?.length) {
    const userIds = [...new Set(orders.map(o => o.user_id))];
    const allUsers = await sbGet('users', `id=in.(${userIds.join(',')})&select=id,username`);
    const umap = {}; allUsers?.forEach(u => umap[u.id] = u.username);
    orders.forEach(o => o.users = { username: umap[o.user_id] || '--' });
  }
  res.json(orders || []);
});

// Admin: approve
app.post('/api/admin/approve', authMw, adminMw, async (req, res) => {
  const { table, id } = req.body;
  const valid = ['topups', 'u2l_orders', 'l2u_orders', 'withdraws'];
  if (!valid.includes(table)) return res.status(400).json({ error: '无效的表名' });

  const orders = await sbGet(table, `id=eq.${id}&select=*`);
  const order = orders?.[0];
  if (!order) return res.status(404).json({ error: '订单不存在' });
  if (order.status !== '待审核' && order.status !== '待处理') return res.status(400).json({ error: '订单已处理' });

  const upd = await sbUpdate(table, id, { status: '已通过' });
  if (!upd.ok) return res.status(500).json({ error: '更新失败' });

  // Update balance
  const uid = order.user_id;
  const users = await sbGet('users', `id=eq.${uid}&select=*`);
  const u = users?.[0];
  if (u) {
    let bu = {};
    if (table === 'topups') {
      bu = { usdt: (u.usdt || 0) + Number(order.amount) };
    } else if (table === 'u2l_orders') {
      const fld = (order.currency || 'IRR').toLowerCase();
      const amt = Number(order.amount) * Number(order.submit_rate || 1) * (1 - Number(order.fee || 0));
      bu = { [fld]: Math.max(0, (u[fld] || 0) + amt) };
    } else if (table === 'l2u_orders') {
      const fld = (order.currency || 'IRR').toLowerCase();
      const amt = Number(order.amount) / Number(order.submit_rate || 1) * (1 - Number(order.fee || 0));
      bu = { usdt: (u.usdt || 0) + amt, [fld]: Math.max(0, (u[fld] || 0) - Number(order.amount)) };
    } else if (table === 'withdraws') {
      bu = { usdt: Math.max(0, (u.usdt || 0) - Number(order.amount)) };
    }
    if (Object.keys(bu).length) await sbUpdate('users', uid, bu);
  }
  res.json({ success: true });
});

// Admin: reject
app.post('/api/admin/reject', authMw, adminMw, async (req, res) => {
  const { table, id } = req.body;
  await sbUpdate(table, id, { status: '已驳回' });
  res.json({ success: true });
});

app.listen(PORT, () => console.log(`API running on port ${PORT}`));
