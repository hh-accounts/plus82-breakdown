'use strict';

/* ============================================================
   BREAKDOWN — script breakdown & draft scheduling tool
   Vanilla JS, no build step. Data persists to localStorage.
   ============================================================ */

// ---------- departments ----------
const CATS = [
  { key:'cast',    label:'Cast',                 color:'#E5484D', ph:'Add cast member…' },
  { key:'extras',  label:'Extras / Background',  color:'#46A758', ph:'Add extras…' },
  { key:'props',   label:'Props',                color:'#8E4EC6', ph:'Add prop…' },
  { key:'set',     label:'Set Notes / Dressing', color:'#12A594', ph:'Add set note…' },
  { key:'costume', label:'Costume',              color:'#0090FF', ph:'Add costume…' },
  { key:'hmu',     label:'Hair & Make-up',       color:'#D6409F', ph:'Add H&MU…' },
  { key:'stunts',  label:'Stunts',               color:'#F76B15', ph:'Add stunt…' },
  { key:'sfx',     label:'Special Effects',      color:'#3E63DD', ph:'Add SFX…' },
  { key:'vfx',     label:'Visual Effects',       color:'#00A2C7', ph:'Add VFX…' },
  { key:'sound',   label:'Music / Sound',        color:'#AD7F58', ph:'Add music/sound…' },
  { key:'labour',  label:'Additional Labour',    color:'#7E8694', ph:'Add labour note…' },
  { key:'permits', label:'Permits & Licences',   color:'#B58900', ph:'Add permit note…' },
];
const CAT_BY_KEY = Object.fromEntries(CATS.map(c => [c.key, c]));
const catColor = k => CAT_BY_KEY[k]?.color || '#999';
const catLabel = k => CAT_BY_KEY[k]?.label || k;

// strip board colours (classic): EXT day yellow / INT day white / EXT night green / INT night blue
function stripColor(scene){
  const ext = scene.intExt.includes('EXT');
  if (scene.dayNight === 'NIGHT') return ext ? '#7BC88D' : '#8FB7E8';
  return ext ? '#F5D976' : '#F0F0EC';
}

// ---------- state ----------
const LS_KEY = 'banmal-breakdown-v2';
const LS_KEY_V1 = 'banmal-breakdown-v1';
let state = {
  projects: [],
  currentId: null,
  selectedSceneId: null,
  activeTab: 'projects',
  schedule: null,
  viewingVersionId: null, // saved schedule version on screen (null = live draft)
  get project(){ return this.projects.find(p => p.id === this.currentId) || null; }
};
let pendingTag = null; // {sceneId, text} while tag menu open

const uid = () => Math.random().toString(36).slice(2, 10);

function save(){
  try { localStorage.setItem(LS_KEY, JSON.stringify({ projects: state.projects, currentId: state.currentId })); } catch(e) {}
}
// bump the current project's "last edited" stamp, then persist
function touch(){
  const p = state.project;
  if (p) p.updated = Date.now();
  save();
}
function load(){
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw){
      const data = JSON.parse(raw);
      state.projects = data.projects || [];
      state.currentId = data.currentId || null;
      if (state.currentId && !state.project) state.currentId = null;
      return;
    }
    // migrate single-project v1 storage
    const v1 = localStorage.getItem(LS_KEY_V1);
    if (v1){
      const proj = JSON.parse(v1).project;
      if (proj && proj.scenes){
        proj.id = uid();
        proj.created = proj.updated = Date.now();
        state.projects = [proj];
        save();
      }
    }
  } catch(e) {}
}

// ---------- project manager ----------
function addProject(proj){
  proj.id = uid();
  proj.created = proj.updated = Date.now();
  state.projects.push(proj);
  openProject(proj.id);
}
function openProject(id){
  state.currentId = id;
  state.selectedSceneId = state.project?.scenes[0]?.id || null;
  state.viewingVersionId = null;
  save();
  setTab('breakdown');
  renderAll();
}
function closeProject(){
  state.currentId = null;
  state.viewingVersionId = null;
  save();
  setTab('projects');
  renderAll();
}

// ---------- helpers ----------
function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escapeRe(s){ return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function formatEighths(e){
  const pages = Math.floor(e / 8), rem = e % 8;
  if (!pages && !rem) return '0 pgs';
  return `${pages ? pages + ' ' : ''}${rem ? rem + '/8 ' : ''}pgs`;
}

// ---------- PDF text extraction ----------
// rebuilds lines from pdf.js text items by grouping on Y position,
// so scene headings and dialogue cues land on their own lines
async function pdfToText(buf){
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/vendor/pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++){
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items){
      if (!it.str) continue;
      const y = it.transform[5], x = it.transform[4];
      let row = rows.find(r => Math.abs(r.y - y) <= 2.5);
      if (!row){ row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, w: it.width || 0, str: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows){
      r.items.sort((a, b) => a.x - b.x);
      let line = '', endX = null;
      for (const it of r.items){
        if (endX !== null && it.x - endX > 1.5 && !line.endsWith(' ') && !it.str.startsWith(' ')) line += ' ';
        line += it.str;
        endX = it.x + it.w;
      }
      out.push(line.trimEnd());
    }
    out.push('');
  }
  return out.join('\n');
}

// ---------- parsing ----------
const HEADING_RE = /^\s*(?:(\d+[A-Z]?)[.)]\s+)?(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\/E\.?|INT\.?|EXT\.?)\s+(.+?)\s*$/;
const TOD_RE = /\b(DAY|NIGHT|MORNING|EVENING|AFTERNOON|DAWN|DUSK|SUNSET|SUNRISE|MIDNIGHT|NOON|MAGIC HOUR|LATER|CONTINUOUS|SAME TIME|SAME)\b/i;

function matchHeading(line){
  const t = line.trim();
  if (!/^(?:\d+[A-Z]?[.)]\s+)?(INT|EXT|I\/E)/.test(t)) return null; // require uppercase INT/EXT
  const m = t.match(HEADING_RE);
  if (!m) return null;
  return { num: m[1] || null, intExt: m[2].replace(/\./g,'').replace(/\s/g,'').toUpperCase(), rest: m[3] };
}

function isTransition(t){
  return /:$/.test(t) || /\b(FADE (IN|OUT|TO)|CUT TO|DISSOLVE|SMASH (CUT|TO)|MATCH CUT|WIPE|END (OF )?(MONTAGE|FLASHBACK))\b/i.test(t);
}

const STOP_CUES = new Set([
  'FADE IN','FADE OUT','THE END','TITLE','SUPER','CHYRON','CONTINUED','OMITTED','INTERCUT',
  'MONTAGE','LATER','BEAT','ANGLE','ANGLE ON','CLOSE','CLOSE ON','POV','INSERT','BACK TO SCENE',
  'DREAM SEQUENCE','FLASHBACK','END FLASHBACK','SERIES OF SHOTS','DRONE SHOT','A','THE'
]);

function parseScript(raw, title){
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const scenes = [];
  let cur = null;

  for (const line of lines){
    const h = matchHeading(line);
    if (h){
      cur = { id: uid(), parsedNum: h.num, intExt: h.intExt, rest: h.rest, lines: [], items: [], notes: {} };
      scenes.push(cur);
    } else if (cur){
      cur.lines.push(line);
    }
  }

  let prevDN = 'DAY';
  scenes.forEach((s, i) => {
    s.idx = i;
    s.number = s.parsedNum || String(i + 1);

    // split "LOCATION - TIME"
    const parts = s.rest.split(/\s+[-–—]+\s+/);
    let tod = '', locParts = parts;
    for (let p = parts.length - 1; p >= 0; p--){
      if (TOD_RE.test(parts[p])){ tod = parts.slice(p).join(' - '); locParts = parts.slice(0, p); break; }
    }
    s.location = (locParts.join(' - ') || s.rest).toUpperCase().replace(/[.,;]+$/,'').trim();
    s.tod = tod.toUpperCase() || 'DAY';

    if (/NIGHT|DUSK|EVENING|SUNSET|MIDNIGHT/i.test(s.tod)) s.dayNight = 'NIGHT';
    else if (/DAY|DAWN|MORNING|AFTERNOON|NOON|SUNRISE/i.test(s.tod)) s.dayNight = 'DAY';
    else s.dayNight = prevDN; // CONTINUOUS / LATER / SAME
    prevDN = s.dayNight;

    // trim blank edges of body
    while (s.lines.length && !s.lines[0].trim()) s.lines.shift();
    while (s.lines.length && !s.lines[s.lines.length-1].trim()) s.lines.pop();
    s.body = s.lines.join('\n');

    s.eighths = Math.max(1, Math.round((s.lines.length + 1) / 55 * 8));

    // synopsis: first action line
    s.synopsis = '';
    for (const l of s.lines){
      const t = l.trim();
      if (t && !isTransition(t) && !(t === t.toUpperCase() && t.length <= 35)){
        s.synopsis = t.length > 130 ? t.slice(0, 127) + '…' : t;
        break;
      }
    }
    delete s.lines; delete s.rest; delete s.parsedNum;

    detectCast(s);
    autoKeywords(s);
    deriveRules(s);
  });

  return { title: title || 'Untitled project', scenes, castOrder: [] };
}

function detectCast(scene){
  const lines = scene.body.split('\n');
  for (let i = 0; i < lines.length; i++){
    const t = lines[i].trim();
    if (!t || t.length > 35 || isTransition(t)) continue;
    if (!/^[A-Z][A-Z0-9 .,'’\-()/#]*$/.test(t)) continue;
    // next non-empty line must exist and be dialogue-ish
    let next = '';
    for (let j = i + 1; j < lines.length; j++){ if (lines[j].trim()){ next = lines[j].trim(); break; } }
    if (!next || matchHeading(next) || isTransition(next)) continue;
    let name = t.replace(/\(.*?\)/g, '').trim().replace(/\s+/g, ' ');
    if (!name || STOP_CUES.has(name) || name.split(' ').length > 3) continue;
    if (!scene.items.some(it => it.cat === 'cast' && it.label === name)){
      scene.items.push({ id: uid(), cat:'cast', label:name, text:name, auto:true, reason:'Speaking character (dialogue cue)' });
    }
  }
}

// ---------- auto-detect keyword engine ----------
// each entry: [regex, label-or-fn]
const KW = {
  extras: [
    [/\bcrowd(?:s|ed)?\b/i, 'Crowd'],
    [/\b(?:onlookers|passers[- ]?by|pedestrians|bystanders)\b/i, 'Pedestrians / passers-by'],
    [/\b(?:patrons|punters|drinkers|regulars)\b/i, 'Pub / bar patrons'],
    [/\b(?:customers|shoppers)\b/i, 'Customers / shoppers'],
    [/\b(?:diners|waiters?|waitress(?:es)?|bar ?staff|bartender)\b/i, 'Bar / restaurant staff & diners'],
    [/\b(?:commuters|passengers)\b/i, 'Commuters / passengers'],
    [/\b(?:party ?goers|party guests|revellers|dancers)\b/i, 'Party guests'],
    [/\b(?:students|schoolchildren|pupils)\b/i, 'Students'],
    [/\b(?:nurses|doctors|hospital staff|orderlies)\b/i, 'Hospital staff (extras)'],
    [/\b(?:police officers|cops|paramedics|firefighters|heavies|bodyguards|henchmen)\b/i, 'Uniformed / heavy extras'],
    [/\b(?:protesters|marchers)\b/i, 'Protesters'],
    [/\b(?:band|musicians|busker)\b/i, 'Musicians (on camera)'],
    [/\b(?:villagers|locals|neighbours|neighbors)\b/i, 'Locals'],
    [/\b(?:audience|spectators)\b/i, 'Audience'],
    [/\b(?:landlord|landlady|barman|barmaid)\b/i, m => 'Silent bit: ' + m.toLowerCase()],
  ],
  props: [
    [/\b(?:hand)?guns?\b|\bpistol|\brevolver|\brifle|\bshotgun|\bfirearm/i, 'Firearm (replica — armourer required)'],
    [/\bknife|\bblade|\bmachete/i, 'Knife / blade (rubber dupe for action)'],
    [/\b(?:mobile|cell ?phone|phone|iphone|smartphone)\b/i, 'Phone'],
    [/\b(?:laptop|computer|tablet|ipad)\b/i, 'Laptop / device'],
    [/\b(?:letter|envelope|documents?|contract)\b/i, 'Letter / documents'],
    [/\b(?:photo(?:graph)?s?|polaroid)\b/i, 'Photograph'],
    [/\b(?:suitcase|holdall|duffel|backpack|rucksack|handbag)\b/i, 'Bag / case'],
    [/\b(?:cigarette|lighter|vape)\b/i, 'Cigarette / lighter (check venue smoking rules)'],
    [/\b(?:cash|banknotes|wad of)\b/i, 'Prop cash (legal repro rules)'],
    [/\b(?:beer|pints?|wine|whisky|whiskey|vodka|soju|cocktail)\b/i, 'Drinks (non-alcoholic substitutes)'],
    [/\b(?:coffee|tea|mugs?)\b/i, 'Hot drinks'],
    [/\b(?:breakfast|dinner|lunch(?:box)?|meal|cereal|toast|sandwich)\b/i, 'Food / meal (continuity portions)'],
    [/\bcar keys|\bkeys\b/i, 'Keys'],
    [/\bumbrella\b/i, 'Umbrella'],
    [/\b(?:newspaper|magazine)\b/i, 'Newspaper / magazine'],
    [/\b(?:necklace|bracelet|wristwatch)\b/i, 'Jewellery / watch'],
    [/\b(?:guitar|piano|violin|drums|keyboard)\b/i, 'Musical instrument'],
    [/\b(?:radio|record player|turntable|jukebox|speaker)\b/i, 'Radio / playback device'],
    [/\b(?:car|taxi|cab|van|truck|lorry|bus|motorbike|motorcycle|scooter|bicycle)\b/i, m => 'Vehicle: ' + m.toLowerCase()],
    [/\b(?:bandage|first aid|plasters?)\b/i, 'First aid / bandages'],
  ],
  set: [
    [/\b(?:neon|signage|sign reads|posters?)\b/i, 'Signage / graphics (clearances needed)'],
    [/\b(?:christmas|fairy lights|decorations)\b/i, 'Seasonal dressing'],
    [/\bgraffiti\b/i, 'Graffiti (design + clearance)'],
    [/\b(?:smashed|broken (?:window|glass)|debris|wreckage)\b/i, 'Damaged dressing — strike & reset between takes'],
    [/\b(?:candles?|practical lamps?)\b/i, 'Practicals (candles = naked flame check)'],
    [/\b(?:drawings|fridge magnets|photos on the wall)\b/i, 'Personal dressing (artwork clearance)'],
  ],
  costume: [
    [/\buniforms?\b/i, 'Uniform'],
    [/\b(?:wedding dress|gown|tuxedo|suit and tie)\b/i, 'Formalwear'],
    [/\b(?:pyjamas|pajamas|dressing gown|bathrobe)\b/i, 'Nightwear'],
    [/\b(?:soaked|drenched|dripping wet)\b/i, 'Wet costume — duplicates + drying station'],
    [/\b(?:torn|ripped|bloodied|muddy) (?:jacket|shirt|clothes|coat|dress|suit)\b/i, m => 'Distressed costume: ' + m.toLowerCase() + ' (duplicates for continuity)'],
    [/\b(?:mask|balaclava)\b/i, 'Mask / face covering'],
  ],
  hmu: [
    [/\b(?:blood|blee?ding|bloodied)\b/i, 'Blood FX make-up (duplicates + clean-up time)'],
    [/\b(?:bruised?|black eye|swollen)\b/i, 'Bruise make-up (continuity stages)'],
    [/\b(?:scars?|stitches)\b/i, 'Scar / prosthetic'],
    [/\btattoos?\b/i, 'Tattoo (apply or cover)'],
    [/\bsweat(?:y|ing)?\b/i, 'Sweat FX'],
    [/\b(?:tears|cries|crying|sobs|weeps)\b/i, 'Tear stick — allow emotional reset time'],
    [/\b(?:grimy?|mud(?:dy)?|dusty)\b/i, 'Dirt-down'],
    [/\b(?:wound|gash|injur(?:y|ed|ies))\b/i, 'Wound prosthetic'],
  ],
  stunts: [
    [/\b(?:fight|fistfight|brawl|scuffle)\b/i, 'Fight choreography'],
    [/\b(?:punch(?:es|ed)?|swings at|headbutt)\b/i, 'Punch / impact'],
    [/\bkick(?:s|ed)\b/i, 'Kick'],
    [/\b(?:falls?(?: against| to| from)?|collapses|tumbles|thrown (?:to|against))\b/i, 'Fall / body hit (pads, crash mats)'],
    [/\b(?:crash(?:es)?|collision|swerves?|slams? on the brakes|screech(?:es|ing)? to)\b/i, 'Vehicle action (precision driver)'],
    [/\b(?:chases?|pursuit|sprints? after)\b/i, 'Chase sequence'],
    [/\b(?:leaps?|jumps? (?:from|off|over)|vaults)\b/i, 'Jump / vault'],
    [/\b(?:tackles?|wrestles?|grapples?|struggles?)\b/i, 'Grapple / struggle'],
    [/\bstunt\b/i, 'Scripted stunt'],
  ],
  sfx: [
    [/\b(?:explosion|explodes|blast)\b/i, 'Explosion (licensed pyrotechnician)'],
    [/\b(?:flames|burning|ablaze|on fire)\b/i, 'Fire FX (fire officer standby)'],
    [/\b(?:smokes?|haze)\b/i, 'Smoke / haze (isolate alarms, ventilation)'],
    [/\b(?:rain(?:ing|s)?|downpour|drizzle)\b/i, 'Rain rig (water supply, towels, wet gear)'],
    [/\b(?:snow(?:ing)?|blizzard)\b/i, 'Snow FX'],
    [/\b(?:fog|mist)\b/i, 'Fog / mist'],
    [/\bsparks?\b/i, 'Sparks'],
    [/\bsteam\b/i, 'Steam'],
    [/\b(?:shatters?|smashes? (?:through |a |the )?(?:window|glass)|breakaway)\b/i, 'Breakaway glass'],
    [/\b(?:gunshot|gunfire|muzzle flash|squib)\b/i, 'Gunfire effect (blanks/squib vs VFX decision)'],
    [/\b(?:wind (?:whips|howls)|gale)\b/i, 'Wind machine'],
  ],
  vfx: [
    [/\b(?:green ?screen|blue ?screen|chroma)\b/i, 'Green screen comp'],
    [/\b(?:cgi|vfx|composite)\b/i, 'Scripted VFX'],
    [/\bmuzzle flash\b/i, 'Muzzle flash (VFX option — safer than blanks)'],
    [/\b(?:screen (?:shows|displays)|on (?:the|his|her) (?:phone|laptop) screen)\b/i, 'Screen insert / comp'],
    [/\b(?:vanish(?:es)?|disappears|materiali[sz]es)\b/i, 'Appear / disappear effect'],
    [/\b(?:hologram|ghostly?|apparition)\b/i, 'Supernatural element'],
    [/\b(?:set extension|matte painting)\b/i, 'Set extension'],
    [/\bsky replacement\b/i, 'Sky replacement'],
  ],
  sound: [
    [/\b(?:music|song|melody|tune)\b/i, 'Music cue (sync licence if commercial track)'],
    [/\b(?:sings?|singing|hums)\b/i, 'On-camera vocal (playback or live record)'],
    [/\b(?:band|busker|musicians)\b/i, 'Live music on camera (playback + licensing)'],
    [/\b(?:radio|jukebox|record player)\b/i, 'Diegetic playback (licence the track)'],
    [/\b(?:phone (?:rings|buzzes)|ringtone)\b/i, 'Phone ring (post or playback)'],
    [/\bsirens?\b/i, 'Siren (add in post)'],
    [/\bthunder\b/i, 'Thunder (post)'],
    [/\b(?:gunshots?|gunfire)\b/i, 'Gunshot SFX (post)'],
    [/\bcrowd (?:noise|roars?|chants?)\b/i, 'Crowd walla'],
    [/\b(?:kettle|toaster|alarm)\b/i, 'Practical sound source (wild track)'],
  ],
  labour: [
    [/\b(?:crane|jib)\b/i, 'Crane / jib operator'],
    [/\b(?:underwater|dive)\b/i, 'Dive / water safety team'],
    [/\b(?:scaffold(?:ing)?|rigging)\b/i, 'Rigging crew'],
  ],
  permits: [
    [/\bdrone\b/i, 'Drone — CAA-compliant operator + landowner permission'],
    [/\b(?:train|railway|station platform|tube|underground)\b/i, 'Rail property — Network Rail / TfL filming permission'],
    [/\b(?:park|beach|riverside|canal|towpath|river)\b/i, 'Public open space — local authority film permit'],
    [/\b(?:street|road|pavement|crossing|junction|alleyway)\b/i, 'Street filming — council notification, possible traffic management'],
    [/\bschool\b/i, 'School location — safeguarding + DBS checks'],
    [/\b(?:hospital|police station|courtroom)\b/i, 'Institutional location — special permission'],
    [/\b(?:airport|airfield)\b/i, 'Airport — airside permissions'],
  ],
};

function autoKeywords(scene){
  const hay = scene.body;
  for (const [cat, list] of Object.entries(KW)){
    for (const [re, lab] of list){
      const m = hay.match(re);
      if (!m) continue;
      const label = typeof lab === 'function' ? lab(m[0]) : lab;
      if (scene.items.some(it => it.cat === cat && it.label === label)) continue;
      scene.items.push({ id: uid(), cat, label, text: m[0], auto: true, reason: 'Auto-detected in scene text: "' + m[0] + '"' });
    }
  }
}

// rules engine: anticipate knock-on requirements from what was detected
function deriveRules(scene){
  const has = (cat, re) => scene.items.some(it => it.cat === cat && (!re || re.test(it.label)));
  const add = (cat, label, reason) => {
    if (!scene.items.some(it => it.cat === cat && it.label === label))
      scene.items.push({ id: uid(), cat, label, text: null, auto: true, reason });
  };

  if (has('stunts')){
    add('labour', 'Stunt coordinator + rehearsal & safety briefing', 'Stunt action in scene');
    add('hmu', 'Action continuity (sweat / dirt / injuries)', 'Stunt action in scene');
  }
  if (has('sfx', /^(?:Fire FX|Explosion)/i)){
    add('labour', 'SFX supervisor + fire safety officer', 'Fire / pyro in scene');
    add('permits', 'Notify local fire authority / venue fire officer', 'Fire / pyro in scene');
  }
  if (has('sfx', /Rain|Snow/i)){
    add('labour', 'SFX crew for rain / snow rig', 'Weather FX in scene');
    add('costume', 'Costume duplicates + drying for wet work', 'Weather FX in scene');
  }
  if (has('props', /Firearm/i)){
    add('labour', 'Armourer on set for all firearm work', 'Firearm prop');
    add('permits', 'Police notification — firearms on location', 'Firearm prop');
    add('sound', 'Decide blanks vs post gunshots before shoot day', 'Firearm prop');
  }
  const animal = scene.body.match(/\b(dog|terrier|puppy|cat|kitten|horse|pony|pigeon|rabbit|swan|parrot|snake)\b/i);
  if (animal){
    add('extras', 'Animal performer: ' + animal[0].toLowerCase(), 'Animal in scene');
    add('labour', 'Animal handler / wrangler', 'Animal in scene');
    add('permits', 'Performing animal welfare compliance', 'Animal in scene');
  }
  const minor = /\((?:[3-9]|1[0-5])\)/.test(scene.body) || /\b(?:child|children|kids?|toddler|baby|schoolboy|schoolgirl)\b/i.test(scene.body);
  if (minor){
    add('labour', 'Licensed chaperone (+ tutor in term time)', 'Possible minor in cast — verify ages');
    add('permits', 'Child performance licence (local authority)', 'Possible minor in cast — verify ages');
  }
  if (scene.intExt.includes('EXT') && scene.dayNight === 'NIGHT'){
    add('labour', 'Night lighting package + genny operator', 'Night exterior');
    add('permits', 'Night working — resident notification / noise limits', 'Night exterior');
  }
  if (has('vfx')){
    add('labour', 'VFX supervision — clean plates / tracking markers', 'VFX element in scene');
  }
  if (has('extras')){
    add('labour', 'Extras casting + crowd marshal ADs', 'Background artists required');
  }
  const moving = /\(MOVING\)|\b(?:drives|driving|pulls (?:out|away|up))\b/i.test(scene.location + ' ' + scene.body);
  if (moving && has('props', /Vehicle/i)){
    add('labour', 'Precision driver / low-loader or tracking vehicle', 'Moving vehicle shots');
    add('permits', 'Moving vehicle filming — road permission / low-loader licence', 'Moving vehicle shots');
  }
  if (has('sound', /Live music|playback/i)){
    add('labour', 'Playback operator', 'On-camera music');
  }
  if (/\b(river|lake|sea|ocean|harbour|canal|pool)\b/i.test(scene.body) && scene.intExt.includes('EXT')){
    add('labour', 'Water safety cover (work near open water)', 'Scene set near water');
  }
}

// ---------- mutations ----------
function addItem(sceneId, cat, text){
  const s = state.project.scenes.find(x => x.id === sceneId);
  if (!s || !text) return;
  const label = text.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!label) return;
  if (s.items.some(it => it.cat === cat && it.label.toLowerCase() === label.toLowerCase())) return;
  s.items.push({ id: uid(), cat, label, text: label, auto: false });
  touch(); renderAll();
}
function removeItem(sceneId, itemId){
  const s = state.project.scenes.find(x => x.id === sceneId);
  if (!s) return;
  s.items = s.items.filter(it => it.id !== itemId);
  touch(); renderAll();
}

// ---------- cast numbering (one-liner style) ----------
function castIndex(){
  const freq = new Map();
  for (const s of state.project.scenes)
    for (const it of s.items)
      if (it.cat === 'cast' && it.text) freq.set(it.label, (freq.get(it.label) || 0) + 1);
  const names = [...freq.keys()].sort((a, b) => freq.get(b) - freq.get(a) || a.localeCompare(b));
  return new Map(names.map((n, i) => [n, i + 1]));
}

// ---------- highlighting ----------
function highlightBody(scene){
  const items = scene.items.filter(it => it.text);
  const matches = [];
  for (const it of [...items].sort((a, b) => b.text.length - a.text.length)){
    const re = new RegExp(escapeRe(it.text), 'gi');
    let m;
    // mark only the first mention per scene (breakdown convention) —
    // skip past occurrences already claimed by a longer overlapping tag
    while ((m = re.exec(scene.body))){
      const s = m.index, e = s + m[0].length;
      if (!matches.some(x => s < x.e && e > x.s)){ matches.push({ s, e, it }); break; }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  matches.sort((a, b) => a.s - b.s);
  let out = '', pos = 0;
  for (const x of matches){
    out += escapeHtml(scene.body.slice(pos, x.s));
    out += `<mark class="hl" data-item="${x.it.id}" data-cat="${x.it.cat}" style="--hl:${catColor(x.it.cat)}" title="${escapeHtml(catLabel(x.it.cat))}: ${escapeHtml(x.it.label)}">${escapeHtml(scene.body.slice(x.s, x.e))}</mark>`;
    pos = x.e;
  }
  out += escapeHtml(scene.body.slice(pos));
  return out;
}

// ---------- rendering ----------
const $ = sel => document.querySelector(sel);

function renderAll(){
  document.body.classList.toggle('home', !state.project);
  if (!state.project){ renderProjects(); return; }
  renderSidebar();
  renderScript();
  renderPanel();
  renderSheets();
  renderElements();
  if (state.activeTab === 'schedule') renderSchedule();
  if (state.activeTab === 'funding') renderFunding();
  $('#projectTitle').value = state.project.title;
}

function renderProjects(){
  const grid = $('#projectsGrid');
  const fmtDate = ts => new Date(ts || Date.now()).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
  grid.innerHTML = state.projects.map(p => {
    const e8 = p.scenes.reduce((a, s) => a + s.eighths, 0);
    return `
    <div class="proj-card paper" data-open="${p.id}">
      <div class="proj-title">${escapeHtml(p.title || 'Untitled')}</div>
      <div class="proj-sub">script breakdown</div>
      <div class="proj-meta">${p.scenes.length} scenes &middot; ${formatEighths(e8)}<br>last edited ${fmtDate(p.updated || p.created)}</div>
      <div class="proj-actions">
        <button data-dup="${p.id}">Duplicate</button>
        <button data-del="${p.id}">Delete</button>
      </div>
    </div>`;
  }).join('') + `
    <div class="proj-card new" id="cardNew">
      <div class="plus">+</div>
      <div>New project</div>
      <div class="proj-meta">Import or paste a script</div>
    </div>`;
}

function renderSidebar(){
  const list = $('#sceneList');
  const p = state.project;
  $('#sceneCount').textContent = p ? `(${p.scenes.length})` : '';
  if (!p){ list.innerHTML = '<div class="legend-row">No script loaded.</div>'; }
  else {
    list.innerHTML = p.scenes.map(s => `
      <div class="strip ${s.id === state.selectedSceneId ? 'active' : ''}" data-scene="${s.id}">
        <span class="no">${escapeHtml(s.number)}</span>
        <span class="slug">${escapeHtml(s.location)}</span>
        <span class="dn" style="background:${stripColor(s)}">${s.intExt.includes('EXT') ? 'E' : 'I'}/${s.dayNight === 'NIGHT' ? 'N' : 'D'}</span>
      </div>`).join('');
  }
  $('#legend').innerHTML = CATS.map(c =>
    `<div class="legend-row"><span class="dot" style="background:${c.color}"></span>${c.label}</div>`).join('');
}

function renderScript(){
  const pane = $('#scriptPane');
  const scroll = pane.scrollTop;
  const view = $('#scriptView');
  if (!state.project){ view.innerHTML = ''; return; }
  view.innerHTML = state.project.scenes.map(s => `
    <div class="scene-block ${s.id === state.selectedSceneId ? 'active' : ''}" id="scene-${s.id}">
      <div class="scene-heading" data-scene="${s.id}">
        <span class="no">${escapeHtml(s.number)}</span>
        <span>${escapeHtml(s.intExt)}. ${escapeHtml(s.location)} — ${escapeHtml(s.tod)}</span>
        <span class="meta">${formatEighths(s.eighths)} · ${s.items.length} elements</span>
      </div>
      <div class="scene-body" data-scene="${s.id}">${highlightBody(s)}</div>
    </div>`).join('');
  pane.scrollTop = scroll;
}

function renderPanel(){
  const el = $('#panel');
  const p = state.project;
  if (!p){ el.innerHTML = ''; return; }
  const s = p.scenes.find(x => x.id === state.selectedSceneId) || p.scenes[0];
  if (!s){ el.innerHTML = ''; return; }
  state.selectedSceneId = s.id;

  el.innerHTML = `
    <div class="panel-head">
      <div class="scene-no">SCENE ${escapeHtml(s.number)} · ${formatEighths(s.eighths)}</div>
      <div class="slug">${escapeHtml(s.intExt)}. ${escapeHtml(s.location)} — ${escapeHtml(s.tod)}</div>
      <div class="hint">Select text in the script to tag it. ⚡ = auto-detected (hover for why). Click a chip to find it in the script.</div>
    </div>
    ${CATS.map(c => {
      const items = s.items.filter(it => it.cat === c.key);
      return `
      <div class="cat-sec" style="--c:${c.color}">
        <div class="cat-head"><span class="dot"></span>${c.label}<span class="count">${items.length || ''}</span></div>
        <div class="chips">${items.map(it => `
          <span class="chip" data-item="${it.id}" style="--c:${c.color}">
            ${escapeHtml(it.label)}
            ${it.auto ? `<span class="auto" title="${escapeHtml(it.reason || 'Auto-detected')}">⚡</span>` : ''}
            <button class="x" data-del="${it.id}" title="Remove">×</button>
          </span>`).join('')}</div>
        <div class="addrow">
          <input placeholder="${c.ph}" data-cat="${c.key}">
          <button data-add="${c.key}">+</button>
        </div>
        <textarea class="cat-notes" data-notes="${c.key}" placeholder="Notes…">${escapeHtml(s.notes[c.key] || '')}</textarea>
      </div>`;
    }).join('')}`;
}

function renderSheets(){
  const el = $('#sheets');
  const p = state.project;
  if (!p){ el.innerHTML = '<div class="welcome">Import a script first.</div>'; return; }
  const ci = castIndex();
  el.innerHTML = `<h2 style="max-width:980px">${escapeHtml(p.title)} — Breakdown Sheets</h2>` +
    p.scenes.map(s => `
    <div class="sheet">
      <div class="sheet-head">
        <div class="sheet-top">
          <span class="sheet-no">SCENE ${escapeHtml(s.number)}</span>
          <span class="sheet-slug">${escapeHtml(s.intExt)}. ${escapeHtml(s.location)} — ${escapeHtml(s.tod)}</span>
          <span class="sheet-meta">${formatEighths(s.eighths)} · ${s.intExt} · ${s.dayNight}</span>
        </div>
        ${s.synopsis ? `<div class="sheet-syn">${escapeHtml(s.synopsis)}</div>` : ''}
      </div>
      <div class="sheet-grid">
        ${CATS.map(c => {
          const items = s.items.filter(it => it.cat === c.key);
          const notes = s.notes[c.key];
          return `
          <div class="sheet-cat" style="--c:${c.color}">
            <h4>${c.label.toUpperCase()}</h4>
            ${items.length ? `<ul>${items.map(it =>
              `<li>${c.key === 'cast' && ci.has(it.label) ? ci.get(it.label) + '. ' : ''}${escapeHtml(it.label)}</li>`).join('')}</ul>` : ''}
            ${notes ? `<p class="notes">${escapeHtml(notes)}</p>` : ''}
            ${!items.length && !notes ? '<span class="empty">—</span>' : ''}
          </div>`;
        }).join('')}
      </div>
    </div>`).join('');
}

function renderElements(){
  const el = $('#elements');
  const p = state.project;
  if (!p){ el.innerHTML = '<div class="welcome">Import a script first.</div>'; return; }
  el.innerHTML = `<h2 style="max-width:980px">${escapeHtml(p.title)} — Department Element Reports</h2>` +
    CATS.map(c => {
      const map = new Map();
      for (const s of p.scenes)
        for (const it of s.items)
          if (it.cat === c.key){
            if (!map.has(it.label)) map.set(it.label, []);
            map.get(it.label).push(s.number);
          }
      if (!map.size) return '';
      return `
      <div class="elem-sec" style="--c:${c.color}">
        <h3><span class="dot"></span>${c.label}</h3>
        <table class="elems">
          <tr><th>Element</th><th>Scenes</th><th>Count</th></tr>
          ${[...map.entries()].sort((a, b) => b[1].length - a[1].length).map(([label, scenes]) =>
            `<tr><td>${escapeHtml(label)}</td><td class="scenes">Sc ${scenes.join(', ')}</td><td>${scenes.length}</td></tr>`).join('')}
        </table>
      </div>`;
    }).join('');
}

// ---------- scheduler ----------
function weightedEighths(s){
  let f = 1;
  if (s.items.some(it => it.cat === 'stunts')) f += 0.6;
  if (s.items.some(it => it.cat === 'sfx')) f += 0.5;
  if (s.items.some(it => it.cat === 'vfx')) f += 0.3;
  if (s.items.some(it => it.cat === 'extras')) f += 0.2;
  return s.eighths * Math.min(f, 2.5);
}
const castOf = s => s.items.filter(it => it.cat === 'cast').map(it => it.label);

// per-project scheduler settings (mode + values survive reloads)
function scheduleParams(){
  const p = state.project;
  if (!p.schedParams) p.schedParams = { mode: 'pages', pagesPerDay: 4, shootDays: 10 };
  return p.schedParams;
}

function generateSchedule(){
  const p = state.project;
  if (!p) return null;
  const sp = scheduleParams();
  if (sp.mode === 'days'){
    const want = Math.max(1, Math.round(sp.shootDays) || 10);
    // day count only shrinks as the daily target grows — binary search the
    // smallest target (in eighths) that fits the script into the wanted days
    const total = p.scenes.reduce((a, s) => a + weightedEighths(s), 0);
    let lo = 2, hi = Math.max(8, Math.ceil(total));
    while (lo < hi){
      const mid = (lo + hi) >> 1;
      if (packSchedule(mid).days.length <= want) hi = mid; else lo = mid + 1;
    }
    const sched = packSchedule(lo);
    sched.mode = 'days'; sched.wantDays = want;
    return sched;
  }
  const sched = packSchedule((parseFloat(sp.pagesPerDay) || 4) * 8);
  sched.mode = 'pages';
  return sched;
}

function packSchedule(target){
  const p = state.project;
  // group sub-locations of one site together ("WAREHOUSE" + "WAREHOUSE YARD")
  const uniqueLocs = [...new Set(p.scenes.map(s => s.location))].sort((a, b) => a.length - b.length);
  const groupKey = {};
  for (const loc of uniqueLocs){
    const base = Object.values(groupKey).find(k => loc === k || loc.startsWith(k + ' '));
    groupKey[loc] = base || loc;
  }
  const locMap = new Map(), firstIdx = new Map();
  p.scenes.forEach(s => {
    const key = groupKey[s.location];
    if (!locMap.has(key)){ locMap.set(key, []); firstIdx.set(key, s.idx); }
    locMap.get(key).push(s);
  });
  const extFrac = loc => {
    const arr = locMap.get(loc);
    return arr.filter(s => s.intExt.includes('EXT')).length / arr.length;
  };
  // exteriors first (weather risk), then script order
  const locOrder = [...locMap.keys()].sort((a, b) =>
    extFrac(b) - extFrac(a) || firstIdx.get(a) - firstIdx.get(b));

  const days = [];
  for (const loc of locOrder){
    for (const unit of ['DAY', 'NIGHT']){
      const list = locMap.get(loc).filter(s => s.dayNight === unit);
      let cur = null;
      for (const s of list){
        const w = weightedEighths(s);
        if (!cur || (cur.weight + w > target && cur.scenes.length)){
          cur = { loc, unit, scenes: [], weight: 0 };
          days.push(cur);
        }
        cur.scenes.push(s);
        cur.weight += w;
      }
    }
  }
  days.forEach((d, i) => {
    d.num = i + 1;
    d.eighths = d.scenes.reduce((a, s) => a + s.eighths, 0);
    d.flags = dayFlags(d, target);
    d.changes = dayChanges(d);
    d.permits = [...new Set(d.scenes.flatMap(s => s.items.filter(it => it.cat === 'permits').map(it => it.label)))];
  });
  return { days, locOrder, target };
}

function dayFlags(day, target){
  const flags = [];
  const sc = day.scenes;
  if (day.unit === 'NIGHT')
    flags.push('Night unit — turnaround into next day, unit & safety lighting, late wrap; check noise restrictions');
  const exts = sc.filter(s => s.intExt.includes('EXT')).length;
  if (exts && exts < sc.length)
    flags.push('INT + EXT at same location — use the INT scenes as weather cover');
  else if (exts === sc.length && exts)
    flags.push('All exterior — weather dependent; identify a cover set');
  if (sc.some(s => s.items.some(it => it.cat === 'stunts')))
    flags.push('Stunt work — coordinator on set, rehearsal time, safety meeting at call; reduced page count');
  if (sc.some(s => s.items.some(it => it.cat === 'sfx')))
    flags.push('Practical SFX — extra setup/reset time between takes');
  if (sc.some(s => s.items.some(it => it.cat === 'vfx')))
    flags.push('VFX scenes — supervisor, clean plates, tracking markers, data wrangling');
  if (sc.some(s => s.items.some(it => /Child performance/i.test(it.label))))
    flags.push('Minor on set — licensed working hours, chaperone, schedule child scenes early in the day');
  if (sc.some(s => s.items.some(it => /Animal/i.test(it.label))))
    flags.push('Animal on set — handler, limited takes, schedule animal work in one block');
  if (sc.some(s => s.items.some(it => /Firearm/i.test(it.label))))
    flags.push('Firearms — armourer controls all weapons; lock-up between setups; notify local police in advance');
  if (sc.some(s => s.items.some(it => it.cat === 'extras')))
    flags.push('Background artists — earlier crowd call, holding area, extra ADs & catering numbers');
  if (day.weight > target)
    flags.push('Over target page count for one day — consider splitting or adding pre-rig');
  return flags;
}

function dayChanges(day){
  const out = [];
  const sc = day.scenes;
  if (sc.length < 2) return out;
  // partial-day cast
  const perCast = sc.map(s => castOf(s));
  const union = [...new Set(perCast.flat())];
  for (const name of union){
    const inSc = sc.filter((s, i) => perCast[i].includes(name)).map(s => s.number);
    if (inSc.length < sc.length)
      out.push(`${name} only needed for Sc ${inSc.join(', ')} — partial day / staggered call possible`);
  }
  // department state differences between scenes shot together
  for (const cat of ['costume', 'hmu', 'props', 'set']){
    const per = sc.map(s => ({ n: s.number, items: s.items.filter(i => i.cat === cat).map(i => i.label) }))
                  .filter(p => p.items.length);
    if (per.length > 1){
      const sigs = new Set(per.map(p => p.items.slice().sort().join('|')));
      if (sigs.size > 1)
        out.push(`${catLabel(cat)} changes between scenes — ${per.map(p => `Sc ${p.n}: ${p.items.join(', ')}`).join(' · ')}`);
    }
  }
  // story continuity
  const idxs = sc.map(s => s.idx).sort((a, b) => a - b);
  if (idxs[idxs.length - 1] - idxs[0] > sc.length - 1)
    out.push('Scenes are non-contiguous in the script — continuity check on costume / H&MU / prop state between story moments');
  return out;
}

// frozen, serialisable snapshot of a generated schedule — saved versions
// render identically even after the breakdown changes underneath them
function buildScheduleModel(sched){
  const p = state.project;
  const ci = castIndex();
  const castDays = new Map();
  sched.days.forEach(d => d.scenes.forEach(s => castOf(s).forEach(n => {
    if (!castDays.has(n)) castDays.set(n, []);
    if (!castDays.get(n).includes(d.num)) castDays.get(n).push(d.num);
  })));
  return {
    mode: sched.mode || 'pages',
    wantDays: sched.wantDays || null,
    target: sched.target,
    totalEighths: p.scenes.reduce((a, s) => a + s.eighths, 0),
    locOrder: sched.locOrder,
    castDays: [...castDays.entries()]
      .sort((a, b) => (ci.get(a[0]) || 99) - (ci.get(b[0]) || 99))
      .map(([name, ds]) => ({ num: ci.get(name) || null, name, days: ds })),
    days: sched.days.map(d => ({
      num: d.num, loc: d.loc, unit: d.unit,
      eighths: d.eighths, weight: Math.round(d.weight),
      strips: d.scenes.map(s => ({ number: s.number, intExt: s.intExt, location: s.location, tod: s.tod, eighths: s.eighths, color: stripColor(s) })),
      cast: [...new Set(d.scenes.flatMap(castOf))].map(n => ({ num: ci.get(n) || null, name: n })),
      changes: d.changes, flags: d.flags, permits: d.permits,
    })),
  };
}

function describeVersionParams(v){
  return v.params.mode === 'days' ? `${v.params.shootDays}-day target` : `${v.params.pagesPerDay} pgs/day target`;
}

function renderScheduleModel(m, ver){
  let fitNote = '';
  if (m.mode === 'days' && m.wantDays){
    const got = m.days.length;
    if (got === m.wantDays) fitNote = ` Fitted to your ${got} shoot days at ≈${(m.target / 8).toFixed(1)} pgs/day.`;
    else if (got > m.wantDays) fitNote = ` Requested ${m.wantDays} days — location & day/night grouping needs at least ${got}.`;
    else fitNote = ` Closest fit inside ${m.wantDays} days is ${got} days at ≈${(m.target / 8).toFixed(1)} pgs/day.`;
  }
  const verDate = ver ? new Date(ver.created).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' }) : '';
  return `
    ${ver ? `<div class="ver-banner">Viewing saved version <b>${escapeHtml(ver.name)}</b> &middot; saved ${verDate} &middot; ${describeVersionParams(ver)}<button class="ver-back" data-verback>&larr; Back to live draft</button></div>` : ''}
    <div class="sched-summary">
      <div class="stats">
        <div class="stat"><b>${m.days.length}</b><span>SHOOT DAYS</span></div>
        <div class="stat"><b>${formatEighths(m.totalEighths)}</b><span>TOTAL SCRIPT</span></div>
        <div class="stat"><b>${m.locOrder.length}</b><span>LOCATIONS</span></div>
        <div class="stat"><b>${Math.max(0, m.locOrder.length - 1)}</b><span>COMPANY MOVES</span></div>
      </div>
      <div class="note">Draft outline only — scenes grouped by location, day/night units split, exteriors front-loaded for weather risk.${fitNote} Location order: ${m.locOrder.map(escapeHtml).join(' → ')}.</div>
      <div class="day-sec cast-days">
        <h5>CAST WORKING DAYS (HOLD-DAY CHECK)</h5>
        <table class="elems">
          <tr><th>#</th><th>Cast</th><th>Days</th><th>Span</th><th>Hold days</th></tr>
          ${m.castDays.map(c => {
            const span = c.days[c.days.length - 1] - c.days[0] + 1;
            return `<tr><td>${c.num || ''}</td><td>${escapeHtml(c.name)}</td><td class="scenes">D${c.days.join(', D')}</td><td>${span}</td><td>${span - c.days.length || '—'}</td></tr>`;
          }).join('')}
        </table>
      </div>
    </div>
    ${m.days.map(d => `
    <div class="day-card ${d.unit === 'NIGHT' ? 'night' : ''}">
      <div class="day-head">
        <span class="dnum">DAY ${d.num}</span>
        <span class="dloc">${escapeHtml(d.loc)}</span>
        <span class="dmeta">${d.unit} UNIT · ${formatEighths(d.eighths)} (${formatEighths(d.weight)} weighted)</span>
      </div>
      ${d.strips.map(s => `
        <div class="board-strip" style="background:${s.color}">
          <span class="sn">Sc ${escapeHtml(s.number)}</span>
          <span>${escapeHtml(s.intExt)}. ${escapeHtml(s.location)} — ${escapeHtml(s.tod)}</span>
          <span class="pg">${formatEighths(s.eighths)}</span>
        </div>`).join('')}
      <div class="day-sec">
        <h5>CAST REQUIRED</h5>
        <div class="castchips">${d.cast.map(c =>
          `<span class="castchip">${c.num ? c.num + '. ' : ''}${escapeHtml(c.name)}</span>`).join('') || '<span class="castchip">—</span>'}</div>
      </div>
      ${d.changes.length ? `<div class="day-sec"><h5>IF SHOT TOGETHER — WHAT CHANGES</h5><ul>${d.changes.map(c => `<li class="change">${escapeHtml(c)}</li>`).join('')}</ul></div>` : ''}
      ${d.flags.length ? `<div class="day-sec"><h5>1st AD FLAGS</h5><ul>${d.flags.map(f => `<li class="warn">${escapeHtml(f)}</li>`).join('')}</ul></div>` : ''}
      ${d.permits.length ? `<div class="day-sec"><h5>PERMITS &amp; LICENCES IN PLAY</h5><ul>${d.permits.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}
    </div>`).join('')}`;
}

function syncSchedControls(){
  const sp = scheduleParams();
  document.querySelectorAll('#schedModeSwitch .mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === sp.mode));
  $('#lblPagesPerDay').hidden = sp.mode !== 'pages';
  $('#lblShootDays').hidden = sp.mode !== 'days';
  $('#pagesPerDay').value = sp.pagesPerDay;
  $('#shootDays').value = sp.shootDays;
  $('#schedHint').textContent = sp.mode === 'days'
    ? 'Finds the lightest pages-per-day target that fits the script into your shoot days. Location & day/night grouping sets a floor on how few days are possible.'
    : 'Scenes are grouped by location, split into day/night units, exteriors scheduled first. Stunt / FX-heavy scenes count as extra page weight.';
}

function renderScheduleVersions(){
  const el = $('#schedVersions');
  const p = state.project;
  const vers = p?.schedules || [];
  if (!p || !vers.length){ el.innerHTML = ''; return; }
  const fmt = ts => new Date(ts).toLocaleDateString('en-GB', { day:'numeric', month:'short' }) + ', ' +
                    new Date(ts).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit' });
  el.innerHTML = `<span class="ver-label">SAVED VERSIONS</span>
    <button class="ver-chip ${!state.viewingVersionId ? 'active' : ''}" data-ver="live">Live draft</button>` +
    vers.map(v => `
      <button class="ver-chip ${v.id === state.viewingVersionId ? 'active' : ''}" data-ver="${v.id}" title="Saved ${fmt(v.created)} · ${describeVersionParams(v)}">
        ${escapeHtml(v.name)}<span class="ver-meta">${v.model.days.length}d</span><span class="ver-x" data-delver="${v.id}" title="Delete this version">×</span>
      </button>`).join('');
}

function saveScheduleVersion(){
  const p = state.project;
  if (!p) return;
  if (!p.schedules) p.schedules = [];
  // snapshot whatever is on screen — the live draft, or a re-save of a viewed version
  const viewing = p.schedules.find(v => v.id === state.viewingVersionId);
  const model = viewing ? viewing.model : buildScheduleModel(state.schedule || generateSchedule());
  const params = viewing ? { ...viewing.params } : { ...scheduleParams() };
  const def = `v${p.schedules.length + 1} — ${model.days.length} days`;
  const name = prompt('Name this schedule version:', def);
  if (name === null) return;
  p.schedules.push({ id: uid(), name: name.trim() || def, created: Date.now(), params, model });
  touch();
  renderScheduleVersions();
}

function renderSchedule(){
  const el = $('#schedule');
  const p = state.project;
  if (!p){ el.innerHTML = '<div class="welcome">Import a script first.</div>'; $('#schedVersions').innerHTML = ''; return; }
  syncSchedControls();
  const ver = (p.schedules || []).find(v => v.id === state.viewingVersionId);
  if (ver){
    el.innerHTML = renderScheduleModel(ver.model, ver);
  } else {
    state.viewingVersionId = null;
    const sched = state.schedule = generateSchedule();
    el.innerHTML = renderScheduleModel(buildScheduleModel(sched), null);
  }
  renderScheduleVersions();
}

// ---------- funding & support engine ----------
// profiles the script (settings, themes, scale, language) to drive recommendations
function analyzeScript(p){
  const scenes = p.scenes;
  const eighths = scenes.reduce((a, s) => a + s.eighths, 0);
  const pages = eighths / 8;
  const lengthClass = pages < 20 ? 'short' : pages < 60 ? 'mid-length' : 'feature';
  const text = scenes.map(s => s.location + '\n' + s.body).join('\n');
  const catScenes = cat => scenes.filter(s => s.items.some(it => it.cat === cat)).length;
  const scenesWith = re => scenes.filter(s => re.test(s.location + ' ' + s.body)).map(s => s.number);

  const SETTINGS = [
    ['coastal',  'Coastal / waterside',     /\b(beach|coast|cliff|seafront|pier|harbour|harbor|sea|ocean|island)\b/i],
    ['urban',    'Urban / city',            /\b(city|street|alley|skyline|estate|tube|underground|subway|tower block|warehouse|market)\b/i],
    ['rural',    'Rural / village',         /\b(village|farm|field|moor|forest|woods|countryside|barn|meadow)\b/i],
    ['mountain', 'Mountains / wilderness',  /\b(mountain|summit|glacier|ridge|wilderness|peak)\b/i],
    ['snow',     'Snow / winter',           /\b(snow|blizzard|frozen|ice)\b/i],
    ['period',   'Period / historical',     /\b(victorian|edwardian|medieval|wartime|carriage|19[0-4]\d|18\d\d|cobbled|gas ?lamp)\b/i],
    ['water',    'Rivers / canals',         /\b(river|canal|towpath|lake|barge)\b/i],
    ['usa',      'US setting',              /\b(new york|los angeles|brooklyn|chicago|texas|america[n]?\b|manhattan)\b/i],
    ['scotland', 'Scotland',                /\b(scotland|glasgow|edinburgh|highlands|scottish)\b/i],
    ['wales',    'Wales',                   /\b(wales|cardiff|welsh|swansea|snowdonia)\b/i],
    ['nireland', 'Northern Ireland',        /\b(belfast|northern ireland|derry)\b/i],
  ];
  const settings = SETTINGS.map(([key, label, re]) => ({ key, label, scenes: scenesWith(re) })).filter(s => s.scenes.length);

  const THEMES = [
    ['health',    'Health / science',        /\b(hospital|cancer|dementia|therapy|diagnosis|laboratory|scientist|experiment|vaccine|pandemic)\b/i],
    ['migration', 'Migration / diaspora',    /\b(immigrant|immigration|visa|refugee|asylum|diaspora|deport)\b/i],
    ['lgbtq',     'LGBTQ+',                  /\b(lgbt|queer|gay|lesbian|trans(?:gender)?|drag queen|pride march)\b/i],
    ['crime',     'Crime / thriller',        /\b(police|detective|gang|heist|smuggl\w*|murder|pistol|firearm)\b/i],
    ['horror',    'Horror / supernatural',   /\b(ghost|demon|haunt\w*|possess\w*|exorcis\w*|vampire|zombie)\b/i],
    ['scifi',     'Sci-fi / fantasy',        /\b(spaceship|robot|alien|cyborg|hologram|portal|wizard|dragon)\b/i],
    ['youth',     'Children / young people', /\b(school|playground|teenager|classroom)\b/i],
  ];
  const themes = THEMES.map(([key, label, re]) => ({ key, label, scenes: scenesWith(re) })).filter(t => t.scenes.length);

  const castNames = scenes.flatMap(s => s.items.filter(it => it.cat === 'cast').map(it => it.label));
  const korean = /[가-힯]/.test(text) ||
    /\b(korea|korean|seoul|busan|incheon|hangul|hanguk|soju|kimchi|halmoni|ajumma|hyung|oppa|noona|eomma|appa)\b/i.test(text) ||
    castNames.some(n => /^[A-Z]{2,5}-[A-Z]{2,5}$/.test(n)) ||      // hyphenated given names (MIN-JI, JOON-HO)
    /\b\w+-(?:ah|ya),/.test(text);                                  // Korean vocative ("Joon-ah, …")

  return {
    pages: Math.round(pages * 10) / 10, eighths, lengthClass,
    sceneCount: scenes.length,
    locCount: new Set(scenes.map(s => s.location)).size,
    ext: scenes.filter(s => s.intExt.includes('EXT')).length,
    nightExt: scenes.filter(s => s.intExt.includes('EXT') && s.dayNight === 'NIGHT').length,
    vfxScenes: catScenes('vfx'), stuntScenes: catScenes('stunts'),
    sfxScenes: catScenes('sfx'), extrasScenes: catScenes('extras'),
    permitItems: scenes.reduce((a, s) => a + s.items.filter(it => it.cat === 'permits').length, 0),
    minors: scenes.some(s => s.items.some(it => /Child performance/i.test(it.label))),
    animals: scenes.some(s => s.items.some(it => /Animal/i.test(it.label))),
    firearms: scenes.some(s => s.items.some(it => /Firearm/i.test(it.label))),
    korean, settings, themes, text,
  };
}

// curated knowledge base — assumes a UK production base.
// match(profile) returns an array of reasons (empty array = not relevant).
const FUNDS = [
  // ----- tax incentives & regions -----
  { type:'tax', name:'UK Independent Film Tax Credit (IFTC)', org:'HMRC / BFI', region:'United Kingdom',
    offer:'53% expenditure credit (≈40% net relief) for films with core budgets up to £15m.',
    notes:'Requires BFI cultural test certification; claimed through corporation tax. The single biggest lever for a UK indie feature.',
    url:'https://www.bfi.org.uk/apply-british-certification-tax-relief',
    match: pr => {
      const r = ['UK production base (assumed)'];
      if (pr.lengthClass === 'feature') r.push('Feature-length project under the £15m IFTC ceiling territory');
      return r;
    }},
  { type:'tax', name:'UK Audio-Visual Expenditure Credit (AVEC)', org:'HMRC / BFI', region:'United Kingdom',
    offer:'34% expenditure credit (≈25.5% net); 39% on VFX costs.',
    notes:'The standard UK relief if you exceed IFTC limits. The VFX uplift also removes the 80% cap on VFX spend.',
    url:'https://www.bfi.org.uk/apply-british-certification-tax-relief',
    match: pr => {
      const r = ['UK production base (assumed)'];
      if (pr.vfxScenes) r.push(`${pr.vfxScenes} VFX scene(s) in your breakdown — 39% VFX uplift applies`);
      return r;
    }},
  { type:'tax', name:'Section 481 (Ireland)', org:'Screen Ireland / Revenue', region:'Ireland',
    offer:'32% tax credit, with an 8% uplift (to 40%) for lower-budget features under the Scéal scheme.',
    notes:'Needs an Irish producer partner. Ireland is the most natural co-production step for UK indies.',
    url:'https://www.screenireland.ie',
    match: pr => {
      const r = ['Nearby co-production option for UK-based indies'];
      const c = pr.settings.find(s => s.key === 'coastal'), ru = pr.settings.find(s => s.key === 'rural');
      if (c) r.push(`Irish coastline can double for your coastal scenes (Sc ${c.scenes.join(', ')})`);
      if (ru) r.push('Rural settings double readily in Ireland');
      return r;
    }},
  { type:'tax', name:'KOFIC Location Incentive', org:'Korean Film Council', region:'South Korea',
    offer:'20–30% cash rebate on qualifying production spend in Korea for international projects.',
    notes:'Korea has no bilateral co-production treaty with the UK — structure via the incentive and KOFIC programmes; verify current caps.',
    url:'https://www.koreanfilm.or.kr',
    match: pr => pr.korean ? ['Korean language, characters or settings detected in the script'] : []},
  { type:'tax', name:'Malta Cash Rebate', org:'Malta Film Commission', region:'Malta',
    offer:'Up to 40% cash rebate on eligible spend.',
    notes:'One of Europe’s highest rebates; strong for Mediterranean, coastal and period doubling.',
    url:'https://maltafilmcommission.com',
    match: pr => {
      const r = [];
      const c = pr.settings.find(s => s.key === 'coastal');
      if (c) r.push(`Coastal/island scenes (Sc ${c.scenes.join(', ')}) suit Malta doubling`);
      if (pr.settings.find(s => s.key === 'period')) r.push('Period architecture doubles well in Valletta/Mdina');
      return r;
    }},
  { type:'tax', name:'Spain & Canary Islands Incentive', org:'Spain / ZEC', region:'Spain',
    offer:'30% mainland (first €1m: 25–30%); up to 50% in the Canary Islands.',
    notes:'Canary Islands also offer volcanic, desert and coastal landscapes with year-round light.',
    url:'https://www.shootinginspain.info',
    match: pr => {
      const r = [];
      const c = pr.settings.find(s => s.key === 'coastal');
      if (c) r.push(`Coastal scenes (Sc ${c.scenes.join(', ')}) + budget stretch via the 45–50% Canaries rate`);
      return r;
    }},
  { type:'tax', name:'Hungary 30% Rebate', org:'National Film Institute Hungary', region:'Hungary',
    offer:'30% rebate on eligible spend (including a share of non-Hungarian costs).',
    notes:'Budapest is Europe’s busiest doubling city — period streets, grand interiors, strong crew base.',
    url:'https://nfi.hu/en',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'period')) r.push('Period settings double cheaply in Budapest');
      if (pr.settings.find(s => s.key === 'urban')) r.push('European urban scenes double well in Hungary');
      return r;
    }},
  { type:'tax', name:'Czech Production Incentive', org:'Czech Film Fund', region:'Czechia',
    offer:'25% rebate (35% on qualifying VFX/animation).',
    notes:'Castles, period towns and Prague stages; competitive VFX uplift.',
    url:'https://www.filmcommission.cz',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'period')) r.push('Strong period doubling (castles, old towns)');
      if (pr.vfxScenes) r.push('35% VFX rate suits your VFX scenes');
      return r;
    }},
  { type:'tax', name:'France TRIP Rebate', org:'CNC / Film France', region:'France',
    offer:'30% rebate for international productions; 40% if VFX spend exceeds €2m.',
    notes:'Applies to live action shot in France or French VFX/post work.',
    url:'https://www.filmfrance.net',
    match: pr => pr.vfxScenes ? ['VFX-heavy projects can hit the 40% French VFX rate'] : []},
  { type:'tax', name:'Italy International Tax Credit', org:'MiC / Italy for Movies', region:'Italy',
    offer:'Up to 40% credit on Italian spend for foreign productions.',
    notes:'Historic cities, coastline and studio capacity (Cinecittà).',
    url:'https://www.italyformovies.it',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'period')) r.push('Period/historic settings');
      if (pr.settings.find(s => s.key === 'coastal')) r.push('Mediterranean coastal doubling');
      return r;
    }},
  { type:'tax', name:'Film in Georgia Rebate', org:'Enterprise Georgia', region:'Georgia',
    offer:'20% cash rebate (+2–5% uplift for promoting Georgia).',
    notes:'Dramatic mountains and very low costs; growing crew base.',
    url:'https://www.filmingeorgia.ge',
    match: pr => {
      const m = pr.settings.find(s => s.key === 'mountain');
      return m ? [`Mountain/wilderness scenes (Sc ${m.scenes.join(', ')}) at low cost`] : [];
    }},
  { type:'tax', name:'Australia Location & PDV Offsets', org:'Ausfilm', region:'Australia',
    offer:'30% Location Offset; 30% Post, Digital & VFX (PDV) Offset.',
    notes:'PDV can be claimed without shooting in Australia — pure post/VFX route.',
    url:'https://www.ausfilm.com.au',
    match: pr => pr.vfxScenes ? ['PDV offset works for VFX/post only — no Australian shoot needed'] : []},
  { type:'tax', name:'New Zealand Screen Production Rebate', org:'NZFC', region:'New Zealand',
    offer:'20% international rebate (+5% uplift); 20% PDV.',
    notes:'World-class VFX houses (Wētā FX) and epic landscapes.',
    url:'https://www.nzfilm.co.nz',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'mountain')) r.push('Mountain/wilderness landscapes');
      if (pr.vfxScenes) r.push('PDV rebate for VFX/post work');
      return r;
    }},
  { type:'tax', name:'Canada Federal + Provincial Credits', org:'CAVCO / provinces', region:'Canada',
    offer:'Stackable federal (16% PSTC) and provincial credits — often 30%+ on labour (BC, Ontario, Quebec).',
    notes:'Strong for VFX/animation and North American urban doubling.',
    url:'https://www.canada.ca/en/canadian-heritage/services/funding/cavco-tax-credits.html',
    match: pr => {
      const r = [];
      if (pr.vfxScenes) r.push('Large VFX labour credits in BC/Quebec');
      if (pr.settings.find(s => s.key === 'usa')) r.push('Canadian cities double for US settings at lower cost');
      return r;
    }},
  { type:'tax', name:'US State Incentives (GA / NM / NY)', org:'State film offices', region:'United States',
    offer:'Georgia 30% transferable credit; New Mexico 25–40%; New York 30%.',
    notes:'For genuine US-set stories where doubling won’t work.',
    url:'https://www.georgia.org/industries/film-entertainment',
    match: pr => {
      const u = pr.settings.find(s => s.key === 'usa');
      return u ? [`US settings detected (Sc ${u.scenes.join(', ')})`] : [];
    }},
  { type:'tax', name:'Belgium Tax Shelter', org:'Federal Government', region:'Belgium',
    offer:'Up to ~45% of qualifying Belgian spend via a Belgian co-producer.',
    notes:'Common gap-finance piece in European co-production stacks.',
    url:'https://www.screenflanders.be',
    match: pr => pr.lengthClass === 'feature' ? ['Useful finance-stack piece for European co-produced features'] : []},

  // ----- public funding & development -----
  { type:'fund', name:'BFI Filmmaking Fund', org:'BFI (National Lottery)', region:'United Kingdom',
    offer:'Development, production and completion funding for UK features.',
    notes:'Cornerstone public finance for UK independent features; cultural test applies.',
    url:'https://www.bfi.org.uk/get-funding-support',
    match: pr => pr.lengthClass !== 'short' ? ['UK feature/mid-length project'] : []},
  { type:'fund', name:'BFI NETWORK', org:'BFI / regional partners', region:'United Kingdom',
    offer:'Short film funding and early development for first features.',
    notes:'The standard entry route for emerging UK writers/directors.',
    url:'https://network.bfi.org.uk',
    match: pr => pr.lengthClass === 'short' ? [`Short-form project (~${pr.pages} pages)`] : ['Early development support if this becomes a first feature']},
  { type:'fund', name:'Film London (London Calling / production support)', org:'Film London', region:'London',
    offer:'Short film schemes, talent development and production support.',
    notes:'Also runs the borough filming/permit ecosystem you’ll use anyway.',
    url:'https://filmlondon.org.uk',
    match: pr => {
      const r = [];
      if (pr.lengthClass === 'short') r.push('London Calling funds shorts by London-based makers');
      if (pr.settings.find(s => s.key === 'urban')) r.push('Urban scenes suit London shooting');
      return r;
    }},
  { type:'fund', name:'Film4', org:'Channel 4', region:'United Kingdom',
    offer:'Development and co-financing of UK features.',
    notes:'Commissioner-led; approach via producer or agent with a strong package.',
    url:'https://www.channel4.com/commissioning/4producers/film4',
    match: pr => pr.lengthClass === 'feature' ? ['UK feature commissioning route'] : []},
  { type:'fund', name:'BBC Film', org:'BBC', region:'United Kingdom',
    offer:'Development and co-financing of UK features.',
    notes:'Particularly open to distinctive British stories and new voices.',
    url:'https://www.bbc.co.uk/bbcfilm',
    match: pr => pr.lengthClass === 'feature' ? ['UK feature commissioning route'] : []},
  { type:'fund', name:'UK Global Screen Fund', org:'BFI / DCMS', region:'United Kingdom',
    offer:'International co-production, distribution and business development funding.',
    notes:'Designed exactly for UK projects partnering internationally.',
    url:'https://www.ukglobalscreenfund.co.uk',
    match: pr => {
      const r = [];
      if (pr.lengthClass === 'feature') r.push('Feature with international potential');
      if (pr.korean) r.push('International co-production strand fits a UK–Korea partnership');
      return r;
    }},
  { type:'fund', name:'Creative UK Investment', org:'Creative UK', region:'United Kingdom',
    offer:'Production investment and finance for independent screen content.',
    notes:'Includes regional investment funds and business support.',
    url:'https://www.wearecreative.uk',
    match: pr => pr.lengthClass !== 'short' ? ['Independent production investment'] : []},
  { type:'fund', name:'Screen Scotland', org:'Screen Scotland', region:'Scotland',
    offer:'Development and production funding; locations and crew support.',
    notes:'Requires Scottish spend/connection — worth it if you can base the shoot there.',
    url:'https://www.screen.scot',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'scotland')) r.push('Scottish settings detected');
      else if (pr.settings.find(s => s.key === 'mountain') || pr.settings.find(s => s.key === 'rural') || pr.settings.find(s => s.key === 'coastal')) r.push('Your landscapes could relocate to Scotland to unlock funding');
      return r;
    }},
  { type:'fund', name:'Ffilm Cymru Wales', org:'Ffilm Cymru', region:'Wales',
    offer:'Development and production funding for Wales-connected projects.',
    notes:'Welsh spend or talent connection required.',
    url:'https://ffilmcymruwales.com',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'wales')) r.push('Welsh settings detected');
      else if (pr.settings.find(s => s.key === 'coastal') || pr.settings.find(s => s.key === 'rural')) r.push('Coastal/rural scenes double well in Wales and unlock Welsh funding');
      return r;
    }},
  { type:'fund', name:'Northern Ireland Screen', org:'NI Screen', region:'Northern Ireland',
    offer:'Production funding for projects shooting in Northern Ireland.',
    notes:'Generous fund relative to size; strong crew base post-Game of Thrones.',
    url:'https://www.northernirelandscreen.co.uk',
    match: pr => pr.settings.find(s => s.key === 'nireland') ? ['Northern Ireland settings detected'] : []},
  { type:'fund', name:'North East Screen Production Fund', org:'North East Screen', region:'NE England',
    offer:'Production investment for projects shooting in North East England.',
    notes:'Active regional fund with locations and crewing support.',
    url:'https://northeastscreen.org',
    match: pr => pr.settings.find(s => s.key === 'urban') ? ['Urban/industrial scenes double well in the North East'] : []},
  { type:'fund', name:'Liverpool Film Office Production Fund', org:'Liverpool City Region', region:'NW England',
    offer:'Production investment for Liverpool City Region shoots.',
    notes:'Liverpool regularly doubles for London, New York and period cities.',
    url:'https://liverpoolfilmoffice.tv',
    match: pr => {
      const r = [];
      if (pr.settings.find(s => s.key === 'urban')) r.push('Urban scenes — Liverpool doubling + fund');
      if (pr.settings.find(s => s.key === 'period')) r.push('Period street doubling');
      return r;
    }},
  { type:'fund', name:'KOFIC Co-production Support & Busan Asian Project Market', org:'Korean Film Council', region:'South Korea',
    offer:'Co-production development support, KO-PITCH, and the Asian Project Market at Busan.',
    notes:'The key route to Korean partners, finance and talent for a Korean-themed project.',
    url:'https://www.koreanfilm.or.kr',
    match: pr => pr.korean ? ['Korean elements detected — Korean partners unlock KOFIC support'] : []},

  // ----- competitions, labs & charities -----
  { type:'comp', name:'Academy Nicholl Screenwriting Programme', org:'AMPAS', region:'International',
    offer:'Prestigious screenwriting fellowships (historically US$35k).',
    notes:'The programme has been restructured recently — check current format before relying on it.',
    url:'https://www.oscars.org/nicholl',
    match: () => ['Open-genre screenwriting prize for unproduced scripts']},
  { type:'comp', name:'Sundance Institute Labs & Grants', org:'Sundance Institute', region:'International',
    offer:'Screenwriters/Directors Labs and various development grants.',
    notes:'Highly competitive but transformative for packaging and profile.',
    url:'https://www.sundance.org/programs',
    match: pr => pr.lengthClass !== 'short' ? ['Feature development labs for distinctive independent voices'] : []},
  { type:'comp', name:'BAFTA Rocliffe New Writing Competition', org:'BAFTA / Rocliffe', region:'United Kingdom',
    offer:'Industry showcase of winning scripts with BAFTA exposure.',
    notes:'Strong UK route to representation and producer interest.',
    url:'https://rocliffe.com',
    match: () => ['UK new-writing showcase, all formats']},
  { type:'comp', name:'ScreenCraft & Final Draft Big Break', org:'Various', region:'International',
    offer:'Cash prizes plus industry circulation for placing scripts.',
    notes:'Useful for momentum and coverage; entry fees apply — be selective.',
    url:'https://screencraft.org',
    match: () => ['General screenwriting competitions for unproduced scripts']},
  { type:'comp', name:'Wellcome Screen Funding', org:'Wellcome Trust', region:'United Kingdom',
    offer:'Development support for projects engaging with health and science.',
    notes:'Charity funding — check current schemes (formats change year to year).',
    url:'https://wellcome.org',
    match: pr => {
      const t = pr.themes.find(t => t.key === 'health');
      return t ? [`Health/science themes detected (Sc ${t.scenes.join(', ')})`] : [];
    }},
  { type:'comp', name:'Iris Prize', org:'Iris Prize Festival (Cardiff)', region:'United Kingdom',
    offer:'£30,000 production prize for LGBTQ+ short filmmaking.',
    notes:'The biggest LGBTQ+ short film prize in the world.',
    url:'https://irisprize.org',
    match: pr => {
      const t = pr.themes.find(t => t.key === 'lgbtq');
      return t ? [`LGBTQ+ themes detected (Sc ${t.scenes.join(', ')})`] : [];
    }},

  // ----- other support -----
  { type:'support', name:'Local Film Offices & FilmFixer', org:'Film London / borough offices', region:'United Kingdom',
    offer:'Permits, road closures, parking dispensations, location brokering.',
    notes:'Engage before locking the schedule — lead times on road closures can be weeks.',
    url:'https://filmlondon.org.uk/filming-in-london',
    match: pr => pr.permitItems ? [`Your breakdown flags ${pr.permitItems} permit/licence item(s)`] : ['Every shoot needs local film office liaison']},
  { type:'support', name:'BFI Certification Unit (Cultural Test)', org:'BFI', region:'United Kingdom',
    offer:'Certifies films as British — the gateway to IFTC/AVEC and co-production status.',
    notes:'Apply for interim certification early; it underpins your finance plan.',
    url:'https://www.bfi.org.uk/apply-british-certification-tax-relief',
    match: () => ['Required before claiming any UK tax credit']},
  { type:'support', name:'British Film Commission', org:'BFC', region:'United Kingdom',
    offer:'Free guidance on UK incentives, studios and inward co-production.',
    notes:'Good first call when structuring an international finance plan.',
    url:'https://britishfilmcommission.org.uk',
    match: pr => pr.lengthClass === 'feature' ? ['Free structuring advice for feature finance plans'] : []},
  { type:'support', name:'PACT', org:'Producers Alliance', region:'United Kingdom',
    offer:'Co-production treaty guidance, contracts, producer training.',
    notes:'Membership pays for itself on a first feature via legal templates alone.',
    url:'https://www.pact.co.uk',
    match: pr => pr.lengthClass !== 'short' ? ['Producer support for financing and co-production'] : []},
  { type:'support', name:'Korean Cultural Centre UK', org:'KCCUK', region:'London',
    offer:'Partnerships, screenings, venue support and cultural programming.',
    notes:'Natural ally for Korean-British stories — also runs the London Korean Film Festival.',
    url:'https://kccuk.org.uk',
    match: pr => pr.korean ? ['Korean-British cultural elements — partnership and platform potential'] : []},
];

const FUND_SECTIONS = [
  ['tax',     'Where to shoot — tax incentives & rebates'],
  ['fund',    'Public funding & development'],
  ['comp',    'Competitions, labs & charities'],
  ['support', 'Other support'],
];

function renderFunding(){
  const el = $('#funding');
  const p = state.project;
  if (!p){ el.innerHTML = ''; return; }
  const pr = analyzeScript(p);

  const profChips = [
    `${pr.pages} pages (${pr.lengthClass})`,
    `${pr.sceneCount} scenes · ${pr.locCount} locations`,
    `${pr.ext} EXT (${pr.nightExt} night)`,
    pr.vfxScenes ? `${pr.vfxScenes} VFX scenes` : null,
    pr.stuntScenes ? `${pr.stuntScenes} stunt scenes` : null,
    pr.extrasScenes ? `${pr.extrasScenes} crowd scenes` : null,
    pr.minors ? 'Minor in cast' : null,
    pr.animals ? 'Animals' : null,
    pr.firearms ? 'Firearms' : null,
    pr.korean ? 'Korean language / setting' : null,
    ...pr.settings.map(s => `${s.label} (Sc ${s.scenes.join(', ')})`),
    ...pr.themes.map(t => `${t.label} (Sc ${t.scenes.join(', ')})`),
  ].filter(Boolean);

  const matched = FUNDS.map(f => ({ ...f, reasons: f.match(pr) })).filter(f => f.reasons.length);

  el.innerHTML = `
    <h2 class="docs-title">${escapeHtml(p.title)} — Funding, Incentives &amp; Support</h2>
    <div class="fund-disclaimer">
      Rates, funds and deadlines change constantly. This list assumes a <b>UK production base</b> and was
      compiled in early 2026 — always verify current details on the official sites before building a finance plan.
    </div>
    <div class="fund-profile paper-card">
      <h5>SCRIPT PROFILE — WHAT THE RECOMMENDATIONS ARE BASED ON</h5>
      <div class="prof-chips">${profChips.map(c => `<span class="prof-chip">${escapeHtml(c)}</span>`).join('')}</div>
    </div>
    ${FUND_SECTIONS.map(([type, title]) => {
      const list = matched.filter(f => f.type === type).sort((a, b) => b.reasons.length - a.reasons.length);
      if (!list.length) return '';
      return `
      <h3 class="fund-sec-title">${title}</h3>
      ${list.map(f => `
        <div class="fund-card">
          <div class="fund-head">
            <b>${escapeHtml(f.name)}</b>
            <span class="fund-badge">${escapeHtml(f.region)}</span>
            <span class="fund-org">${escapeHtml(f.org)}</span>
          </div>
          <div class="fund-offer">${escapeHtml(f.offer)}</div>
          <div class="fund-notes">${escapeHtml(f.notes)}</div>
          <div class="fund-why">Why it matches: ${f.reasons.map(escapeHtml).join(' · ')}</div>
          <a class="fund-link" href="${f.url}" target="_blank" rel="noopener">${f.url.replace(/^https?:\/\/(www\.)?/, '')}</a>
        </div>`).join('')}`;
    }).join('')}
    <div class="fund-card roadmap">
      <div class="fund-head"><b>Script → reality roadmap</b></div>
      <ol>
        <li>Lock the breakdown — confirm every ⚡ auto-detection, add what the engine can't see.</li>
        <li>Generate the draft schedule and use it to build a rough budget by department.</li>
        <li>Choose your incentive strategy above — where you shoot drives 25–50% of the finance plan.</li>
        <li>Apply for BFI interim certification (cultural test) if claiming UK credits.</li>
        <li>Submit to development funds and labs while packaging cast and HoDs.</li>
        <li>Engage local film offices early for the permits flagged in your breakdown.</li>
        <li>Close the finance stack: incentive + public funding + private equity/gap + pre-sales.</li>
      </ol>
    </div>`;
}

// ---------- share pack (read-only HTML export for the team) ----------
// bundles sheets + elements + schedule into one self-contained HTML file —
// no app, account or internet needed to view it; opens on any phone/laptop
async function buildSharePackHtml(){
  const p = state.project;
  if (!p) return null;
  renderSheets(); renderElements(); renderSchedule();
  let css = '';
  try { css = await (await fetch('styles.css')).text(); } catch(e){}
  let logo = '';
  try {
    const buf = await (await fetch('assets/plus82-logo-black.png')).arrayBuffer();
    const blob = new Blob([buf], { type: 'image/png' });
    logo = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
  } catch(e){}
  const date = new Date().toLocaleDateString('en-GB', { day:'numeric', month:'long', year:'numeric' });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(p.title)} — Production Pack</title>
<style>
${css}
body{padding:26px 16px}
.pack-header{max-width:980px;margin:0 auto 30px;display:flex;align-items:center;gap:16px;border-bottom:2px solid #1d1c19;padding-bottom:16px}
.pack-header img{height:56px;width:auto}
.pack-header h1{font:700 20px "Courier Prime","Courier New",Courier,monospace;margin:0;text-transform:uppercase}
.pack-header .sub{color:#6e6b60;font-size:12px;margin-top:3px}
.pack-sec{margin-bottom:46px}
.pack-foot{max-width:980px;margin:30px auto 0;color:#6e6b60;font-size:11.5px;border-top:1px solid #c5c0b1;padding-top:10px}
.sched-controls{display:none}
.ver-back{display:none}
@media print{body{padding:0}.pack-header{border-color:#000}}
</style>
</head>
<body>
<div class="pack-header">
  ${logo ? `<img src="${logo}" alt="Plus Eight Two">` : ''}
  <div>
    <h1>${escapeHtml(p.title)}</h1>
    <div class="sub">Production pack &middot; generated ${date} &middot; plus eight two</div>
  </div>
</div>
<section class="pack-sec">${$('#sheets').innerHTML}</section>
<section class="pack-sec">${$('#elements').innerHTML}</section>
<section class="pack-sec">${$('#schedule').innerHTML}</section>
<div class="pack-foot">Read-only pack generated by the +82 Breakdown app. The schedule is a draft outline — verify permits, rates, ages and safety requirements before locking anything.</div>
</body>
</html>`;
}

async function downloadSharePack(){
  const html = await buildSharePackHtml();
  if (!html) return;
  const blob = new Blob([html], { type: 'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (state.project.title || 'project').replace(/[^\w-]+/g, '-').toLowerCase() + '-production-pack.html';
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- events ----------
function selectScene(id, scrollTo){
  state.selectedSceneId = id;
  renderSidebar(); renderPanel();
  document.querySelectorAll('.scene-block').forEach(b => b.classList.toggle('active', b.id === 'scene-' + id));
  if (scrollTo){
    const blk = document.getElementById('scene-' + id);
    if (blk) blk.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setTab(tab){
  state.activeTab = tab;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach(v => v.hidden = v.id !== 'view-' + tab);
  if (tab === 'schedule') renderSchedule();
  if (tab === 'funding') renderFunding();
}

function hideTagMenu(){ $('#tagMenu').hidden = true; pendingTag = null; }

function showTagMenu(x, y, sceneId, text){
  pendingTag = { sceneId, text };
  const menu = $('#tagMenu');
  menu.innerHTML = `<div class="tm-title">Tag “${escapeHtml(text)}” as…</div>` +
    CATS.map(c => `<button data-tag="${c.key}" style="--c:${c.color}"><span class="dot"></span>${c.label}</button>`).join('');
  menu.hidden = false;
  const mw = 330, mh = menu.offsetHeight || 260;
  menu.style.left = Math.min(x, window.innerWidth - mw - 12) + 'px';
  menu.style.top = Math.min(y + 8, window.innerHeight - mh - 12) + 'px';
}

function wireEvents(){
  // tabs
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

  // sidebar + script scene selection
  $('#sceneList').addEventListener('click', e => {
    const strip = e.target.closest('[data-scene]');
    if (strip) selectScene(strip.dataset.scene, true);
  });
  $('#scriptView').addEventListener('click', e => {
    const mark = e.target.closest('mark.hl');
    if (mark){
      // clicking a highlight selects its scene & shows panel
      const body = mark.closest('[data-scene]');
      if (body) selectScene(body.dataset.scene, false);
      mark.classList.remove('pulse'); void mark.offsetWidth; mark.classList.add('pulse');
      return;
    }
    const head = e.target.closest('.scene-heading');
    if (head) selectScene(head.dataset.scene, false);
  });

  // text selection → tag menu (any mouseup without a fresh selection closes it)
  $('#scriptPane').addEventListener('mouseup', () => {
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed){ hideTagMenu(); return; }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text || text.length > 80){ hideTagMenu(); return; }
      let node = sel.getRangeAt(0).startContainer;
      if (node.nodeType === 3) node = node.parentElement;
      const body = node.closest && node.closest('.scene-body');
      if (!body){ hideTagMenu(); return; }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      showTagMenu(rect.left, rect.bottom, body.dataset.scene, text);
    }, 10);
  });
  $('#tagMenu').addEventListener('click', e => {
    const btn = e.target.closest('[data-tag]');
    if (btn && pendingTag){
      addItem(pendingTag.sceneId, btn.dataset.tag, pendingTag.text);
      selectScene(pendingTag.sceneId, false);
    }
    hideTagMenu();
    window.getSelection()?.removeAllRanges();
  });
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('#tagMenu') && !$('#tagMenu').hidden && !e.target.closest('#scriptPane')) hideTagMenu();
  });

  // breakdown panel: add / delete / notes / chip→script
  $('#panel').addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del){ removeItem(state.selectedSceneId, del.dataset.del); return; }
    const addBtn = e.target.closest('[data-add]');
    if (addBtn){
      const input = addBtn.parentElement.querySelector('input');
      addItem(state.selectedSceneId, addBtn.dataset.add, input.value);
      return;
    }
    const chip = e.target.closest('.chip');
    if (chip){
      const mark = document.querySelector(`mark.hl[data-item="${chip.dataset.item}"]`);
      if (mark){
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        mark.classList.remove('pulse'); void mark.offsetWidth; mark.classList.add('pulse');
      }
    }
  });
  $('#panel').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('input[data-cat]')){
      addItem(state.selectedSceneId, e.target.dataset.cat, e.target.value);
    }
  });
  $('#panel').addEventListener('input', e => {
    if (e.target.matches('[data-notes]')){
      const s = state.project.scenes.find(x => x.id === state.selectedSceneId);
      if (s){ s.notes[e.target.dataset.notes] = e.target.value; touch(); }
    }
  });

  // title
  $('#projectTitle').addEventListener('input', e => {
    if (state.project){ state.project.title = e.target.value; touch(); }
  });

  // project manager
  $('#btnBack').addEventListener('click', closeProject);
  $('#projectsGrid').addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del){
      const p = state.projects.find(x => x.id === del.dataset.del);
      if (p && confirm(`Delete “${p.title || 'Untitled'}”? This can’t be undone.`)){
        state.projects = state.projects.filter(x => x.id !== del.dataset.del);
        if (state.currentId === del.dataset.del) state.currentId = null;
        save(); renderProjects();
      }
      return;
    }
    const dup = e.target.closest('[data-dup]');
    if (dup){
      const p = state.projects.find(x => x.id === dup.dataset.dup);
      if (p){
        const copy = JSON.parse(JSON.stringify(p));
        copy.id = uid();
        copy.title = (p.title || 'Untitled') + ' (copy)';
        copy.created = copy.updated = Date.now();
        state.projects.push(copy);
        save(); renderProjects();
      }
      return;
    }
    if (e.target.closest('#cardNew')){ $('#importModal').showModal(); return; }
    const open = e.target.closest('[data-open]');
    if (open) openProject(open.dataset.open);
  });

  // import modal
  $('#btnImport').addEventListener('click', () => $('#importModal').showModal());
  $('#btnCancelImport').addEventListener('click', e => { e.preventDefault(); $('#importModal').close(); });
  $('#fileScript').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    const status = $('#importStatus');
    const isPdf = /\.pdf$/i.test(f.name);
    try {
      let text;
      if (isPdf){
        if (typeof pdfjsLib === 'undefined') throw new Error('PDF library not loaded');
        status.textContent = 'Extracting text from PDF…';
        text = await pdfToText(await f.arrayBuffer());
      } else {
        text = await f.text();
      }
      $('#importText').value = text;
      if (!$('#importTitle').value) $('#importTitle').value = f.name.replace(/\.[^.]+$/, '');
      status.textContent = isPdf ? 'PDF text extracted — check it reads correctly, then break it down.' : '';
    } catch (err){
      status.textContent = 'Could not read that file: ' + err.message;
    }
    e.target.value = '';
  });
  $('#btnParse').addEventListener('click', e => {
    e.preventDefault();
    const text = $('#importText').value;
    if (!text.trim()) return;
    const proj = parseScript(text, $('#importTitle').value.trim());
    if (!proj.scenes.length){
      alert('No scene headings found. Headings should look like:\n\nINT. KITCHEN - DAY\nEXT. CAR PARK - NIGHT');
      return;
    }
    $('#importModal').close();
    $('#importText').value = ''; $('#importTitle').value = '';
    addProject(proj);
  });

  // save / open project json
  $('#btnExport').addEventListener('click', () => {
    if (!state.project) return;
    const blob = new Blob([JSON.stringify(state.project, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.project.title || 'breakdown').replace(/[^\w-]+/g, '-').toLowerCase() + '.breakdown.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#fileProject').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    f.text().then(t => {
      try {
        const proj = JSON.parse(t);
        if (!proj.scenes) throw new Error('bad file');
        addProject(proj);
      } catch (err){ alert('That file isn’t a saved breakdown project.'); }
    });
  });

  // schedule: mode switch, inputs, regenerate, versions
  $('#schedModeSwitch').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]');
    if (!b || !state.project) return;
    scheduleParams().mode = b.dataset.mode;
    state.viewingVersionId = null;
    touch(); renderSchedule();
  });
  $('#pagesPerDay').addEventListener('change', () => {
    if (!state.project) return;
    scheduleParams().pagesPerDay = Math.min(12, Math.max(1, parseFloat($('#pagesPerDay').value) || 4));
    touch();
  });
  $('#shootDays').addEventListener('change', () => {
    if (!state.project) return;
    scheduleParams().shootDays = Math.min(120, Math.max(1, Math.round(parseFloat($('#shootDays').value) || 10)));
    touch();
  });
  $('#btnGenSchedule').addEventListener('click', () => {
    state.viewingVersionId = null; // regenerating always returns to the live draft
    renderSchedule();
  });
  $('#btnSaveVersion').addEventListener('click', saveScheduleVersion);
  $('#schedVersions').addEventListener('click', e => {
    const del = e.target.closest('[data-delver]');
    if (del){
      const p = state.project;
      const v = p.schedules.find(x => x.id === del.dataset.delver);
      if (v && confirm(`Delete schedule version “${v.name}”? This can’t be undone.`)){
        p.schedules = p.schedules.filter(x => x.id !== v.id);
        if (state.viewingVersionId === v.id) state.viewingVersionId = null;
        touch(); renderSchedule();
      }
      return;
    }
    const chip = e.target.closest('[data-ver]');
    if (chip){
      state.viewingVersionId = chip.dataset.ver === 'live' ? null : chip.dataset.ver;
      renderSchedule();
    }
  });
  $('#schedule').addEventListener('click', e => {
    if (e.target.closest('[data-verback]')){
      state.viewingVersionId = null;
      renderSchedule();
    }
  });

  // print + share
  $('#btnPrint').addEventListener('click', () => window.print());
  $('#btnShare').addEventListener('click', downloadSharePack);
}

// ---------- init ----------
load();
wireEvents();
if (state.project){
  state.selectedSceneId = state.project.scenes[0]?.id || null;
  setTab('breakdown');
} else {
  setTab('projects');
}
renderAll();
