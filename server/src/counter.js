// Anonymous play counts: a day, a thing that happened, and how many times. Nothing about who, no addresses, no ids.
// Kept by one Room object that is never a match (its name is not a code). Only the names below are accepted.
const PLACE = ['itch', 'web', 'home'], FROM = ['reddit', 'youtube', 'itch', 'search', 'friend', 'other', 'none'], AGE = ['new', 'back'], LV = ['0', '1', '2'], SET = ['1', '2', '3'];
const KINDS = { open: [FROM, AGE], enter: [], teach: [], taught: [], start: [LV], shot: [LV], reach: [LV, ['2', '3']], lose: [LV, SET], win: [LV], friend: [] };
const DAILY = 15000; // stop counting after this many in a day, so counting can never use up what the matches need
const day = (ago = 0) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
export const fits = t => { const [k, place, ...rest] = t.split('|'), want = Object.hasOwn(KINDS, k) ? KINDS[k] : null; return !!want && PLACE.includes(place) && rest.length === want.length && rest.every((v, i) => want[i].includes(v)); };
const table = q => q.exec('CREATE TABLE IF NOT EXISTS tally (day TEXT, what TEXT, n INTEGER, PRIMARY KEY (day, what)) WITHOUT ROWID');
export function add(q, what) {
  table(q); const d = day(); if (q.exec('SELECT COALESCE(SUM(n), 0) AS n FROM tally WHERE day = ?', d).one().n >= DAILY) return;
  q.exec('INSERT INTO tally VALUES (?, ?, 1) ON CONFLICT (day, what) DO UPDATE SET n = n + 1', d, what);
}
export const all = q => { table(q); return q.exec('SELECT day, what, n FROM tally').toArray(); };

export function page(rows) {
  const spans = [['Today', day(0)], ['7 days', day(6)], ['All', '']], sum = (since, re) => rows.reduce((a, r) => a + (r.day >= since && re.test(r.what) ? r.n : 0), 0);
  const line = (name, re) => `<tr><th>${name}</th>${spans.map(s => `<td>${sum(s[1], re)}</td>`).join('')}</tr>`;
  const block = (title, list, note) => `<h2>${title}</h2>${note ? `<p>${note}</p>` : ''}<table><tr><th></th>${spans.map(s => `<th>${s[0]}</th>`).join('')}</tr>${list.map(l => line(...l)).join('')}</table>`;
  const NAMES = ['Warm-up', 'Peak time', 'Closing'], days = [...new Set(rows.map(r => r.day))].sort().reverse().slice(0, 30), on = (d, re) => rows.reduce((a, r) => a + (r.day === d && re.test(r.what) ? r.n : 0), 0);
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Closing Set: plays</title>
<style>body{background:#0b0d0c;color:#d8c9a3;font:16px/1.45 system-ui,sans-serif;margin:0 auto;padding:20px 16px 48px;max-width:560px}h1{font-size:24px;margin:0}h2{font-size:18px;margin:32px 0 4px}p{color:#a99d80;font-size:14px;margin:4px 0 8px}table{width:100%;border-collapse:collapse}th{text-align:left;font-weight:400}td,tr:first-child th{text-align:right}tr:first-child th{color:#a99d80;font-size:14px}td,th{padding:7px 0 7px 10px;border-bottom:1px solid #2a2e2b;font-variant-numeric:tabular-nums}th:first-child{padding-left:0;text-align:left}</style>
<h1>Closing Set: plays</h1><p>Days run on UTC. Counts are of times, not people.</p>
${block('How far they get', [['Opened the game', /^open/], ['First time on that device', /^open.*new$/], ['Got past the warning', /^enter/], ['Started the tutorial', /^teach/], ['Left the tutorial for a match', /^taught/], ['Started a match', /^start/], ['Fired a first shot', /^shot/], ['Reached set 2', /^reach.*2$/], ['Reached set 3', /^reach.*3$/], ['Beat the game', /^win/], ['Friend matches', /^friend/]])}
${block('Where they play', [['itch.io', /^open.itch/], ['Web page', /^open.web/], ['Home screen', /^open.home/]])}
${block('Where they came from', [['Reddit', /^open.\w+.reddit/], ['YouTube', /^open.\w+.youtube/], ['itch.io page', /^open.\w+.itch/], ['Search', /^open.\w+.search/], ['A friend’s link', /^open.\w+.friend/], ['Another site', /^open.\w+.other/], ['Not known', /^open.\w+.none/]], 'Apps often hide this. For itch.io players, see itch.io’s own analytics.')}
${NAMES.map((n, l) => block(n, [['Matches started', RegExp(`^start.\\w+.${l}`)], ['Reached set 2', RegExp(`^reach.\\w+.${l}.2`)], ['Reached set 3', RegExp(`^reach.\\w+.${l}.3`)], ['Beat the game', RegExp(`^win.\\w+.${l}`)], ...[1, 2, 3].map(s => [`Times set ${s} was lost`, RegExp(`^lose.\\w+.${l}.${s}`)])])).join('')}
<h2>Day by day</h2><table><tr><th></th><th>Opened</th><th>Started</th><th>Beat it</th></tr>${days.map(d => `<tr><th>${d}</th><td>${on(d, /^open/)}</td><td>${on(d, /^start/)}</td><td>${on(d, /^win/)}</td></tr>`).join('') || '<tr><th>Nothing yet</th><td></td><td></td><td></td></tr>'}</table></html>`;
}
