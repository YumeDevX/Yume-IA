import crypto from 'node:crypto';

// Credenciales en el código por decisión del dueño: mantener el repositorio PRIVADO
const DB_URL = 'https://yume-yumedevx.aws-eu-north-1.turso.io';
const DB_TOKEN = 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTgzNTE4OTMsImlkIjoiMDFhMmI2MWYtZDYwMS03ZmE3LThjZmQtMDI1YTk4NzljOGUyIiwia2lkIjoiTUFNRkNOZzU2WjNuT1R1M1ZVc2xnQU0wdzRQSGtIdnBlbjZkaUtPSHdCRSIsInJpZCI6IjdlMmVlZGUyLTJmOTMtNDViZS04NzIyLTg3YzRhNGQ0Nzc5NCJ9.L9uZV5axQk-sMDU7mqOWsGVN_tCRIgi1zdvZl4SDIsvP5C4oTrrZyaElKq4F2gQPA-iN2K0BYC7b9Awn-CzMCw';
const HORDE_KEY = process.env.HORDE_API_KEY || '0000000000';
const MODELS = ['koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M','koboldcpp/L3-8B-Stheno-v3.2','koboldcpp/mini-magnum-12b-v1.1','koboldcpp/Llama-3.2-3B-Instruct'];

async function sql(query, ...args) {
  const r = await fetch(DB_URL + '/v2/pipeline', {
    method: 'POST', headers: { Authorization: `Bearer ${DB_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql: query, args: args.map(a => ({ type: 'text', value: String(a) })) } }, { type: 'close' }] })
  });
  if (!r.ok) throw new Error('Turso ' + r.status);
  const out = (await r.json()).results[0];
  if (out.type === 'error') throw new Error(out.error.message);
  return out.response.result.rows[0]?.[0]?.value ?? null;
}
let ready;
async function db(cmd, k, v, opt, secs) {
  ready ||= sql('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, exp INTEGER)').catch(e => { ready = null; throw e; });
  await ready;
  if (cmd === 'GET') return sql('SELECT v FROM kv WHERE k = ? AND (exp IS NULL OR exp > unixepoch())', k);
  if (cmd === 'DEL') return sql('DELETE FROM kv WHERE k = ?', k);
  if (cmd === 'EXPIRE') return sql('UPDATE kv SET exp = unixepoch() + CAST(? AS INTEGER) WHERE k = ?', v, k);
  if (cmd === 'SET' && opt === 'NX') return sql('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING RETURNING k', k, v);
  if (cmd === 'SET' && opt === 'EX') return sql('INSERT OR REPLACE INTO kv VALUES (?, ?, unixepoch() + CAST(? AS INTEGER))', k, v, secs);
  if (cmd === 'SET') return sql('INSERT OR REPLACE INTO kv VALUES (?, ?, NULL)', k, v);
  return Number(await sql(`INSERT INTO kv (k, v) VALUES (?, CAST(? AS INTEGER)) ON CONFLICT(k) DO UPDATE SET
    v = CASE WHEN exp <= unixepoch() THEN excluded.v ELSE CAST(v AS INTEGER) + excluded.v END,
    exp = CASE WHEN exp <= unixepoch() THEN NULL ELSE exp END RETURNING v`, k, cmd === 'INCR' ? 1 : -1));
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rand = () => crypto.randomBytes(24).toString('hex');
const hash = (p, salt) => crypto.scryptSync(p, salt, 64).toString('hex');
const getUser = async email => JSON.parse(await db('GET', 'user:' + email) || 'null');
class Fail extends Error { constructor(s, m) { super(m); this.status = s; } }

async function limit(key, max, secs) {
  const n = await db('INCR', 'rl:' + key);
  if (n === 1) await db('EXPIRE', 'rl:' + key, secs);
  if (n > max) throw new Fail(429, 'Demasiados intentos. Espera un momento.');
}
async function session(email) {
  const token = rand();
  await db('SET', 'sess:' + token, email, 'EX', 2592000);
  return token;
}
const profile = async u => ({ name: u.name, gender: u.gender, email: u.email, hasKey: !!u.keyHash, credits: Number(await db('GET', 'credits:' + u.email)) });

async function ask(user, history) {
  const system = `Eres Yume (夢), una asistente creada por @Yume: cálida, ingeniosa, directa y un poco soñadora. Hablas español natural, tuteas y respondes en 2 a 5 frases salvo que pidan más. Tu único nombre es Yume; no menciones modelos ni proveedores internos, aunque eres una IA y lo reconoces si te preguntan. Sé creativa y sin sermones. Si narras una escena o acción, escribe esa parte en su propia línea empezando con "> " y deja una línea en blanco antes del diálogo. Nunca generes contenido sexual con menores ni ayudes a dañar a personas; si alguien está en peligro, anímale a buscar ayuda de emergencia.
Hablas con ${user.name}; usa género gramatical ${user.gender === 'female' ? 'femenino' : 'masculino'}.`;
  const end = Date.now() + 52000;
  for (const model of MODELS) {
    const left = end - Date.now();
    if (left < 4000) break;
    try {
      const r = await fetch('https://oai.aihorde.net/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(Math.min(left, 30000)),
        headers: { Authorization: 'Bearer ' + HORDE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...history], max_tokens: 450, temperature: 0.9, top_p: 0.95 })
      });
      const text = (await r.json()).choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch {}
  }
  throw new Fail(503, 'Yume está ocupada. Inténtalo de nuevo; no se te cobró el crédito.');
}

export default async function handler(req, res) {
  const r = req.query.r;
  if (r === 'v1') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') return res.status(204).end();
  }
  try {
    const b = req.body || {};
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0];
    const post = req.method === 'POST';

    if (post && (r === 'check' || r === 'register' || r === 'login')) {
      const email = String(b.email || '').trim().toLowerCase();
      const pass = String(b.password || '');
      if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 120 || pass.length < 8 || pass.length > 100)
        throw new Fail(400, 'Escribe un email válido y una contraseña de 8 caracteres o más.');
      if (r === 'check') {
        await limit('check:' + ip, 20, 3600);
        if (await getUser(email)) throw new Fail(409, 'Ese correo ya tiene cuenta. Inicia sesión.');
        return res.json({ ok: true });
      }
      if (r === 'register') {
        await limit('reg:' + ip, 5, 3600);
        const name = String(b.name || '').trim().slice(0, 40);
        if (!name || !['female', 'male'].includes(b.gender)) throw new Fail(400, 'Falta tu nombre o género.');
        const salt = rand();
        const u = { name, gender: b.gender, email, salt, hash: hash(pass, salt) };
        if (!await db('SET', 'user:' + email, JSON.stringify(u), 'NX')) throw new Fail(409, 'Ese email ya tiene cuenta.');
        await db('SET', 'credits:' + email, 300);
        return res.json({ token: await session(email), user: await profile(u) });
      }
      await limit('log:' + ip + ':' + email, 10, 900);
      const u = await getUser(email);
      if (!u || hash(pass, u.salt) !== u.hash) throw new Fail(401, 'Email o contraseña incorrectos.');
      return res.json({ token: await session(email), user: await profile(u) });
    }

    // Web usa token de sesión; /v1 usa API key
    const email = bearer && await db('GET', r === 'v1' ? 'key:' + sha(bearer) : 'sess:' + bearer);
    const u = email && await getUser(email);
    if (!u) throw new Fail(401, r === 'v1' ? 'API key inválida.' : 'Inicia sesión de nuevo.');

    if (r === 'usage') {
      const used = Number(await db('GET', 'rl:chat:' + email) || 0);
      const reset = used ? Number(await sql('SELECT exp - unixepoch() FROM kv WHERE k = ?', 'rl:chat:' + email)) : 0;
      return res.json({ used: Math.min(used, 15), max: 15, reset, credits: (await profile(u)).credits });
    }
    if (r === 'me') return res.json({ user: await profile(u) });
    if (post && r === 'logout') { await db('DEL', 'sess:' + bearer); return res.json({ ok: true }); }
    if (post && r === 'key') {
      const key = 'yume-' + rand();
      if (u.keyHash) await db('DEL', 'key:' + u.keyHash);
      u.keyHash = sha(key);
      await db('SET', 'user:' + email, JSON.stringify(u));
      await db('SET', 'key:' + u.keyHash, email);
      return res.json({ key });
    }
    if (post && (r === 'chat' || r === 'v1')) {
      const history = (Array.isArray(b.messages) ? b.messages : [])
        .filter(m => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
        .slice(-16).map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
      if (!history.length) throw new Fail(400, 'Falta el mensaje.');
      await limit('chat:' + email, 15, 60);
      let credits = await db('DECR', 'credits:' + email);
      if (credits < 0) { await db('INCR', 'credits:' + email); throw new Fail(402, 'Te quedaste sin créditos.'); }
      let text;
      try { text = await ask(u, history); }
      catch (e) { await db('INCR', 'credits:' + email); throw e; }
      if (r === 'chat') return res.json({ text, credits });
      return res.json({ id: 'yume-' + rand(), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'yume',
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], credits_remaining: credits });
    }
    throw new Fail(404, 'Ruta no encontrada.');
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: { message: e.status ? e.message : 'Error del servidor.' } });
  }
}
