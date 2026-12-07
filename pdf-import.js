// Reads the form fields of a fillable 5e character sheet PDF (the official
// WotC sheet, or D&D Beyond's PDF export) and turns them into a draft
// character. Parsing is best effort: the user reviews every step afterwards.

const PDFJS_VERSION = '4.10.38';
const PDFJS_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;

let pdfjsPromise = null;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_URL).then(lib => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return lib;
    }).catch(err => {
      pdfjsPromise = null;
      throw new Error('Could not load the PDF reader. Check your internet connection and try again.');
    });
  }
  return pdfjsPromise;
}

/** Returns { fieldName: value } for every form field in the PDF. Checkboxes become booleans. */
export async function readPdfFields(file) {
  const pdfjs = await loadPdfJs();
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const fields = {};
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    for (const a of await page.getAnnotations()) {
      if (a.subtype !== 'Widget' || !a.fieldName) continue;
      let v = a.fieldValue;
      if (a.checkBox || a.radioButton) v = !!v && v !== 'Off';
      else if (Array.isArray(v)) v = v.join(', ');
      else if (v == null) v = '';
      else v = String(v);
      // Several widgets can share one field; keep the first non-empty value.
      if (!(a.fieldName in fields) || (fields[a.fieldName] === '' && v !== '')) fields[a.fieldName] = v;
    }
  }
  await doc.destroy();
  return fields;
}

const SKILL_ABILITY = {
  'Acrobatics': 'DEX', 'Animal Handling': 'WIS', 'Arcana': 'INT', 'Athletics': 'STR', 'Deception': 'CHA',
  'History': 'INT', 'Insight': 'WIS', 'Intimidation': 'CHA', 'Investigation': 'INT', 'Medicine': 'WIS',
  'Nature': 'INT', 'Perception': 'WIS', 'Performance': 'CHA', 'Persuasion': 'CHA', 'Religion': 'INT',
  'Sleight of Hand': 'DEX', 'Stealth': 'DEX', 'Survival': 'WIS',
};

const norm = k => k.toLowerCase().replace(/[^a-z0-9]/g, '');
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// The official sheet numbers its spell lines irregularly ("Spells 1014", ...).
const OFFICIAL_SPELL_LEVELS = (() => {
  const m = new Map();
  const add = (lvl, ids) => ids.forEach(id => m.set('spells' + id, lvl));
  add(0, [1014, ...range(1016, 1022)]);
  add(1, [1015, ...range(1023, 1033)]);
  add(2, [1046, ...range(1034, 1045)]);
  add(3, [1048, 1047, ...range(1049, 1058)]);
  add(4, [1061, 1060, ...range(1062, 1070)]);
  add(5, [1074, 1073, ...range(1075, 1081)]);
  add(6, [1083, 1082, ...range(1084, 1090)]);
  add(7, [1092, 1091, ...range(1093, 1099)]);
  add(8, [10101, 10100, ...range(10102, 10106)]);
  add(9, [10108, 10107, ...range(10109, 10113)]);
  return m;
})();

function castingTime(raw) {
  const t = (raw || '').trim();
  if (/^\d*\s*BA$/i.test(t)) return '1 Bonus Action';
  if (/^\d*\s*R$/i.test(t)) return '1 Reaction';
  if (/^\d*\s*A$/i.test(t)) return '1 Action';
  return t;
}

function levelFromHeader(text) {
  if (/cantrip/i.test(text)) return 0;
  const m = /(\d)/.exec(text);
  return m ? Number(m[1]) : null;
}

/** Turns raw PDF fields into a partial character plus a count of filled fields. */
export function characterFromPdfFields(fields) {
  const byNorm = new Map();
  let filled = 0;
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string' && v.trim()) filled++;
    // Some sheets repeat a field name in another case (D&D Beyond has blank "SpellName0" beside
    // "spellName0"), so a blank duplicate must not replace a filled one.
    const n = norm(k), prev = byNorm.get(n);
    if (prev === undefined || prev === '' || prev === false) byNorm.set(n, v);
  }
  const text = key => {
    const v = byNorm.get(key);
    return typeof v === 'string' ? v.trim() : '';
  };
  const first = (...keys) => keys.map(text).find(Boolean) || '';

  const race = first('race', 'species');
  const classLevel = first('classlevel', 'class');
  const background = first('background');

  const stats = [
    ['AC', first('ac', 'armorclass')],
    // "30 ft. (Walking)" -> "30ft"
    ['Speed', first('speed').replace(/\s*\([^)]*\)/g, '').replace(/\s*ft\.?/gi, 'ft').trim()],
    ['Prof', first('profbonus', 'proficiencybonus')],
    ['Initiative', first('initiative', 'init')],
    ['Spell DC', first('spellsavedc2', 'spellsavedc', 'spellsavedc0')],
    ['Spell Atk', first('spellatkbonus2', 'spellatkbonus', 'spellatkbonus0')],
    ['Pass. Perc', first('passive', 'passive1', 'passiveperception')],
  ].map(([label, value]) => ({ label, value }));

  // Ability scores: "STR" .. "CHA" on both the official sheet and D&D Beyond's export.
  const abilities = Object.fromEntries(['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].map(k => [k, first(k.toLowerCase())]));

  // Skills: D&D Beyond marks "<Skill>Prof" with P (proficient) or E (expertise). The official sheet
  // has unlabeled checkboxes 23-40 in alphabetical order and no expertise box, so there (or when a
  // sheet has neither) we compare the printed total with the ability modifier and Prof bonus.
  const pb = parseInt(first('profbonus', 'proficiencybonus'), 10) || 0;
  // Saving throws: "ST Strength" totals; D&D Beyond marks "StrProf" with a dot, the official sheet
  // uses checkboxes 11 and 18-22. A bonus every save shares (Cloak of Protection) is the most common
  // leftover once the modifier and proficiency are taken off.
  const SAVE_NAMES = { STR: 'strength', DEX: 'dexterity', CON: 'constitution', INT: 'intelligence', WIS: 'wisdom', CHA: 'charisma' };
  const SAVE_BOXES = { STR: 11, DEX: 18, CON: 19, INT: 20, WIS: 21, CHA: 22 };
  const saves = {};
  const leftovers = [];
  for (const [ab, word] of Object.entries(SAVE_NAMES)) {
    const marker = byNorm.get(`${ab.toLowerCase()}prof`);
    const box = byNorm.get(`checkbox${SAVE_BOXES[ab]}`);
    saves[ab] = typeof marker === 'string' ? marker.trim() !== '' : box === true;
    const total = parseInt(first(`st${word}`), 10);
    const score = parseInt(abilities[ab], 10);
    if (Number.isFinite(total) && Number.isFinite(score)) leftovers.push(total - Math.floor((score - 10) / 2) - (saves[ab] ? pb : 0));
  }
  const counts = leftovers.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map());
  const saveBonus = leftovers.length ? [...counts].sort((a, b) => b[1] - a[1])[0][0] : 0;

  const skills = {};
  Object.entries(SKILL_ABILITY).sort(([a], [b]) => a.localeCompare(b)).forEach(([name, ab], idx) => {
    const key = norm(name);
    const marker = byNorm.get(`${key}prof`);
    const total = parseInt(first(key, key.slice(0, 6)), 10);
    const score = parseInt(abilities[ab], 10);
    const diff = Number.isFinite(total) && Number.isFinite(score) && pb ? total - Math.floor((score - 10) / 2) : null;
    let lvl = '';
    if (typeof marker === 'string') lvl = /^E/i.test(marker.trim()) ? 'expert' : /^P/i.test(marker.trim()) ? 'prof' : '';
    else if (typeof byNorm.get(`checkbox${23 + idx}`) === 'boolean') {
      if (byNorm.get(`checkbox${23 + idx}`)) lvl = diff === 2 * pb ? 'expert' : 'prof';
    }
    else if (diff === 2 * pb) lvl = 'expert';
    else if (diff === pb) lvl = 'prof';
    skills[name] = lvl;
  });

  // Weapons: "Wpn Name", "Wpn Name 2", ... with "Wpn1 AtkBonus", "Wpn1 Damage", ...
  const attacks = [];
  for (const key of byNorm.keys()) {
    const m = /^wpnname(\d*)$/.exec(key);
    if (!m) continue;
    const i = m[1] || '1';
    const name = text(key);
    if (!name) continue;
    attacks.push({ i: Number(i), name, hit: text(`wpn${i}atkbonus`), range: '', dmg: text(`wpn${i}damage`), note: '' });
  }
  attacks.sort((a, b) => a.i - b.i).forEach(a => delete a.i);

  // Spell slots on the official sheet: "SlotsTotal 19" .. "SlotsTotal 27" = levels 1..9.
  const spellSlots = range(19, 27).map(n => parseInt(text(`slotstotal${n}`), 10) || 0);

  const spells = [];
  // Official sheet.
  for (const [key, level] of OFFICIAL_SPELL_LEVELS) {
    const name = text(key);
    if (name) spells.push({ name, level, time: '', range: '', comp: '', dur: '', save: '', summary: '', note: '', always: level === 0 });
  }
  // D&D Beyond export: spellName0, spellCastingTime0, ... The level headers ("=== 1st LEVEL ===",
  // with "4 Slots OOOO" beside them) are numbered separately from the spells, so walk the fields
  // in page order and apply whichever header came last.
  let level = null;
  const seen = new Map();
  for (const key of byNorm.keys()) {
    const h = /^spellheader(\d+)$/.exec(key);
    if (h) {
      level = levelFromHeader(text(key));
      const slots = parseInt(text(`spellslotheader${h[1]}`), 10);
      if (level >= 1 && slots > 0) spellSlots[level - 1] = slots;
      continue;
    }
    const m = /^spellname(\d+)$/.exec(key);
    if (!m || level == null) continue;
    const i = m[1];
    const ritual = /\[R\]$/.test(text(key));
    const name = text(key).replace(/\s*\[R\]$/, '');
    const always = level === 0 || text(`spellprepared${i}`) === 'P';
    const dup = seen.get(`${level}:${name}`);
    if (dup) { dup.always ||= always; continue; }
    if (!name) continue;
    const spell = {
      name, level,
      time: castingTime(text(`spellcastingtime${i}`)),
      range: text(`spellrange${i}`),
      comp: text(`spellcomponents${i}`),
      dur: text(`spellduration${i}`),
      save: text(`spellsavehit${i}`).replace(/^--$/, ''),
      summary: '', note: (ritual ? 'Ritual. ' : '') + text(`spellnotes${i}`),
      always,
    };
    seen.set(`${level}:${name}`, spell);
    spells.push(spell);
  }

  const featureText = [...byNorm.keys()]
    .filter(k => k === 'featuresandtraits' || /^featurestraits\d*$/.test(k) || k === 'features')
    .sort().map(text).filter(Boolean).join('\n\n');

  return {
    filled,
    character: {
      name: first('charactername', 'charactername2', 'name'),
      subtitle: [race, classLevel, background].filter(Boolean).join(' · '),
      abilities,
      skills,
      saves,
      saveBonus,
      hpMax: parseInt(first('hpmax', 'maxhp', 'hitpointmaximum'), 10) || 10,
      stats,
      spellSlots,
      attacks,
      spells,
      reference: featureText,
    },
  };
}
