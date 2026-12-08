import { readPdfFields, characterFromPdfFields } from './pdf-import.js';

// ---------------------------------------------------------------------------
// Data model & storage
// ---------------------------------------------------------------------------
// Everything lives in this browser's localStorage under one key. An exported
// file is the same { character, state } wrapped with a format marker, so the
// user can move a character between devices by hand.

const STORE_KEY = 'adhdnd:v1';
const FILE_FORMAT = 'adhdnd-character';
const FILE_VERSION = 1;
const SAMPLE_URL = 'samples/niamh.json';
const LEVEL_LABEL = ['Cantrip', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
const SHORT_REST = [['none', 'Long rest only'], ['one', 'Short rest: regain 1'], ['full', 'Short rest: regain all']];
const BUCKETS = [['action', 'Action'], ['bonus', 'Bonus Action'], ['reaction', 'Reaction']];

const app = document.getElementById('app');
const $ = sel => app.querySelector(sel);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = v => (v == null ? '' : String(v));
const toInt = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const arr = v => (Array.isArray(v) ? v : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const uid = () => Math.random().toString(36).slice(2, 9);
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, str(o?.[k])]));
const slug = s => str(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const ABILITIES = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
const modOf = score => Math.floor((score - 10) / 2);
const signed = n => (n >= 0 ? `+${n}` : `−${-n}`);
const abilityMod = score => signed(modOf(score));
// 5.5e skills by ability.
const SKILLS = {
  STR: ['Athletics'],
  DEX: ['Acrobatics', 'Sleight of Hand', 'Stealth'],
  CON: [],
  INT: ['Arcana', 'History', 'Investigation', 'Nature', 'Religion'],
  WIS: ['Animal Handling', 'Insight', 'Medicine', 'Perception', 'Survival'],
  CHA: ['Deception', 'Intimidation', 'Performance', 'Persuasion'],
};
const SKILL_NAMES = Object.values(SKILLS).flat();
const SKILL_LEVELS = [['', 'Not proficient'], ['prof', 'Proficient'], ['expert', 'Expertise']];

function blankCharacter() {
  return {
    name: '',
    subtitle: '',
    hpMax: 10,
    abilities: Object.fromEntries(ABILITIES.map(a => [a, ''])),
    skills: Object.fromEntries(SKILL_NAMES.map(s => [s, ''])), // '' | 'prof' | 'expert'
    saves: Object.fromEntries(ABILITIES.map(a => [a, false])), // saving throw proficiency
    saveBonus: 0, // added to every save, e.g. Cloak of Protection
    stats: ['AC', 'Speed', 'Prof', 'Initiative', 'Spell DC', 'Spell Atk', 'Pass. Perc'].map(label => ({ label, value: '' })),
    spellSlots: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    resources: [], // { id, name, max, shortRest: 'none' | 'one' | 'full' }
    attacks: [],   // { name, hit, range, dmg, note }
    spells: [],    // { name, level, time, range, comp, dur, save, summary, note, always }
    features: [],  // { name, type: 'action' | 'bonus' | 'reaction', desc }
    transform: { enabled: false, name: 'Wild Shape', resourceId: '', tempHp: 0, desc: '', banner: '' },
    forms: [],     // { name, ac, hp, speed, attacks }
    reference: '',
  };
}

/** Cleans up a character from any source (wizard, file, PDF). Drops rows with no name. */
function normalizeCharacter(raw) {
  const r = obj(raw);
  const c = blankCharacter();
  c.name = str(r.name).trim();
  c.subtitle = str(r.subtitle).trim();
  c.hpMax = Math.max(1, toInt(r.hpMax, 10));
  const ab = obj(r.abilities);
  for (const a of ABILITIES) { const n = toInt(ab[a], NaN); c.abilities[a] = n >= 1 && n <= 30 ? String(n) : ''; }
  const sv = obj(r.saves);
  for (const a of ABILITIES) c.saves[a] = !!sv[a];
  c.saveBonus = toInt(r.saveBonus, 0);
  const sk = obj(r.skills);
  for (const s of SKILL_NAMES) c.skills[s] = SKILL_LEVELS.some(([v]) => v && v === sk[s]) ? sk[s] : '';
  if (Array.isArray(r.stats)) c.stats = r.stats.map(s => pick(s, ['label', 'value'])).filter(s => s.label.trim());
  c.spellSlots = c.spellSlots.map((_, i) => Math.max(0, toInt(arr(r.spellSlots)[i], 0)));
  const ids = new Set();
  c.resources = arr(r.resources).map(x => {
    let id = str(x?.id) || uid();
    while (ids.has(id)) id = uid();
    ids.add(id);
    return { id, name: str(x?.name).trim(), max: Math.max(0, toInt(x?.max, 0)), shortRest: SHORT_REST.some(([v]) => v === x?.shortRest) ? x.shortRest : 'none' };
  }).filter(x => x.name);
  c.attacks = arr(r.attacks).map(a => pick(a, ['name', 'hit', 'range', 'dmg', 'note'])).filter(a => a.name.trim());
  c.spells = arr(r.spells).map(s => ({
    ...pick(s, ['name', 'time', 'range', 'comp', 'dur', 'save', 'summary', 'note']),
    level: clamp(toInt(s?.level, 0), 0, 9),
    always: !!s?.always,
  })).filter(s => s.name.trim());
  c.features = arr(r.features).map(f => ({
    name: str(f?.name), desc: str(f?.desc),
    type: BUCKETS.some(([v]) => v === f?.type) ? f.type : 'action',
  })).filter(f => f.name.trim());
  const t = obj(r.transform);
  c.transform = {
    enabled: !!t.enabled,
    name: str(t.name).trim() || 'Wild Shape',
    resourceId: c.resources.some(x => x.id === t.resourceId) ? t.resourceId : '',
    tempHp: Math.max(0, toInt(t.tempHp, 0)),
    desc: str(t.desc),
    banner: str(t.banner),
  };
  c.forms = arr(r.forms).map(f => pick(f, ['name', 'ac', 'hp', 'speed', 'attacks']));
  c.reference = str(r.reference);
  return c;
}

function freshState(c) {
  return {
    hp: c.hpMax, temp: 0,
    slots: [...c.spellSlots],
    res: Object.fromEntries(c.resources.map(r => [r.id, r.max])),
    conc: false, concSpell: '', shifted: false,
    prep: {}, notes: {},
  };
}

/** Fits saved play state to a (possibly edited) character. */
function normalizeState(raw, c) {
  const f = freshState(c);
  if (!raw || typeof raw !== 'object') return f;
  return {
    hp: clamp(toInt(raw.hp, f.hp), 0, c.hpMax),
    temp: Math.max(0, toInt(raw.temp, 0)),
    slots: c.spellSlots.map((m, i) => clamp(toInt(arr(raw.slots)[i], m), 0, m)),
    res: Object.fromEntries(c.resources.map(r => [r.id, clamp(toInt(obj(raw.res)[r.id], r.max), 0, r.max)])),
    conc: !!raw.conc,
    concSpell: str(raw.concSpell),
    shifted: !!raw.shifted && c.transform.enabled,
    prep: { ...obj(raw.prep) },
    notes: { ...obj(raw.notes) },
  };
}

function loadStored() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY));
    if (!d || !d.character) return null;
    const character = normalizeCharacter(d.character);
    return { character, state: normalizeState(d.state, character) };
  } catch { return null; }
}

let current = loadStored(); // { character, state } or null
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(current)); }

function parseCharacterFile(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("That isn't an ADHD&D character file (it isn't valid JSON)."); }
  if (!d || d.format !== FILE_FORMAT || !d.character) throw new Error("That isn't an ADHD&D character file.");
  if (toInt(d.version, 0) > FILE_VERSION) throw new Error('That file was made by a newer version of ADHD&D. Reload the page and try again.');
  const character = normalizeCharacter(d.character);
  return { character, state: normalizeState(d.state, character) };
}

function exportCharacter() {
  const data = { format: FILE_FORMAT, version: FILE_VERSION, exportedAt: new Date().toISOString(), ...current };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug(current.character.name) || 'character'}.adhdnd.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Character file downloaded');
}

/** Asks before a new character replaces the one on this device. */
function confirmReplace(newName) {
  if (!current) return true;
  const old = current.character.name || 'your current character';
  return confirm(`This replaces ${old} on this device${newName ? ` with ${newName}` : ''}.\n\nExport ${old} first if you want to keep a copy. Continue?`);
}

async function loadSample() {
  const res = await fetch(SAMPLE_URL);
  if (!res.ok) throw new Error("Couldn't load the sample character.");
  return parseCharacterFile(await res.text());
}

// The first version of the site stored Niamh's play state under nd_* keys.
const hasLegacyData = () => localStorage.getItem('nd_hp') !== null;
async function restoreLegacy() {
  const L = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const { character } = await loadSample();
  if (Array.isArray(L('nd_wildforms'))) character.forms = normalizeCharacter({ forms: L('nd_wildforms') }).forms;
  const state = normalizeState({
    hp: L('nd_hp'), temp: L('nd_temp'),
    slots: [L('nd_s1'), L('nd_s2'), L('nd_s3')],
    res: { wild: L('nd_wild') },
    conc: L('nd_conc'), concSpell: L('nd_concSpell'), shifted: L('nd_shifted'),
    prep: L('nd_prep'), notes: L('nd_notes'),
  }, character);
  return { character, state };
}

// ---------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------

let toastTimer;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function pickFile(accept) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files[0] || null));
    input.click();
  });
}

/** Escapes text, then allows **bold** and line breaks. */
const richText = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');

function show(view) {
  window.scrollTo(0, 0);
  view();
}

// ---------------------------------------------------------------------------
// Welcome / onboarding
// ---------------------------------------------------------------------------

function showWelcome() {
  const legacy = !current && hasLegacyData();
  app.innerHTML = `
    <header class="brand">
      <h1>ADHD&amp;D</h1>
      <div class="sub">A combat dashboard for people who can't keep track of everything.</div>
    </header>
    ${current ? `<p><button class="linkbtn" id="backBtn">← Back to ${esc(current.character.name)}</button></p>` : ''}
    ${legacy ? `<div class="msg">We found saved progress for Niamh from the earlier version of this site.
      <div class="btnrow"><button class="btn primary" id="legacyBtn">Restore Niamh</button></div></div>` : ''}
    <div class="choices">
      <button class="choice" id="pdfBtn"><b>📄 Import a character sheet</b><span>A fillable 5e PDF, like the official sheet or D&amp;D Beyond's PDF export. You'll check what we read before you start.</span></button>
      <button class="choice" id="manualBtn"><b>✏️ Set up by hand</b><span>Five short steps. Skip anything you don't need; you can edit it all later.</span></button>
      <button class="choice" id="fileBtn"><b>📂 Open an ADHD&amp;D file</b><span>A character you exported before, from this device or another one.</span></button>
    </div>
    <div class="msg" id="welcomeMsg" hidden></div>
    <p class="refnote">Your character is saved in this browser only. There are no accounts: to use it on another device, export a file and open it there.
      Just looking? <button class="linkbtn" id="sampleBtn">Try the sample character</button>.</p>`;

  const msg = (text, isErr) => {
    const el = $('#welcomeMsg');
    el.hidden = !text;
    el.className = 'msg' + (isErr ? ' err' : '');
    el.textContent = text || '';
  };

  $('#backBtn')?.addEventListener('click', () => show(showDashboard));
  $('#manualBtn').addEventListener('click', () => startWizard(blankCharacter()));

  $('#pdfBtn').addEventListener('click', async () => {
    const file = await pickFile('application/pdf,.pdf');
    if (!file) return;
    msg('Reading your sheet…');
    try {
      const { character, filled } = characterFromPdfFields(await readPdfFields(file));
      if (!filled) {
        msg("We couldn't find any filled-in form fields in that PDF. If it's a scan or a flattened PDF, set up by hand instead.", true);
        return;
      }
      startWizard({ ...blankCharacter(), ...character }, {
        note: `We read ${filled} filled-in fields from ${file.name}. Check each step: anything we couldn't read is blank, and spell levels may need fixing.`,
      });
    } catch (err) {
      console.error(err);
      msg(`Couldn't read that PDF. ${err.message}`, true);
    }
  });

  $('#fileBtn').addEventListener('click', async () => {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
      const data = parseCharacterFile(await file.text());
      if (!confirmReplace(data.character.name)) return;
      current = data;
      save();
      toast(`Loaded ${data.character.name || 'character'}`);
      show(showDashboard);
    } catch (err) {
      msg(err.message, true);
    }
  });

  $('#sampleBtn').addEventListener('click', async () => {
    try {
      const data = await loadSample();
      if (!confirmReplace(data.character.name)) return;
      current = data;
      save();
      show(showDashboard);
    } catch (err) {
      msg(err.message, true);
    }
  });

  $('#legacyBtn')?.addEventListener('click', async () => {
    try {
      current = await restoreLegacy();
      save();
      toast('Niamh restored');
      show(showDashboard);
    } catch (err) {
      msg(err.message, true);
    }
  });
}

// ---------------------------------------------------------------------------
// Setup wizard (also used for "Edit character")
// ---------------------------------------------------------------------------

let wiz = null; // { draft, step, editing, note }

function startWizard(character, { editing = false, note = '' } = {}) {
  wiz = { draft: structuredClone(character), step: 0, editing, note };
  show(renderWizard);
}

/** One labelled form control. `bind` is either 'path.to.field' or {list, i, f}. */
function fld(label, bind, value, { type = 'text', options = null, cls = '', area = false, num = false, rerender = false, placeholder = '' } = {}) {
  const attrs = (typeof bind === 'string'
    ? `data-bind="${esc(bind)}"`
    : `data-list="${esc(bind.list)}" data-i="${bind.i}" data-f="${esc(bind.f)}"`)
    + (num ? ' data-num="1"' : '') + (rerender ? ' data-rerender="1"' : '');
  if (type === 'checkbox') {
    return `<label class="fld chk ${cls}"><input type="checkbox" ${attrs} ${value ? 'checked' : ''}> ${esc(label)}</label>`;
  }
  let ctl;
  if (options) {
    ctl = `<select ${attrs}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else if (area) {
    ctl = `<textarea ${attrs} rows="${area === true ? 3 : area}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`;
  } else {
    const numAttrs = type === 'number' ? ' inputmode="numeric" min="0"' : '';
    ctl = `<input type="${type}" ${attrs} value="${esc(value)}" placeholder="${esc(placeholder)}"${numAttrs}>`;
  }
  return `<label class="fld ${cls}"><span>${esc(label)}</span>${ctl}</label>`;
}

function listRows(list, items, rowFields, addLabel, emptyText) {
  const rows = items.map((item, i) => `
    <div class="rowedit">${rowFields(item, i)}
      <button type="button" class="rmbtn" data-rm="${list}" data-i="${i}" aria-label="Remove">Remove</button>
    </div>`).join('');
  return `${rows || (emptyText ? `<p class="refnote">${esc(emptyText)}</p>` : '')}
    <button type="button" class="addbtn" data-add="${list}">+ ${esc(addLabel)}</button>`;
}

const NEW_ROW = {
  stats: () => ({ label: '', value: '' }),
  resources: () => ({ id: uid(), name: '', max: 1, shortRest: 'none' }),
  attacks: () => ({ name: '', hit: '', range: '', dmg: '', note: '' }),
  spells: () => ({ name: '', level: 1, time: '1 Action', range: '', comp: '', dur: '', save: '', summary: '', note: '', always: false }),
  features: () => ({ name: '', type: 'action', desc: '' }),
};

const STEPS = [
  {
    title: 'Basics',
    intro: 'Name, hit points, and the numbers you glance at most.',
    body: d => `
      <div class="fields">
        ${fld('Character name', 'name', d.name, { cls: 'wide', placeholder: 'e.g. Niamh Líadin' })}
        ${fld('Race · class · level', 'subtitle', d.subtitle, { cls: 'wide', placeholder: 'e.g. Elf Druid 6 · Circle of the Moon' })}
        ${fld('Max HP', 'hpMax', d.hpMax, { type: 'number', num: true, cls: 'small' })}
      </div>
      <h3>Ability scores</h3>
      <p class="refnote">The raw scores (e.g. 16). Modifiers are worked out for you. Leave blank to hide.</p>
      <div class="fields">${ABILITIES.map(a => fld(a, `abilities.${a}`, d.abilities[a], { cls: 'small', placeholder: '10' })).join('')}</div>
      <h3>Saving throws</h3>
      <p class="refnote">Tick the saves you're proficient in. Bonus is added to every save (e.g. +1 from a Cloak of Protection).</p>
      <div class="savegrid">${ABILITIES.map(a => fld(a, `saves.${a}`, d.saves[a], { type: 'checkbox' })).join('')}</div>
      <div class="fields">${fld('Bonus to all saves', 'saveBonus', d.saveBonus, { cls: 'small', placeholder: '0' })}</div>
      <h3>Skills</h3>
      <p class="refnote">Tap an ability on your dashboard to see its skills. Modifiers use your ability scores and the Prof stat below.</p>
      <div class="skillgrid">${SKILL_NAMES.map(s => fld(s, `skills.${s}`, d.skills[s], { options: SKILL_LEVELS })).join('')}</div>
      <h3>Quick stats</h3>
      <p class="refnote">Shown as chips at the top of your dashboard. Leave a value blank to hide it.</p>
      ${listRows('stats', d.stats, (s, i) => `
        ${fld('Label', { list: 'stats', i, f: 'label' }, s.label)}
        ${fld('Value', { list: 'stats', i, f: 'value' }, s.value)}`, 'Add a stat')}`,
  },
  {
    title: 'Resources',
    intro: 'Things that get used up and come back when you rest.',
    body: d => `
      <h3>Spell slots</h3>
      <p class="refnote">How many of each level you get. Leave at 0 if you don't cast spells.</p>
      <div class="fields">
        ${d.spellSlots.map((n, i) => fld(`Level ${i + 1}`, `spellSlots.${i}`, n, { type: 'number', num: true, cls: 'small' })).join('')}
      </div>
      <h3>Other resources</h3>
      <p class="refnote">Anything with limited uses: Wild Shape, Ki, Rage, Channel Divinity, Bardic Inspiration, a once-a-day feat…</p>
      ${listRows('resources', d.resources, (r, i) => `
        ${fld('Name', { list: 'resources', i, f: 'name' }, r.name)}
        ${fld('Uses', { list: 'resources', i, f: 'max' }, r.max, { type: 'number', num: true, cls: 'small' })}
        ${fld('Recharges', { list: 'resources', i, f: 'shortRest' }, r.shortRest, { options: SHORT_REST })}`, 'Add a resource')}`,
  },
  {
    title: 'Attacks',
    intro: 'Weapons and attack cantrips you use with your Action.',
    body: d => listRows('attacks', d.attacks, (a, i) => `
      ${fld('Name', { list: 'attacks', i, f: 'name' }, a.name)}
      ${fld('To hit', { list: 'attacks', i, f: 'hit' }, a.hit, { cls: 'small', placeholder: '+5' })}
      ${fld('Range', { list: 'attacks', i, f: 'range' }, a.range, { cls: 'small', placeholder: 'melee' })}
      ${fld('Damage', { list: 'attacks', i, f: 'dmg' }, a.dmg, { placeholder: '1d8+3 slashing' })}
      ${fld('Notes', { list: 'attacks', i, f: 'note' }, a.note, { cls: 'wide' })}`, 'Add an attack', 'No attacks yet.'),
  },
  {
    title: 'Spells',
    intro: 'Your spell list. Casting time decides whether a spell shows up under Action, Bonus Action or Reaction.',
    body: d => `
      <datalist id="castTimes"><option value="1 Action"><option value="1 Bonus Action"><option value="1 Reaction"><option value="1 min"><option value="10 min"></datalist>
      <p class="refnote">Tick <b>Always prepared</b> for cantrips and spells you never swap out. The rest go on a checklist you tick each session.</p>
      ${listRows('spells', d.spells, (s, i) => `
        ${fld('Name', { list: 'spells', i, f: 'name' }, s.name)}
        ${fld('Level', { list: 'spells', i, f: 'level' }, s.level, { options: LEVEL_LABEL.map((l, n) => [n, l]), num: true, cls: 'small' })}
        ${fld('Casting time', { list: 'spells', i, f: 'time' }, s.time).replace('<input', '<input list="castTimes"')}
        ${fld('Range', { list: 'spells', i, f: 'range' }, s.range)}
        ${fld('Components', { list: 'spells', i, f: 'comp' }, s.comp, { cls: 'small', placeholder: 'V,S,M' })}
        ${fld('Duration', { list: 'spells', i, f: 'dur' }, s.dur)}
        ${fld('Save / attack', { list: 'spells', i, f: 'save' }, s.save, { placeholder: 'DEX 14' })}
        ${fld('One-line reminder', { list: 'spells', i, f: 'summary' }, s.summary, { cls: 'wide', placeholder: 'what it does, in a few words' })}
        ${fld('Notes', { list: 'spells', i, f: 'note' }, s.note, { cls: 'wide' })}
        ${fld('Always prepared', { list: 'spells', i, f: 'always' }, s.always, { type: 'checkbox' })}`, 'Add a spell', 'No spells yet. Skip this step if you don\'t cast spells.')}`,
  },
  {
    title: 'Features & notes',
    intro: 'Class features you use on your turn, plus anything you want on hand.',
    body: d => {
      const t = d.transform;
      const resOptions = [['', 'Nothing'], ...d.resources.filter(r => r.name.trim()).map(r => [r.id, r.name])];
      return `
      <h3>Features you use in combat</h3>
      ${listRows('features', d.features, (f, i) => `
        ${fld('Name', { list: 'features', i, f: 'name' }, f.name)}
        ${fld('Uses your', { list: 'features', i, f: 'type' }, f.type, { options: BUCKETS })}
        ${fld('What it does', { list: 'features', i, f: 'desc' }, f.desc, { cls: 'wide', area: 2 })}`, 'Add a feature', 'e.g. Second Wind, Cunning Action, Opportunity Attack.')}
      <h3>Transformation</h3>
      <div class="fields">
        ${fld('This character can transform (Wild Shape and similar)', 'transform.enabled', t.enabled, { type: 'checkbox', rerender: true })}
        ${t.enabled ? `
          ${fld('Called', 'transform.name', t.name)}
          ${fld('Uses up one', 'transform.resourceId', t.resourceId, { options: resOptions })}
          ${fld('Temp HP gained', 'transform.tempHp', t.tempHp, { type: 'number', num: true, cls: 'small' })}
          ${fld('Rules when you transform', 'transform.desc', t.desc, { cls: 'wide', area: 2 })}
          ${fld('Reminder while transformed', 'transform.banner', t.banner, { cls: 'wide', area: 2 })}` : ''}
      </div>
      <h3>Quick reference</h3>
      ${fld('Resistances, feats, traits: anything you want to see at a glance. **Double asterisks** make text bold.', 'reference', d.reference, { cls: 'wide', area: 6 })}`;
    },
  },
];

function setPath(target, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const parent = keys.reduce((o, k) => o[k], target);
  parent[last] = value;
}

function readInput(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.dataset.num) return Math.max(0, toInt(el.value, 0));
  return el.value;
}

function renderWizard() {
  const { draft, step, editing } = wiz;
  const S = STEPS[step];
  const last = step === STEPS.length - 1;
  const nav = `
    <div class="wiznav">
      <button type="button" class="btn" data-wiz="back">${step === 0 ? 'Cancel' : '← Back'}</button>
      <button type="button" class="btn primary" data-wiz="next">${last ? (editing ? 'Save changes' : 'Finish') : 'Next →'}</button>
    </div>`;
  app.innerHTML = `
    <nav class="steps" aria-label="Setup steps">${STEPS.map((s, i) =>
      `<button type="button" data-step="${i}" class="${i === step ? 'on' : i < step ? 'done' : ''}" ${i === step ? 'aria-current="step"' : ''}>${i + 1}. ${esc(s.title)}</button>`).join('')}</nav>
    <h1>${esc(S.title)}</h1>
    <div class="sub">${esc(S.intro)}</div>
    ${nav}
    ${wiz.note && step === 0 ? `<div class="msg">${esc(wiz.note)}</div>` : ''}
    <div class="card plain wizbody" id="wizBody">${S.body(draft)}</div>
    <div class="msg err" id="wizErr" role="alert" hidden></div>
    ${nav}`;

  const body = $('#wizBody');
  const rerenderBody = () => { body.innerHTML = STEPS[wiz.step].body(wiz.draft); };

  const onField = e => {
    const el = e.target;
    if (el.dataset.list) draft[el.dataset.list][+el.dataset.i][el.dataset.f] = readInput(el);
    else if (el.dataset.bind) setPath(draft, el.dataset.bind, readInput(el));
    else return;
    if (el.dataset.rerender && e.type === 'change') rerenderBody();
  };
  body.addEventListener('input', onField);
  body.addEventListener('change', onField);

  body.addEventListener('click', e => {
    const add = e.target.closest('[data-add]');
    const rm = e.target.closest('[data-rm]');
    if (add) {
      const list = add.dataset.add;
      draft[list].push(NEW_ROW[list]());
      rerenderBody();
      const rows = body.querySelectorAll('.rowedit');
      rows[rows.length - 1]?.querySelector('input,select,textarea')?.focus();
    } else if (rm) {
      draft[rm.dataset.rm].splice(+rm.dataset.i, 1);
      rerenderBody();
    }
  });

  const go = i => {
    if (i > 0 && !draft.name.trim()) {
      wiz.step = 0;
      renderWizard();
      const err = $('#wizErr');
      err.hidden = false;
      err.textContent = 'Give your character a name first.';
      $('[data-bind="name"]').focus();
      return;
    }
    wiz.step = i;
    show(renderWizard);
  };

  app.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => go(+b.dataset.step)));
  const next = () => (last ? finishWizard() : go(step + 1));
  const back = () => {
    if (step > 0) return go(step - 1);
    if (editing) { wiz = null; return show(showDashboard); }
    if (draft.name.trim() && !confirm('Discard this character setup?')) return;
    wiz = null;
    show(showWelcome);
  };
  app.querySelectorAll('[data-wiz]').forEach(b => b.addEventListener('click', b.dataset.wiz === 'next' ? next : back));
}

function finishWizard() {
  if (!wiz.draft.name.trim()) {
    wiz.step = 0;
    return renderWizard();
  }
  const character = normalizeCharacter(wiz.draft);
  const editing = wiz.editing && current;
  if (!editing && !confirmReplace(character.name)) return;
  const state = editing ? normalizeState(current.state, character) : freshState(character);
  current = { character, state };
  save();
  wiz = null;
  if (editing) {
    toast('Changes saved');
    show(showDashboard);
  } else {
    show(showFinish);
  }
}

function showFinish() {
  const name = esc(current.character.name);
  app.innerHTML = `
    <h1>${name} is ready 🎉</h1>
    <div class="sub">One last thing: save a copy of your character.</div>
    <div class="card plain">
      <p>${name} is saved in this browser only. Export a character file to back it up, or to move it to another device:
      open this site there and choose <b>Open an ADHD&amp;D file</b>.</p>
      <div class="btnrow">
        <button class="btn primary" id="exportBtn">⬇ Export character file</button>
        <button class="btn" id="goBtn">Open dashboard →</button>
      </div>
    </div>`;
  $('#exportBtn').addEventListener('click', exportCharacter);
  $('#goBtn').addEventListener('click', () => show(showDashboard));
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const bucketOf = time => {
  const t = str(time).toLowerCase();
  if (t.includes('bonus')) return 'bonus';
  if (t.includes('reaction')) return 'reaction';
  return 'action';
};

function trackerRow(label, key, max) {
  return `
    <div class="tracker-row">
      <div class="label">${esc(label)}</div>
      <div class="box">
        <button type="button" data-t="${esc(key)}" data-d="-1" aria-label="${esc(label)} down one">–</button>
        <span class="val"><span data-v="${esc(key)}"></span>${max != null ? ` / ${max}` : ''}</span>
        <button type="button" data-t="${esc(key)}" data-d="1" aria-label="${esc(label)} up one">+</button>
      </div>
    </div>`;
}

function trackerGet(key) {
  const s = current.state;
  if (key === 'hp') return s.hp;
  if (key === 'temp') return s.temp;
  const [kind, id] = key.split(/:(.*)/s);
  return kind === 'slot' ? s.slots[+id] : s.res[id];
}
function trackerMax(key) {
  const c = current.character;
  if (key === 'hp') return c.hpMax;
  if (key === 'temp') return Infinity;
  const [kind, id] = key.split(/:(.*)/s);
  return kind === 'slot' ? c.spellSlots[+id] : (c.resources.find(r => r.id === id)?.max ?? 0);
}
function trackerSet(key, v) {
  const s = current.state;
  v = clamp(v, 0, trackerMax(key));
  if (key === 'hp') s.hp = v;
  else if (key === 'temp') s.temp = v;
  else {
    const [kind, id] = key.split(/:(.*)/s);
    if (kind === 'slot') s.slots[+id] = v; else s.res[id] = v;
  }
}

/** One row of equal-width stat boxes; on narrow screens it splits into two even rows. */
function statRow(boxes, cls = '') {
  if (!boxes.length) return '';
  return `<div class="statbar ${cls}" style="--n:${boxes.length};--half:${Math.ceil(boxes.length / 2)}">${boxes.join('')}</div>`;
}

function showDashboard() {
  if (!current) return show(showWelcome);
  const c = current.character;
  const t = c.transform;
  const toPrep = c.spells.filter(s => !s.always);
  const prepLevels = [...new Set(toPrep.map(s => s.level))].sort((a, b) => a - b);

  const hasSlots = c.spellSlots.some(m => m > 0);
  const conc = c.spells.length ? `
      <div class="concrow" style="margin-top:10px;">
        <div class="toggle" id="concToggle" role="switch" tabindex="0" aria-label="Concentrating">
          <div class="switch" id="concSwitch"></div>
          <span>Concentrating</span>
        </div>
        <select class="concinput" id="concSpell" aria-label="Concentrating on which spell"></select>
        <input class="concinput" id="concOther" placeholder="type the spell" aria-label="Other spell" hidden>
      </div>
      <p class="concnote" id="concNote" hidden>CON save${c.abilities.CON ? ` (${signed(modOf(+c.abilities.CON) + (c.saves.CON ? profBonus(c) : 0) + c.saveBonus)})` : ''}: DC 10 or half the damage, whichever is higher (max DC 30)</p>` : '';

  app.innerHTML = `
    <h1>${esc(c.name)}</h1>
    ${c.subtitle ? `<div class="sub">${esc(c.subtitle)}</div>` : '<div class="sub"></div>'}
    ${statRow(ABILITIES.filter(a => c.abilities[a]).map(a => `<button type="button" class="stat ability" data-ability="${a}" aria-haspopup="dialog">${a}<b>${abilityMod(+c.abilities[a])}</b><small>${c.abilities[a]}</small></button>`), 'abilities')}
    <dialog id="skillDialog" class="skilldlg"></dialog>
    ${statRow(c.stats.filter(s => s.value.trim()).map(s => `<div class="stat">${esc(s.label)}<b>${esc(s.value)}</b></div>`))}

    <div class="resetbar">
      <button type="button" id="shortRestBtn">Short Rest</button>
      <button type="button" id="longRestBtn">Long Rest</button>
    </div>

    ${t.enabled ? `<div class="shapebanner" id="shapeBanner">
      <b>🐾 ${esc(t.name)} active</b>${t.banner ? ` — ${esc(t.banner)}` : ''}
      <br><button type="button" id="revertBtn">Revert to normal form</button>
    </div>` : ''}

    <div class="card trackers${hasSlots ? ' split' : ''}">
      <div class="trackcol">
      <h2>Core Trackers</h2>
      ${trackerRow('HP', 'hp', c.hpMax)}
      ${trackerRow('Temp HP', 'temp', null)}
      ${c.resources.map(r => trackerRow(r.name, `res:${r.id}`, r.max)).join('')}
      ${hasSlots ? '' : conc}
      </div>
      ${hasSlots ? `
      <div class="trackcol slots">
        <h2>Spell Slots</h2>
        ${c.spellSlots.map((m, i) => (m > 0 ? trackerRow(`${LEVEL_LABEL[i + 1]} level`, `slot:${i}`, m) : '')).join('')}
        ${conc}
      </div>` : ''}
    </div>

    ${toPrep.length ? `
    <details class="checklist">
      <summary>Prepare for Session — check what's prepared today</summary>
      ${prepLevels.map(lvl => `
        <div class="checkgroup">
          <h3>${lvl === 0 ? 'Cantrips' : `${LEVEL_LABEL[lvl]} Level`}</h3>
          ${toPrep.filter(s => s.level === lvl).map(s => `
            <label class="chk"><input type="checkbox" data-prep="${esc(s.name)}"> ${esc(s.name)}${s.summary || s.time ? ` — ${esc(s.summary || s.time)}` : ''}</label>`).join('')}
        </div>`).join('')}
      <div class="refnote">Checked spells appear in the Action / Bonus Action / Reaction buckets below. Uncheck at next long rest and re-pick.</div>
    </details>` : ''}

    <div class="card orange" data-card="attack"><h2>Action — Attacks</h2><div class="pillgrid" data-grid="attack"></div></div>
    <div class="card orange" data-card="action"><h2>Action — Spells &amp; Abilities</h2><div class="pillgrid" data-grid="action"></div></div>
    <div class="card red" data-card="bonus"><h2>Bonus Action</h2><div class="pillgrid" data-grid="bonus"></div></div>
    <div class="card purple" data-card="reaction"><h2>Reaction</h2><div class="pillgrid" data-grid="reaction"></div></div>

    ${t.enabled ? `
    <div class="card blue">
      <h2>Known ${esc(t.name)} Forms</h2>
      <div id="formList"></div>
      <button type="button" class="addbtn" id="addForm">+ Add a form</button>
    </div>` : ''}

    ${c.reference.trim() ? `<div class="card gold"><h2>Quick Reference</h2><div class="refnote">${richText(c.reference)}</div></div>` : ''}

    <div class="card plain">
      <h2>Character File</h2>
      <div class="refnote">Saved in this browser only. Export a file to back up ${esc(c.name)} or move them to another device.</div>
      <div class="btnrow">
        <button type="button" class="btn" id="exportBtn">⬇ Export</button>
        <button type="button" class="btn" id="editBtn">✏️ Edit character</button>
        <button type="button" class="btn" id="switchBtn">↔ Load a different character</button>
      </div>
    </div>`;

  // Trackers
  app.querySelectorAll('[data-t]').forEach(btn => btn.addEventListener('click', () => {
    trackerSet(btn.dataset.t, trackerGet(btn.dataset.t) + Number(btn.dataset.d));
    save();
    updateTrackers();
  }));

  const concToggle = $('#concToggle');
  if (concToggle) {
    const flip = () => {
      const s = current.state;
      s.conc = !s.conc;
      if (!s.conc) s.concSpell = ''; // start fresh next time
      save();
      updateTrackers();
    };
    concToggle.addEventListener('click', flip);
    concToggle.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } });
    $('#concSpell').addEventListener('change', e => {
      if (e.target.value === OTHER) { // scrolls, items, rituals, spells swapped after a rest
        const other = $('#concOther');
        other.value = '';
        other.hidden = false;
        other.focus();
        return;
      }
      current.state.concSpell = e.target.value;
      save();
      fillConcOptions();
    });
    $('#concOther').addEventListener('input', e => { current.state.concSpell = e.target.value.trim(); save(); });
    $('#concOther').addEventListener('change', () => fillConcOptions());
  }

  $('#shortRestBtn').addEventListener('click', () => {
    const s = current.state;
    const regained = [];
    c.resources.forEach(r => {
      const before = s.res[r.id];
      if (r.shortRest === 'full') s.res[r.id] = r.max;
      if (r.shortRest === 'one') s.res[r.id] = Math.min(r.max, before + 1);
      if (s.res[r.id] > before) regained.push(`${r.name} +${s.res[r.id] - before}`);
    });
    save();
    updateTrackers();
    toast(regained.length ? `Short rest: ${regained.join(', ')}` : 'Short rest: nothing to recharge');
  });

  $('#longRestBtn').addEventListener('click', () => {
    if (!confirm('Long Rest: reset HP, resources and spell slots, and clear concentration?')) return;
    const { prep, notes } = current.state;
    current.state = { ...freshState(c), prep, notes };
    save();
    updateTrackers();
  });

  $('#revertBtn')?.addEventListener('click', () => { current.state.shifted = false; save(); updateTrackers(); });

  app.querySelectorAll('[data-prep]').forEach(cb => cb.addEventListener('change', () => {
    current.state.prep[cb.dataset.prep] = cb.checked;
    save();
    renderBuckets();
    fillConcOptions();
  }));

  $('#exportBtn').addEventListener('click', exportCharacter);
  $('#editBtn').addEventListener('click', () => startWizard(current.character, { editing: true }));
  $('#switchBtn').addEventListener('click', () => show(showWelcome));
  app.querySelectorAll('[data-ability]').forEach(b => b.addEventListener('click', () => openSkills(b.dataset.ability)));

  if (t.enabled) {
    $('#addForm').addEventListener('click', () => {
      c.forms.push({ name: '', ac: '', hp: '', speed: '', attacks: '' });
      save();
      renderForms();
      const inputs = $('#formList').querySelectorAll('.wildform');
      inputs[inputs.length - 1]?.querySelector('input')?.focus();
    });
    renderForms();
  }

  renderBuckets();
  updateTrackers();
}

const profBonus = c => toInt(str(c.stats.find(s => /^prof/i.test(s.label.trim()))?.value).replace('−', '-'), 0);

function openSkills(ability) {
  const c = current.character;
  const dlg = $('#skillDialog');
  const mod = modOf(+c.abilities[ability]);
  const pb = profBonus(c);
  const prof = c.saves[ability];
  const save = mod + (prof ? pb : 0) + c.saveBonus;
  const saveRow = `<li class="${prof ? 'has' : ''}"><span>Saving throw ${prof ? '<span class="sk prof">Proficient</span>' : ''}</span><b>${signed(save)}</b></li>`;
  const rows = SKILLS[ability].map(name => {
    const lvl = c.skills[name];
    const total = mod + (lvl === 'expert' ? 2 * pb : lvl === 'prof' ? pb : 0);
    const tag = lvl === 'expert' ? '<span class="sk expert">Expertise</span>' : lvl === 'prof' ? '<span class="sk prof">Proficient</span>' : '';
    return `<li class="${lvl ? 'has' : ''}"><span>${esc(name)} ${tag}</span><b>${signed(total)}</b></li>`;
  }).join('');
  dlg.innerHTML = `
    <div class="dlghead"><h2>${ability} <span>${abilityMod(+c.abilities[ability])} · ${c.abilities[ability]}</span></h2>
      <button type="button" class="dlgclose" aria-label="Close">✕</button></div>
    <ul class="skilllist">${saveRow}</ul>
    ${rows ? `<h3 class="dlgsub">Skills</h3><ul class="skilllist">${rows}</ul>` : ''}
    ${pb ? '' : '<p class="refnote">Add a Prof stat in setup to include proficiency.</p>'}`;
  dlg.querySelector('.dlgclose').addEventListener('click', () => dlg.close());
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); }; // tap outside to close
  dlg.showModal();
}

const OTHER = '__other__';

/** Concentration dropdown: prepared spells (always prepared or ticked today) that need concentration. */
function fillConcOptions() {
  const sel = $('#concSpell');
  if (!sel) return;
  const { prep, concSpell } = current.state;
  const names = current.character.spells
    .filter(sp => (sp.always || prep[sp.name]) && (!sp.dur.trim() || /conc/i.test(sp.dur)))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name))
    .map(sp => sp.name);
  if (concSpell && !names.includes(concSpell)) names.unshift(concSpell); // keep what's already chosen
  sel.innerHTML = `<option value="">on which spell?</option>${[...new Set(names)].map(n => `<option>${esc(n)}</option>`).join('')}<option value="${OTHER}">Other…</option>`;
  sel.value = concSpell;
  $('#concOther').hidden = true;
}

function updateTrackers() {
  const s = current.state;
  app.querySelectorAll('[data-v]').forEach(el => { el.textContent = trackerGet(el.dataset.v); });
  const sw = $('#concSwitch');
  if (sw) {
    sw.classList.toggle('on', s.conc);
    $('#concToggle').setAttribute('aria-checked', String(s.conc));
    $('#concSpell').hidden = !s.conc;
    $('#concNote').hidden = !s.conc;
    if (!s.conc) $('#concOther').hidden = true;
    fillConcOptions();
  }
  $('#shapeBanner')?.classList.toggle('show', s.shifted);
  app.querySelectorAll('[data-prep]').forEach(cb => { cb.checked = !!s.prep[cb.dataset.prep]; });
}

function makePill({ name, meta = '', tag = '', rows = [], note = '' }) {
  const div = document.createElement('div');
  div.className = 'pill' + (tag ? ' locked' : '');
  div.innerHTML = `
    <button type="button" class="pillhead" aria-expanded="false">
      <span class="name">${esc(name)}</span>
      <span class="meta">${esc(meta)}${tag ? `${meta ? ' · ' : ''}<span class="tag">${esc(tag)}</span>` : ''}</span>
    </button>
    <div class="detail">
      ${rows.filter(([, v]) => str(v).trim()).map(([l, v]) => `<div class="row"><b>${esc(l)}:</b> ${esc(v)}</div>`).join('')}
      ${note ? `<div class="row">${esc(note)}</div>` : ''}
      <div class="extra"></div>
      <textarea placeholder="your notes (damage, effect, reminders)..." aria-label="Notes for ${esc(name)}">${esc(current.state.notes[name] || '')}</textarea>
    </div>`;
  const head = div.querySelector('.pillhead');
  const detail = div.querySelector('.detail');
  head.addEventListener('click', () => {
    const open = detail.classList.toggle('open');
    head.setAttribute('aria-expanded', String(open));
  });
  const ta = div.querySelector('textarea');
  ta.addEventListener('input', () => { current.state.notes[name] = ta.value; save(); });
  return div;
}

function makeTransformPill() {
  const c = current.character;
  const t = c.transform;
  const res = c.resources.find(r => r.id === t.resourceId);
  const pill = makePill({
    name: t.name,
    meta: res ? `Costs 1 ${res.name} use` : 'Transform',
    rows: [['Temp HP', t.tempHp || '']],
    note: t.desc,
  });
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = res ? 'Use a charge & transform' : 'Transform';
  btn.addEventListener('click', () => {
    const s = current.state;
    if (res) {
      if (s.res[res.id] <= 0 && !confirm(`No ${res.name} uses left. Transform anyway?`)) return;
      s.res[res.id] = Math.max(0, s.res[res.id] - 1);
    }
    if (t.tempHp) s.temp = Math.max(s.temp, t.tempHp);
    s.shifted = true;
    save();
    updateTrackers();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  pill.querySelector('.extra').append(btn);
  return pill;
}

function renderBuckets() {
  const c = current.character;
  const s = current.state;
  const grids = Object.fromEntries([...app.querySelectorAll('[data-grid]')].map(g => [g.dataset.grid, g]));
  Object.values(grids).forEach(g => { g.innerHTML = ''; });

  c.attacks.forEach(a => grids.attack.append(makePill({
    name: a.name,
    meta: [a.hit && `${a.hit} to hit`, a.range].filter(Boolean).join(' · '),
    rows: [['Attack', a.hit], ['Range', a.range], ['Damage', a.dmg]],
    note: a.note,
  })));

  if (c.transform.enabled) grids.bonus.append(makeTransformPill());

  c.spells.forEach(sp => {
    if (!sp.always && !s.prep[sp.name]) return;
    grids[bucketOf(sp.time)].append(makePill({
      name: sp.name,
      meta: LEVEL_LABEL[sp.level],
      tag: sp.always ? (sp.level === 0 ? 'Always Ready' : 'Always Prepared') : '',
      rows: [['Time', sp.time], ['Range', sp.range], ['Save/Atk', sp.save], ['Comp', sp.comp], ['Duration', sp.dur]],
      note: sp.note || sp.summary,
    }));
  });

  c.features.forEach(f => grids[f.type].append(makePill({ name: f.name, meta: 'Feature', note: f.desc })));

  app.querySelectorAll('[data-card]').forEach(card => {
    card.hidden = !grids[card.dataset.card].children.length;
  });
}

function renderForms() {
  const c = current.character;
  const list = $('#formList');
  list.innerHTML = c.forms.length ? '' : `<div class="refnote">No forms saved yet. Add your favorites so their AC, HP and attacks are on hand mid-fight.</div>`;
  const fields = [['name', 'Name', 120], ['ac', 'AC', 50], ['hp', 'HP', 50], ['speed', 'Speed', 80], ['attacks', 'Attacks (e.g. Bite +6, 1d8+3)', 260]];
  c.forms.forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'wildform';
    row.innerHTML = `<button type="button" class="rmbtn">remove</button>` + fields.map(([k, ph, w]) =>
      `<input data-f="${k}" placeholder="${esc(ph)}" aria-label="${esc(ph)}" value="${esc(f[k])}" style="width:${w}px;">`).join('');
    row.querySelectorAll('input').forEach(inp => inp.addEventListener('input', () => { f[inp.dataset.f] = inp.value; save(); }));
    row.querySelector('.rmbtn').addEventListener('click', () => { c.forms.splice(i, 1); save(); renderForms(); });
    list.append(row);
  });
}

// ---------------------------------------------------------------------------

show(current ? showDashboard : showWelcome);
