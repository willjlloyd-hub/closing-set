// Closing Set: matches between two phones. One Room per match code.
// The room runs the rules and holds the shells. A phone sends what its player chose and is told what happened,
// plus only what that player is allowed to know. Seat 0 made the match, seat 1 joined it. Each phone sees itself as side 0.
import { DurableObject } from 'cloudflare:workers';
import { Rules } from './engine.js';
import { add, all, fits, page } from './counter.js';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ', PROTOCOL = 1, WINS = 2;
const TURN = 60e3, TIME = { set: 30e3, load: 18e3, tool: 5e3, shot: 13e3, run: 18e3 };   // a turn, plus what the phone needs to show each thing first
const AWAY = 45e3, KEEP = 3 * 864e5, UNUSED = 864e5, DONE = 36e5, LOG = 40;
const SIGNS = ['up', 'down', 'fire', 'face', 'tool'];
const dice = () => crypto.getRandomValues(new Int32Array(1))[0];

const counter = env => env.ROOMS.get(env.ROOMS.idFromName('#counts')); // not a code, so never a match

export default {
  async fetch(req, env) {
    const url = new URL(req.url), from = req.headers.get('Origin') || '', ok = env.ORIGINS.split(',').includes(from);
    const head = { 'Access-Control-Allow-Origin': ok ? from : 'null', 'Vary': 'Origin', 'Cache-Control': 'no-store' };
    if (url.pathname === '/') return new Response('Closing Set server is running.', { headers: head });
    if (url.pathname === '/stats' && env.STATS_KEY && url.searchParams.get('k') === env.STATS_KEY) return new Response(page(await counter(env).tallies()), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
    if (!ok) return new Response('Not from here.', { status: 403, headers: head });
    if (req.method === 'OPTIONS') return new Response(null, { headers: head });
    if (url.pathname === '/count' && req.method === 'POST') {
      const what = +req.headers.get('Content-Length') > 60 ? '' : (await req.text()).slice(0, 60); if (!fits(what)) return new Response('Bad.', { status: 400, headers: head });
      await counter(env).tally(what); return new Response(null, { status: 204, headers: head });
    }
    if (url.pathname === '/new' && req.method === 'POST') {
      for (let i = 0; i < 8; i++) {
        const code = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => LETTERS[n % 20]).join('');
        if (await env.ROOMS.get(env.ROOMS.idFromName(code)).make(code)) return Response.json({ code }, { headers: head });
      }
      return new Response('Busy.', { status: 503, headers: head });
    }
    const m = /^\/room\/([A-Z]{4})$/.exec(url.pathname);
    if (m && req.headers.get('Upgrade') === 'websocket') return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
    return new Response('Nothing here.', { status: 404, headers: head });
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.m = null;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));   // answered without waking the room
    ctx.blockConcurrencyWhile(async () => { this.m = await ctx.storage.get('m') || null; });
  }
  tally(what) { add(this.ctx.storage.sql, what); }
  tallies() { return all(this.ctx.storage.sql); }
  async make(code) {
    if (this.m) return false;
    this.m = { code, keys: [null, null], s: null, wins: [0, 0], first: 0, n: 0, out: [[], []], due: 0, end: Date.now() + UNUSED, over: false, again: [false, false], left: false };
    await this.save(); return true;
  }
  async save() { await this.ctx.storage.put('m', this.m); await this.ctx.storage.setAlarm(this.m.due ? Math.min(this.m.due, this.m.end) : this.m.end); }

  async fetch() {
    const pair = new WebSocketPair(); this.ctx.acceptWebSocket(pair[1]); pair[1].serializeAttachment({ seat: -1, at: Date.now() });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  socks(seat) { return this.ctx.getWebSockets().filter(w => { const a = w.deserializeAttachment(); return w.readyState === 1 && a && a.seat === seat; }); }
  here(seat) { return this.socks(seat).some(w => { const t = this.ctx.getWebSocketAutoResponseTimestamp(w); return Date.now() - Math.max(t ? t.getTime() : 0, w.deserializeAttachment().at) < AWAY; }); }
  send(seat, o) { for (const w of this.socks(seat)) try { w.send(JSON.stringify(o)); } catch (e) {} }

  // ---- what one seat may see. No shell order, no random state, and not what the rival's mic said
  view(k) {
    const s = this.m.s, side = i => i < 0 ? i : i === k ? 0 : 1, know = p => p.log.filter(e => e.t === 'rewind');
    return { v: 1, level: 0, tries: 0, net: true, set: s.set, max: s.max, shots: s.shots, loads: s.loads, toDrop: s.toDrop, loaded: s.loaded, spent: s.spent, mag: s.mag.map(() => 9), hid: null, setOver: s.setOver, matchOver: false, winner: side(s.winner), turn: side(s.turn),
      p: [{ ...s.p[k] }, { ...s.p[1 - k], log: know(s.p[1 - k]) }] };
  }
  seen(k, r) { if (!r) return r; const q = { ...r }; for (const f of ['side', 'actor', 'target', 'shooter', 'winner']) if (q[f] !== undefined && q[f] >= 0) q[f] = q[f] === k ? 0 : 1; if (r.id === 'mic' && r.side !== k) delete q.said; return q; }
  // tell both phones that something happened
  event(kind, more) {
    const m = this.m; m.n++; this.extra += TIME[kind] || 0;
    for (const k of [0, 1]) { const e = { t: 'ev', n: m.n, k: kind, v: this.view(k), wins: [m.wins[k], m.wins[1 - k]] }; if (more) { if (more.r) e.r = this.seen(k, more.r); if (more.c) e.c = more.c; if (more.list) e.list = more.list[k]; } m.out[k].push(e); if (m.out[k].length > LOG) m.out[k].shift(); }
  }
  flush(from) {
    const m = this.m; if (!m.s.setOver) m.due = Date.now() + TURN + this.extra; else m.due = 0;
    for (const k of [0, 1]) for (const e of m.out[k]) if (e.n > from) this.send(k, { ...e, left: m.due ? m.due - Date.now() : 0 });
  }
  begin() { const m = this.m; m.wins = [0, 0]; m.over = false; m.again = [false, false]; m.s = Rules.newMatch(dice(), 1); this.set(0); }
  set(i) { const m = this.m, s = m.s; s.rng = dice(); Rules.startSet(s, i); s.matchOver = false; s.turn = i === 0 ? m.first : i === 1 ? 1 - m.first : dice() & 1; this.event('set'); this.load(); }
  load() { const s = this.m.s; s.rng = dice(); const c = Rules.load(s); this.event('load', { c }); }

  // ---- one choice by whoever's turn it is
  play(a) {
    const m = this.m, s = m.s, side = s.turn; s.rng = dice();   // fresh every time, so nothing that has been seen can be used to work out what is next
    if (a.do === 'use') { if (!Rules.IDS.includes(a.id) || Rules.whyNot(s, side, a.id)) return false; const r = Rules.use(s, a.id); this.event('tool', { r }); return true; }
    if (a.do !== 'fire' && a.do !== 'face') return false;
    if (a.do === 'face' && Rules.allBlank(s)) { const list = [[], []]; while (s.mag.length) { const r = Rules.shoot(s, 'face'); for (const k of [0, 1]) list[k].push({ r: this.seen(k, r), v: this.view(k) }); } this.event('run', { list }); }
    else this.event('shot', { r: Rules.shoot(s, a.do) });
    if (s.setOver) {
      m.wins[s.winner]++; for (const k of [0, 1]) m.out[k][m.out[k].length - 1].wins = [m.wins[k], m.wins[1 - k]];
      if (m.wins[s.winner] >= WINS) { m.over = true; m.end = Date.now() + DONE; } else this.set(s.set + 1);
    } else if (!s.mag.length) this.load();
    return true;
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 400) return ws.close(4000, 'bad'); if (!this.m) { ws.send(JSON.stringify({ t: 'no', why: 'none' })); return ws.close(4000, 'none'); }
    let q; try { q = JSON.parse(data); } catch (e) { return ws.close(4000, 'bad'); } if (!q || typeof q !== 'object') return;
    const m = this.m, at = ws.deserializeAttachment(), k = at.seat; this.extra = 0;
    if (q.t === 'hi') {
      const no = why => { ws.send(JSON.stringify({ t: 'no', why })); ws.close(4000, why); };
      if (k >= 0) return; if (q.v !== PROTOCOL) return no('old'); if (typeof q.key !== 'string' || q.key.length < 16 || q.key.length > 64) return no('bad'); if (m.left) return no('left');
      let seat = m.keys.indexOf(q.key), start = false; if (seat < 0) { seat = m.keys.indexOf(null); if (seat < 0) return no('full'); if (q.back) return no('gone'); m.keys[seat] = q.key; start = seat === 1; }
      for (const w of this.socks(seat)) w.close(4001, 'elsewhere'); ws.serializeAttachment({ seat, at: Date.now() });
      if (start) { m.first = dice() & 1; m.end = Date.now() + KEEP; this.begin(); }
      ws.send(JSON.stringify({ t: 'hi', code: m.code, on: this.here(1 - seat), full: !!m.keys[1] }));
      if (start) { this.send(0, { t: 'rival', on: true }); this.flush(0); }
      else if (m.s) {
        this.send(1 - seat, { t: 'rival', on: true });
        if (!m.over && m.s.turn === seat && m.due < Date.now() + TURN) m.due = Date.now() + TURN;   // nobody loses a turn to a locked phone
        const mine = m.out[seat], from = Number.isInteger(q.last) ? q.last : -1, left = m.due ? m.due - Date.now() : 0;
        if (from >= 0 && from <= m.n && (from === m.n || (mine.length && mine[0].n <= from + 1))) { for (const e of mine) if (e.n > from) ws.send(JSON.stringify({ ...e, left })); if (from === m.n) ws.send(JSON.stringify({ t: 'time', left })); }
        else ws.send(JSON.stringify({ t: 'all', n: m.n, v: this.view(seat), wins: [m.wins[seat], m.wins[1 - seat]], over: m.over, left }));
        if (m.over && m.again[1 - seat]) ws.send(JSON.stringify({ t: 'again' }));
      }
      return this.save();
    }
    if (k < 0) return ws.close(4000, 'who');
    if (q.t === 'sig') { const now = Date.now(); if (!SIGNS.includes(q.k) || !m.s || m.over || m.s.turn !== k || now - (this.sigAt || 0) < 90) return; this.sigAt = now; this.send(1 - k, { t: 'sig', k: q.k }); return; }
    if (q.t === 'at') { if (Number.isInteger(q.n) && q.n >= 0) this.send(1 - k, { t: 'at', n: q.n }); return; } // how far that phone has got, for the other one's "waiting" note
    if (q.t === 'act') { // n: the last thing that phone had seen. An old one is a repeat, already dealt with
      if (!m.s || m.over || m.s.turn !== k || q.n !== m.n || !q.a) return; const from = m.n; if (!this.play(q.a)) return ws.send(JSON.stringify({ t: 'all', n: m.n, v: this.view(k), wins: [m.wins[k], m.wins[1 - k]], over: m.over, left: Math.max(0, m.due - Date.now()) }));
      if (!m.over) m.end = Date.now() + KEEP; this.flush(from); return this.save();
    }
    if (q.t === 'again') { if (!m.over || m.left) return; m.again[k] = true; if (m.again[0] && m.again[1]) { const from = m.n; m.first = 1 - m.first; m.end = Date.now() + KEEP; this.begin(); this.flush(from); } else this.send(1 - k, { t: 'again' }); return this.save(); }
    if (q.t === 'leave') { m.left = true; m.due = 0; m.end = Date.now() + 6e4; this.send(1 - k, { t: 'gone' }); return this.save(); }
  }
  async webSocketClose(ws) { const a = ws.deserializeAttachment(); try { ws.close(); } catch (e) {} if (a && a.seat >= 0 && this.m && !this.socks(a.seat).some(w => w !== ws)) this.send(1 - a.seat, { t: 'rival', on: false }); }
  async webSocketError(ws) { return this.webSocketClose(ws); }

  async alarm() {
    const m = this.m; if (!m) return; const now = Date.now(); this.extra = 0;
    if (now >= m.end) { for (const w of this.ctx.getWebSockets()) w.close(4000, 'gone'); await this.ctx.storage.deleteAll(); this.m = null; return; }
    if (m.due && now >= m.due - 50) {
      const k = m.s.turn; m.due = 0;
      if (this.here(k)) { const from = m.n; this.play({ do: 'fire' }); this.flush(from); }   // out of time: the gun goes off anyway
      else this.send(1 - k, { t: 'rival', on: false });   // phone locked or no signal: the match waits
    }
    return this.save();
  }
}
