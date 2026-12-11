
// Public web config (not secret): your data is protected by Firestore's security rules and your Google sign-in.
const firebaseConfig = {
  apiKey: "AIzaSyAoI1cowro1W5z_tF3Uwq3wrvZl8TeAW9U",
  authDomain: "films-b09a6.firebaseapp.com",
  projectId: "films-b09a6",
  storageBucket: "films-b09a6.firebasestorage.app",
  messagingSenderId: "32027654748",
  appId: "1:32027654748:web:3b73e64f51a7af70308499"
};
// Firebase loads in the background, so the lists saved on this device show straight away instead of waiting for it.
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
let auth, db, doc, getDoc, setDoc, signOut, GoogleAuthProvider, signInWithPopup, signInWithRedirect;
const fbReady = Promise.all([import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js')]).then(([A, B, C]) => {
  const fbApp = A.initializeApp(firebaseConfig);
  auth = B.getAuth(fbApp); db = C.getFirestore(fbApp);
  ({doc, getDoc, setDoc} = C);
  ({signOut, GoogleAuthProvider, signInWithPopup, signInWithRedirect} = B);
  return B;
});
// Loading screen: stays up until your lists (or the sign-in screen) are ready to show.
function hideSplash(){ const sp = document.getElementById('splash'); if (sp && !sp.classList.contains('gone')){ sp.classList.add('gone'); setTimeout(() => sp.remove(), 300); } }
setTimeout(hideSplash, 8000);   // never get stuck on it

// Preview copy (johnnybar.github.io/Films-app/preview/): works on a separate copy of your lists, never the real ones.
const PREVIEW = /\/preview\//.test(location.pathname);
const LS_KEY = PREVIEW ? 'films-preview-state-v1' : 'films-app-state-v1';
let S = {watchlist: [], watched: [], links: []};
try { const L = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); if (L && Array.isArray(L.watchlist)) S = L; } catch(e) {}
// ---- TMDB / OMDb lookups (keys live in your Firestore space, never in this code) ----
let KEYS = {tmdb: '', omdb: ''};
const TMDB_IMG = 'https://image.tmdb.org/t/p/';
const posterURL = (f, size) => f && f.po ? TMDB_IMG + (size || 'w92') + f.po : '';
const TMDB_GENRES = {35:'comedy', 18:'drama', 99:'documentary', 37:'western', 16:'animation', 27:'horror',
  53:'thriller', 28:'thriller', 80:'thriller', 10759:'thriller', 878:'scifi', 14:'scifi', 10765:'scifi'};
const OUR_TO_TMDB = {comedy:[35], drama:[18], documentary:[99], western:[37], animation:[16], anim_kids:[16], anim_adult:[16], horror:[27], thriller:[53,28,80], scifi:[878,14]};
const mapGenres = ids => [...new Set((ids || []).map(i => TMDB_GENRES[i]).filter(Boolean))].slice(0, 3);
async function tmdb(path, params){
  if (!KEYS.tmdb) throw {code: 'no_key'};
  const u = new URL('https://api.themoviedb.org/3' + path);
  for (const k in (params || {})) if (params[k] != null && params[k] !== '') u.searchParams.set(k, params[k]);
  const headers = {accept: 'application/json'};
  if (/^eyJ/.test(KEYS.tmdb)) headers.Authorization = 'Bearer ' + KEYS.tmdb; else u.searchParams.set('api_key', KEYS.tmdb);
  for (let attempt = 0; attempt < 3; attempt++){
    const r = await fetch(u, {headers});
    if (r.status === 429){ await new Promise(res => setTimeout(res, 1500 * (attempt + 1))); continue; }
    if (r.status === 401) throw {code: 'bad_key'};
    if (!r.ok) throw {code: 'http_' + r.status};
    return r.json();
  }
  throw {code: 'rate_limited'};
}
let omdbLimited = false, omdbBad = false;
async function omdb(imdbId){
  if (!KEYS.omdb || !imdbId) return null;
  try {
    const r = await fetch('https://www.omdbapi.com/?i=' + encodeURIComponent(imdbId) + '&apikey=' + encodeURIComponent(KEYS.omdb));
    const d = await r.json();
    if (d && d.Response === 'False' && /limit/i.test(d.Error || '')) omdbLimited = true;   // daily allowance used up
    if (d && d.Response === 'False' && /invalid api key|not activated/i.test(d.Error || '')) omdbLimited = omdbBad = true;   // key not working: treat like no OMDb, retry later
    return d && d.Response === 'True' ? d : null;
  } catch(e){ return null; }
}
const isLatin = s => !/[^\u0000-ɏḀ-ỿ -⁯]/.test(s || '');
async function findOnTMDB(t, y){
  const pick1 = (res, type) => { const r = (res.results || [])[0]; return r ? {type, id: r.id} : null; };
  if (y){
    const m = pick1(await tmdb('/search/movie', {query: t, year: y}), 'movie'); if (m) return m;
    const s = pick1(await tmdb('/search/tv', {query: t, first_air_date_year: y}), 'tv'); if (s) return s;
  }
  const res = await tmdb('/search/multi', {query: t});
  const r = (res.results || []).find(x => x.media_type === 'movie' || x.media_type === 'tv');
  return r ? {type: r.media_type, id: r.id} : null;
}
async function tmdbDetails(type, id){
  return tmdb('/' + type + '/' + id, {append_to_response: 'credits,videos,external_ids,keywords,' + (type === 'tv' ? 'content_ratings' : 'release_dates')});
}
// Turns TMDB details into our film fields.
function fromDetails(d, type){
  const yr = parseInt((d.release_date || d.first_air_date || '').slice(0, 4), 10) || null;
  const dirs = type === 'movie'
    ? ((d.credits && d.credits.crew) || []).filter(c => c.job === 'Director').map(c => c.name)
    : (d.created_by || []).map(c => c.name);
  const vids = ((d.videos && d.videos.results) || []).filter(v => v.site === 'YouTube');
  const tr = (vids.find(v => v.type === 'Trailer' && v.official) || vids.find(v => v.type === 'Trailer') || vids.find(v => v.type === 'Teaser') || {}).key || null;
  return {
    tm: type + ':' + d.id, t: d.title || d.name || '', y: yr, p: d.overview || '',
    dr: dirs.length ? (type === 'tv' ? 'Created by ' : '') + [...new Set(dirs)].slice(0, 3).join(', ') : '',
    g: mapGenres((d.genres || []).map(x => x.id)), tr, po: d.poster_path || null,
    t10: d.vote_count >= 20 ? Math.round(d.vote_average * 10) : null,
    imdb: (d.external_ids && d.external_ids.imdb_id) || d.imdb_id || null,
    companies: (d.production_companies || []).map(c => c.id), tmdbId: d.id, type,
    runtime: d.runtime || (d.episode_run_time || [])[0] || null, votes: d.vote_count || 0,
    lang: d.original_language || '',
    kw: ((d.keywords && (d.keywords.keywords || d.keywords.results)) || []).map(k => k.id),
    kwn: ((d.keywords && (d.keywords.keywords || d.keywords.results)) || []).map(k => k.name),
    dirs: [...new Set(dirs)], cast: ((d.credits && d.credits.cast) || []).slice(0, 10).map(c => c.name),
    gids: (d.genres || []).map(x => x.id), cert: usCert(d),
    fam: (d.genres || []).some(x => x.id === 10751 || x.id === 10762), anim: (d.genres || []).some(x => x.id === 16),
  };
}
// The US age rating (R, PG-13, TV-MA…) from TMDB, or '' if there isn't one.
function usCert(d){
  const us = r => r.iso_3166_1 === 'US';
  if (d.release_dates) return ((((d.release_dates.results || []).find(us) || {}).release_dates || []).map(r => r.certification).find(Boolean)) || '';
  if (d.content_ratings) return (((d.content_ratings.results || []).find(us) || {}).rating) || '';
  return '';
}
// 'all' = made for all ages (G/PG, or a family film with no US rating); 'adult' = PG-13/R and up.
function ageOf(x, o){
  const r = String((o && o.Rated) || '').toUpperCase();
  if (/^(G|PG|TV-Y|TV-Y7|TV-Y7-FV|TV-G|TV-PG)$/.test(r)) return 'all';
  if (/^(PG-13|R|NC-17|TV-14|TV-MA)$/.test(r)) return 'adult';
  return x.fam ? 'all' : 'adult';
}
const isKids = (x, o) => (x.anim || x.fam) && ageOf(x, o) === 'all';
const omdbCache = new Map();
async function omdbFor(x){
  if (!x.imdb || !KEYS.omdb) return null;
  if (!omdbCache.has(x.imdb)) omdbCache.set(x.imdb, await omdb(x.imdb));
  return omdbCache.get(x.imdb);
}
function omdbScores(o, sc){
  if (!o) return sc;
  const i = parseFloat(o.imdbRating), mc = parseInt(o.Metascore, 10);
  const rt = ((o.Ratings || []).find(r => r.Source === 'Rotten Tomatoes') || {}).Value;
  if (i > 0) sc.i = Math.round(i * 10);
  if (mc > 0) sc.mc = mc;
  if (rt && parseInt(rt, 10) >= 0) sc.rt = parseInt(rt, 10);
  return sc;
}
async function ratingsFor(x){
  const sc = {};
  if (x.t10) sc.t = x.t10;
  omdbScores(await omdbFor(x), sc);
  return Object.keys(sc).length ? sc : null;
}
// Fills a film's missing details from TMDB. fixTitle: also correct the spelling (only for films you just added).
async function fillFilm(f, fixTitle){
  try {
    let type, id;
    if (f.tm){ [type, id] = f.tm.split(':'); }
    else { const hit = await findOnTMDB(f.t, f.y); if (!hit){ f.nf = 1; f.tm = 0; return; } type = hit.type; id = hit.id; }
    const x = fromDetails(await tmdbDetails(type, id), type);
    f.tm = x.tm; delete f.nf;
    if (fixTitle && x.t && isLatin(f.t)) f.t = x.t;
    if (!f.y && x.y) f.y = x.y;
    if (!f.p && x.p) f.p = x.p;
    if (!f.dr && x.dr) f.dr = x.dr;
    if (!(f.g || []).length && x.g.length) f.g = x.g;
    if (!f.tr && x.tr) f.tr = x.tr;
    if (x.po) f.po = x.po;
    if (x.lang) f.lang = x.lang;
    if (isRaunchy(x)) f.rau = 1; else delete f.rau;
    f.rk2 = 1;
    if (!f.sc || f.sc.ax){ const sc = await ratingsFor(x); if (sc) f.sc = sc; }
    else if (!f.rtx && KEYS.omdb){ omdbScores(await omdbFor(x), f.sc); if (x.t10) f.sc.t = x.t10; }   // adds Rotten Tomatoes to films scored earlier
    if (KEYS.omdb && !omdbLimited) f.rtx = 1;
    if (x.anim && !f.agex){ f.age = ageOf(x, await omdbFor(x)); if (!omdbLimited) f.agex = 1; }
    if (KEYS.omdb && !f.ivx){   // only when not checked yet, so detail refreshes don't use up OMDb lookups   // for the Arthouse chip: acclaimed but not a mainstream hit
      const o = await omdbFor(x);
      if (o){ if (isArthouse(o, Object.assign({}, x, {y: f.y || x.y}))) f.art = 1; else delete f.art; }
      if (!omdbLimited) f.ivx = 1;
    }
  } catch(e){
    if (e && (e.code === 'no_key' || e.code === 'bad_key')) throw e;
    /* network hiccup: leave it, it's retried next time */
  }
}
const needsFill = f => f.tm === undefined || (f.sc && f.sc.ax) || (f.tm && KEYS.omdb && !f.rtx) || (f.tm && (f.g || []).includes('animation') && !f.agex) || (f.tm && KEYS.omdb && !f.ivx && !omdbLimited) || (f.tm && !f.lang) || (f.tm && !f.rk2);
async function commitFill(){
  const pend = S.watchlist.concat(S.watched).filter(f => f.pp);
  if (!pend.length || !KEYS.tmdb){ pend.forEach(f => delete f.pp); commit(); return; }
  render(); flash('Looking up details…');
  for (const f of pend){ try { await fillFilm(f, true); } catch(e){} delete f.pp; }
  commit();
}
// One-off (and self-healing) background pass: posters and details for films that don't have them yet.
let backfilling = false;
async function backfill(){
  if (backfilling || !KEYS.tmdb) return;
  if (PREVIEW) return;   // the preview never refreshes posters/details in the background, so it doesn't spend TMDB/OMDb calls
  if (!S.mig4){   // 7 Dec: Arthouse now uses festival and studio data, so re-check every film once
    for (const f of S.watchlist.concat(S.watched)) delete f.ivx;
    S.mig4 = 1;
  }
  await loadRaunchy();
  if (S.watchlist.concat(S.watched).some(f => f.tm && !f.ivx)) await Promise.all([loadFestivals(), arthouseCompanies()]);
  if (!S.mig3){   // 6 Dec: Arthouse no longer trusts a Rotten Tomatoes % on its own
    for (const f of S.watchlist.concat(S.watched)) if (f.art && !(f.sc && f.sc.mc >= 65)) delete f.art;
    S.mig3 = 1;
  }
  if (!S.mig2){   // 6 Dec: the OMDb key wasn't working, so look up critics' scores, arthouse and age ratings again
    for (const f of S.watchlist.concat(S.watched)){ if (!(f.sc && f.sc.rt != null)) delete f.rtx; delete f.ivx; delete f.agex; }
    S.mig2 = S.mig1 = 1;
  }
  if (!S.mig1){   // scores marked done on 6 Dec while OMDb's daily limit was used up: look them up again
    for (const f of S.watchlist.concat(S.watched)){ if (!(f.sc && f.sc.rt != null)) delete f.rtx; delete f.ivx; }
    S.mig1 = 1;
  }
  const todo = S.watchlist.concat(S.watched).filter(needsFill);
  if (!todo.length) return;
  backfilling = true;
  let done = 0, sinceSave = 0;
  const worker = async () => {
    while (todo.length){
      const f = todo.shift();
      try { await fillFilm(f, false); } catch(e){ todo.length = 0; if (e.code === 'bad_key') flash('TMDB key isn’t working — check Settings'); break; }
      done++; sinceSave++;
      flash('Fetching posters and details… ' + done + ' left: ' + todo.length);
      if (sinceSave >= 25){ sinceSave = 0; commit(true); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  backfilling = false;
  commit(true); flash(omdbLimited ? (omdbBad ? 'Your OMDb key isn’t working — check Settings' : 'OMDb’s daily limit is used up') : 'Posters and details up to date');
}

const openIds = new Set();
let tab = 'todo', query = '', sorts = {todo:'added-desc', done:'date-desc'};
const pick = {todo:{c:new Set(), g:new Set(), e:new Set(), l:new Set()}, done:{c:new Set(), g:new Set(), e:new Set(), l:new Set()}};
const LANGS = [['lang_en','English'],['lang_other','Non-English']];
const langOf = f => !f.lang ? '' : f.lang === 'en' ? 'lang_en' : 'lang_other';
const CATS = [['directors','New from big directors'],['recommended','Highly recommended'],['other','Other']];
const GENRES = [['comedy','Comedies'],['drama','Dramas'],['documentary','Documentaries'],['western','Westerns'],['animation','Animation'],['horror','Horror'],['thriller','Thrillers & action'],['scifi','Sci-fi & surreal'],['christmas','Christmas']];
const GENRE1 = {comedy:'Comedy',drama:'Drama',documentary:'Documentary',western:'Western',animation:'Animation',horror:'Horror',thriller:'Thriller/action',scifi:'Sci-fi/surreal',christmas:'Christmas'};
for (const f of S.watchlist) if (f.c === 'westerns'){ f.c = 'other'; f.g = (f.g||[]).concat((f.g||[]).includes('western') ? [] : ['western']); }
const ERAS = [['new','New (2024+)', y => y >= 2024], ['10s','2010–2023', y => y >= 2010 && y < 2024], ['00s','2000s', y => y >= 2000 && y < 2010], ['old','Before 2000', y => y < 2000]];
// Filter chips: Animation splits into all ages / adults (decided by the film's age rating, see ageOf).
const CHIP_GENRES = GENRES.flatMap(g => g[0] === 'animation' ? [['anim_kids','Animation · all ages'],['anim_adult','Animation · adults']] : [g]);
const genreHit = (f, k) => k === 'anim_kids' ? (f.g || []).includes('animation') && f.age === 'all'
  : k === 'anim_adult' ? (f.g || []).includes('animation') && f.age !== 'all'
  : (f.g || []).includes(k);
const groupOf = k => /^lang_/.test(k) ? 'l' : k === 'tv' || k === 'rau' || k === 'sug' || k === 'top' || k === 'art' || CATS.some(c => c[0] === k) ? 'c' : CHIP_GENRES.some(g => g[0] === k) || GENRES.some(g => g[0] === k) ? 'g' : 'e';
// Within a row, any selected chip matches; across rows, every row with a selection must match.
const isShow = f => /^tv:/.test(f.tm || '') || /\bseries\b/i.test(f.n || '');
function matches(f, P){
  if (P.c.has('tv') !== isShow(f)) return false;   // films only, unless the TV shows chip is on (then shows only)
  if (P.l && P.l.size && !P.l.has(langOf(f))) return false;
  if (P.c.has('sug') && f.src !== 's') return false;
  if (P.c.has('top') && !(avgScore(f) >= TOP_SCORE)) return false;
  if (P.c.has('art') && !f.art) return false;
  if (P.c.has('rau') && !f.rau) return false;   // Raunchy chip   // suggestions only: acclaimed, off-the-mainstream films   // High rated: average review score 75+/100
  if (P.g.size && ![...P.g].some(k => genreHit(f, k))) return false;
  if (P.e.size && !(f.y && ERAS.some(([k,,fn]) => P.e.has(k) && fn(f.y)))) return false;
  return true;
}
const inCat = (f, k) => k === 'all' ? !isShow(f) : matches(f, {c:new Set(groupOf(k)==='c'?[k]:[]), g:new Set(groupOf(k)==='g'?[k]:[]), e:new Set(groupOf(k)==='e'?[k]:[]), l:new Set(groupOf(k)==='l'?[k]:[])});
const TOP_SCORE = 75;
const anyPicked = P => P.c.size + P.g.size + P.e.size + (P.l ? P.l.size : 0) > 0;
// Filters: a few quick chips stay on screen; everything else lives in the Filters panel.
// The filters you've turned on show under the bar as chips you can tap to remove.
const GENRE_SECTION = () => [['art','Arthouse'],['rau','Raunchy']].concat(CHIP_GENRES);
const FILTERS = {
  todo: {quick: [], sections: () => [['Only show', [['top','High rated'],['sug','Suggested'],['tv','TV shows']]], ['Genre', GENRE_SECTION()], ['Era', ERAS], ['Language', LANGS]]},
  done: {quick: [], sections: () => [['Only show', [['tv','TV shows']]], ['Era', ERAS], ['Language', LANGS]]},
  sug:  {quick: [], sections: () => [['Only show', [['top','High rated'],['tv','TV shows']]], ['Genre', GENRE_SECTION()], ['Era', ERAS], ['Language', LANGS]]},
};
const isOn = (P, k) => P[groupOf(k)].has(k);
const flip = (P, k) => { const s2 = P[groupOf(k)]; s2.has(k) ? s2.delete(k) : s2.add(k); };
// ctx: {P, kind: 'todo'|'done'|'sug', count: k => number|null, total: () => number|null, noun, onChange}
function filterBar(box, ctx){
  const F = FILTERS[ctx.kind], P = ctx.P;
  box.innerHTML = '';
  const chip = (k, l, on, onclick, n) => box.appendChild(el('button', {class:'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick}, l, n != null ? el('span', {class:'c', text: String(n)}) : null));
  for (const [k,l] of F.quick) chip(k, l, isOn(P, k), () => { flip(P, k); ctx.onChange(); }, ctx.count(k));
  const active = F.sections().flatMap(([, keys]) => keys).filter(([k]) => isOn(P, k));
  box.appendChild(el('button', {class:'chip fbtn' + (active.length ? ' on' : ''), 'aria-haspopup':'dialog', onclick: () => openFilters(ctx)}, '☰ Filters' + (active.length ? ' · ' + active.length : '')));
  if (active.length){
    box.appendChild(el('span', {class:'sep'}));
    for (const [k,l] of active) chip(k, l + '  ✕', true, () => { flip(P, k); ctx.onChange(); }, null);
  }
}
let fCtx = null;
function openFilters(ctx){ fCtx = ctx; renderFilters(); $('fDlg').showModal(); }
function renderFilters(){
  if (!fCtx) return;
  const P = fCtx.P, body = $('fBody'); body.innerHTML = '';
  for (const [title, keys] of FILTERS[fCtx.kind].sections()){
    body.appendChild(el('div', {class:'fsec', text: title}));
    const row = el('div', {class:'chips'});
    for (const [k,l] of keys){
      const on = isOn(P, k), n = fCtx.count(k);
      row.appendChild(el('button', {class:'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: () => { flip(P, k); fCtx.onChange(); renderFilters(); }}, l, n != null ? el('span', {class:'c', text: String(n)}) : null));
    }
    body.appendChild(row);
  }
  const t = fCtx.total();
  $('fDone').textContent = t == null ? 'Done' : 'Show ' + t + ' ' + fCtx.noun + (t === 1 ? '' : 's');
}

S.links = S.links || [];
const $ = id => document.getElementById(id);
const today = () => new Date().toISOString().slice(0,10);
const norm = s => (s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');
const uid = () => Math.random().toString(36).slice(2,10);
const keyOf = f => norm(f.t) + '|' + (f.y||'');

function trailerURL(f){
  if (f.tr && /^[A-Za-z0-9_-]{11}$/.test(f.tr)) return 'https://www.youtube.com/watch?v=' + f.tr;
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(f.t + ' ' + (f.y||'') + ' official trailer');
}
function avgScore(f){
  // IMDb, Metacritic and Rotten Tomatoes; TMDB's own score (fan votes, often inflated) only when none of those exist.
  let v = f.sc ? ['i','mc','rt'].map(k => f.sc[k]).filter(x => typeof x === 'number') : [];
  if (!v.length && f.sc && typeof f.sc.t === 'number') v = [f.sc.t];
  return v.length ? Math.round(v.reduce((a,b) => a+b, 0) / v.length) : null;
}
function parseYT(v){
  v = (v||'').trim(); if (!v) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(v)) return v;
  const m = v.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : undefined;
}
function filmURL(f){
  if (f.u && /^https:\/\//.test(f.u)) return f.u;
  return 'https://letterboxd.com/search/' + encodeURIComponent(f.t + (f.y ? ' ' + f.y : '')) + '/';
}

const SORTS = {
  todo: [['added-desc','Recently added'],['rated-desc','Highest rated'],['rated-asc','Lowest rated'],['added-asc','Oldest added'],['title','Title A–Z'],['year-desc','Newest films'],['year-asc','Oldest films'],['random','Shuffle']],
  done: [['date-desc','Recently added'],['score-desc','My highest score'],['score-asc','My lowest score'],['rated-desc','Highest rated (reviews)'],['rated-asc','Lowest rated (reviews)'],['title','Title A–Z'],['year-desc','Newest films'],['unrated','Unrated first']]
};
let shuffleSeed = Math.random();

function el(tag, props, ...kids){
  const e = document.createElement(tag);
  if (props) for (const k in props){
    if (k === 'class') e.className = props[k];
    else if (k === 'text') e.textContent = props[k];
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), props[k]);
    else e.setAttribute(k, props[k]);
  }
  for (const k of kids) if (k) e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
  return e;
}

function fmtDate(d){
  if (!d) return '';
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric'});
}

function sorted(list, mode){
  const L = list.slice();
  const t = (a,b) => norm(a.t).localeCompare(norm(b.t));
  const ix = new Map(list.map((f, i) => [f, i]));   // same-day films: most recently added first
  const cmp = {
    'added-desc': (a,b) => (b.d||'').localeCompare(a.d||'') || ix.get(b) - ix.get(a),
    'added-asc': (a,b) => (a.d||'').localeCompare(b.d||'') || ix.get(a) - ix.get(b),
    'date-desc': (a,b) => (b.d?1:0)-(a.d?1:0) || (b.d||'').localeCompare(a.d||'') || (b.o||0)-(a.o||0),
    'title': t,
    'rated-desc': (a,b) => (avgScore(b) ?? -1) - (avgScore(a) ?? -1) || t(a,b),
    'rated-asc': (a,b) => (avgScore(a) ?? 999) - (avgScore(b) ?? 999) || t(a,b),
    'year-desc': (a,b) => (b.y||0)-(a.y||0) || t(a,b),
    'year-asc': (a,b) => (a.y||9999)-(b.y||9999) || t(a,b),
    'score-desc': (a,b) => (b.r==null?-1:b.r)-(a.r==null?-1:a.r) || t(a,b),
    'score-asc': (a,b) => (a.r==null?99:a.r)-(b.r==null?99:b.r) || t(a,b),
    'unrated': (a,b) => ((a.r==null)?0:1)-((b.r==null)?0:1) || (b.o||0)-(a.o||0),
  }[mode];
  if (mode === 'random'){
    const h = s => { let x = 0; for (const c of s + shuffleSeed) x = (x*31 + c.charCodeAt(0))|0; return x; };
    return L.sort((a,b) => h(a.id) - h(b.id));
  }
  return L.sort(cmp);
}

const PAGE_SIZES = [[25,'25'],[50,'50'],[100,'100'],[0,'All']];
let pageSize = {todo: 50, done: 50}, page = {todo: 1, done: 1};
const lastSig = {};
function renderPager(total, pages){
  const pg = $('pager'); pg.innerHTML = '';
  if (!total) return;
  const go = d => { page[tab] += d; render(); $('list').scrollIntoView({block: 'start'}); window.scrollBy(0, -12); };
  const size = el('select', {class:'in', 'aria-label':'Films per page', onchange: e => { pageSize[tab] = +e.target.value; page[tab] = 1; render(); }});
  for (const [v,l] of PAGE_SIZES) size.appendChild(el('option', {value: String(v), text: l + ' per page'}));
  size.value = String(pageSize[tab]);
  if (pages > 1){
    const prev = el('button', {class:'btn', text:'‹ Prev', onclick: () => go(-1)}); prev.disabled = page[tab] <= 1;
    const next = el('button', {class:'btn', text:'Next ›', onclick: () => go(1)}); next.disabled = page[tab] >= pages;
    pg.appendChild(prev); pg.appendChild(el('span', {class:'meta', text: 'Page ' + page[tab] + ' of ' + pages})); pg.appendChild(next);
  }
  pg.appendChild(size);
}
function render(){
  queueMicrotask(saveView);
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('c-todo').textContent = S.watchlist.length;
  $('c-done').textContent = S.watched.length;
  const sel = $('sort'); sel.innerHTML = '';
  for (const [v,l] of SORTS[tab]) sel.appendChild(el('option', {value:v, text:l}));
  sel.value = sorts[tab];

  const P = pick[tab], list = tab === 'todo' ? S.watchlist : S.watched;
  filterBar($('chips'), {P, kind: tab, noun: 'film', count: k => list.filter(f => inCat(f, k)).length, total: () => list.filter(f => matches(f, P)).length, onChange: render});
  const lk = $('links'); lk.innerHTML = '';
  if (tab === 'todo' && S.links.length){
    lk.appendChild(el('h3', {text:'Lists to dig through'}));
    for (const L of S.links) if (/^https?:\/\//.test(L.u)) lk.appendChild(el('a', {href:L.u, target:'_blank', rel:'noopener', text:L.t}));
  }
  const src = list.filter(f => matches(f, P));
  const q = norm(query.trim());
  const items = sorted(src.filter(f => !q || norm(f.t).includes(q) || norm(f.n).includes(q) || norm(f.dr).includes(q) || String(f.y||'').includes(q)), sorts[tab]);
  const ul = $('list'); ul.innerHTML = '';
  // Pages: back to page 1 whenever the filters, search or sort change.
  const sig = JSON.stringify([[...P.c], [...P.g], [...P.e], [...P.l], q, sorts[tab]]);
  if (lastSig[tab] !== undefined && lastSig[tab] !== sig) page[tab] = 1;
  lastSig[tab] = sig;
  const ps = pageSize[tab], pages = ps ? Math.max(1, Math.ceil(items.length / ps)) : 1;
  page[tab] = Math.min(Math.max(1, page[tab] || 1), pages);
  renderPager(items.length, pages);
  // How many match the current filters and search, across all pages.
  const isTv = P.c.has('tv');
  $('found').textContent = items.length + ' ' + (isTv ? (items.length === 1 ? 'show' : 'shows') : (items.length === 1 ? 'film' : 'films')) + ' found';
  if (!items.length){ ul.appendChild(el('li',{class:'empty', text: q ? 'No matches.' : (tab==='todo' ? 'Nothing waiting — add a film.' : 'Nothing watched yet.')})); return; }

  for (const f of ps ? items.slice((page[tab] - 1) * ps, page[tab] * ps) : items){
    const titleLink = el('span', {text: f.t});
    const info = el('div', {class:'info'},
      el('div', {class:'title'}, titleLink, el('span', {class:'chev', 'aria-hidden':'true', text:'▶'})),
      (() => {
        const mt = [f.nf && !f.p ? 'Not found on TMDB' : '', f.y, avgScore(f) != null ? 'Reviews ' + (f.sc.ax ? '≈' : '') + avgScore(f) : '', tab==='todo' ? f.n : '', tab==='done' && f.d ? 'added ' + fmtDate(f.d) : '', tab==='todo' && (f.g||[]).length ? f.g.map(x => GENRE1[x]).join(', ') : ''].filter(Boolean).join(' · ');
        const sg = f.src === 's' && tab === 'todo';
        return el('div', {class:'meta'}, sg ? el('span', {style:'color:var(--accent)', text:'✦ Suggested'}) : null, (sg && mt ? ' · ' : '') + mt);
      })(),
      tab==='done' && f.n ? el('div', {class:'note', text: f.n}) : null
    );
    const trailer = el('a', {class:'btn small', href: trailerURL(f), target:'_blank', rel:'noopener', title: f.tr ? 'Watch the trailer' : 'Search YouTube for the trailer'}, '▶', el('span',{class:'lbl', text:'Trailer'}));
    const acts = el('div', {class:'acts'});
    if (tab === 'todo'){
      acts.append(trailer, el('button', {class:'btn small primary', title:'Mark as watched', onclick: () => openRate(f, 'move')}, '✓', el('span',{class:'lbl',text:'Watched'})));
      acts.append(el('button', {class:'ed', title:'Edit', 'aria-label':'Edit', onclick: () => openFilmDlg(f, 'watchlist')}, '✎'));
    } else {
      const sc = f.r != null
        ? el('button', {class:'score' + (f.cv ? ' cv' : ''), style:'background:' + scoreColor(f.r), title: f.cv ? 'Converted from your Letterboxd stars — tap to change' : 'Change score', onclick: () => openRate(f,'edit'), text: f.s || String(f.r)})
        : el('button', {class:'unrated', onclick: () => openRate(f,'edit'), text: f.s || 'Rate'});
      acts.append(sc, trailer, el('button', {class:'ed', title:'Edit', 'aria-label':'Edit', onclick: () => openFilmDlg(f, 'watched')}, '✎'));
    }
    const po = f.po ? el('img', {class:'po tap', src: posterURL(f), alt:'Poster of ' + f.t, loading:'lazy', onclick: () => showPoster(f)}) : el('div', {class:'po'});
    const li = el('li', {class:'film' + (openIds.has(f.id) ? ' open' : '')}, po, info, acts);
    info.setAttribute('role','button'); info.setAttribute('tabindex','0'); info.setAttribute('aria-expanded', openIds.has(f.id));
    const buildMore = () => {
      const more = el('div', {class:'more'});
      more.appendChild(el('div', {text: f.p || (f.pp ? 'Looking up details…' : f.nf ? 'This film wasn’t found on TMDB, so no details were added. Check the title with ✎ (it looks it up again), or fill in the details yourself.' : 'No premise yet — add one with ✎.')}));
      if (avgScore(f) != null){
        const parts = [];
        if (f.sc.i != null) parts.push('IMDb ' + (f.sc.i/10).toFixed(1));
        if (f.sc.mc != null) parts.push('Metacritic ' + f.sc.mc);
        if (f.sc.rt != null) parts.push('Rotten Tomatoes ' + f.sc.rt + '%');
        if (f.sc.t != null) parts.push('TMDB ' + (f.sc.t/10).toFixed(1));
        more.appendChild(el('div', {class:'m2', text: 'Reviews ' + (f.sc.ax ? '≈' : '') + avgScore(f) + '/100 · ' + parts.join(' · ') + (f.sc.ax ? ' · approximate' : '')}));
      }
      if (f.dr) more.appendChild(el('div', {class:'m2', text: (/^created by/i.test(f.dr) ? '' : 'Directed by ') + f.dr}));
      if (f.src === 's') more.appendChild(el('div', {class:'m2', text: 'From your suggestions' + (f.why ? ', because you loved ' + f.why : '')}));
      const m2 = el('div', {class:'m2'});
      if (tab === 'todo' && f.n) m2.appendChild(document.createTextNode(f.n + ' · '));
      m2.appendChild(el('a', {href: filmURL(f), target:'_blank', rel:'noopener', text: 'Letterboxd ↗'}));
      if (f.tm){ const [ty, id] = f.tm.split(':'); m2.appendChild(document.createTextNode(' · ')); m2.appendChild(el('a', {href: 'https://www.themoviedb.org/' + ty + '/' + id, target:'_blank', rel:'noopener', text: 'TMDB ↗'})); }
      more.appendChild(m2);
      if (f.tm) more.appendChild(el('div', {class:'m2'}, el('button', {class:'btn small', text:'✦ More like this', onclick: e => { e.stopPropagation(); moreLike(f); }})));
      return more;
    };
    // Open/close just this row — no full re-render, so it's instant even on a phone.
    const toggle = () => {
      const open = !openIds.has(f.id);
      open ? openIds.add(f.id) : openIds.delete(f.id);
      li.classList.toggle('open', open);
      info.setAttribute('aria-expanded', String(open));
      const cur = li.querySelector(':scope > .more');
      if (open && !cur) li.appendChild(buildMore());
      if (!open && cur) cur.remove();
      saveView();
    };
    info.addEventListener('click', toggle);
    info.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    if (openIds.has(f.id)) li.appendChild(buildMore());
    ul.appendChild(li);
  }
}

// ---- rating dialog ----
function scoreColor(r){
  const x = Math.max(0, Math.min(10, r)) / 10;
  const hue = x < 0.5 ? 0 + x*2*40 : 40 + (x-0.5)*2*95;   // red → amber → green
  return 'hsl(' + hue.toFixed(0) + ',62%,' + (58).toFixed(0) + '%)';
}
function parseScore(txt){
  const t = (txt||'').trim().replace(/,/g,'.').replace(/\s*[-–\/]\s*/g,'–');
  if (!t) return {s:null, r:null};
  const nums = (t.match(/\d+(?:\.\d+)?/g)||[]).map(Number).filter(n => n>=0 && n<=10);
  if (!nums.length) return {s:t, r:null, bad: !/^\?$/.test(t)};
  return {s:t, r: Math.round(nums.reduce((a,b)=>a+b,0)/nums.length*100)/100};
}
let rateCtx = null, moved = null, added = null;
const picks = $('ratePicks');
for (let i=0;i<=10;i++) picks.appendChild(el('button', {type:'button', text:String(i), onclick: () => { const cur = $('rateScore').value.trim(); $('rateScore').value = (cur === String(i) ? (i<10 ? i + '.5' : '10') : String(i)); }}));
function openRate(f, mode){
  rateCtx = {f, mode};
  $('rateTitle').textContent = f.t;
  $('rateSub').textContent = (f.y || '') + (mode === 'move' ? ' · moving to Watched' : '') + (f.cv ? ' · converted from Letterboxd stars' : '');
  $('rateScore').value = mode === 'edit' ? (f.s || (f.r != null ? f.r : '')) : '';
  $('rateDate').value = mode === 'edit' ? (f.d || '') : today();
  $('rateNote').value = f.n || '';
  $('rateDlg').showModal();
}
$('rateCancel').onclick = () => $('rateDlg').close();
$('rateSave').onclick = () => {
  const {f, mode} = rateCtx;
  const sc = parseScore($('rateScore').value);
  if (sc.bad){ $('rateScore').focus(); $('rateSub').textContent = 'Score should be 0–10, e.g. 8 or 7.5-8'; return; }
  const upd = {s: sc.s, r: sc.r, d: $('rateDate').value || null, n: $('rateNote').value.trim(), cv: false};
  if (mode === 'move'){
    S.watchlist = S.watchlist.filter(x => x.id !== f.id);
    const o = S.watched.reduce((m,x) => Math.max(m, x.o||0), 0) + 1;
    S.watched.push(Object.assign({id: uid(), t: f.t, y: f.y, u: f.u, g: f.g, p: f.p, tr: f.tr, pp: f.pp, dr: f.dr, sc: f.sc, sid: f.sid, tm: f.tm, po: f.po, lang: f.lang, rau: f.rau, rk2: f.rk2, age: f.age, agex: f.agex, art: f.art, ivx: f.ivx, o}, upd));
    moved = f.t;
  } else {
    Object.assign(S.watched.find(x => x.id === f.id), upd);
  }
  $('rateDlg').close();
  if ($('sgDlg').open) renderSug();
  commitFill();
};
$('rateScore').addEventListener('keydown', e => { if (e.key==='Enter') $('rateSave').click(); });

// ---- add dialog ----
for (const [k,l] of CATS) $('addCat').appendChild(el('option', {value:k, text:l}));
for (const [k] of GENRES) $('addGenres').appendChild(el('label', null, el('input', {type:'checkbox', value:k}), GENRE1[k]));
let editCtx = null;   // {f, which} when editing, null when adding
function openFilmDlg(f, which){
  editCtx = f ? {f, which} : null;
  const isTodo = f ? which === 'watchlist' : true;
  $('addHead').textContent = f ? 'Edit film' : 'Add a film';
  $('addSave').textContent = f ? 'Save' : 'Add';
  $('addDelete').style.display = f ? '' : 'none';
  $('addLike').style.display = f && f.tm ? '' : 'none';
  $('addSeenL').style.display = f ? 'none' : '';
  $('addCat').style.display = $('addCatL').style.display = 'none';   // lists retired 25 Nov 2026; genres and sorting cover it
  $('addTitle').value = f ? f.t : '';
  $('addYear').value = f && f.y ? f.y : '';
  $('addNote').value = f ? (f.n || '') : '';
  $('addPrem').value = f ? (f.p || '') : '';
  $('addDr').value = f ? (f.dr || '') : '';
  $('addTr').value = f && f.tr ? 'https://youtu.be/' + f.tr : '';
  $('addCat').value = f ? (f.c || 'other') : 'other';
  const gs = f ? (f.g || []) : [...pick.todo.g];
  $('addGenres').querySelectorAll('input').forEach(i => i.checked = gs.includes(i.value));
  $('addSeen').checked = !f && tab === 'done';
  $('addDlg').showModal(); if (!f) $('addTitle').focus();
}
$('addBtn').onclick = () => openFilmDlg(null);
// "More like this": suggestions based on this one film only.
function moreLike(f){
  if (!f || !f.tm || sgBusy) return;
  if ($('addDlg').open) $('addDlg').close();
  if (!$('sgDlg').open){ $('sgMsg').textContent = ''; $('sgDlg').showModal(); }
  refreshSug(f);
}
$('addLike').onclick = () => editCtx && moreLike(editCtx.f);
$('addCancel').onclick = () => $('addDlg').close();
$('addDelete').onclick = () => { const {f, which} = editCtx; $('addDlg').close(); removeFilm(f, which); };
$('addSave').onclick = () => {
  const t = $('addTitle').value.trim(); if (!t) { $('addTitle').focus(); return; }
  const y = parseInt($('addYear').value,10) || null;
  const g = [...$('addGenres').querySelectorAll('input:checked')].map(i => i.value);
  const n = $('addNote').value.trim();
  const pr = $('addPrem').value.trim();
  const dr = $('addDr').value.trim();
  const tr = parseYT($('addTr').value);
  if (tr === undefined){ $('addTr').focus(); $('addHead').textContent = 'That trailer link isn’t a YouTube link'; return; }
  if (editCtx){
    const {f, which} = editCtx;
    const changedName = f.t !== t || (f.y||null) !== y;
    Object.assign(f, {t, y, g, n, p: pr, tr, dr});
    if (which === 'watchlist') f.c = $('addCat').value;
    delete f.nf;
    if (changedName){ delete f.u; delete f.tm; delete f.po; f.pp = 1; $('addDlg').close(); commitFill(); return; }   // corrected title: look it up again
    $('addDlg').close(); commit(); return;
  }
  const f = {id: uid(), t, y, d: today(), c: $('addCat').value, g, n, p: pr, tr};
  if (dr) f.dr = dr;
  f.pp = 1;
  $('addDlg').close();
  if ($('addSeen').checked){ f.r = null; openRate(f, 'move'); return; }
  if (S.watchlist.some(x => keyOf(x) === keyOf(f))) { flash('Already on your list'); return; }
  S.watchlist.push(f); added = f.t;
  commitFill();
};
$('addTitle').addEventListener('keydown', e => { if (e.key==='Enter') $('addSave').click(); });

let undoInfo = null;
function removeFilm(f, which){
  const i = S[which].findIndex(x => x.id === f.id); if (i < 0) return;
  undoInfo = {which, i, f: S[which][i]};
  S[which].splice(i, 1);
  commit();
  const st = $('status'); st.textContent = 'Removed “' + f.t + '”';
  st.appendChild(el('button', {text:'Undo', onclick: () => { if (!undoInfo) return; S[undoInfo.which].splice(undoInfo.i, 0, undoInfo.f); undoInfo = null; commit(); }}));
}

// ---- suggestions: TMDB recommendations for your top-scored films ----
const sgPick = {c:new Set(['top']), g:new Set(), e:new Set(), l:new Set()};   // High rated is on by default
let sgBusy = false;
// Batches are kept per chip combination ('' = All), so switching back shows the last batch without reloading.
const sgKey = () => [...sgPick.c].concat([...sgPick.g].sort(), [...sgPick.e].sort(), [...sgPick.l].sort()).join(',');
const sgLabel = () => (sgPick.c.has('tv') ? ['TV shows'] : []).concat(sgPick.c.has('top') ? ['High rated'] : []).concat(sgPick.c.has('art') ? ['Arthouse'] : []).concat(sgPick.c.has('rau') ? ['Raunchy'] : []).concat([...sgPick.g].map(k => (CHIP_GENRES.find(g => g[0] === k) || [])[1]), [...sgPick.e].map(k => (ERAS.find(e => e[0] === k) || [])[1]), [...sgPick.l].map(k => (LANGS.find(e => e[0] === k) || [])[1])).filter(Boolean).join(' · ');
function sgBatches(){
  if (!S.sugs) S.sugs = {};
  if (S.sug){ delete S.sug; }
  return S.sugs;
}
function openSuggest(){
  $('sgMsg').textContent = '';
  renderSug(); $('sgDlg').showModal();   // nothing loads until you tap Get picks / Refresh
}
// "Known": a real release lots of people saw, whatever critics thought (pretty strict).
// Recent films get a lower bar because ratings take time to pile up.
function isKnown(o, x){
  const recent = x.y && x.y >= new Date().getFullYear() - 1;
  if (!o) return x.votes >= (recent ? 500 : 2000);   // no OMDb key: TMDB vote count instead
  const votes = parseInt(String(o.imdbVotes || '0').replace(/,/g, ''), 10);
  if (votes >= (recent ? 15000 : 50000)) return true;
  // Cult/indie films critics vouch for (Jim Cummings, Christopher Guest) count with a smaller audience.
  // B-movies don't get these reviews, so they still stay out.
  const mc = parseInt(o.Metascore, 10);
  const rt = parseInt(((o.Ratings || []).find(r => r.Source === 'Rotten Tomatoes') || {}).Value, 10);
  const vouched = mc >= 65 || (rt >= 85 && mc >= 55);
  return vouched && votes >= (recent ? 3000 : 8000);
}
// "Arthouse" chip: critics love it, but it isn't a mainstream hit (think The Square, Monos, Another Round, Dream Scenario).
const awardsScore = o => { const m = ((o && o.Awards) || '').match(/(\d+) wins?/); return m ? +m[1] : 0; };
// Arthouse: a curated source says so (major festival competition or award via Wikidata, or an arthouse studio),
// or critics loved it (Metacritic 70+) — and it was a real release, but not a mainstream hit.
function isArthouse(o, x){
  if (!o) return false;   // no OMDb data: can't check audience size or critics
  const mc = parseInt(o.Metascore, 10);
  const votes = parseInt(String(o.imdbVotes || '0').replace(/,/g, ''), 10);
  const recent = x.y && x.y >= new Date().getFullYear() - 1;
  if (votes < (recent ? 2000 : 5000)) return false;   // real release; big arthouse hits are fine too
  const festival = x.type === 'movie' && festivalIds && festivalIds.has(String(x.tmdbId));
  const studio = artStudioIds && (x.companies || []).some(id => artStudioIds.includes(id));
  return festival || studio || mc >= 70;
}
// "High rated" chip: critics' and awards' bar on top of that.
function isAcclaimed(o, x){
  if (!o) return x.t10 >= 75;
  const mc = parseInt(o.Metascore, 10), rt = parseInt(((o.Ratings || []).find(r => r.Source === 'Rotten Tomatoes') || {}).Value, 10);
  const aw = o.Awards || '', wins = parseInt((aw.match(/(\d+) wins?/) || [])[1] || '0', 10);
  if (/Won \d+ Oscars?|Nominated for \d+ Oscars?|Won \d+ BAFTA|Golden Globe/i.test(aw)) return true;
  return mc >= 70 || rt >= 88 || wins >= 10;   // no awards needed; the 50k-ratings 'well known' bar already rules out films with only a handful of reviews
}
// Studios and distributors known for arthouse films; looked up by name on TMDB once per session.
const ARTHOUSE_STUDIOS = ['A24', 'NEON', 'MUBI', 'Sony Pictures Classics', 'Searchlight Pictures', 'Fox Searchlight Pictures', 'IFC Films',
  'Focus Features', 'Janus Films', 'Magnolia Pictures', 'Annapurna Pictures', 'Plan B Entertainment', 'Memento Films Production', 'Film4 Productions', 'Komplizen Film', 'Plattform Produktion'];
let artStudioIds = null;
async function arthouseCompanies(){
  if (artStudioIds) return artStudioIds;
  const ids = [];
  for (const n of ARTHOUSE_STUDIOS){
    try { const r = await tmdb('/search/company', {query: n}); const hit = (r.results || []).find(c => norm(c.name) === norm(n)) || (r.results || [])[0]; if (hit) ids.push(hit.id); } catch(e){}
  }
  return artStudioIds = ids;
}
// Films that competed for or won major festival prizes / awards, as TMDB ids, from Wikidata (free, no key).
// Cached on this device for two weeks.
const FESTIVAL_AWARDS = [
  {id: 'Q179808'},                                   // Palme d'Or (Cannes competition)
  {id: 'Q209459'},                                   // Golden Lion (Venice competition)
  {id: 'Q664212'},                                   // Silver Bear Grand Jury Prize (Berlin)
  {id: 'Q777921'},                                   // European Film Award for Best Film
  {id: 'Q1071326'},                                  // Un Certain Regard
  {q: 'Golden Bear', must: /berlin/i},                // looked up by name; the description must mention the festival
  {q: 'Grand Prix', must: /cannes/i},
  {q: 'Jury Prize', must: /cannes/i},
  {q: 'Grand Jury Prize', must: /venice/i},
  {q: 'Sundance Grand Jury Prize', must: /sundance/i},
  {q: 'Sundance World Cinema Grand Jury Prize', must: /sundance/i},
  {q: 'Independent Spirit Award for Best Film', must: /independent spirit|annual/i},
  {q: 'Toronto International Film Festival People\'s Choice Award', must: /toronto|tiff/i},
];
let festivalIds = null;
async function loadFestivals(){
  if (festivalIds) return festivalIds;
  try {
    const c = JSON.parse(localStorage.getItem('films-festivals-v1') || 'null');
    if (c && Date.now() - c.ts < 14 * 864e5 && c.ids.length > 100){ festivalIds = new Set(c.ids); return festivalIds; }
  } catch(e) {}
  const qids = [];
  for (const a of FESTIVAL_AWARDS){
    if (a.id){ qids.push(a.id); continue; }
    try {
      const r = await fetch('https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&type=item&limit=7&origin=*&search=' + encodeURIComponent(a.q));
      const hit = ((await r.json()).search || []).find(h => a.must.test((h.label || '') + ' ' + (h.description || '')));
      if (hit) qids.push(hit.id);
    } catch(e) {}
  }
  const ids = new Set();
  // One light query per award (no labels): just the TMDB ids of films that won it or competed for it.
  for (const q of qids){
    try {
      const sparql = 'SELECT DISTINCT ?tmdb WHERE { { ?f wdt:P166 wd:' + q + ' } UNION { ?f wdt:P1411 wd:' + q + ' } ?f wdt:P4947 ?tmdb. }';
      const r = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), {headers: {Accept: 'application/sparql-results+json'}});
      if (r.ok) for (const b of (await r.json()).results.bindings) ids.add(b.tmdb.value);
    } catch(e) {}
  }
  if (ids.size > 100) try { localStorage.setItem('films-festivals-v1', JSON.stringify({ts: Date.now(), ids: [...ids]})); } catch(e) {}
  festivalIds = ids;
  return ids;
}
// Runs fn over items with at most `limit` running at once.
async function inParallel(list, limit, fn){
  let i = 0;
  const worker = async () => { while (i < list.length){ const item = list[i++]; await fn(item); } };
  await Promise.all(Array.from({length: Math.min(limit, list.length)}, worker));
}
// "Raunchy": grown-up comedies. Comedy, not a drama, documentary, family film or animation, and not rated G/PG.
// TMDB's crude-humour keywords (looked up by name once, kept on this device) also count.
const RAUNCHY_KEYWORDS = ['sex comedy', 'raunchy comedy', 'gross out comedy', 'gross-out comedy', 'teen sex comedy', 'crude humor', 'stoner comedy', 'sexual humor', 'toilet humor', 'buddy comedy'];
let rauKw = null;
async function loadRaunchy(){
  if (rauKw) return rauKw;
  try { const c = JSON.parse(localStorage.getItem('films-raunchy-kw-v1') || 'null'); if (c && c.ids.length){ rauKw = new Set(c.ids); return rauKw; } } catch(e) {}
  if (!KEYS.tmdb) return null;
  const ids = [];
  await inParallel(RAUNCHY_KEYWORDS, 5, async name => {
    try { const r = await tmdb('/search/keyword', {query: name}); const hit = (r.results || []).find(k => norm(k.name) === norm(name)); if (hit) ids.push(hit.id); } catch(e) {}
  });
  if (ids.length){ rauKw = new Set(ids); try { localStorage.setItem('films-raunchy-kw-v1', JSON.stringify({ids})); } catch(e) {} }
  return rauKw;
}
function isRaunchy(x){
  const gi = x.gids || [];
  if (!gi.includes(35) || x.fam || x.anim || gi.includes(99) || gi.includes(10751) || gi.includes(10762)) return false;
  if (rauKw && (x.kw || []).some(k => rauKw.has(k))) return true;
  if (gi.includes(18)) return false;   // dramedies (Green Book, The Intouchables) aren't raunchy
  return !/^(G|PG|TV-Y|TV-Y7|TV-Y7-FV|TV-G|TV-PG)$/i.test(x.cert || '');
}
const ERA_RANGE = {new: [2024, 2100], '10s': [2010, 2023], '00s': [2000, 2009], old: [1880, 1999]};
let xmasKeyword = null;
// A short "why it's similar" line: same director or actors, shared TMDB keywords (the vibe), else the film's own keywords.
const BORING_KW = /stinger|woman director|based on|duringcredits|aftercredits|^\d{4}s$|^sequel$|^remake$/i;
function vibeLine(a, b){
  if (!b) return '';
  const parts = [];
  if (a){
    const dir = (b.dirs || []).filter(n => (a.dirs || []).includes(n));
    if (dir.length) parts.push('Also by ' + dir[0]);
    const cast = (b.cast || []).filter(n => (a.cast || []).includes(n) && !dir.includes(n)).slice(0, 2);
    if (cast.length) parts.push('With ' + cast.join(', '));
  }
  const own = (b.kwn || []).filter(k => !BORING_KW.test(k));
  const shared = a ? own.filter(k => (a.kwn || []).includes(k)).slice(0, 3) : [];
  if (shared.length) parts.push('Both: ' + shared.join(', '));
  else if (own.length) parts.push(own.slice(0, 3).join(', '));
  return parts.join(' · ');
}
// like: a film to base this search on alone ("More like this"); otherwise your favourites and the chips.
async function refreshSug(like){
  if (sgBusy) return;
  if (!KEYS.tmdb){ $('sgMsg').textContent = 'Add your TMDB key in Settings first.'; return; }
  if (like){ for (const g of ['c','g','e','l']) sgPick[g].clear(); if (/^tv:/.test(like.tm)) sgPick.c.add('tv'); }
  const key = sgKey(), label = like ? 'films like ' + like.t : sgLabel(), P = {c: new Set(sgPick.c), g: new Set(sgPick.g), e: new Set(sgPick.e), l: new Set(sgPick.l)};
  sgBusy = true; $('sgRefresh').disabled = true;
  const say = t => { if (sgKey() === key) $('sgMsg').textContent = t; };
  say(like ? 'Finding films like ' + like.t + '…' : 'Finding ' + (label ? label.toLowerCase() + ' ' : '') + 'picks you might like…');
  if (P.c.has('art')){ say('Loading festival films…'); await Promise.all([loadFestivals(), arthouseCompanies()]); }
  try {
    const all = S.watchlist.concat(S.watched);
    const haveIds = new Set(all.map(f => f.tm).filter(Boolean)), haveKeys = new Set(all.map(f => norm(f.t)));
    const prev = new Set(((sgBatches().last || {}).items || []).map(i => i.tm));   // don't repeat the last batch
    const scored = S.watched.filter(f => typeof f.r === 'number' && f.tm).sort((a,b) => b.r - a.r);
    let seeds = scored.filter(f => f.r >= 8.5); if (seeds.length < 10) seeds = scored.slice(0, 20);
    seeds = seeds.sort(() => Math.random() - 0.5).slice(0, 24);
    // With genre chips on, start from your favourites in those genres (e.g. your top comedies), topped up with general favourites.
    const PG = {c: new Set(), g: P.g, e: new Set()};
    const inGenre = P.g.size ? scored.filter(f => f.r >= 7 && matches(f, PG)).slice(0, 18) : [];
    if (inGenre.length >= 3) seeds = inGenre.concat(seeds.filter(f => !inGenre.includes(f)).slice(0, 24 - inGenre.length));
    if (P.c.has('art')){   // Arthouse: start from your favourites that critics loved too
      const artsy = scored.filter(f => f.r >= 8 && f.sc && (f.sc.mc >= 70 || f.sc.rt >= 90) && (!P.g.size || matches(f, PG))).sort(() => Math.random() - 0.5).slice(0, 24);
      if (artsy.length >= 3) seeds = artsy;
    }
    if (P.c.has('rau')){   // Raunchy: start from your favourite raunchy comedies
      await loadRaunchy();
      const rs = scored.filter(f => f.rau && f.r >= 6.5);
      if (rs.length >= 2) seeds = rs.concat(seeds.filter(f => !rs.includes(f))).slice(0, 24);
    }
    if (P.c.has('tv') && !like){   // shows lead to shows: start from your favourite series
      const shows = scored.filter(f => /^tv:/.test(f.tm));
      if (shows.length) seeds = shows.slice(0, 24);
    }
    if (like) seeds = [Object.assign({}, like, {r: 9})];   // "More like this": just this one film
    // Films you loved more than critics did (your guilty pleasures) count extra, so broad comedies aren't drowned out by prestige picks.
    const boost = new Map(seeds.map(s => { const crit = avgScore(s); return [s, crit != null && s.r * 10 - crit >= 15 ? 1.5 : 1]; }));   // a different mix of favourites each refresh
    const cand = new Map();
    // "Not for me": never suggest those exact films again.
    const nopeIds = new Set((S.nope || []).map(n => n.tm).filter(Boolean));
    const ok = (x, type) => {
      if (nopeIds.has(type + ':' + x.id)) return false;
      const yr = parseInt((x.release_date || x.first_air_date || '').slice(0, 4), 10);
      if ((type === 'tv') !== P.c.has('tv')) return false;   // films only, unless the TV shows chip is on
      if (!yr || haveIds.has(type + ':' + x.id) || haveKeys.has(norm(x.title || x.name)) || prev.has(type + ':' + x.id)) return false;
      const it = {g: mapGenres(x.genre_ids), y: yr}, gi = x.genre_ids || [];
      if (P.l.size && !P.l.has(langOf({lang: x.original_language}))) return false;
      if (gi.some(g => g === 10770 || g === 10762)) return false;
      if (P.c.has('rau') && (!gi.includes(35) || gi.some(g => g === 18 || g === 16 || g === 99 || g === 10751))) return false;   // Raunchy: comedies only   // TV movies, kids' shows (small kids' films fail the "known" check)
      if ((x.vote_count || 0) < (P.c.has('art') ? 100 : 150)) return false;      // barely-seen films
      if (P.c.has('art') && (x.vote_count || 0) > 12000) return false;             // arthouse: skip the big hits
      if (P.c.has('top') && !(x.vote_average >= 7.5)) return false;
      if (P.g.size && !P.g.has('christmas') && ![...P.g].some(k => /^anim_/.test(k) ? it.g.includes('animation') : it.g.includes(k))) return false;
      if (P.e.size && ![...P.e].some(k => yr >= ERA_RANGE[k][0] && yr <= ERA_RANGE[k][1])) return false;
      return true;
    };
    const wantXmas = P.g.has('christmas');
    let n = 0;
    // Step 2: "films like this" for each starting film, several at a time.
    const fetchSeed = async s => {
      const [type, id] = s.tm.split(':');
      let res; try { res = await tmdb('/' + type + '/' + id + '/recommendations'); } catch(e){ if (e.code === 'bad_key') throw e; return; }
      if (res.total_pages > 1){ try { const r2 = await tmdb('/' + type + '/' + id + '/recommendations', {page: 2}); res.results = (res.results || []).concat(r2.results || []); } catch(e){} }
      if (like){   // one film only: dig deeper into its recommendations and similar films
        for (const [path, pg] of [['recommendations', 3], ['similar', 1], ['similar', 2]]){
          try { const r = await tmdb('/' + type + '/' + id + '/' + path, {page: pg}); res.results = (res.results || []).concat(r.results || []); } catch(e){}
        }
      } else if (P.g.size || P.e.size){ try { const r3 = await tmdb('/' + type + '/' + id + '/similar'); res.results = (res.results || []).concat(r3.results || []); } catch(e){} }
      say(like ? 'Looking at films like ' + like.t + '…' : 'Looking at films like your favourites… ' + (++n) + ' of ' + seeds.length);
      (res.results || []).forEach((x, i) => {
        const t = x.media_type || type;
        if ((t !== 'movie' && t !== 'tv') || !ok(x, t)) return;
        const k = t + ':' + x.id, w = (s.r - 6) * Math.max(0.2, 1 - i / 60) * boost.get(s);
        const c = cand.get(k) || {x, type: t, w: 0, why: like ? '' : s.t, seed: s.tm, fb: like ? 'Like ' + like.t : '', best: 0};
        c.w += w; if (w > c.best && !like){ c.best = w; c.why = s.t; c.seed = s.tm; }
        cand.set(k, c);
      });
    };
    if (!wantXmas) await inParallel(seeds, 6, fetchSeed);
    // Steps 3–5: check candidates in detail (reviews, audience, awards) and keep those that pass every chip.
    const items = [], seenK = new Set();
    let checks = 0;
    const MAX_CHECKS = 45;   // keeps each search to at most ~45 OMDb lookups
    const seedInfo = new Map();   // the starting films' own details, for the "why it's similar" line
    const seedDetails = tm => {
      if (!tm) return Promise.resolve(null);
      if (!seedInfo.has(tm)){ const [ty, id] = tm.split(':'); seedInfo.set(tm, tmdbDetails(ty, id).then(d => fromDetails(d, ty)).catch(() => null)); }
      return seedInfo.get(tm);
    };
    const check = async c => {
      if (items.length >= 15 || checks >= MAX_CHECKS || seenK.has(c.type + ':' + c.x.id)) return;
      seenK.add(c.type + ':' + c.x.id); checks++;
      try {
        const x = fromDetails(await tmdbDetails(c.type, c.x.id), c.type);
        if (c.type === 'movie' && x.runtime && x.runtime < 70) return;   // shorts
        const o = await omdbFor(x);
        if (P.c.has('art') ? !isArthouse(o, x) : !isKnown(o, x)) return;   // arthouse: curated or critics' pick; otherwise: well known
        if (P.c.has('top') && !isAcclaimed(o, x)) return;        // High rated: critics/awards too
        if (isKids(x, o) && !P.g.has('anim_kids')) return;       // kids' films only with "Animation · all ages"
        const it = {id: uid(), tm: x.tm, t: x.t, y: x.y, dr: x.dr, g: x.g, p: x.p, tr: x.tr, po: x.po, lang: x.lang, rau: isRaunchy(x) ? 1 : undefined, rk2: 1, why: c.why, fb: c.fb || '', art: isArthouse(o, x) ? 1 : undefined, age: x.anim ? ageOf(x, o) : undefined, agex: x.anim ? 1 : undefined, aw: o && o.Awards && o.Awards !== 'N/A' ? o.Awards : ''};
        it.vibe = vibeLine(await seedDetails(c.seed), x);
        if (wantXmas && !it.g.includes('christmas')) it.g = it.g.concat('christmas').slice(-3);
        const sc = await ratingsFor(x); if (sc) it.sc = sc;
        if (!matches(it, P) || items.length >= 15) return;   // the full details didn't fit the chosen categories after all
        items.push(it);
        say('Checking reviews and awards… ' + items.length + ' of 15 found');
      } catch(e){ if (e.code === 'bad_key') throw e; }
    };
    const ranked = [...cand.values()].sort((a,b) => b.w - a.w || b.x.vote_average - a.x.vote_average);
    say('Checking reviews and awards…');
    await inParallel(ranked.slice(0, 30), 5, check);
    // Not enough passed? Only now add backup films (arthouse studios, or popular well-reviewed films) and check those too.
    if (items.length < 15 && checks < MAX_CHECKS && !like){
      say('Adding more ' + (P.c.has('art') ? 'arthouse' : 'popular, well-reviewed') + ' films…');
      const backup = [];
      const params = P.c.has('art')
        ? {sort_by: 'vote_count.desc', 'vote_count.gte': 200, 'vote_average.gte': 6.8, without_genres: '10770,10751', with_companies: (await arthouseCompanies()).join('|')}
        : {sort_by: 'vote_count.desc', 'vote_count.gte': 1000, 'vote_average.gte': P.c.has('top') ? 7.3 : 6.6, without_genres: '10770'};
      const gids = [...P.g].flatMap(k => OUR_TO_TMDB[k] || []).concat(P.c.has('rau') ? [35] : []);
      if (gids.length) params.with_genres = gids.join('|');
      if (P.c.has('rau')){ params.without_genres = '18,16,99,10751'; if (!P.c.has('tv')){ params.certification_country = 'US'; params['certification.gte'] = 'PG-13'; } }
      if (wantXmas){
        if (!xmasKeyword){ const kw = await tmdb('/search/keyword', {query: 'christmas'}); xmasKeyword = ((kw.results || []).find(k => k.name.toLowerCase() === 'christmas') || (kw.results || [])[0] || {}).id; }
        if (xmasKeyword) params.with_keywords = xmasKeyword;
        params['vote_count.gte'] = 100;
      }
      if (P.e.size){
        params['primary_release_date.gte'] = Math.min(...[...P.e].map(k => ERA_RANGE[k][0])) + '-01-01';
        params['primary_release_date.lte'] = Math.max(...[...P.e].map(k => ERA_RANGE[k][1])) + '-12-31';
      }
      const dtype = P.c.has('tv') ? 'tv' : 'movie';
      if (dtype === 'tv'){   // TV discover uses first-air dates and its own genre ids
        for (const k of ['primary_release_date.gte','primary_release_date.lte']) if (params[k]){ params[k.replace('primary_release_date', 'first_air_date')] = params[k]; delete params[k]; }
        if (params.with_genres) params.with_genres = params.with_genres.replace(/\b(28|12)\b/g, '10759').replace(/\b(878|14)\b/g, '10765');
        delete params.with_companies;
      }
      for (let page = 1; page <= 5 && backup.length < 60; page++){
        const res = await tmdb('/discover/' + dtype, Object.assign({page}, params));
        for (const x of res.results || []) if (ok(x, dtype) && !cand.has(dtype + ':' + x.id)) backup.push({x, type: dtype, why: '', fb: P.c.has('art') ? 'From an arthouse studio' : 'Popular, well-reviewed ' + (label ? label.toLowerCase() : 'pick')});
        if (page >= (res.total_pages || 1)) break;
      }
      await inParallel(backup, 5, check);
    }
    if (!items.length) throw {code: like ? 'empty_like' : 'empty'};
    sgBatches().last = {ts: today(), items, src: 'tmdb', label};   // one batch; the chips then filter it
    $('sgMsg').textContent = omdbLimited ? (omdbBad ? 'Your OMDb key isn’t working — check Settings' : 'OMDb’s daily limit is used up') : '';
    commit();
  } catch(e){
    const c = (e && e.code) || '';
    say(omdbLimited ? (omdbBad ? 'Your OMDb key isn’t working — check Settings' : 'OMDb’s daily limit is used up') : c === 'bad_key' ? 'Your TMDB key isn’t working — check Settings.' : c === 'empty' ? 'Nothing new found for this combination. Try fewer filters.' : c === 'empty_like' ? 'Nothing new found that’s like ' + like.t + '.' : 'Couldn’t get suggestions. Check your connection and try Refresh again.');
  }
  sgBusy = false; $('sgRefresh').disabled = false; renderSug();
}
function renderSug(){
  // The chips do two jobs: they filter the picks on screen, and "Find picks" searches for new ones in the chosen categories.
  const key = sgKey(), batch = sgBatches().last, items = (batch && batch.src === 'tmdb' && batch.items) || [];
  const P = {c: sgPick.c, g: sgPick.g, e: sgPick.e, l: sgPick.l}, shown = items.filter(it => matches(it, P));
  $('sgSub').textContent = items.length
    ? (key ? shown.length + ' of ' : '') + items.length + ' picks for ' + (batch.label || 'all categories') + (batch.ts ? ' · ' + fmtDate(batch.ts) : '')
    : (sgBusy ? '' : 'Pick categories, then tap Find picks');
  $('sgRefresh').textContent = '↻ Find picks';
  $('sgClear').style.display = items.length ? '' : 'none';
  filterBar($('sgChips'), {P: sgPick, kind: 'sug', noun: 'pick',
    count: k => items.length ? items.filter(it => inCat(it, k)).length : null,
    total: () => items.length ? items.filter(it => matches(it, sgPick)).length : null,
    onChange: () => { if (!sgBusy) $('sgMsg').textContent = ''; renderSug(); }});
  const ul = $('sgList'); ul.innerHTML = '';
  const all = S.watchlist.concat(S.watched);
  if (items.length && !shown.length) ul.appendChild(el('li', {class:'empty', text:'None of these picks fit. Tap Find picks to search these categories.'}));
  for (const it of shown){
    const isAdded = all.some(f => f.sid === it.id);
    const meta = [it.y, avgScore(it) != null ? 'Reviews ' + (it.sc.ax ? '≈' : '') + avgScore(it) : '', (it.g || []).map(x => GENRE1[x]).join(', ')].filter(Boolean).join(' · ');
    const more = el('div', {class:'more', style:'display:none'}, el('div', {text: it.p || 'No premise.'}),
      it.dr ? el('div', {class:'m2', text: (/^created by/i.test(it.dr) ? '' : 'Directed by ') + it.dr}) : null,
      it.aw ? el('div', {class:'m2', text: '🏆 ' + it.aw}) : null,
      el('div', {class:'m2'}, el('a', {href: trailerURL(it), target:'_blank', rel:'noopener', text:'▶ Trailer'})),
      it.tm ? el('div', {class:'m2'}, el('button', {class:'btn small', text:'✦ More like this', onclick: e => { e.stopPropagation(); moreLike(it); }})) : null);
    const info = el('div', {style:'flex:1;min-width:0;cursor:pointer', onclick: () => { more.style.display = more.style.display === 'none' ? '' : 'none'; }},
      el('div', {class:'title', text: it.t}), el('div', {class:'meta', text: meta}),
      it.why ? el('div', {class:'meta', style:'font-size:12px', text: 'Because you loved ' + it.why}) : it.fb ? el('div', {class:'meta', style:'font-size:12px', text: it.fb}) : null,
      it.vibe ? el('div', {class:'meta', style:'font-size:12px;font-style:italic', text: it.vibe}) : null);
    const seen = S.watched.some(f => f.sid === it.id);
    const btns = isAdded ? el('span', {class:'meta', style:'white-space:nowrap', text: seen ? '✓ Watched' : '✓ Added'})
      : el('div', {style:'display:flex;flex-direction:column;gap:6px'},
          el('button', {class:'btn small primary', text:'+ Add', onclick: () => addSuggestion(it)}),
          el('button', {class:'btn small', text:'✕ Not for me', onclick: () => notForMe(it)}),
          el('button', {class:'btn small', text:'✓ Seen it', onclick: () => openRate({id: uid(), t: it.t, y: it.y, g: it.g || [], p: it.p || '', tr: it.tr || null, tm: it.tm, po: it.po, lang: it.lang, rau: it.rau, rk2: it.rk2, age: it.age, agex: it.agex, art: it.art, dr: it.dr || '', sc: it.sc ? Object.assign({}, it.sc) : undefined, sid: it.id, r: null}, 'move')}));
    const po = it.po ? el('img', {class:'po tap', src: posterURL(it), alt:'Poster of ' + it.t, loading:'lazy', onclick: () => showPoster(it)}) : el('div', {class:'po'});
    ul.appendChild(el('li', {class:'film'}, po, info, btns, more));
  }
}
function notForMe(it){
  S.nope = S.nope || [];
  if (!S.nope.some(n => n.tm === it.tm)) S.nope.push({tm: it.tm, t: it.t, y: it.y, dr: it.dr || '', d: today()});
  const b = sgBatches().last; if (b) b.items = b.items.filter(x => x.id !== it.id);
  commit(true); renderSug();
  flash('“' + it.t + '” won’t be suggested again. Undo in Settings.');
}
function addSuggestion(it){
  if (S.watchlist.some(x => keyOf(x) === keyOf(it))){ flash('Already on your list'); return; }
  const f = {id: uid(), t: it.t, y: it.y, d: today(), c: 'other', g: it.g || [], n: '', p: it.p || '', tr: it.tr || null, tm: it.tm, po: it.po, lang: it.lang, rau: it.rau, rk2: it.rk2, age: it.age, agex: it.agex, art: it.art, ivx: it.art !== undefined ? 1 : undefined, dr: it.dr || '', src: 's', sid: it.id, why: it.why || ''};
  if (it.sc) f.sc = Object.assign({}, it.sc);
  S.watchlist.push(f); added = f.t;
  commit(); renderSug();
}
$('sgBtn').onclick = openSuggest;
$('sgRefresh').onclick = () => refreshSug();   // not refreshSug directly: the click event would be taken as a "More like this" film
// Clear the current picks (films you already added stay on your lists).
$('sgClear').onclick = () => {
  if (sgBusy || !(sgBatches().last || {}).items) return;
  delete sgBatches().last;
  $('sgMsg').textContent = '';
  commit(true); renderSug();
};
$('sgClose').onclick = () => $('sgDlg').close();
$('fDone').onclick = () => $('fDlg').close();
$('fClear').onclick = () => {
  if (!fCtx) return;
  for (const [, keys] of FILTERS[fCtx.kind].sections()) for (const [k] of keys) fCtx.P[groupOf(k)].delete(k);
  fCtx.onChange(); renderFilters();
};

// ---- poster preview: tap a poster to see it large, tap anywhere to close ----
function showPoster(f){
  $('poImg').src = posterURL(f, 'w780');
  $('poCap').textContent = f.t + (f.y ? ' (' + f.y + ')' : '');
  $('poDlg').showModal();
}
$('poDlg').onclick = () => $('poDlg').close();

// ---- saving to Firestore (no page reloads) ----
function flash(msg){ $('status').textContent = msg; }
let saveTimer = null, user = null, stateRef = null, keysRef = null;
function commit(quiet){
  saveView();
  const note = moved ? '“' + moved + '” moved to Watched' : added ? '“' + added + '” added to To watch' : null;
  moved = added = null;
  S.rev = (S.rev||0) + 1;
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch(e) {}
  render();
  if (!stateRef){ flash(note || 'Saved on this device'); return; }
  if (!quiet) flash(note ? note + ' · saving…' : 'Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await setDoc(stateRef, {json: JSON.stringify(S), rev: S.rev, ts: Date.now()});
      if (!quiet && !backfilling) flash(note ? note + ' · saved' : 'Saved');
    } catch(e){ flash('Couldn’t save — check your connection. Your changes are kept on this device.'); }
  }, 700);
}
async function loadRemote(){
  const snap = await getDoc(stateRef);
  if (!snap.exists()) return null;
  try { return JSON.parse(snap.data().json); } catch(e){ return null; }
}
function adopt(d){
  S = d; S.links = S.links || []; S.watchlist = S.watchlist || []; S.watched = S.watched || [];
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch(e) {}
  render();
}

// ---- backup ----
$('backupBtn').onclick = () => { $('bkText').value = JSON.stringify(S, null, 1); $('bkMsg').textContent=''; $('bkDlg').showModal(); };
$('bkClose').onclick = () => $('bkDlg').close();
$('bkCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('bkText').value); $('bkMsg').textContent = 'Copied'; }
  catch(_) { $('bkText').select(); $('bkMsg').textContent = 'Selected — press Ctrl/Cmd+C'; }
};
$('bkRestore').onclick = () => {
  try {
    const d = JSON.parse($('bkText').value);
    if (!Array.isArray(d.watchlist) || !Array.isArray(d.watched)) throw 0;
    for (const L of [d.watchlist, d.watched]) for (const f of L){ if (typeof f.t !== 'string') throw 0; f.id = f.id || uid(); }
    d.rev = (S.rev||0); S = d; S.links = S.links || []; $('bkDlg').close(); commit();
    if (!KEYS.tmdb) openSettings('Add your TMDB key to get posters, trailers and details.'); else backfill();
  } catch(_) { $('bkMsg').textContent = 'That doesn’t look like a backup from this page.'; }
};

// ---- wiring ----
document.querySelectorAll('.tab').forEach(b => b.onclick = () => { tab = b.dataset.tab; render(); window.scrollTo(0,0); });
$('q').addEventListener('input', e => { query = e.target.value; render(); });
$('sort').onchange = e => { sorts[tab] = e.target.value; if (e.target.value==='random') shuffleSeed = Math.random(); render(); };

// ---- remember where you were (tab, filters, sort, search, open rows, scroll) ----
const VIEW_KEY = PREVIEW ? 'films-preview-view-v1' : 'films-view-v1';
function saveView(){
  try {
    const P = {};
    for (const t of ['todo','done']) P[t] = {c:[...pick[t].c], g:[...pick[t].g], e:[...pick[t].e], l:[...pick[t].l]};
    localStorage.setItem(VIEW_KEY, JSON.stringify({tab, sorts, pick:P, query, pageSize, page, open:[...openIds], y: window.scrollY, ts: Date.now()}));
  } catch(e) {}
}
function restoreView(){
  query = ''; $('q').value = '';   // the browser can refill it on its own; start with an empty search
  let v = null;
  try { v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null'); } catch(e) {}
  if (!v) return null;
  if (v.tab === 'todo' || v.tab === 'done') tab = v.tab;
  if (v.sorts) for (const t of ['todo','done']) if (SORTS[t].some(o => o[0] === v.sorts[t])) sorts[t] = v.sorts[t];
  if (v.pick) for (const t of ['todo','done']) for (const g of ['c','g','e','l']) for (const k of (v.pick[t] && v.pick[t][g]) || []) pick[t][g].add(k);
  if (v.pageSize) for (const t of ['todo','done']) if (PAGE_SIZES.some(p => p[0] === v.pageSize[t])) pageSize[t] = v.pageSize[t];
  if (v.page) for (const t of ['todo','done']) if (v.page[t] > 0) page[t] = v.page[t];
  // The search box always starts empty.
  const fresh = Date.now() - (v.ts || 0) < 2 * 60 * 1000;   // just reloaded after a save
  if (fresh) for (const id of v.open || []) openIds.add(id);
  return fresh ? v.y : null;
}
// Preview label + a way to start over from the real lists
if (PREVIEW){
  const bar = document.createElement('div');
  bar.style.cssText = 'background:#f2b84b;color:#14161a;font-weight:600;text-align:center;padding:8px 12px;border-radius:10px;margin-bottom:12px;font-size:14px';
  bar.textContent = 'PREVIEW — changes here don’t touch your real lists · ';
  const reset = document.createElement('a'); reset.href = '#'; reset.textContent = 'Reset to real lists'; reset.style.color = '#14161a';
  reset.onclick = async e => {
    e.preventDefault(); if (!user) return;
    try { const real = await getDoc(doc(db, 'users', user.uid, 'data', 'films')); if (real.exists()){ await setDoc(stateRef, real.data()); adopt(JSON.parse(real.data().json)); flash('Preview reset to your real lists'); } } catch(err){ flash('Couldn’t reset — check your connection'); }
  };
  bar.appendChild(reset);
  document.querySelector('.wrap').insertBefore(bar, document.querySelector('.wrap').firstChild);
}

// ---- settings (API keys) ----
function openSettings(msg){
  $('setTmdb').value = KEYS.tmdb || ''; $('setOmdb').value = KEYS.omdb || '';
  $('setWho').textContent = user ? 'Signed in as ' + (user.email || user.displayName || 'you') : '';
  $('setMsg').textContent = msg || '';
  renderNope();
  $('setDlg').showModal();
}
function renderNope(){
  const box = $('setNope'); box.innerHTML = '';
  const list = (S.nope || []).slice().reverse();
  $('setNopeL').textContent = 'Not for me (' + list.length + ')';
  if (!list.length){ box.textContent = 'Films you mark “Not for me” in Suggest show up here.'; return; }
  for (const n of list){
    const row = el('div', {style:'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid var(--line)'},
      el('span', {text: n.t + (n.y ? ' (' + n.y + ')' : '')}),
      el('button', {class:'btn small', text:'Undo', onclick: () => { S.nope = (S.nope || []).filter(x => x.tm !== n.tm); commit(true); renderNope(); }}));
    box.appendChild(row);
  }
}
$('setBtn').onclick = () => openSettings();
$('setClose').onclick = () => $('setDlg').close();
$('setSave').onclick = async () => {
  KEYS = {tmdb: $('setTmdb').value.trim(), omdb: $('setOmdb').value.trim()};
  $('setMsg').textContent = 'Checking…';
  try {
    if (KEYS.tmdb) await tmdb('/configuration');
    await setDoc(keysRef, KEYS);
    omdbLimited = omdbBad = false; omdbCache.clear();
    $('setDlg').close(); flash('Settings saved');
    backfill();
  } catch(e){ $('setMsg').textContent = e && e.code === 'bad_key' ? 'TMDB didn’t accept that key — check it and try again.' : 'Couldn’t save — check your connection.'; }
};
$('setSignOut').onclick = async () => { $('setDlg').close(); await signOut(auth); };

// ---- sign in and start ----
const restoreY = restoreView();
pick.todo.c.add('top');   // High rated is on each time the app opens; turn it off in Filters
for (const t of ['todo','done']) pick[t].g.delete('animation');   // replaced by the two animation chips
for (const k of [...pick.done.c]) if (k !== 'tv') pick.done.c.delete(k); for (const k of [...pick.todo.c]) if (!['sug','top','art','tv'].includes(k)) pick.todo.c.delete(k);
render();
if (S.watchlist.length + S.watched.length && localStorage.getItem('films-signed-in')) hideSplash();   // saved lists: show them right away
if (restoreY) requestAnimationFrame(() => window.scrollTo(0, restoreY));
window.addEventListener('pagehide', saveView);

$('signInBtn').onclick = async () => {
  $('signMsg').textContent = '';
  try { await fbReady; } catch(e){ $('signMsg').textContent = 'Couldn’t connect. Check your connection and try again.'; return; }
  const provider = new GoogleAuthProvider();
  try { await signInWithPopup(auth, provider); }
  catch(e){
    if (e && /popup-blocked|operation-not-supported|web-storage-unsupported/.test(e.code || '')) { try { localStorage.setItem('films-redirect', '1'); await signInWithRedirect(auth, provider); return; } catch(_){} }
    if (!/popup-closed|cancelled-popup/.test((e && e.code) || '')) $('signMsg').textContent = 'Sign-in didn’t work (' + ((e && e.code) || 'error') + '). Try again.';
  }
};
fbReady.then(B => {
// Only finish a redirect sign-in if one was started (checking costs an extra load on every launch).
try { if (localStorage.getItem('films-redirect')){ localStorage.removeItem('films-redirect'); B.getRedirectResult(auth).catch(() => {}); } } catch(e) {}
B.onAuthStateChanged(auth, async u => {
  user = u;
  document.body.classList.toggle('signed-out', !u);
  // Remembered so the next launch opens straight into your lists instead of flashing the sign-in screen.
  try { u ? localStorage.setItem('films-signed-in', '1') : localStorage.removeItem('films-signed-in'); } catch(e) {}
  if (!u){ stateRef = keysRef = null; hideSplash(); return; }
  if (S.watchlist.length + S.watched.length) hideSplash();   // lists saved on this device are already on screen
  stateRef = doc(db, 'users', u.uid, 'data', PREVIEW ? 'films-preview' : 'films');
  if (PREVIEW){   // first visit to the preview: start from a copy of your real lists (the real ones are only read)
    try {
      const p = await getDoc(stateRef);
      if (!p.exists()){ const real = await getDoc(doc(db, 'users', u.uid, 'data', 'films')); if (real.exists()) await setDoc(stateRef, real.data()); }
    } catch(e) {}
  }
  keysRef = doc(db, 'users', u.uid, 'data', 'keys');
  flash('Loading…');
  try {
    const [remote, ks] = await Promise.all([loadRemote(), getDoc(keysRef)]);
    if (ks.exists()) KEYS = Object.assign({tmdb: '', omdb: ''}, ks.data());
    if (remote && (remote.rev || 0) >= (S.rev || 0)) adopt(remote);
    else if (S.watchlist.length + S.watched.length) commit(true);   // this device has newer changes: send them up
    flash('');
    if (!remote && !(S.watchlist.length + S.watched.length)){
      $('bkText').value = ''; $('bkMsg').textContent = 'Paste the backup from your old Films page here, then press Restore.'; $('bkDlg').showModal();
    } else if (!KEYS.tmdb) openSettings('Add your TMDB key to get posters, trailers and details.');
    else backfill();
  } catch(e){ flash('Couldn’t load your lists — check your connection.'); }
  hideSplash();
});
}).catch(() => { flash('Couldn’t connect — showing the lists saved on this device.'); hideSplash(); });
// Coming back to the app: pick up changes made on another device.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !stateRef || document.querySelector('dialog[open]')) return;
  try { const r = await loadRemote(); if (r && (r.rev || 0) > (S.rev || 0)) adopt(r); } catch(e) {}
});
