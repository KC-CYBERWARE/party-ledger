// Party Ledger: a live, shared D&D tracker.
// The server keeps one shared "state" per campaign and passes every change to everyone in it.
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 8e6 });

const LOG_MAX = 200;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const campaigns = new Map(); // code -> { state, dmHash, partial, timer }

// ---------- helpers ----------
const uid = () => crypto.randomBytes(6).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || String(Date.now());
const hashPw = (code, pw) => crypto.createHash('sha256').update(code + ':' + pw).digest('hex');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = ''; for (let i = 0; i < 6; i++) c += chars[crypto.randomInt(chars.length)]; }
  while (campaigns.has(c) || fs.existsSync(fileFor(c)));
  return c;
}
const fileFor = (code) => path.join(DATA_DIR, code + '.json');
const validCode = (c) => typeof c === 'string' && /^[A-Z0-9]{4,12}$/.test(c);

function newState(name) {
  return {
    meta: { name: String(name || 'New Campaign').slice(0, 80), created: Date.now(), updated: Date.now(), rev: 0, date: '' },
    characters: {},
    combat: { active: false, round: 1, turn: null, list: {} },
    story: { journal: {}, quests: {}, npcs: {}, locations: {}, loot: {}, timeline: {} },
    party: { coins: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 }, notes: '' },
    dm: { secret: true, notes: '', prep: '' },
    log: {},
  };
}

// Make sure older or imported states have every top-level part.
function normalize(s) {
  const base = newState(s && s.meta && s.meta.name);
  if (!isObj(s)) return base;
  for (const k of Object.keys(base)) if (!isObj(s[k])) s[k] = base[k];
  for (const k of Object.keys(base.story)) if (!isObj(s.story[k])) s.story[k] = {};
  if (!isObj(s.combat.list)) s.combat.list = {};
  if (!isObj(s.party.coins)) s.party.coins = base.party.coins;
  s.dm.secret = true;
  if (typeof s.meta.rev !== 'number') s.meta.rev = 0;
  return s;
}

function load(code) {
  if (campaigns.has(code)) return campaigns.get(code);
  const f = fileFor(code);
  if (!fs.existsSync(f)) return null;
  try {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    const rec = { state: normalize(d.state), dmHash: d.dmHash || null, partial: !!d.partial, timer: null };
    campaigns.set(code, rec);
    return rec;
  } catch (e) { console.error('load failed', code, e); return null; }
}

function save(code) {
  const rec = campaigns.get(code);
  if (!rec || rec.timer) return;
  rec.timer = setTimeout(() => {
    rec.timer = null;
    const f = fileFor(code);
    const tmp = f + '.tmp';
    fs.writeFile(tmp, JSON.stringify({ state: rec.state, dmHash: rec.dmHash, partial: rec.partial }), (err) => {
      if (err) return console.error('save failed', err);
      fs.rename(tmp, f, () => {});
    });
  }, 1000);
}

// Remove anything marked secret (for players who are not the DM).
function filterSecret(v) {
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (isObj(x) && x.secret === true) continue;
    out[k] = filterSecret(x);
  }
  return out;
}

// Copy secret things the server lost (e.g. after restoring from a player's copy) back in from the DM's copy.
function mergeSecrets(target, src) {
  if (!isObj(target) || !isObj(src)) return;
  for (const [k, x] of Object.entries(src)) {
    if (BAD_KEYS.has(k)) continue;
    if (isObj(x) && x.secret === true && !(k in target)) target[k] = clone(x);
    else if (isObj(x) && isObj(target[k])) mergeSecrets(target[k], x);
  }
}

function validPath(p) {
  return Array.isArray(p) && p.length >= 1 && p.length <= 10 &&
    p.every((k) => typeof k === 'string' && k.length > 0 && k.length < 64 && !BAD_KEYS.has(k));
}

function getAt(obj, p) {
  let o = obj;
  for (const k of p) { if (!isObj(o)) return undefined; o = o[k]; }
  return o;
}

// Does this path pass through something secret?
function underSecret(state, p) {
  let o = state;
  for (const k of p) {
    if (!isObj(o)) return false;
    o = o[k];
    if (isObj(o) && o.secret === true) return true;
  }
  return false;
}

function setAt(obj, p, val) {
  let o = obj;
  for (let i = 0; i < p.length - 1; i++) {
    if (!isObj(o[p[i]])) o[p[i]] = {};
    o = o[p[i]];
  }
  o[p[p.length - 1]] = val;
}
function delAt(obj, p) {
  const parent = getAt(obj, p.slice(0, -1));
  if (isObj(parent)) delete parent[p[p.length - 1]];
}

function canEdit(sock, rec, op) {
  if (sock.data.dm) return true;
  const p = op.path;
  const s = rec.state;
  if (p[0] === 'dm' || p[0] === 'log') return false;
  if (p[0] === 'meta' && p[1] !== 'date') return false;
  if (underSecret(s, p)) return false;
  if (p[p.length - 1] === 'secret') return false;
  if (op.type === 'set' && isObj(op.value) && op.value.secret === true) return false;
  if (p[0] === 'characters' && p.length >= 2) {
    const ch = s.characters[p[1]];
    if (!ch) return op.type === 'set' && p.length === 2; // creating a new character
    if (ch.owner && ch.owner !== sock.data.name && !ch.open) return false;
  }
  return true;
}

// Send one change to everyone in the campaign, hiding secrets from non-DMs.
function broadcast(code, rec, op, except) {
  const room = io.sockets.adapter.rooms.get(code);
  if (!room) return;
  const p = op.path;
  const togglingSecret = p[p.length - 1] === 'secret' && op.type === 'set';
  const hidden = underSecret(rec.state, togglingSecret ? p.slice(0, -1) : p);
  for (const id of room) {
    if (id === except) continue;
    const s = io.sockets.sockets.get(id);
    if (!s) continue;
    if (s.data.dm) { s.emit('op', op); continue; }
    if (togglingSecret) {
      const parentPath = p.slice(0, -1);
      if (underSecret(rec.state, parentPath.slice(0, -1))) continue;
      if (op.value === true) s.emit('op', { type: 'del', path: parentPath });
      else s.emit('op', { type: 'set', path: parentPath, value: filterSecret(getAt(rec.state, parentPath)) });
      continue;
    }
    if (hidden) continue;
    s.emit('op', op.type === 'set' ? { type: 'set', path: p, value: filterSecret(op.value) } : op);
  }
}

function touch(code, rec) {
  rec.state.meta.rev++;
  rec.state.meta.updated = Date.now();
  save(code);
}

function addLog(code, rec, entry) {
  const id = Date.now().toString(36) + uid().slice(0, 4);
  entry.ts = Date.now();
  rec.state.log[id] = entry;
  broadcast(code, rec, { type: 'set', path: ['log', id], value: entry });
  const ids = Object.keys(rec.state.log);
  if (ids.length > LOG_MAX) {
    ids.sort((a, b) => rec.state.log[a].ts - rec.state.log[b].ts);
    for (const old of ids.slice(0, ids.length - LOG_MAX)) {
      delete rec.state.log[old];
      broadcast(code, rec, { type: 'del', path: ['log', old] });
    }
  }
  touch(code, rec);
}

// ---------- dice ----------
// Supports things like: d20, 2d6+3, 4d6kh3, 2d20kl1, d%, 1d8+1d6-1
function rollDice(expr) {
  const clean = String(expr || '').toLowerCase().replace(/\s+/g, '').replace(/d%/g, 'd100');
  if (!clean || clean.length > 80) throw new Error('Bad dice');
  const terms = clean.match(/[+-]?[^+-]+/g);
  if (!terms) throw new Error('Bad dice');
  let total = 0;
  const parts = [];
  let d20s = [];
  let diceCount = 0;
  for (const t of terms) {
    const sign = t[0] === '-' ? -1 : 1;
    const body = t.replace(/^[+-]/, '');
    let m;
    if ((m = body.match(/^(\d*)d(\d+)(?:(kh|kl|k)(\d+))?$/))) {
      const n = Math.max(1, parseInt(m[1] || '1', 10));
      const sides = parseInt(m[2], 10);
      if (n > 100 || sides < 2 || sides > 1000) throw new Error('Too many dice');
      diceCount += n;
      if (diceCount > 200) throw new Error('Too many dice');
      const rolls = [];
      for (let i = 0; i < n; i++) rolls.push(crypto.randomInt(1, sides + 1));
      let kept = rolls.map((v, i) => i);
      if (m[3]) {
        const k = Math.min(n, parseInt(m[4], 10));
        const order = rolls.map((v, i) => i).sort((a, b) => (m[3] === 'kl' ? rolls[a] - rolls[b] : rolls[b] - rolls[a]));
        kept = order.slice(0, k);
      }
      const sum = kept.reduce((a, i) => a + rolls[i], 0);
      total += sign * sum;
      parts.push((sign < 0 ? '- ' : parts.length ? '+ ' : '') + '[' + rolls.map((v, i) => (kept.includes(i) ? v : '~' + v + '~')).join(', ') + ']');
      if (sides === 20) d20s = d20s.concat(kept.map((i) => rolls[i]));
    } else if (/^\d+$/.test(body)) {
      const v = parseInt(body, 10);
      total += sign * v;
      parts.push((sign < 0 ? '- ' : parts.length ? '+ ' : '') + v);
    } else throw new Error('Bad dice: ' + body);
  }
  let crit = null;
  if (d20s.length === 1) crit = d20s[0] === 20 ? 'nat20' : d20s[0] === 1 ? 'nat1' : null;
  return { total, detail: parts.join(' '), crit };
}

// ---------- sockets ----------
function presence(code) {
  const room = io.sockets.adapter.rooms.get(code);
  const list = [];
  if (room) for (const id of room) {
    const s = io.sockets.sockets.get(id);
    if (s) list.push({ name: s.data.name, dm: !!s.data.dm });
  }
  io.to(code).emit('presence', list);
}

function stateFor(sock, rec) {
  return sock.data.dm ? rec.state : filterSecret(rec.state);
}

io.on('connection', (sock) => {
  const cleanName = (n) => String(n || '').trim().slice(0, 40) || 'Adventurer';

  sock.on('create', (msg, cb) => {
    if (typeof cb !== 'function') return;
    const code = newCode();
    const rec = { state: newState(msg && msg.campaign), dmHash: null, partial: false, timer: null };
    const pw = String((msg && msg.dmPassword) || '');
    if (pw) rec.dmHash = hashPw(code, pw);
    campaigns.set(code, rec);
    save(code);
    cb({ ok: true, code });
  });

  sock.on('join', (msg, cb) => {
    if (typeof cb !== 'function' || !msg) return;
    const code = String(msg.code || '').toUpperCase().trim();
    if (!validCode(code)) return cb({ ok: false, err: 'That campaign code doesn\'t look right.' });
    const name = cleanName(msg.name);
    const pw = String(msg.dmPassword || '');
    const cache = isObj(msg.cache) && isObj(msg.cache.state) ? msg.cache : null;
    let rec = load(code);

    if (!rec) {
      if (!cache) return cb({ ok: false, err: 'No campaign with that code. Check it, or create a new one.', notFound: true });
      // The server forgot this campaign (free servers wipe files when they sleep). Bring it back from this browser's copy.
      rec = { state: normalize(clone(cache.state)), dmHash: null, partial: !cache.full, timer: null };
      campaigns.set(code, rec);
      save(code);
      console.log('restored', code, 'from', cache.full ? 'DM copy' : 'player copy');
    } else if (rec.partial && cache && cache.full) {
      mergeSecrets(rec.state, cache.state);
      rec.partial = false;
      save(code);
    }

    let dm = false;
    if (pw) {
      if (!rec.dmHash) { rec.dmHash = hashPw(code, pw); save(code); dm = true; }
      else if (rec.dmHash === hashPw(code, pw)) dm = true;
      else return cb({ ok: false, err: 'Wrong DM password. Leave it blank to join as a player.' });
    }

    if (sock.data.code) sock.leave(sock.data.code);
    sock.data.code = code;
    sock.data.name = name;
    sock.data.dm = dm;
    sock.join(code);
    cb({ ok: true, code, dm, hasDmPassword: !!rec.dmHash, state: stateFor(sock, rec) });
    presence(code);
  });

  const withRec = (fn) => (msg, cb) => {
    const code = sock.data.code;
    const rec = code && campaigns.get(code);
    const reply = typeof cb === 'function' ? cb : () => {};
    if (!rec) return reply({ ok: false, err: 'Not in a campaign.' });
    try { fn(code, rec, msg || {}, reply); } catch (e) { reply({ ok: false, err: e.message }); }
  };

  sock.on('op', withRec((code, rec, op, reply) => {
    if (!['set', 'del'].includes(op.type) || !validPath(op.path)) return reply({ ok: false, err: 'Bad change.' });
    if (op.type === 'set' && JSON.stringify(op.value === undefined ? null : op.value).length > 500000) return reply({ ok: false, err: 'Too big.' });
    if (!canEdit(sock, rec, op)) return reply({ ok: false, err: 'You can\'t edit that.' });
    const clean = { type: op.type, path: op.path };
    if (op.type === 'set') { clean.value = op.value === undefined ? null : op.value; setAt(rec.state, op.path, clean.value); }
    else delAt(rec.state, op.path);
    touch(code, rec);
    broadcast(code, rec, clean, sock.id);
    reply({ ok: true, rev: rec.state.meta.rev });
  }));

  sock.on('roll', withRec((code, rec, msg, reply) => {
    const r = rollDice(msg.expr);
    const entry = {
      t: 'roll', who: sock.data.name, as: String(msg.as || '').slice(0, 60), label: String(msg.label || '').slice(0, 80),
      expr: String(msg.expr).slice(0, 80), detail: r.detail, total: r.total, crit: r.crit,
    };
    if (msg.hidden) { entry.secret = true; entry.hiddenBy = sock.data.name; }
    addLog(code, rec, entry);
    reply({ ok: true, total: r.total, detail: r.detail, crit: r.crit });
  }));

  sock.on('chat', withRec((code, rec, msg, reply) => {
    const text = String(msg.text || '').trim().slice(0, 1000);
    if (!text) return reply({ ok: false });
    addLog(code, rec, { t: 'chat', who: sock.data.name, text, ...(msg.toDm ? { secret: true } : {}) });
    reply({ ok: true });
  }));

  // DM only: replace the whole campaign (used by "Import backup").
  sock.on('replaceState', withRec((code, rec, msg, reply) => {
    if (!sock.data.dm && rec.dmHash) return reply({ ok: false, err: 'Only the DM can import a backup.' });
    if (!isObj(msg.state)) return reply({ ok: false, err: 'Not a valid backup file.' });
    rec.state = normalize(clone(msg.state));
    rec.partial = false;
    touch(code, rec);
    const room = io.sockets.adapter.rooms.get(code);
    if (room) for (const id of room) { const s = io.sockets.sockets.get(id); if (s) s.emit('full', stateFor(s, rec)); }
    reply({ ok: true });
  }));

  sock.on('sync', withRec((code, rec, msg, reply) => reply({ ok: true, state: stateFor(sock, rec) })));

  sock.on('disconnect', () => { if (sock.data.code) presence(sock.data.code); });
});

server.listen(PORT, () => console.log('Party Ledger running on http://localhost:' + PORT));
