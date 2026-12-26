// Copied from the game by build.js: do not edit here
/* ============================================================
   1. RULES ENGINE. No rendering, no timers, no DOM.
   State is plain JSON, so it can be saved at any point.
   Side 0 is the player, side 1 is Volker.
   ============================================================ */
const Rules = (() => {
  // A tool is paid for and used in one go. Each works once per load, then is back at the reload.
  const TOOLS = {
    mic:   { name: 'Contact Mic', cost: 1, text: 'Tells you if the next shell is live or blank. Right 80% of the time.' },
    cue:   { name: 'Cue Point',   cost: 2, text: 'Makes your next shot the Drop. Live does 2 damage. A blank you face pays 4 Tokens.' },
    guest: { name: 'Guest List',  cost: 4, text: 'Your rival misses their next turn.' },
    rewind:{ name: 'Rewind',      cost: 3, text: 'Puts the last spent shell back in as the next one. Both of you know what it is.' },
    black: { name: 'Blackout',    cost: 4, text: 'The next live shell fired at you misses. Lasts until the reload.' }
  };
  const SET_FUSES = [4, 5, 6];
  const MIX = [0.25, 0.30];             // live share of a load: base, plus up to this much
  const START_TOKENS = 2, PAY = 3, MAX_TOKENS = 9, DROP_EVERY = 4, MIC_TRUTH = 0.8;

  // Set 2: one shell of each load is face down, live or blank on the toss of a coin. Set 3: the Drop comes every 3rd shot.
  const TWIST = { hidden: 1, fast: 2 };
  const every = s => s.set === TWIST.fast ? 3 : DROP_EVERY;
  const cost = (at, id) => id === 'cue' && at.set === TWIST.fast ? 1 : TOOLS[id].cost;   // the Drop is never far off in set 3, so moving it is cheap
  const RULE = { pay: PAY, face: 2 };   // Tokens: pay at every reload after the first, face for each blank faced (double on the Drop)
  // Small seeded generator. Its state lives inside the match so saves resume exactly.
  function rand(s) {
    s.rng = (s.rng + 0x6D2B79F5) | 0;
    let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const rint = (s, a, b) => a + Math.floor(rand(s) * (b - a + 1));

  function newMatch(seed, level) {
    const s = { v: 1, rng: seed | 0, level: level || 0, set: 0, tries: 0, shots: 0, matchOver: false };
    startSet(s, 0);
    return s;
  }
  function startSet(s, index) {
    s.set = index;
    const f = SET_FUSES[index];
    s.max = f;
    s.p = [0, 1].map(() => ({ fuses: f, tokens: START_TOKENS, used: [], shield: false, skip: false, log: [] }));
    s.mag = []; s.spent = [];
    s.loaded = { live: 0, blank: 0 };
    s.toDrop = every(s); s.hid = null; s.top = [];
    s.turn = index === 1 ? 1 : 0;        // he opens the middle set
    s.setOver = false; s.winner = -1; s.loads = 0;
  }
  function load(s) {
    if (s.mag.length || s.setOver) return null;
    const n = rint(s, 4, 8);
    const down = s.set === TWIST.hidden ? 1 : 0, m = n - down;   // m shells are shown
    const live = Math.max(1, Math.min(m - 1, Math.round(m * (MIX[0] + rand(s) * MIX[1]))));
    const a = [];
    for (let i = 0; i < m; i++) a.push(i < live ? 1 : 0);
    // known: enough shells have come out to tell what it was. odds: live against blank, from what has come out so far
    s.hid = down ? { live: rand(s) < 0.5 ? 1 : 0, known: false, odds: 1 } : null; s.top = [];
    if (down) a.push(s.hid.live);
    for (let i = n - 1; i > 0; i--) { const j = rint(s, 0, i); [a[i], a[j]] = [a[j], a[i]]; }
    s.mag = a; s.spent = [];
    s.loaded = { live, blank: m - live, hidden: down };
    for (const p of s.p) { p.shield = false; p.log = []; p.used = []; if (s.loads) p.tokens = Math.min(MAX_TOKENS, p.tokens + RULE.pay); }
    s.loads++;
    return { live, blank: m - live, hidden: down };
  }

  // The turn goes over, unless the rival has been struck off the guest list.
  function pass(s, actor, r) {
    const q = s.p[1 - actor];
    if (q.skip) { q.skip = false; r.skipped = true; } else s.turn = 1 - actor;
  }
  // What a shell coming out says about the face-down one. A rewound shell has been seen before and says nothing new.
  function learn(s, live) {
    s.top = s.top || [];
    if (s.top.length) { s.top.pop(); return; }
    const h = s.hid; if (!h || h.known) return;
    const sum = a => a.reduce((x, y) => x + y, 0), l = s.loaded.live - sum(s.spent), k = s.loaded.blank - (s.spent.length - sum(s.spent));
    if (live ? l === 0 : k === 0) h.known = true; else h.odds *= live ? (l + 1) / l : k / (k + 1);
  }
  // kind: 'fire' (at the rival) or 'face' (the rival fires at you)
  function shoot(s, kind) {
    if (s.setOver || !s.mag.length || (kind !== 'fire' && kind !== 'face')) return null;
    const actor = s.turn, target = kind === 'fire' ? 1 - actor : actor;
    const live = s.mag.shift() === 1, drop = s.toDrop === 1;
    learn(s, live);
    const r = { kind, actor, target, shooter: 1 - target, live, drop, damage: 0, tokens: 0, saved: false, skipped: false };
    s.spent.push(live ? 1 : 0);
    s.shots++;
    s.toDrop = drop ? every(s) : s.toDrop - 1;
    for (const p of s.p) p.log = [];
    if (live) {
      const t = s.p[target];
      r.saved = t.shield; t.shield = false;
      r.damage = r.saved ? 0 : Math.min(t.fuses, drop ? 2 : 1);
      t.fuses -= r.damage;
      pass(s, actor, r);
    } else if (kind === 'face') {
      r.tokens = RULE.face * (drop ? 2 : 1);
      s.p[actor].tokens = Math.min(MAX_TOKENS, s.p[actor].tokens + r.tokens);
    } else pass(s, actor, r);
    if (s.p[target].fuses <= 0) {
      s.setOver = true; s.winner = 1 - target;
      if (s.winner === 0 && s.set === SET_FUSES.length - 1) s.matchOver = true;
    }
    r.empty = !s.mag.length; r.setOver = s.setOver; r.winner = s.winner;
    return r;
  }
  // Nothing live is left. Whoever faces it now takes every blank that remains.
  const allBlank = s => s.mag.length > 0 && !s.mag.includes(1) && (!s.hid || s.hid.known);
  const oneLife = level => level > 0;   // above Warm-up, losing any set sends you back to the first
  // Called after a set ends. Winning moves on. Losing plays the set again, or starts the match again.
  function nextSet(s) {
    if (!s.setOver || s.matchOver) return false;
    if (s.winner === 0) startSet(s, s.set + 1);
    else { s.tries++; startSet(s, oneLife(s.level) ? 0 : s.set); }
    return true;
  }

  function whyNot(s, side, id) {
    const p = s.p[side];
    if (s.setOver || s.turn !== side) return 'Not your turn';
    if (!s.mag.length) return 'The gun is empty';
    if (p.used.includes(id)) return 'Used. Back at the reload';
    if (id === 'cue' && s.toDrop === 1) return 'The Drop is already next';
    if (id === 'mic' && p.log.some(e => e.t === 'rewind')) return 'You already know the next shell';
    if (id === 'rewind' && !s.spent.length) return 'No spent shell yet';
    if (id === 'guest' && s.p[1 - side].skip) return 'Already missing a turn';
    if (id === 'black' && p.shield) return 'Already on';
    if (p.tokens < cost(s, id)) return 'Needs ' + cost(s, id) + (cost(s, id) === 1 ? ' Token' : ' Tokens');
    return '';
  }
  function use(s, id) {
    const side = s.turn;
    if (whyNot(s, side, id)) return null;
    const p = s.p[side], r = { id, side };
    p.tokens -= cost(s, id); p.used.push(id);
    if (id === 'mic') {
      const truth = s.mag[0] === 1;
      r.said = rand(s) < MIC_TRUTH ? truth : !truth;
      p.log.push({ t: 'mic', live: r.said });
    } else if (id === 'cue') s.toDrop = 1;
    else if (id === 'guest') s.p[1 - side].skip = true;
    else if (id === 'rewind') {
      const sh = s.spent.pop();
      s.mag.unshift(sh); (s.top = s.top || []).push(sh);
      r.live = sh === 1;
      for (const q of s.p) q.log = [{ t: 'rewind', live: r.live }];
    } else if (id === 'black') p.shield = true;
    return r;
  }

  // Everything one side is allowed to know. The shell order is never in here.
  function view(s, side) {
    const me = s.p[side], op = s.p[1 - side];
    const dark = s.hid && !s.hid.known;             // the face-down shell is still in doubt: leave it out of the counts
    const live = s.mag.reduce((a, b) => a + b, 0) - (dark ? s.hid.live : 0);  // same as loaded minus spent, which both sides saw
    return {
      level: s.level, set: s.set, max: s.max, toDrop: s.toDrop, live, blank: s.mag.length - live - (dark ? 1 : 0), left: s.mag.length, every: every(s),
      hid: dark ? s.hid.odds / (1 + s.hid.odds) : null,   // chance that the face-down shell is live, or null
      lastSpent: s.spent.length ? s.spent[s.spent.length - 1] : null,
      me: { fuses: me.fuses, tokens: me.tokens, used: me.used.slice(), shield: me.shield, skip: me.skip, log: me.log.slice() },
      op: { fuses: op.fuses, tokens: op.tokens, used: op.used.slice(), shield: op.shield, skip: op.skip }
    };
  }
  return { IDS: Object.keys(TOOLS), MIX, TOOLS, SET_FUSES, RULE, MIC_TRUTH, newMatch, startSet, load, shoot, nextSet, use, whyNot, view, allBlank, oneLife, every, TWIST, cost };
})();
export { Rules };
