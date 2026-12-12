/* app.js — state, rendering, save/load, tabs, cards, pickers.
 * Depends on rules.js (window.DCCRules). Data JSON files are lazy-loaded:
 * each file is fetched only the first time something needs it (a picker,
 * a race/class application, a spell render). Rendering only rebuilds the
 * active tab panel, plus the sidebar and counters. Text inputs commit on
 * 'change' (Enter/Tab/blur), not on every keystroke, and saves are
 * debounced — the old sheet's per-keystroke full rebuild is deliberately
 * not repeated here.
 *
 * Rank model (see rules.js): displayed Rank = ownRank + gearGiven +
 * raceGiven + groupGiven + backgroundGiven. ownRank is what the player
 * trained; given
 * amounts are recomputed from live records on every render, so removing
 * a source can never double-count or leave a stale bonus behind.
 */
(function () {
  'use strict';
  var R = window.DCCRules;
  var SAVE_KEY = 'dcc-sheet-v2';
  var uidCounter = 1;

  function uid() { return 'id' + (Date.now().toString(36)) + (uidCounter++); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  // Escape for a value inside a single-quoted JS string in an inline
  // onclick="..." attribute. esc() is wrong here: the browser HTML-decodes
  // the attribute first, so &#39; becomes ' again and the string breaks.
  // Entry names are library data today (no quotes in the 85 names), but
  // a name with an apostrophe (e.g. a homebrew "Boring 'Ol Warlock")
  // would otherwise break the button or, with a crafted name, run code.
  function jsq(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      .replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  }
  function $(id) { return document.getElementById(id); }
  function setVal(id, val) {
    var el = $(id);
    if (el && document.activeElement !== el) el.value = val;
  }
  function num(v, fb) { var n = parseInt(v, 10); return isNaN(n) ? fb : n; }

  /* ---------------- state ---------------- */
  function blankState() {
    return {
      name: '', number: '', race: '', class: '', level: 1, floor: 1, avatarUrl: '', cloudId: null, dayNight: 'day',
      ownBase: { str: 1, con: 1, dex: 1, int: 1, cha: 1 },
      ownEnh: { str: 0, con: 0, dex: 0, int: 0, cha: 0 },
      ownArmor: 0, evadeBuffs: 0, drBuffs: 0,
      hpCurrent: 10, manaCurrent: 1, prevMaxMana: 1,
      statPointsSpent: 0, gold: 0, popularity: 0, aiFavor: 0,
      moveVal: 20, stepVal: 10, bossKills: 0, pkKills: 0,
      buffs: [], debuffs: [], hotlist: [],
      skills: [], spells: [], attacks: [], items: [], pendingDamage: null,
      story: { quests: [], journal: [], pets: [], mounts: [], sponsors: [], faith: { deity: '', tier: 'none', looted: 0, streak: 0, missed: 0, offerings: [], tithes: [] }, crafting: [], bio: { appearance: '', personality: '', backstory: '', pastTrauma: '', looseEnds: '', regrets: '', notes: '', clubs: [] } },
      raceClassApplied: [], raceClassChoices: {}, raceClassMoveApplied: null, raceClassConfirmed: false, backgrounds: null, cardOpen: {}, itemOpen: {},
      loadouts: [{ id: 'loadout-1', name: 'Loadout 1', placements: {} }, { id: 'loadout-2', name: 'Loadout 2', placements: {} }],
      activeLoadoutId: null,
      activeTab: 'vitals'
    };
  }
  var state = blankState();
  var hasSaved = false;

  function refreshWizard() {
    try {
      var w = document.getElementById('wizard');
      if (w && !w.hidden && window.Wizard && window.Wizard.render) window.Wizard.render();
    } catch (e) { /* wizard not open: nothing to refresh */ }
  }
  /* ---------------- lazy data ---------------- */
  var cache = { skills: null, items: null, races: null, keywords: null, bookChecks: null, _p: {} };
  function loadJSON(path) {
    return fetch(path + '?v=13').then(function (r) {
      if (!r.ok) throw new Error('Failed to load ' + path);
      return r.json();
    });
  }
  function ensureSkills() {
    if (!cache._p.skills) cache._p.skills = loadJSON('data/skills_spells.json').then(function (list) { cache.skills = list; buildLibIndex(list); return list; });
    return cache._p.skills;
  }
  function ensureItems() {
    if (!cache._p.items) cache._p.items = loadJSON('data/items.json').then(function (list) { cache.items = list; return list; });
    return cache._p.items;
  }
  function ensureRaces() {
    if (!cache._p.races) cache._p.races = loadJSON('data/races_classes.json').then(function (list) { cache.races = list; return list; });
    return cache._p.races;
  }
  function ensureBookChecks() {
    if (!cache._p.bookChecks) cache._p.bookChecks = loadJSON('data/book_checks.json').then(function (list) {
      var map = {};
      (list || []).forEach(function (e) { map[R.normName(e.name)] = e; });
      cache.bookChecks = map; return map;
    }).catch(function () { cache.bookChecks = {}; return {}; });
    return cache._p.bookChecks;
  }
  function bookCheckFor(name) {
    if (!cache.bookChecks) return null;
    return cache.bookChecks[R.normName(name)] || null;
  }
  function ensureKeywords() {
    if (!cache._p.keywords) cache._p.keywords = loadJSON('data/spell_keywords.json').then(function (d) { cache.keywords = R.normalizeKeywordMap(d.keywords || {}); return cache.keywords; });
    return cache._p.keywords;
  }
  var libByName = null;
  function findLib(name) {
    if (!cache.skills || !libByName) return null;
    return libByName[R.normName(name)] || null;
  }
  function buildLibIndex(list) {
    libByName = {};
    list.forEach(function (e) { libByName[R.normName(e.name)] = e; });
  }
  function findRaceClass(name, kind) {
    if (!cache.races) return null;
    var n = R.normName(name);
    for (var i = 0; i < cache.races.length; i++) {
      if (cache.races[i].kind === kind && R.normName(cache.races[i].name) === n) return cache.races[i];
    }
    return null;
  }
  function raceEntry() { return findRaceClass(state.race, 'race'); }
  function classEntry() { return findRaceClass(state.class, 'class'); }

  /* ---------------- derived values ---------------- */
  /* Day/Night (?v=55): the dungeon's time of day, player-controlled
   * (Antony 2026-11-28 — the DM says in-game whether it is day or
   * night; the player flips the toggle). Only a Lajabless crawler's
   * mechanics change with it. Anything but 'night' reads as 'day',
   * so old saves without the field default to day. */
  function dayNight() { return state.dayNight === 'night' ? 'night' : 'day'; }
  function fixedStats() {
    var out = { str: 0, con: 0, dex: 0, int: 0, cha: 0 };
    [raceEntry(), classEntry()].forEach(function (e) {
      var s = R.parseRaceClassStats(e, dayNight());
      R.STAT_KEYS.forEach(function (k) { out[k] += s[k]; });
    });
    return out;
  }
  function splitAssignments() {
    var out = { str: 0, con: 0, dex: 0, int: 0, cha: 0 };
    Object.keys(state.raceClassChoices).forEach(function (cid) {
      var parts = cid.split(':');
      if (parts.length < 3) return;
      var cur = parts[0] === 'race' ? state.race : state.class;
      if (parts[1] !== cur) return;
      var ch = state.raceClassChoices[cid];
      if (ch && ch.split) R.STAT_KEYS.forEach(function (k) { out[k] += num(ch.split[k], 0); });
    });
    return out;
  }
  function raceClassDR() {
    return R.parseRaceClassDR(raceEntry()) + R.parseRaceClassDR(classEntry());
  }
  /* Stat model (?v=53, DM ruling 2026-11-27, relayed by Antony):
   * the Base the player sees is their own base + the race/class term
   * (fixed + split, may be negative) — a display merge, not a fold:
   * ownBase stays the player's own base and the race/class term is
   * still computed live, so removing a race/class takes it back off.
   * Enhanced Total = displayed Base + Enhance (own) + Gear, with a
   * minimum of 1 per stat and the race/class cap applied. The stored
   * stat bank still keys off ownBase, never the displayed Base. */
  function computeStats() {
    var fixed = fixedStats();
    var splits = splitAssignments();
    var gear = equippedBonuses().stat;
    var derived = R.derivedBase(state.ownBase);
    var out = {};
    R.STAT_KEYS.forEach(function (k) {
      var raceClass = (fixed[k] || 0) + (splits[k] || 0);
      /* ?v=55 (corrected 2026-11-28): the Base box NEVER changes with
       * the toggle — displayed Base = ownBase + race/class, exactly as
       * ?v=53. For a Lajabless crawler, STR gets a separate aspect
       * value (displayed Base × factor: halved by day, doubled by
       * night) and the Enhanced Total follows from the ASPECT
       * (aspect + Enhance + Gear), so the modifier reflects the
       * halved/doubled STR. Every other stat uses the ?v=53 formula
       * unchanged, so non-Lajabless sheets are byte-identical. */
      var factor = (k === 'str') ? R.strFactorFor(state.race, dayNight()) : 1;
      var base = R.displayedBase(derived[k], raceClass);
      var aspect = (k === 'str') ? R.aspectStr(base, state.race, dayNight()) : base;
      var total = (k === 'str' && factor !== 1)
        ? R.statTotal(aspect, state.ownEnh[k] || 0, gear[k] || 0, 0, R.statCapFor(state.race, state.class, k))
        : R.statTotal(derived[k], state.ownEnh[k] || 0, gear[k] || 0, raceClass, R.statCapFor(state.race, state.class, k));
      out[k] = { derived: derived[k], base: base, aspect: aspect, fixed: fixed[k], split: splits[k], raceClass: raceClass, penalty: Math.min(0, fixed[k]), gear: gear[k] || 0, ownEnh: state.ownEnh[k] || 0, total: total, mod: R.getModifier(total), factor: factor };
    });
    return out;
  }
  function equippedBonuses() {
    var stat = { str: 0, con: 0, dex: 0, int: 0, cha: 0 }, dr = 0, evade = 0;
    state.items.forEach(function (it) {
      if (!it.equipped) return;
      (it.bonuses || []).forEach(function (b) {
        if (b.type === 'stat' && stat[b.stat] !== undefined) stat[b.stat] += num(b.amount, 0);
        if (b.type === 'dr') dr += num(b.amount, 0);
        if (b.type === 'evade') evade += num(b.amount, 0);
      });
    });
    return { stat: stat, dr: dr, evade: evade };
  }
  /* Evade Buffs granted by ranked skills/spells (e.g. Dodge): recomputed
   * every render from each card's displayed rank, like the rank model.
   * Rank 0 cards never count. Manual Buffs (state.evadeBuffs) and gear
   * stay separate — this is only what the cards themselves grant. */
  function skillEvadeTotal() {
    var total = 0;
    state.skills.concat(state.spells).forEach(function (c) {
      var r = cardRank(c);
      if (r < 1) return;
      total += R.skillEvadeBuff(findLib(c.name), r, c.effect);
    });
    return total;
  }
  function gearGivenFor(card) {
    var total = 0;
    Object.keys(card.gearGrants || {}).forEach(function (k) { total += num(card.gearGrants[k], 0); });
    return total;
  }
  function raceGivenFor(card) {
    // Race/class fixed grants are trained ranks (?v=47.5): folded into
    // ownRank on load by R.foldRaceClassRank, never a given source — see
    // rules.js. The entries in state.raceClassApplied stay as the record
    // of how much each grant gave (see raceClassGrantFor).
    return 0;
  }
  /* How much of this card's trained rank came from race/class grants
   * still held. Used as the protection floor in setRank/delCard, and as
   * the amount reverseSource takes back off when a race/class leaves. */
  function raceClassGrantFor(card) {
    var total = 0, key = R.normName(card.name);
    state.raceClassApplied.forEach(function (a) {
      if (a.kind === card.kind && R.normName(a.skillName) === key) total += num(a.amount, 0);
    });
    return total;
  }
  var keywordCache = {};
  function groupGivenFor(card) {
    var lib = findLib(card.name);
    var kw = keywordCache[R.normName(card.name)] || [];
    return R.groupBonusFor(card, state.race, state.class, lib, kw, state.floor);
  }
  function backgroundGivenFor(card) {
    // Background ranks are trained ranks (folded into ownRank on load by
    // R.foldBackgroundRank), never a given source — see rules.js.
    return 0;
  }
  /* Rank cap: 15 normally, 20 for skills/spells a race/class clause
   * raises (parsed from the race + class benefits text) or a cap choice
   * the player picked on the Choices tab. The fixed rules are memoized
   * per race/class entry pair (by object identity, so a not-yet-loaded
   * library re-parses once it arrives); the picks are read live. */
  var capRulesCache = { race: null, cls: null, rules: [] };
  function capRulesFor(raceName, className) {
    var raceEntryObj = findRaceClass(raceName, 'race');
    var classEntryObj = findRaceClass(className, 'class');
    if (capRulesCache.race !== raceEntryObj || capRulesCache.cls !== classEntryObj) {
      var rules = [];
      [raceEntryObj, classEntryObj].forEach(function (entry) {
        R.parseCapGrants(entry, findLib).forEach(function (g) { rules.push(g); });
      });
      capRulesCache = { race: raceEntryObj, cls: classEntryObj, rules: rules };
    }
    return capRulesCache.rules;
  }
  function capPicksFrom(choices) {
    return Object.keys(choices || {}).map(function (cid) { return choices[cid]; }).filter(function (p) { return p && p.cap === 20; });
  }
  function rankCapFor(card) {
    return R.capForCard(card, capRulesFor(state.race, state.class), capPicksFrom(state.raceClassChoices));
  }
  function remoteRankCapFor(card, d) {
    return R.capForCard(card, capRulesFor(d.race, d.class), capPicksFrom(d.raceClassChoices));
  }
  function cardRank(card) {
    return Math.min(R.displayRank(card, gearGivenFor(card), raceGivenFor(card), groupGivenFor(card), backgroundGivenFor(card)), rankCapFor(card));
  }
  function cardFloor(card) {
    return R.combinedFloor(gearGivenFor(card), raceGivenFor(card), groupGivenFor(card), backgroundGivenFor(card));
  }
  /* Rank math for a character row the DM is inspecting (cloud.js): the
   * same displayed rank the player sees, computed from that row's own
   * data instead of the loaded sheet's. The caller must have loaded the
   * library and spell keywords first (ensureSkills/ensureKeywords), so
   * findLib and the keyword cache cover the card. */
  function remoteCardRank(card, d) {
    var gear = 0;
    Object.keys(card.gearGrants || {}).forEach(function (k) { gear += num(card.gearGrants[k], 0); });
    // Race/class grants are trained ranks (?v=47.5): folded into the
    // card's ownRank by migrateRanksOn when the row is loaded, so the
    // race term here is 0 — same as the player's raceGivenFor.
    var race = 0;
    var lib = findLib(card.name);
    var kw = keywordCache[R.normName(card.name)] || [];
    var group = R.groupBonusFor(card, d.race, d.class, lib, kw, d.floor);
    var bg = backgroundGivenFor(card);
    var rank = Math.min(R.displayRank(card, gear, race, group, bg), remoteRankCapFor(card, d));
    return { rank: rank, gear: gear, race: race, group: group, bg: bg, eff: R.effectiveRank(rank, card, d.race, d.class) };
  }
  function findCard(name, kind) {
    var list = kind === 'spell' ? state.spells : state.skills;
    var n = R.normName(name);
    for (var i = 0; i < list.length; i++) if (R.normName(list[i].name) === n) return list[i];
    return null;
  }

  /* ---------------- save / load ---------------- */
  var saveTimer = null;
  function saveSoon() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  var lastQuotaToastAt = 0;
  function saveNow() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); hasSaved = true; }
    catch (e) {
      // ?v=47.9: a full browser storage used to fail silently, so a big
      // avatar photo could break guest saves with no warning. Surface it
      // visibly (throttled — saves run on a 400ms debounce, so an
      // unthrottled toast would never clear). The sheet keeps working
      // in memory, exactly as before.
      var isQuota = e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22);
      if (isQuota && typeof showMsgToast === 'function' && Date.now() - lastQuotaToastAt > 10000) {
        lastQuotaToastAt = Date.now();
        showMsgToast('Browser storage is full — this sheet could not be saved. Remove the avatar photo or clear old data, then try again.');
      }
    }
    try { if (window.Cloud && typeof window.Cloud.onLocalSave === 'function') window.Cloud.onLocalSave(); } catch (e) {}
  }
  /* Fold stored given ranks into ownRank for a character data object
   * (the live state, an imported file, or a cloud row the DM is
   * inspecting). Background ranks fold via R.foldBackgroundRank; race/
   * class fixed grants fold via R.foldRaceClassRank. Both folds are
   * once-only (bgFolded / rcFolded flags), so calling this on an already
   * folded object is a no-op. Every state-entry path must call it, or
   * an unfolded sheet loses its given ranks on display (the given terms
   * in rank math are 0 once folded). */
  function migrateRanksOn(d) {
    if (!d) return d;
    /* ?v=52: the Cardboard Hoarder spell was renamed Bulk Barrier →
     * Bulk Barricade. Sheets saved while the placeholder was live hold a
     * BULK BARRIER spell card (ownRank 2, folded grant) plus a
     * raceClassApplied record naming it; rename both so the grant keeps
     * resolving against the library. Idempotent: once renamed, no
     * BARRIER name remains to match. */
    [d.skills, d.spells].forEach(function (list) {
      (list || []).forEach(function (c) { if (c && R.normName(c.name) === 'bulk barrier') c.name = 'BULK BARRICADE'; });
    });
    (d.raceClassApplied || []).forEach(function (a) { if (a && R.normName(a.skillName) === 'bulk barrier') a.skillName = 'BULK BARRICADE'; });
    (d.skills || []).forEach(function (c) { R.foldBackgroundRank(c, d.backgrounds); R.foldRaceClassRank(c, d.raceClassApplied); });
    (d.spells || []).forEach(function (c) { R.foldBackgroundRank(c, d.backgrounds); R.foldRaceClassRank(c, d.raceClassApplied); });
    return d;
  }
  function loadSaved() {
    try {
      var raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return false;
      state = Object.assign(blankState(), data);
      sanitizeIds(state);
      migrateRanksOn(state);
      // Ensure every field exists even for older v2 saves.
      var b = blankState();
      Object.keys(b).forEach(function (k) { if (state[k] === undefined) state[k] = b[k]; });
      ensureUnarmed();
      hasSaved = true;
      return true;
    } catch (e) { return false; }
  }
  function exportJSON() {
    saveNow();
    var blob = new Blob([JSON.stringify({ format: 'dcc-sheet-v2', version: 1, character: state }, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.name || 'crawler').replace(/[^a-z0-9-_]+/gi, '-') + '-sheet-v2.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    var t = document.createElement('div');
    t.textContent = 'Exported ' + a.download;
    t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#141414;color:#f2f2ec;padding:10px 16px;border:1px solid #a855f7;border-radius:8px;z-index:9999;';
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 3000);
  }
  function exportOriginalJSON() {
    saveNow();
    var stats = computeStats();
    var derived = {};
    R.STAT_KEYS.forEach(function (k) { derived[k] = stats[k].derived; });
    function floorFor(card) {
      return { rank: cardRank(card), gear: gearGivenFor(card), race: raceGivenFor(card), group: groupGivenFor(card) };
    }
    var orig = window.Convert.mergedToOriginal(state, derived, floorFor);
    var blob = new Blob([JSON.stringify({ format: 'crawler-sheet', version: 1, exportedAt: new Date().toISOString(), character: orig }, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.name || 'crawler').replace(/[^a-z0-9-_]+/gi, '-') + '-crawler.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    var t = document.createElement('div');
    t.textContent = 'Exported ' + a.download + ' (original format)';
    t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#141414;color:#f2f2ec;padding:10px 16px;border:1px solid #a855f7;border-radius:8px;z-index:9999;';
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 3000);
  }
  /* Mana cost shown (?v=55): a Lajabless crawler's spells cost half
   * the Mana by day and double by night (Antony 2026-11-28), so every
   * mana_cost display uses this instead of the raw book cost. Casting
   * never deducts mana in the sheet — mana is tracked with the +/-
   * buttons, rests and potions — so this is display-only. */
  function shownManaCost(manaCost) {
    return R.scaledManaCost(manaCost, state.race, dayNight());
  }
  /* Data for the PDF export (js/pdfexport.js): everything the paper sheet
   * has a box for, already in display form. The paper sheet has no boxes
   * for Gold, Boss Kills, Player Kills, Pets, Mounts, Sponsors, Faith or
   * Crafting, so those are left out; Gender/Pronouns and Size have no site
   * field and are left blank by the exporter. */
  function getExportData() {
    var stats = computeStats();
    var fmtMod = function (m) { return (m >= 0 ? '+' : '') + m; };
    var statRows = ['str', 'int', 'con', 'dex', 'cha'].map(function (k) {
      var s = stats[k];
      return { key: k, unenh: s.base, enh: (s.ownEnh || 0) + (s.gear || 0), mod: fmtMod(s.mod) };
    });
    var gearBon = equippedBonuses();
    var evadeDice = R.evadeDiceCount(raceEntry(), classEntry());
    var evadeBuffs = (state.evadeBuffs || 0) + (gearBon.evade || 0) + skillEvadeTotal();
    var armor = (state.ownArmor || 0) + (gearBon.dr || 0);
    var drBuffs = (state.drBuffs || 0) + raceClassDR();
    var drTotal = R.totalDR(armor, state.drBuffs, raceClassDR());
    var maxMana = R.maxMana(stats.int.total);
    // Attacks: the same rows the Attacks tab shows — manual attacks first,
    // then ranked attack skills/spells not already listed manually.
    var manualNames = {};
    state.attacks.forEach(function (a) { manualNames[R.normName(a.name)] = true; });
    var attacks = state.attacks.map(function (a) {
      var override = R.attackDamageStat(a.name, state.race, state.class);
      var thStat = a.toHitStat || 'str';
      var mod = stats[thStat] ? stats[thStat].mod : 0;
      return { name: a.name, toHit: thStat.toUpperCase() + ' ' + fmtMod(mod), damage: a.damage || '', effects: (override ? 'Damage uses ' + override.toUpperCase() + ' Mod. ' : '') + (a.notes || '') };
    });
    state.skills.concat(state.spells).forEach(function (c) {
      if (cardRank(c) < 1 || !isAttackCard(c) || manualNames[R.normName(c.name)]) return;
      var lib = findLib(c.name);
      // ?v=54: a card whose stat was explicitly overridden shows the
      // override's modifier (see rollCard); untouched no-stat cards
      // still show +0.
      var noStat = !!(lib && !lib.stat) && !c.statOverride;
      var cStat = noStat ? '' : (c.stat || 'str');
      var mod = cStat ? (stats[cStat] ? stats[cStat].mod : 0) : 0;
      var override = R.attackDamageStat(c.name, state.race, state.class);
      var adj = lib ? R.adjustedDamage(lib.base_damage, lib.upgrades, cardRank(c)) : { damage: '—', additions: [] };
      var adjNote = adj.additions.length ? ' (includes ' + adj.additions.map(function (a) { return '+' + a.count + 'd' + a.sides + ' at Rank ' + a.tier; }).join(', ') + ')' : '';
      attacks.push({ name: c.name,
        toHit: cardRank(c) + (cStat ? ' ' + cStat.toUpperCase() + ' ' + fmtMod(mod) : ' +0'),
        damage: adj.damage,
        effects: (override ? 'Damage uses ' + override.toUpperCase() + ' Mod. ' : '') + adjNote + ((lib && lib.mana_cost) ? ' Mana: ' + shownManaCost(lib.mana_cost) : '') });
    });
    var cardRow = function (c) {
      var lib = findLib(c.name);
      // ?v=54: a card whose stat was explicitly overridden shows the
      // override's modifier (see rollCard); untouched no-stat cards
      // still show +0.
      var noStat = !!(lib && !lib.stat) && !c.statOverride;
      var cStat = noStat ? '' : (c.stat || 'str');
      var mod = cStat ? (stats[cStat] ? stats[cStat].mod : 0) : 0;
      return { name: c.name, rank: cardRank(c),
        statMod: cStat ? cStat.toUpperCase() + ' ' + fmtMod(mod) : '+0',
        check: c.checkType || '',
        notes: c.effect || (lib ? (lib.base_effect || '') : ''),
        used: !!c.used };
    };
    var skills = state.skills.filter(function (c) { return cardRank(c) >= 1; }).map(cardRow);
    var spells = state.spells.filter(function (c) { return cardRank(c) >= 1; }).map(cardRow);
    // Gear: placements resolved to item names per paper slot.
    var placed = R.derivePlacements(state.items);
    var byId = {};
    state.items.forEach(function (it) { byId[it.id] = it; });
    var itemAt = function (pl) { var it = byId[placed[pl]]; return it ? it.name : ''; };
    var acc = Object.keys(placed).filter(function (pl) { return /^Accessory \d+$/.test(pl); })
      .sort(function (a, b) { return parseInt(a.split(' ')[1], 10) - parseInt(b.split(' ')[1], 10); })
      .map(function (pl) { return byId[placed[pl]].name; });
    var hands = placed['Both Hands'] ? 'Both Hands: ' + byId[placed['Both Hands']].name
      : [itemAt('Left Hand'), itemAt('Right Hand')].filter(Boolean).join(' / ');
    var bio = (state.story && state.story.bio) || {};
    var avatar = (typeof state.avatarUrl === 'string' && state.avatarUrl.indexOf('data:image/') === 0) ? state.avatarUrl : null;
    return {
      name: state.name || '', number: state.number || '', race: state.race || '', className: state.class || '',
      level: state.level, floor: state.floor,
      stats: statRows, hpCurrent: state.hpCurrent,
      evade: { dexMod: fmtMod(stats.dex.mod), buffs: evadeBuffs, dice: evadeDice, total: stats.dex.mod + evadeBuffs },
      move: state.moveVal, step: state.stepVal,
      dr: { armor: armor, buffs: drBuffs, total: drTotal },
      aiFavor: state.aiFavor,
      mana: { current: Math.max(0, Math.min(maxMana, state.manaCurrent)), max: maxMana },
      debuffs: (state.debuffs || []).slice(), buffs: (state.buffs || []).slice(),
      attacks: attacks,
      hotlist: (state.hotlist || []).map(function (e) { return e.name || ''; }),
      gear: { head: itemAt('Head'), torso: itemAt('Torso'), arms: itemAt('Arms'), hands: hands, legs: itemAt('Legs'), feet: itemAt('Feet'), accessories: acc },
      popularity: state.popularity,
      notes: bio.notes || bio.backstory || '',
      skills: skills, spells: spells,
      inventory: state.items.map(function (it) {
        var bs = bonusSummary(it);
        return { name: it.name, qty: (it.kind === 'consumable' || it.kind === 'material') ? getQty(it) : 1,
          notes: (it.effect || '') + (bs ? ' (' + bs + ')' : '') };
      }),
      avatar: avatar
    };
  }
  function importFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(reader.result);
        var ch = obj.character || obj;
        if (!ch || (!ch.skills && !ch.spells && !ch.name && ch.level === undefined)) throw new Error('not a character');
        var isOriginal = obj.format === 'crawler-sheet' || ch.strBase !== undefined || ch.raceClassSkillApplied !== undefined;
        if (!confirm('Replace the current sheet with the imported character?')) return;
        if (isOriginal) {
          // Original-format import needs the library (bonus grant kinds),
          // so it resolves after the skills list loads.
          ensureSkills().then(function () {
            var converted = window.Convert.originalToMerged(ch, {
              isSpellName: function (n) { var lib = findLib(n); return !!(lib && lib.kind === 'spell'); },
              normalizeSlot: R.normalizeSlot
            });
            state = Object.assign(blankState(), converted);
            migrateRanksOn(state);
            ensureUnarmed();
            syncGearGrants();
            saveNow();
            renderAll();
          }).catch(function () { alert('Import failed: the rulebook data could not be loaded. Nothing was changed.'); });
          return;
        }
        state = Object.assign(blankState(), ch);
        sanitizeIds(state);
        migrateRanksOn(state);
        ensureUnarmed();
        saveNow();
        renderAll();
      } catch (e) { alert('Import failed: that file is not a valid character sheet. Nothing was changed.'); }
    };
    reader.readAsText(file);
  }

  /* ---------------- attacks ---------------- */
  /* UNARMED COMBAT must never be a separate manual attack entry: it
   * lives on the Skills tab, and the Attacks tab derives it from there
   * like every other attack skill. A manual entry was a second source
   * of truth — its damage text never actually followed the skill rank,
   * and it pushed the real derived entry into a separate section.
   * So: drop any manual UNARMED COMBAT attack (migration for sheets
   * that already have one), and make sure the skill card exists. */
  function ensureUnarmed() {
    state.attacks = state.attacks.filter(function (a) { return R.normName(a.name) !== 'unarmed combat'; });
    var hasSkill = state.skills.some(function (c) { return R.normName(c.name) === 'unarmed combat'; });
    if (!hasSkill) {
      state.skills.push({ id: uid(), name: 'UNARMED COMBAT', kind: 'skill', ownRank: 1, stat: 'str', checkType: 'Active Check', effect: '', used: false, gearGrants: {} });
    }
  }

  /* A grant bonus's skill/spell kind: the Chapter 4 library decides
   * when the name matches it (a spell is a spell no matter what the
   * kind box says — e.g. Protective Shell is a spell); a custom name
   * keeps its stored kind (default skill). */
  function grantKindFor(b) {
    var lib = b && b.skillName ? findLib(b.skillName) : null;
    if (lib) return lib.kind === 'spell' ? 'spell' : 'skill';
    return (b && b.kind) || 'skill';
  }
  /* ---------------- gear grants ---------------- */
  function syncGearGrants() {
    // The library decides a grant's kind; if it has not loaded yet,
    // re-run once it arrives so misfiled cards move to the right tab.
    if (!cache.skills) { ensureSkills().then(function () { syncGearGrants(); saveSoon(); renderAll(); }).catch(function () {}); }
    // Create cards for equipped grants that have no card yet.
    state.items.forEach(function (it) {
      if (!it.equipped) return;
      (it.bonuses || []).forEach(function (b) {
        if (b.type !== 'grant' || !b.skillName) return;
        var kind = grantKindFor(b);
        var card = findCard(b.skillName, kind);
        if (!card) {
          // A card created under the wrong kind (a spell filed as a
          // skill before the library decided the kind) moves to the
          // right tab instead of duplicating — but only if the player
          // has not trained it there themselves (ownRank 0).
          var otherKind = kind === 'spell' ? 'skill' : 'spell';
          var misfiled = findCard(b.skillName, otherKind);
          if (misfiled && (parseInt(misfiled.ownRank, 10) || 0) === 0) {
            misfiled.kind = kind;
            if (kind === 'spell') { state.skills = state.skills.filter(function (c) { return c !== misfiled; }); state.spells.push(misfiled); }
            else { state.spells = state.spells.filter(function (c) { return c !== misfiled; }); state.skills.push(misfiled); }
            card = misfiled;
          }
        }
        if (!card) {
          var lib = findLib(b.skillName);
          card = { id: uid(), name: lib ? lib.name : b.skillName, kind: kind, ownRank: 0, stat: lib && lib.stat ? lib.stat.toLowerCase() : (kind === 'spell' ? 'int' : 'str'), checkType: 'Active Check', effect: '', used: false, gearGrants: {} };
          (kind === 'spell' ? state.spells : state.skills).push(card);
        }
      });
    });
    // Recompute each card's gearGrants from equipped items only.
    var all = state.skills.concat(state.spells);
    all.forEach(function (card) {
      var map = {};
      state.items.forEach(function (it) {
        if (!it.equipped) return;
        (it.bonuses || []).forEach(function (b) {
          if (b.type === 'grant' && b.skillName && R.normName(b.skillName) === R.normName(card.name) && grantKindFor(b) === card.kind) {
            map[it.id] = (map[it.id] || 0) + num(b.amount, 0);
          }
        });
      });
      card.gearGrants = map;
    });
    pruneBonusCards();
  }
  function pruneBonusCards() {
    // A card with a race/class record still holding it (any amount,
    // positive or negative) must survive the prune: reverseSource needs
    // the card to restore ranks into when the race/class leaves.
    function hasRaceRecord(card) {
      var key = R.normName(card.name);
      return state.raceClassApplied.some(function (a) {
        return a.kind === card.kind && R.normName(a.skillName) === key;
      });
    }
    function keep(list) {
      return list.filter(function (card) {
        return !R.shouldRemoveCard(card, gearGivenFor(card), raceGivenFor(card), groupGivenFor(card), backgroundGivenFor(card), hasRaceRecord(card));
      });
    }
    state.skills = keep(state.skills);
    state.spells = keep(state.spells);
  }

  /* ---------------- race / class ---------------- */
  function choiceId(kind, sourceName, grantIdx, pickIdx) {
    return kind + ':' + sourceName + ':' + grantIdx + '-' + pickIdx;
  }
  function applyFixedBonus(source, sourceName, skillName, kind, amount) {
    var card = findCard(skillName, kind);
    var applied;
    if (!card) {
      // A penalty cannot apply to a skill you do not have (book rule),
      // so a negative grant on a missing card creates nothing.
      if (amount <= 0) return;
      var lib = findLib(skillName);
      applied = Math.min(amount, 10);
      card = { id: uid(), name: lib ? lib.name : skillName, kind: kind, ownRank: applied, stat: lib && lib.stat ? lib.stat.toLowerCase() : (kind === 'spell' ? 'int' : 'str'), checkType: 'Active Check', effect: '', used: false, gearGrants: {}, rcFolded: true };
      (kind === 'spell' ? state.spells : state.skills).push(card);
    } else {
      var before = cardRank(card);
      if (amount >= 0) {
        applied = Math.max(0, Math.min(amount, 10 - before)); // cap Rank 10 at selection
      } else {
        // A penalty folds into the trained rank, but never below 0.
        // The record keeps the ACTUAL amount taken, so removal
        // restores exactly what was lost.
        applied = Math.max(-(card.ownRank || 0), amount);
      }
      if (applied === 0) return;
      // Race/class grants are trained ranks: fold the amount into
      // ownRank. The raceClassApplied entry stays as the record of how
      // much to take back off if this race/class leaves.
      var wasZero = card.ownRank === 0;
      card.ownRank = (card.ownRank || 0) + applied;
      card.rcFolded = true;
      state.raceClassApplied.push({ source: source, sourceName: sourceName, skillName: card.name, kind: kind, amount: applied, createdByBonus: wasZero });
      return;
    }
    state.raceClassApplied.push({ source: source, sourceName: sourceName, skillName: card.name, kind: kind, amount: applied, createdByBonus: true });
  }
  function reverseSource(source, sourceName) {
    // Take the grant back off the trained rank before dropping the
    // record: a rank trained above the grant stays, the grant itself
    // leaves. (A race grant of +3 on a card trained to 6 leaves 3.)
    state.raceClassApplied.forEach(function (a) {
      if (a.source !== source || (sourceName && a.sourceName !== sourceName)) return;
      var card = findCard(a.skillName, a.kind);
      if (card) card.ownRank = Math.max(0, (card.ownRank || 0) - num(a.amount, 0));
    });
    state.raceClassApplied = state.raceClassApplied.filter(function (a) {
      return !(a.source === source && (!sourceName || a.sourceName === sourceName));
    });
  }
  function syncMoveBonus() {
    if (state.raceClassMoveApplied) {
      var a = state.raceClassMoveApplied;
      state.moveVal = Math.max(num(a.ownBefore, state.moveVal), state.moveVal - num(a.amount, 0));
      if (a.stepBefore !== undefined) state.stepVal = Math.max(num(a.stepBefore, state.stepVal), state.stepVal - num(a.stepAmount, 0));
      state.raceClassMoveApplied = null;
    }
    var bonus = R.raceClassMoveBonus(state.race, state.class);
    if (bonus.move > 0 || bonus.step > 0) {
      state.raceClassMoveApplied = { amount: bonus.move, stepAmount: bonus.step, ownBefore: state.moveVal, stepBefore: state.stepVal };
      state.moveVal = state.moveVal + bonus.move;
      state.stepVal = state.stepVal + bonus.step;
    }
  }
  /* Floor-driven natural attacks (?v=47.2 Tendrils, ?v=47.6 Tongue
   * Lash; ?v=49 homebrew races): picking the race auto-assigns the
   * attack card if it has none, and its rank always equals the current
   * floor (plus `offset`, if any — Bear, Dreadmaw's Claw starts at
   * Rank 4, i.e. floor + 1). The card leaves with the race. It is not
   * a +N grant, so it never goes through applyFixedBonus /
   * raceClassApplied (that would add its rank on top of the
   * floor-synced ownRank). Keep in step with R.FLOOR_ATTACK_NAMES in
   * rules.js (the group-bonus exclusion). Half-Djinns has NO row here
   * on purpose: its natural attack is a player choice of an unnamed
   * attack (Antony 2026-11-22). Manbearpig maps to CLAW (the claw
   * form); the Hoof form is the same attack with Bludgeoning damage,
   * text-only. BEAK has stat null: no stat mod applies to it. */
  var FLOOR_ATTACKS = [
    { race: 'Symbiote: Anti Venom', name: 'TENDRILS', stat: 'int', title: 'Symbiote Tendrils' },
    { race: 'Lizardfolk', name: 'TONGUE LASH', stat: 'dex', title: 'Lizardfolk Tongue Lash' },
    { race: 'Bear, Black', name: 'BLACK BEAR CLAW', stat: 'str', title: 'Black Bear Claw' },
    { race: 'Bear, Dreadmaw', name: 'CLAW', stat: 'str', title: 'Dreadmaw Claw', offset: 1 },
    { race: 'Cielcin', name: 'CLAW', stat: 'str', title: 'Cielcin Claw' },
    { race: 'Elemental', name: 'SLAM', stat: 'con', title: 'Elemental Slam' },
    { race: 'Goblin, Feral Mutated', name: 'BITE', stat: 'str', title: 'Feral Goblin Bite' },
    { race: 'Highly Evolved Trash Panda', name: 'TRASH PANDA BITE', stat: 'dex', title: 'Trash Panda Bite' },
    { race: 'Kobold, Hoden', name: 'HODEN BITE', stat: 'str', title: 'Hoden Bite' },
    { race: 'Drac-Kobolds', name: 'ELEMENTAL BREATH', stat: 'con', title: 'Elemental Breath' },
    { race: 'Manbearpig', name: 'CLAW', stat: 'str', title: 'Manbearpig Claw' },
    { race: 'Mantaur', name: 'HAND CLAW', stat: 'str', title: 'Mantaur Hand Claw' },
    { race: 'Minotaur', name: 'HORN GORE', stat: 'str', title: 'Minotaur Horn Gore' },
    { race: 'Ursine', name: 'URSINE CLAW', stat: 'str', title: 'Ursine Claw' },
    { race: 'Vampyr', name: 'VAMPYR BITE', stat: 'dex', title: 'Vampyr Bite' },
    { race: 'Day Walker', name: 'VAMPIRIC BITE', stat: 'str', title: 'Day Walker Vampiric Bite' },
    { race: 'Hellhound', name: 'HELLFIRE SPITTLE', stat: 'con', title: 'Hellhound Hellfire Spittle' },
    { race: 'Nuckelavee', name: 'WILTING BREATH', stat: 'con', title: 'Nuckelavee Wilting Breath' },
    { race: 'Mantis (Female)', name: 'BLADED ARMS', stat: 'str', title: 'Mantis Bladed Arms' },
    { race: 'Vulturans', name: 'BEAK', stat: null, title: 'Vulturan Beak' },
    { race: 'Wraith, Gloom', name: 'SHADOW CLAWS', stat: 'cha', title: 'Gloom Wraith Shadow Claws' }
  ];
  function floorAttackRank(spec) { return Math.max(1, state.floor + (spec.offset || 0)); }
  function floorAttackForRace(raceName) {
    for (var i = 0; i < FLOOR_ATTACKS.length; i++) if (FLOOR_ATTACKS[i].race === raceName) return FLOOR_ATTACKS[i];
    return null;
  }
  function floorAttackCard(attackName) { return findCard(attackName, 'skill'); }
  function floorAttackSpecForCard(card) {
    if (!card) return null;
    var key = R.normName(card.name);
    for (var i = 0; i < FLOOR_ATTACKS.length; i++) {
      if (R.normName(FLOOR_ATTACKS[i].name) === key && state.race === FLOOR_ATTACKS[i].race) return FLOOR_ATTACKS[i];
    }
    return null;
  }
  function isFloorAttackCard(card) { return !!floorAttackSpecForCard(card); }
  /* Descent-driven skills (?v=50): HIJACK (Wannabe) and FLASH CRAFTING
   * (Elf, Christmas) are granted at Rank 3 and rank up one level each
   * time the crawler goes down a floor (Antony 2026-11-22). The +3
   * fixed grant stays a trained rank; the bump adds +1 to ownRank per
   * floor descended, capped at the card's rank cap (HIJACK is 20 while
   * Wannabe is held — its "All Skills" cap clause; FLASH CRAFTING is
   * 15). Only a card whose raceClassApplied record ties it to the
   * granting race/class bumps; a manually added card does not. The rank
   * is otherwise locked: no rank select, no Level Up rolls (mirrors
   * the floor-attack guards). Group bonuses still apply to these cards
   * (unlike floor attacks) — they are ordinary INT skills whose
   * displayed rank may carry a group bonus. */
  function isDescentSkillCard(card) { return card ? R.isDescentSkill(card.name, state.raceClassApplied) : false; }
  function syncDescentSkillRanks() {
    state.skills.forEach(function (c) {
      if (isDescentSkillCard(c)) c.ownRank = Math.min((parseInt(c.ownRank, 10) || 0) + 1, rankCapFor(c));
    });
  }
  function ensureFloorAttackCard(raceName) {
    var spec = floorAttackForRace(raceName);
    if (!spec) return null;
    var card = floorAttackCard(spec.name);
    if (!card) {
      var bc = bookCheckFor(spec.name);
      card = { id: uid(), name: spec.name, kind: 'skill', ownRank: floorAttackRank(spec), stat: spec.stat, checkType: (bc && bc.check) || 'Evade Check', effect: '', used: false, gearGrants: {} };
      state.skills.push(card);
    }
    syncFloorAttackRank(raceName);
    return card;
  }
  function syncFloorAttackRank(raceName) {
    var spec = floorAttackForRace(raceName || state.race);
    if (!spec) return null;
    var card = floorAttackCard(spec.name);
    if (card) card.ownRank = floorAttackRank(spec);
    return card;
  }
  function removeFloorAttackCard(raceName) {
    var spec = floorAttackForRace(raceName);
    if (!spec) return;
    var card = floorAttackCard(spec.name);
    if (card) state.skills = state.skills.filter(function (c) { return c !== card; });
  }
  /* Back-compat wrappers for the Symbiote-only names (cloud.js calls
   * syncTendrilsRank). */
  var TENDRILS_RACE = 'Symbiote: Anti Venom';
  function tendrilsCard() { return floorAttackCard('TENDRILS'); }
  function ensureTendrilsCard() { return ensureFloorAttackCard(TENDRILS_RACE); }
  function syncTendrilsRank() { return syncFloorAttackRank(); }
  function removeTendrilsCard() { removeFloorAttackCard(TENDRILS_RACE); }
  async function setRaceClass(kind, name, floor3Bypass) {
    var oldName = kind === 'race' ? state.race : state.class;
    if (oldName === name) return;
    // Floor-3 lock (?v=48): a race/class change outside the confirmation
    // popup re-opens the popup instead. The popup itself passes the
    // bypass flag, because confirming there IS the confirmation.
    if (floor3Locked() && !floor3Bypass) { openFloor3Popup(); return; }
    await ensureSkills();
    await ensureRaces();
    // Reverse this source's fixed bonuses and its choices.
    reverseSource(kind, oldName);
    Object.keys(state.raceClassChoices).forEach(function (cid) {
      if (cid.indexOf(kind + ':' + oldName + ':') === 0) {
        reverseSource('choice', cid);
        delete state.raceClassChoices[cid];
      }
    });
    if (kind === 'race') state.race = name; else state.class = name;
    var entry = findRaceClass(name, kind);
    if (entry) {
      R.parseFixedSkillBonuses(entry, findLib).forEach(function (s) {
        applyFixedBonus(kind, name, s.name, s.kind === 'spell' ? 'spell' : 'skill', s.amount);
      });
    }
    if (kind === 'race') {
      if (oldName && floorAttackForRace(oldName)) removeFloorAttackCard(oldName);
      if (floorAttackForRace(name)) ensureFloorAttackCard(name);
    }
    syncMoveBonus();
    pruneBonusCards();
    // Re-confirmation rule (?v=48): any race/class change clears the
    // floor-3 confirmation (unless this change IS the confirmation, in
    // which case the popup sets the flag itself right after). The new
    // pick must be confirmed in the popup.
    if (!floor3Bypass) state.raceClassConfirmed = false;
    saveSoon();
    renderAll();
    refreshWizard();
    if (!floor3Bypass && state.floor >= 3 && !state.raceClassConfirmed) openFloor3Popup();
  }
  function setChoice(cid, kind, sourceName, grant, pickIdx, name) {
    if (lockedGuard()) return;
    reverseSource('choice', cid);
    if (!name) { delete state.raceClassChoices[cid]; }
    else {
      state.raceClassChoices[cid] = { name: name, kind: grant.category === 'spell' ? 'spell' : 'skill' };
      applyFixedBonus('choice', cid, name, grant.category === 'spell' ? 'spell' : 'skill', grant.amount);
    }
    pruneBonusCards();
    saveSoon();
    renderAll();
  }
  /* A cap choice pick: which skill/spell this race/class clause raises
   * to Rank 20. Unlike a rank choice it grants no ranks, so it is stored
   * in raceClassChoices with cap: 20 and never goes through
   * applyFixedBonus / raceClassApplied (which feed rank math). The
   * setRaceClass cid-prefix deletion already clears it on a race/class
   * change, since it shares the same cid namespace. */
  function setCapChoice(cid, kind, sourceName, capGrant, pickIdx, name) {
    if (lockedGuard()) return;
    if (!name) { delete state.raceClassChoices[cid]; }
    else {
      state.raceClassChoices[cid] = { name: name, kind: capGrant.category === 'spell' ? 'spell' : 'skill', cap: 20 };
    }
    saveSoon();
    renderAll();
  }
  function setSplit(cid, statKey, delta, pool) {
    var ch = state.raceClassChoices[cid] || { split: {} };
    ch.split = ch.split || {};
    var total = 0;
    R.STAT_KEYS.forEach(function (k) { total += num(ch.split[k], 0); });
    var next = Math.max(0, num(ch.split[statKey], 0) + delta);
    if (delta > 0 && total >= pool) return;
    ch.split[statKey] = next;
    state.raceClassChoices[cid] = ch;
    saveSoon();
    renderAll();
  }
  function choiceSections() {
    var sections = [];
    [{ kind: 'race', entry: raceEntry() }, { kind: 'class', entry: classEntry() }].forEach(function (pair) {
      var entry = pair.entry;
      if (!entry) return;
      R.parseRaceClassSplit(entry).forEach(function (sp, si) {
        var cid = choiceId(pair.kind, entry.name, 'split' + si, 0);
        var cur = state.raceClassChoices[cid] || { split: {} };
        var total = 0;
        R.STAT_KEYS.forEach(function (k) { total += num((cur.split || {})[k], 0); });
        sections.push({ type: 'split', cid: cid, entry: entry, kind: pair.kind, pool: sp, total: total, cur: cur });
      });
      R.parseChoiceGrants(entry).forEach(function (g, gi) {
        for (var n = 0; n < g.count; n++) {
          var cid2 = choiceId(pair.kind, entry.name, 'choice' + gi, n);
          sections.push({ type: 'grant', cid: cid2, entry: entry, kind: pair.kind, grant: g, cur: state.raceClassChoices[cid2] });
        }
      });
      R.parseCapGrants(entry, findLib).forEach(function (g, gi) {
        if (g.type !== 'choice') return;
        for (var n = 0; n < g.count; n++) {
          var cid3 = choiceId(pair.kind, entry.name, 'cap' + gi, n);
          sections.push({ type: 'cap', cid: cid3, entry: entry, kind: pair.kind, capGrant: g, cur: state.raceClassChoices[cid3] });
        }
      });
    });
    return sections;
  }

  /* ---------------- rendering: sidebar / counters ---------------- */
  var activeTab = 'vitals';
  function killMarks(kind, n) {
    if (!n) return kind === 'pk' ? 'No marks' : 'No stars';
    var big = Math.floor(n / 5), small = n % 5, icon = kind === 'pk' ? '💀' : '⭐';
    var out = '';
    if (big) out += '<span class="mark-big ' + kind + '">' + icon + '</span> ×' + big;
    if (small) out += (out ? ' ' : '') + '<span class="mark-small ' + kind + '">' + icon + '</span> ×' + small;
    return out;
  }
  /* Day/Night toggle silhouettes (?v=55): a solid sun disc with rays
   * by day, a crescent moon by night (Feather icon paths). The icon
   * colour comes from the button's day/night class in style.css. */
  var SUN_SVG = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></g></svg>';
  var MOON_SVG = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/></svg>';
  function renderDayNight() {
    var dn = dayNight();
    var tgl = $('daynight-toggle');
    if (!tgl) return;
    tgl.classList.toggle('day', dn === 'day');
    tgl.classList.toggle('night', dn === 'night');
    var icon = $('daynight-icon');
    if (icon) icon.innerHTML = dn === 'night' ? MOON_SVG : SUN_SVG;
    var label = $('daynight-label');
    if (label) label.textContent = dn === 'night' ? 'Night' : 'Day';
    tgl.title = dn === 'night'
      ? 'Night — the dungeon is in darkness. Click for Day.'
      : 'Day — the dungeon is in daylight. Click for Night.';
  }
  function renderSidebar() {
    renderDayNight();
    $('profile-name').textContent = state.name || 'Unnamed Crawler';
    $('profile-number').textContent = 'Crawler #' + (state.number ? String(state.number).replace(/^#/, '') : '—');
    $('profile-sub').textContent = (state.race || '—') + ' • ' + (state.class || 'Unassigned') + ' • Floor ' + state.floor;
    $('pk-count').textContent = state.pkKills;
    $('boss-count').textContent = state.bossKills;
    $('pk-marks').innerHTML = killMarks('pk', state.pkKills);
    $('boss-marks').innerHTML = killMarks('boss', state.bossKills);
    setVal('f-name', state.name);
    setVal('f-number', state.number);
    setVal('f-level', state.level);
    setVal('f-floor', state.floor);
    $('race-name').textContent = state.race || '—';
    $('class-name').textContent = state.class || '—';
    var img = $('avatar-img'), ph = $('avatar-placeholder');
    if (state.avatarUrl) { img.src = state.avatarUrl; img.hidden = false; ph.hidden = true; }
    else { img.hidden = true; ph.hidden = false; }
  }
  function renderCounters(stats, hbMod) {
    var bank = R.statBank(state.level, state.statPointsSpent);
    $('ctr-level').textContent = state.level;
    $('ctr-floor').textContent = state.floor;
    $('ctr-bank').textContent = bank;
    $('ctr-gold').textContent = state.gold;
    $('ctr-pop').textContent = state.popularity;
    $('ctr-favor').textContent = state.aiFavor;
    $('ctr-move').textContent = state.moveVal;
    $('ctr-step').textContent = state.stepVal;
    $('ctr-boss').textContent = state.bossKills;
    $('ctr-pk').textContent = state.pkKills;
    $('bank-text').textContent = bank;
  }
  function hpStatus(pct) {
    if (pct >= 75) return 'Healthy';
    if (pct >= 50) return 'Damaged';
    if (pct >= 25) return 'Low';
    return 'Critical';
  }
  function renderVitals(stats) {
    var hbMod = R.healthBarUsesCha(raceEntry(), classEntry()) ? stats.cha.mod : stats.con.mod;
    var maxHp = R.totalHp(hbMod);
    var curHp = state.hpCurrent * hbMod;
    var pct = Math.round(state.hpCurrent / 10 * 100);
    $('hp-text').textContent = curHp + ' / ' + maxHp + ' HP (' + pct + '% · ' + hpStatus(pct) + ')';
    var bar = $('hp-bar');
    var cls = pct >= 75 ? 'filled' : pct >= 50 ? 'filled mid' : pct >= 25 ? 'filled low' : 'filled crit';
    var html = '';
    for (var i = 0; i < 10; i++) {
      html += '<div class="hp-seg ' + (i < state.hpCurrent ? cls : '') + '">' + (i < state.hpCurrent ? hbMod : '') + '</div>';
    }
    bar.innerHTML = html;
    var maxMana = R.maxMana(stats.int.total);
    if (state.prevMaxMana !== undefined && maxMana > state.prevMaxMana) {
      state.manaCurrent = Math.min(maxMana, state.manaCurrent + (maxMana - state.prevMaxMana));
    }
    state.prevMaxMana = maxMana;
    if (state.manaCurrent > maxMana) state.manaCurrent = maxMana;
    if (state.manaCurrent < 0) state.manaCurrent = 0;
    /* Mana line (?v=56): the text + fill update lives in renderManaLine
     * so a mana change made from another tab (a spell cast, a potion)
     * can refresh the display without a full vitals render — renderAll
     * only renders the active tab, so the vitals panel would otherwise
     * show the stale number until the player switched back. While the
     * player is typing a new value, the input is re-created here with
     * the in-progress text instead, and renderManaLine leaves it alone. */
    var manaTextEl = $('mana-text');
    if (editingMana) {
      /* If the player was typing in the input, keep the focus (and the
       * caret at the end) across the rebuild. */
      var manaHadFocus = document.activeElement && document.activeElement.id === 'mana-edit';
      manaSuppressBlur = true;
      manaTextEl.innerHTML = '';
      var manaInp = document.createElement('input');
      manaInp.type = 'number';
      manaInp.id = 'mana-edit';
      manaInp.value = editingManaValue;
      manaInp.setAttribute('aria-label', 'Set current mana');
      manaInp.addEventListener('input', function () { editingManaValue = manaInp.value; });
      manaInp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); manaEditCommit(); }
        else if (e.key === 'Escape') { e.preventDefault(); manaEditCancel(); }
      });
      /* Blur commits — EXCEPT blurs caused by a re-render removing the
       * input (renderAll mid-edit): the flag is set while renderVitals
       * rebuilds the input, and the contains check covers a blur that
       * fires after the old input is already detached. Without this,
       * the rebuild would save early and leave a stale input behind
       * with editingMana false. */
      manaInp.addEventListener('blur', function () { if (manaSuppressBlur || !document.body.contains(manaInp)) return; manaEditCommit(); });
      manaTextEl.appendChild(manaInp);
      var manaMaxEl = document.createElement('span');
      manaMaxEl.textContent = ' / ' + maxMana + ' Mana';
      manaTextEl.appendChild(manaMaxEl);
      manaSuppressBlur = false;
      if (manaHadFocus) { manaInp.focus(); try { manaInp.setSelectionRange(manaInp.value.length, manaInp.value.length); } catch (e) {} }
    }
    renderManaLine();
    var evadeDice = R.evadeDiceCount(raceEntry(), classEntry());
    var gearEvade = equippedBonuses().evade;
    var skillEvade = skillEvadeTotal();
    $('evade-disp').textContent = R.evadeString(stats.dex.mod, evadeDice, state.evadeBuffs + skillEvade, gearEvade);
    $('evade-sub').textContent = 'Evade = d20' + (evadeDice ? ' + ' + evadeDice + 'd4 (Race/Class)' : '') + ' + DEX modifier (+' + stats.dex.mod + ')' + ' + Buffs (' + (state.evadeBuffs >= 0 ? '+' : '') + state.evadeBuffs + ')' + (skillEvade ? ' + Skills (+' + skillEvade + ')' : '') + (gearEvade ? ' + Gear (+' + gearEvade + ')' : '');
    var armor = state.ownArmor + equippedBonuses().dr;
    var dr = R.totalDR(armor, state.drBuffs, raceClassDR());
    $('dr-disp').textContent = dr;
    $('dr-sub').textContent = 'Damage Resistance = Armor (' + armor + ') + Buffs (' + (state.drBuffs >= 0 ? '+' : '') + state.drBuffs + ')' + (raceClassDR() ? ' + Race/Class (+' + raceClassDR() + ')' : '');
    setVal('f-armor', state.ownArmor);
    setVal('f-evade-buffs', state.evadeBuffs);
    setVal('f-dr-buffs', state.drBuffs);
    // Stat cards
    var cards = '';
    R.STAT_KEYS.forEach(function (k) {
      var s = stats[k];
      cards += '<div class="stat-card"><h3>' + k.toUpperCase() + ' — ' + R.STAT_NAMES[k] + '</h3>'
        + '<p class="stat-total">Enhanced Total: <strong>' + s.total + '</strong> &nbsp; Modifier: <strong>+' + s.mod + '</strong></p>'
        + '<label>Base (edit to set) <input type="number" min="1" value="' + s.base + '" onchange="DCC.setBaseTotal(\'' + k + '\', this.value)"></label>'
        + '<p>Bonuses: Gear ' + (s.gear >= 0 ? '+' : '') + s.gear + ' · <label>Enhance <input type="number" min="0" value="' + s.ownEnh + '" onchange="DCC.setOwnEnh(\'' + k + '\', this.value)"></label></p>'
        + (k === 'str' && s.factor !== 1 ? '<p>' + (s.factor === 2 ? 'Night Strength: ' + s.aspect : 'Day Strength: ' + s.aspect) + '</p>' : '')
        + (s.penalty < 0 ? '<p>Race/Class penalty: ' + s.penalty + ' (included in Base)</p>' : '') + '</div>';
    });
    $('stat-cards').innerHTML = cards;
    // Note: Base shows the player's own base PLUS the race/class term
    // (display merge, ?v=53 — the stored own base is untouched and the
    // race/class term still reverses on removal). The Bonuses row
    // (?v=53.1) holds the two add-ons NOT in Base: Gear (equipped
    // items, text only) and Enhance (the own-enhancement amount,
    // editable via setOwnEnh). The old standalone Enhance box that
    // showed the Enhanced Total is gone — the headline already shows
    // it. Typing a Base back-computes the own base (setBaseTotal) —
    // like the rank control sets the displayed rank.
    function listHtml(list, kind) {
      return list.map(function (x, i) {
        return '<li>' + esc(x) + ' <button type="button" onclick="DCC.delNote(\'' + kind + '\',' + i + ')">Remove</button></li>';
      }).join('');
    }
    $('buff-list').innerHTML = listHtml(state.buffs, 'buff');
    $('debuff-list').innerHTML = listHtml(state.debuffs, 'debuff');
    setVal('t-gold', state.gold); setVal('t-pop', state.popularity); setVal('t-favor', state.aiFavor);
    setVal('t-move', state.moveVal); setVal('t-step', state.stepVal);
    if (pruneHotlistRefs()) saveSoon();
    $('hotlist').innerHTML = state.hotlist.map(function (x, i) {
      if (!x || x.type === 'note') return '<div class="card"><span>' + esc(x ? x.name : '') + '</span> <button type="button" onclick="DCC.delHotlist(' + i + ')">Remove</button></div>';
      if (x.type === 'item') {
        var it = state.items.find(function (t) { return t.id === x.id; });
        if (!it) return '';
        return '<div class="card"><span>' + esc(it.name) + ' ×' + getQty(it) + ' (consumable)</span> <button type="button" onclick="DCC.useConsumable(\'' + it.id + '\')">Use</button> <button type="button" onclick="DCC.delHotlist(' + i + ')">Remove</button></div>';
      }
      var card = (x.type === 'skill' ? state.skills : state.spells).find(function (c) { return c.id === x.id; });
      if (!card) return '';
      return '<div class="card"><span>' + esc(card.name) + ' (' + x.type + ', Rank ' + cardRank(card) + ')</span> <button type="button" onclick="DCC.rollCard(\'' + x.type + '\',\'' + card.id + '\')">Roll</button> <button type="button" onclick="DCC.delHotlist(' + i + ')">Remove</button></div>';
    }).join('') || '<p class="hint">Hotlist is empty.</p>';
  }
  function setOwnBase(key, value) {
    state.ownBase[key] = Math.max(1, num(value, 1));
    saveSoon(); renderAll();
  }
  /* The Base box shows the displayed base (own base + race/class, DM
   * ruling 2026-11-27). Typing a base back-computes the player's own
   * base — like the rank control sets the displayed rank. ?v=55: the
   * Base box NEVER changes with the day/night toggle (the halving /
   * doubling is a separate aspect line under it), so this is the plain
   * ?v=53 back-compute with no factor inversion. */
  function setBaseTotal(key, value) {
    var s = computeStats()[key];
    state.ownBase[key] = R.ownBaseForDisplayed(value, s.raceClass || 0);
    saveSoon(); renderAll();
  }
  function setOwnEnh(key, value) {
    state.ownEnh[key] = Math.max(0, num(value, 0));
    saveSoon(); renderAll();
  }
  /* ---------------- rendering: cards ---------------- */
  function rulebookBox(card) {
    var lib = findLib(card.name);
    if (!lib) return '';
    var html = '<div class="rulebook"><strong>Rulebook:</strong> ' + esc(lib.base_effect || '');
    if (lib.base_damage) html += '<br>Damage: ' + esc(lib.base_damage);
    if (lib.mana_cost) html += '<br>Mana: ' + esc(shownManaCost(lib.mana_cost));
    if (lib.range) html += '<br>Range: ' + esc(lib.range);
    if (lib.stat) html += '<br>Book stat: ' + esc(lib.stat);
    var bc = bookCheckFor(card.name);
    if (bc && bc.check) html += '<br>Book check: ' + esc(bc.check);
    if (card.kind === 'spell') {
      var kw = keywordCache[R.normName(card.name)] || [];
      if (kw.length) html += '<br><span class="keywords">Keywords: ' + esc(kw.join(', ')) + '</span>';
      if (R.normName(card.name) === "nature's breath") {
        html += '<br>Heal at Rank ' + cardRank(card) + ': ' + esc(R.naturesBreathHealFormula(cardRank(card)));
      }
    }
    if (lib.upgrades) {
      var r = cardRank(card);
      ['5', '10', '15'].forEach(function (t) {
        if (lib.upgrades[t]) html += '<br>' + (r >= parseInt(t, 10) ? '✓ ' : '') + 'Rank ' + t + ': ' + esc(lib.upgrades[t]);
      });
    }
    html += '</div>';
    return html;
  }
  /* Both directions of the Damage Effect relation, for the Skills tab:
   * an attack skill's card lists the Damage Effects ranked for it, and
   * a Damage Effect's card names the attack skills it applies to. The
   * condition itself lives in the effect's Rulebook box below. */
  function cardRelationHtml(card) {
    if (card.kind !== 'skill') return '';
    var lib = findLib(card.name);
    if (!lib) return '';
    var parents = R.damageEffectParents(lib.base_effect || '');
    if (parents.length) {
      return '<p><strong>Damage Effect — applies to:</strong> ' + esc(parents.join(', ')) + ' (only when using that attack and meeting its condition).</p>';
    }
    if (R.isAttackSkill(card.name)) return damageEffectsFor(card.name);
    return '';
  }
  function cardHtml(card) {
    // The Rank line shows the trained (own) rank as a note, like the DM
    // inspector does: leveling raises the trained rank, while the Rank
    // shown and edited here is the displayed rank (trained + bonuses).
    var rank = cardRank(card);
    var faSpec = floorAttackSpecForCard(card);
    var tendrilsLocked = !!faSpec;
    var descentSpec = R.descentSkillSpec(card.name, state.raceClassApplied);
    var descentLocked = !!descentSpec;
    var eff = R.effectiveRank(rank, card, state.race, state.class);
    var group = groupGivenFor(card);
    var lib = findLib(card.name);
    var derivedCheck = bookCheckFor(card.name);
    var bookStat = lib && lib.stat ? String(lib.stat) : null;
    var bookCheck = derivedCheck && derivedCheck.check ? derivedCheck.check : null;
    var statOptions = R.STAT_KEYS.map(function (k) {
      return '<option value="' + k + '"' + (card.stat === k ? ' selected' : '') + '>' + k.toUpperCase() + '</option>';
    }).join('');
    var rankOptions = '';
    for (var r = 1; r <= rankCapFor(card); r++) rankOptions += '<option value="' + r + '"' + (rank === r ? ' selected' : '') + '>' + r + '</option>';
    var open = !!(state.cardOpen && state.cardOpen[card.id]);
    return '<details class="card"' + (open ? ' open' : '') + ' ontoggle="DCC.setCardOpen(\'' + card.id + '\',this.open)"><summary>' + esc(card.name) + ' — Rank ' + rank + (card.used ? ' (Used)' : '') + '</summary>'
      + '<div class="row"><label>Name <input type="text" value="' + esc(card.name) + '" onchange="DCC.renameCard(\'' + card.kind + '\',\'' + card.id + '\',this.value)"></label>'
      + '<label>Rank ' + (tendrilsLocked ? '<select disabled title="Rank equals your Floor' + (faSpec.offset ? ' + ' + faSpec.offset : '') + ' (' + faSpec.title + ')"><option>' + rank + '</option></select>' : descentLocked ? '<select disabled title="Rank 3 when granted; +1 each floor descended (' + descentSpec.sourceName + ')"><option>' + rank + '</option></select>' : '<select onchange="DCC.setRank(\'' + card.kind + '\',\'' + card.id + '\',this.value)">' + rankOptions + '</select>') + '</label>'
      + '<label>Stat <select' + (bookStat ? ' title="Overrides the book stat for this card"' : ' title="Stat this card rolls with"') + ' onchange="DCC.setCardStat(\'' + card.kind + '\',\'' + card.id + '\',this.value)">' + statOptions + '</select></label>'
      + '<label>Check <select' + (bookCheck ? ' title="Overrides the book check for this card"' : ' title="Check type for this card"') + ' onchange="DCC.setCardCheck(\'' + card.kind + '\',\'' + card.id + '\',this.value)">'
      + ['Active Check', 'Contested Check', 'Evade Check', 'Passive Effect'].map(function (c) { return '<option' + (card.checkType === c ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></label>'
      + '<label>Used <input type="checkbox"' + (card.used ? ' checked' : '') + ' onchange="DCC.toggleUsed(\'' + card.kind + '\',\'' + card.id + '\',this.checked)"></label>'
      + '<button type="button" onclick="DCC.rollCard(\'' + card.kind + '\',\'' + card.id + '\')">Roll d20</button>'
      + '<button type="button" onclick="DCC.delCard(\'' + card.kind + '\',\'' + card.id + '\')">Delete</button></div>'
      + '<p>Rank ' + rank + (group ? ' (Group +' + group + ' in rank)' : '') + (eff !== rank ? ' — effective Rank ' + eff + ' (Mage −3)' : '') + ' (Trained ' + (parseInt(card.ownRank, 10) || 0) + ')' + '</p>'
      + cardRelationHtml(card)
      + '<label>Notes <input type="text" value="' + esc(card.effect || '') + '" onchange="DCC.setCardEffect(\'' + card.kind + '\',\'' + card.id + '\',this.value)"></label>'
      + rulebookBox(card) + '</details>';
  }
  function byName(a, b) {
    return (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase());
  }
  /* Skills/Spells list order: highest rank first, then A–Z. Display-only —
   * state order is untouched. */
  function byRankThenName(a, b) {
    return cardRank(b) - cardRank(a) || byName(a, b);
  }
  function renderSkills() {
    if (!cache.skills) { ensureSkills().then(function () { renderAll(); }).catch(function () {}); }
    if (!cache.bookChecks) { ensureBookChecks().then(function () { renderAll(); }).catch(function () {}); }
    $('skill-list').innerHTML = state.skills.filter(function (c) { return cardRank(c) >= 1; }).sort(byRankThenName).map(cardHtml).join('') || '<p class="hint">No skills yet. Pick from the rulebook or add a custom skill.</p>';
  }
  function renderSpells() {
    if (!cache.bookChecks) { ensureBookChecks().then(function () { renderAll(); }).catch(function () {}); }
    if (!cache.skills) { ensureSkills().then(function () { renderAll(); }).catch(function () {}); }
    $('spell-list').innerHTML = state.spells.filter(function (c) { return cardRank(c) >= 1; }).sort(byRankThenName).map(cardHtml).join('') || '<p class="hint">No spells yet. Pick from the rulebook or add a custom spell.</p>';
  }
  /* ---------------- story tabs ---------------- */
  function story() {
    if (!state.story) state.story = { quests: [], journal: [], pets: [], mounts: [], sponsors: [], faith: { deity: '', tier: 'none', looted: 0, streak: 0, missed: 0, offerings: [], tithes: [] }, crafting: [], bio: { appearance: '', personality: '', backstory: '', pastTrauma: '', looseEnds: '', regrets: '', notes: '' } };
    if (!state.story.faith) state.story.faith = { deity: '', tier: 'none', looted: 0, streak: 0, missed: 0, offerings: [], tithes: [] };
    ['tier', 'looted', 'streak', 'missed'].forEach(function (k) { if (state.story.faith[k] === undefined) state.story.faith[k] = k === 'tier' ? 'none' : 0; });
    if (!state.story.bio) state.story.bio = { appearance: '', personality: '', backstory: '', pastTrauma: '', looseEnds: '', regrets: '', notes: '', clubs: [] };
    ['appearance', 'personality', 'backstory', 'pastTrauma', 'looseEnds', 'regrets', 'notes'].forEach(function (k) { if (state.story.bio[k] === undefined) state.story.bio[k] = ''; });
    if (!Array.isArray(state.story.bio.clubs)) state.story.bio.clubs = [];
    // Club names are matched by normalised name; drop anything not in the
    // sheet's club set so a stale or hand-edited value never blocks a check.
    state.story.bio.clubs = state.story.bio.clubs.filter(function (c) { return R.CLUBS.some(function (cl) { return R.normName(cl) === R.normName(c); }); });
    if (state.raceClassConfirmed === undefined) state.raceClassConfirmed = false;
    ['quests', 'journal', 'pets', 'mounts', 'sponsors', 'crafting'].forEach(function (k) { if (!state.story[k]) state.story[k] = []; });
    return state.story;
  }
  function storyStatusOptions(cur) {
    return ['active', 'completed', 'failed'].map(function (s) { return '<option value="' + s + '"' + (cur === s ? ' selected' : '') + '>' + s + '</option>'; }).join('');
  }
  function renderQuests() {
    $('quest-list').innerHTML = story().quests.map(function (q) {
      return '<div class="card"><h4>' + esc(q.name) + '</h4><p>' + esc(q.notes || '') + '</p>'
        + '<div class="row"><label>Status <select onchange="DCC.storySet(\'quests\',\'' + q.id + '\',\'status\',this.value)">' + storyStatusOptions(q.status) + '</select></label>'
        + '<label>Notes <input type="text" value="' + esc(q.notes || '') + '" onchange="DCC.storySet(\'quests\',\'' + q.id + '\',\'notes\',this.value)"></label>'
        + '<button type="button" onclick="DCC.storyDel(\'quests\',\'' + q.id + '\')">Delete</button></div></div>';
    }).join('') || '<p class="hint">No quests yet.</p>';
  }
  function renderJournal() {
    var entries = story().journal.slice().sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });
    $('journal-list').innerHTML = entries.map(function (e) {
      return '<div class="card"><h4>' + esc(e.title || '(untitled)') + ' — ' + esc(e.date || '') + '</h4><p>' + esc(e.text || '') + '</p>'
        + '<button type="button" onclick="DCC.storyDel(\'journal\',\'' + e.id + '\')">Delete</button></div>';
    }).join('') || '<p class="hint">No journal entries yet.</p>';
  }
  function petHpSlots(c) { return Math.min(10, num(c.size, 3) + Math.max(0, num(c.level, 1) - 1)); }
  // Pet Level 1 Special Abilities (book, p.231): five bullets, shown
  // here as six picker entries because the movement bullet (swim or
  // burrow at 30ft, or flight or jump at 50ft) is split into its two
  // halves for picking. Each picked entry still counts as one ability.
  // Level 15 benefits and GM-approved abilities stay possible through
  // the free-text field.
  var PET_ABILITIES = ['Move 60ft', 'Taunt or Catcher (Rank = Floor)', 'Swim or burrow (Move 30ft)', 'Flight or jump (Move 50ft)', 'Heightened Senses', 'Resistance to an uncommon damage type'];
  function petRoleAllowance(role) { return role === 'Tank' ? 1 : role === 'Utility' ? 2 : role === 'Aggressive' ? 0 : null; }
  function renderPets() {
    $('pet-list').innerHTML = story().pets.map(function (c) {
      return '<div class="card"><h4>' + esc(c.name) + (c.kind ? ' — ' + esc(c.kind) : '') + '</h4>'
        + '<p>Level ' + num(c.level, 1) + ' · Attitude: ' + esc(c.attitude || 'Calm') + ' · Role: ' + esc(c.role || 'None') + ' · Health Bar slots: ' + petHpSlots(c) + ' (size ' + sizeLabel(c.size) + ', +1 per level, max 10)</p>'
        + '<div class="row"><label>Level <input type="number" min="1" value="' + num(c.level, 1) + '" onchange="DCC.storySet(\'pets\',\'' + c.id + '\',\'level\',this.value)"></label>'
        + '<label>Size (Table 9) <select onchange="DCC.storySet(\'pets\',\'' + c.id + '\',\'size\',this.value)">' + sizeOptions(num(c.size, 3)) + '</select></label>'
        + '<label>Attitude <select onchange="DCC.storySet(\'pets\',\'' + c.id + '\',\'attitude\',this.value)">'
        + ['Hostile', 'Calm', 'Friendly', 'Bonded'].map(function (a) { return '<option' + ((c.attitude || 'Calm') === a ? ' selected' : '') + '>' + a + '</option>'; }).join('') + '</select></label>'
        + '<label>Role <select onchange="DCC.storySet(\'pets\',\'' + c.id + '\',\'role\',this.value)">'
        + ['None', 'Tank', 'Aggressive', 'Utility'].map(function (a) { return '<option' + ((c.role || 'None') === a ? ' selected' : '') + '>' + a + '</option>'; }).join('') + '</select></label></div>'
        + '<label>Notes <input type="text" value="' + esc(c.notes || '') + '" onchange="DCC.storySet(\'pets\',\'' + c.id + '\',\'notes\',this.value)"></label>'
        + '<p><strong>Attacks / Spells / Abilities (Rank = Floor ' + state.floor + '):</strong> ' + (c.skills || []).map(function (s) { return esc(s.name); }).join(', ') + '</p>'
        + '<p><strong>Special Abilities:</strong> ' + (c.abilities || []).map(esc).join(', ') + '</p>'
        + (function () {
          var allow = petRoleAllowance(c.role), extra = num(c.level, 1) >= 15 ? 1 : 0, total = allow === null ? null : allow + extra;
          var line = '';
          if (c.role === 'Tank') line += '<p>Tank: DR = Floor (' + state.floor + ')</p>';
          if (c.role === 'Aggressive') line += '<p>Aggressive: Back Claw and Bite (Rank = Floor ' + state.floor + '), +' + state.floor + ' damage to all Animal Attacks, no Special Abilities</p>';
          if (total !== null) {
            line += '<p>Abilities allowed: ' + total + ' (' + allow + ' for ' + esc(c.role) + (extra ? ' + 1 Level 15 benefit' : '') + '), listed: ' + (c.abilities || []).length
              + ((c.abilities || []).length > total ? ' — over the role allowance' : '') + '</p>';
          }
          return line;
        })()
        + '<div class="row"><label>Skill / Attack / Spell <input type="text" id="comp-skill-name-' + c.id + '" placeholder="Name"></label>'
        + '<button type="button" onclick="DCC.compSkillAdd(\'pets\',\'' + c.id + '\')">Add</button>'
        + '<label>Special Ability <select id="comp-ability-select-' + c.id + '">' + PET_ABILITIES.map(function (a) { return '<option>' + esc(a) + '</option>'; }).join('') + '</select></label>'
        + '<button type="button" onclick="DCC.compSelectAdd(\'pets\',\'' + c.id + '\',\'abilities\',\'comp-ability-select-\')">Add ability</button>'
        + '<label>Custom ability <input type="text" id="comp-ability-' + c.id + '" placeholder="e.g. Level 15 benefit"></label>'
        + '<button type="button" onclick="DCC.compListAdd(\'pets\',\'' + c.id + '\',\'abilities\',\'comp-ability-\')">Add custom</button>'
        + '<button type="button" onclick="DCC.storyDel(\'pets\',\'' + c.id + '\')">Delete pet</button></div>'
        + (c.skills || []).map(function (s) { return '<p>' + esc(s.name) + ' — Rank = Floor ' + state.floor + ' <button type="button" onclick="DCC.compSkillDel(\'pets\',\'' + c.id + '\',\'' + s.id + '\')">Remove</button></p>'; }).join('')
        + (c.abilities || []).map(function (a, ai) { return '<p>' + esc(a) + ' <button type="button" onclick="DCC.compListDel(\'pets\',\'' + c.id + '\',\'abilities\',' + ai + ')">Remove</button></p>'; }).join('')
        + '</div>';
    }).join('') || '<p class="hint">No pets yet.</p>';
  }
  function renderMounts() {
    $('mount-list').innerHTML = story().mounts.map(function (c) {
      var size = num(c.size, 5), move = num(c.move, 30);
      var ups = c.upgrades || [];
      var moveBonus = 0, drBonus = 0, sizeBonus = 0, trample = false;
      ups.forEach(function (u) {
        if (u === '+5ft Move') moveBonus += 5;
        if (u === '+1 DR') drBonus += 1;
        if (u === '+1 Size') sizeBonus += 1;
        if (u === 'Trample') trample = true;
      });
      var effSize = size + sizeBonus;
      return '<div class="card"><h4>' + esc(c.name) + (c.kind ? ' — ' + esc(c.kind) : '') + '</h4>'
        + '<p>Size ' + sizeLabel(effSize) + ' · Move ' + (move + moveBonus) + 'ft · Step ' + num(c.step, 10) + 'ft · Health Bar slots: ' + effSize + ' (mounts do not level) · DR bonus: +' + drBonus + (trample ? ' · Trample: Rank = Floor ' + state.floor + ', ' + effSize + 'd6 Bludgeoning vs prone foes' : '') + '</p>'
        + '<div class="row"><label>Size (Table 9) <select onchange="DCC.storySet(\'mounts\',\'' + c.id + '\',\'size\',this.value)">' + sizeOptions(size) + '</select></label>'
        + '<label>Move (ft) <input type="number" min="0" value="' + move + '" onchange="DCC.storySet(\'mounts\',\'' + c.id + '\',\'move\',this.value)"></label>'
        + '<label>Step (ft) <input type="number" min="0" value="' + num(c.step, 10) + '" onchange="DCC.storySet(\'mounts\',\'' + c.id + '\',\'step\',this.value)"></label>'
        + '<label>Attitude <select onchange="DCC.storySet(\'mounts\',\'' + c.id + '\',\'attitude\',this.value)">'
        + ['Hostile', 'Calm', 'Friendly', 'Bonded'].map(function (a) { return '<option' + ((c.attitude || 'Calm') === a ? ' selected' : '') + '>' + a + '</option>'; }).join('') + '</select></label></div>'
        + '<label>Notes <input type="text" value="' + esc(c.notes || '') + '" onchange="DCC.storySet(\'mounts\',\'' + c.id + '\',\'notes\',this.value)"></label>'
        + '<p><strong>Upgrades (5,000 gold each; non-attack upgrades stack):</strong> ' + ups.map(esc).join(', ') + '</p>'
        + '<div class="row"><label>Upgrade <select id="comp-upgrade-' + c.id + '"><option>+5ft Move</option><option>+1 DR</option><option>+1 Size</option><option>Trample</option></select></label>'
        + '<button type="button" onclick="DCC.compSelectAdd(\'mounts\',\'' + c.id + '\',\'upgrades\',\'comp-upgrade-\')">Add upgrade</button>'
        + '<button type="button" onclick="DCC.storyDel(\'mounts\',\'' + c.id + '\')">Delete mount</button></div>'
        + ups.map(function (u, ui) { return '<p>' + esc(u) + ' <button type="button" onclick="DCC.compListDel(\'mounts\',\'' + c.id + '\',\'upgrades\',' + ui + ')">Remove</button></p>'; }).join('')
        + '</div>';
    }).join('') || '<p class="hint">No mounts yet.</p>';
  }
  function renderSponsors() {
    $('sponsor-list').innerHTML = story().sponsors.map(function (s) {
      return '<div class="card"><h4>' + esc(s.name) + '</h4><p>' + esc(s.notes || '') + '</p>'
        + '<p>Banner Count: <strong>' + s.banners + '</strong></p>'
        + '<div class="row"><button type="button" onclick="DCC.sponsorSend(\'' + s.id + '\')">Send Sponsor Banner</button>'
        + '<button type="button" onclick="DCC.sponsorBanner(\'' + s.id + '\',-1)">−1</button>'
        + '<button type="button" onclick="DCC.sponsorBanner(\'' + s.id + '\',1)">+1</button>'
        + '<button type="button" onclick="DCC.storyDel(\'sponsors\',\'' + s.id + '\')">Delete</button></div></div>';
    }).join('') || '<p class="hint">No sponsors yet.</p>';
  }
  var FAITH_TITHE = { none: 0, acolyte: 0.05, devotee: 0.10, zealot: 0.20 };
  // Table 9: Creature Size (book). No per-creature stat table exists;
  // size is the number behind pet/mount Health Bar slots and Trample dice.
  var CREATURE_SIZES = [
    { v: 1, name: 'Tiny', ex: 'Scatterer, Rat' },
    { v: 2, name: 'Small', ex: 'Cat, Raccoon' },
    { v: 3, name: 'Petite', ex: 'Goblin, Boar' },
    { v: 4, name: 'Medium', ex: 'Human, Wolf' },
    { v: 5, name: 'Large', ex: 'Horse, Mantaur' },
    { v: 6, name: 'Huge', ex: 'Elephant, Rhino' },
    { v: 7, name: 'Colossal', ex: 'Dinosaur, Dragon' },
    { v: 8, name: 'Gargantuan', ex: 'Kaiju' }
  ];
  function sizeEntry(v) { return CREATURE_SIZES.find(function (s) { return s.v === num(v, 0); }); }
  function sizeLabel(v) { var s = sizeEntry(v); return s ? s.v + ' — ' + s.name + ' (' + s.ex + ')' : 'Size ' + num(v, 0); }
  function sizeOptions(selected) {
    var opts = CREATURE_SIZES.map(function (s) { return '<option value="' + s.v + '"' + (num(selected, 0) === s.v ? ' selected' : '') + '>' + s.v + ' — ' + s.name + ' (' + s.ex + ')</option>'; }).join('');
    if (!sizeEntry(selected)) opts = '<option value="' + num(selected, 0) + '" selected>Custom (' + num(selected, 0) + ')</option>' + opts;
    return opts;
  }
  var CRAFT_SKILL = { 'Damage Resistance': 'Smithing', 'Explosives': 'Explosives Handling or Goblin Explosives', 'Potions': 'Alchemy', 'Scrolls': 'Calligraphy', 'Spells': 'Arcane', 'Tattoos': 'Tattoo Artistry', 'Other': '—' };
  function renderFaith() {
    var f = story().faith;
    $('faith-deity').value = f.deity || '';
    $('faith-tier').value = f.tier || 'none';
    $('faith-looted').value = num(f.looted, 0);
    var rate = FAITH_TITHE[f.tier] || 0;
    var due = Math.floor(rate * num(f.looted, 0));
    var tithed = (f.tithes || []).reduce(function (a, t) { return a + num(t.amount, 0); }, 0);
    var owed = Math.max(0, due - tithed);
    var missed = num(f.missed, 0), streak = num(f.streak, 0);
    var consequence = missed === 0 ? 'Benefits active.' : missed === 1 ? 'Benefits lost until you make the offering the next day.' : missed === 2 ? 'Divine Debuff gained.' : 'Fallen from Grace: you cannot worship any deities, and there is a 50% chance of being smote.';
    $('faith-status').innerHTML = 'Tithe rate: <strong>' + Math.round(rate * 100) + '%</strong> · Tithe due: <strong>' + due + ' gold</strong> · Tithed: <strong>' + tithed + ' gold</strong> · Still owed: <strong>' + owed + ' gold</strong><br>'
      + 'Consecutive days of worship: <strong>' + streak + '</strong> (a Boon every 5 days: <strong>' + Math.floor(streak / 5) + '</strong> earned) · Days missed: <strong>' + missed + '</strong> · ' + consequence;
    $('offering-list').innerHTML = (f.offerings || []).map(function (o) {
      return '<div class="card"><h4>' + esc(o.name) + (o.date ? ' — ' + esc(o.date) : '') + '</h4><p>' + esc(o.notes || '') + '</p>'
        + '<button type="button" onclick="DCC.faithDel(\'offerings\',\'' + o.id + '\')">Delete</button></div>';
    }).join('') || '<p class="hint">No offerings yet.</p>';
    $('tithe-list').innerHTML = (f.tithes || []).map(function (t) {
      return '<div class="card"><h4>' + t.amount + ' gold</h4><p>' + esc(t.notes || '') + '</p>'
        + '<button type="button" onclick="DCC.faithDel(\'tithes\',\'' + t.id + '\')">Delete</button></div>';
    }).join('') || '<p class="hint">No tithes yet.</p>';
    $('tithe-total').innerHTML = 'Total tithed: <strong>' + tithed + ' gold</strong>';
  }
  function renderCrafting() {
    $('craft-list').innerHTML = story().crafting.map(function (c) {
      return '<div class="card"><h4>' + esc(c.name) + '</h4>'
        + '<p>Table: ' + esc(c.tableType || 'Other') + ' (tier ' + num(c.tableTier, 1) + ', +' + num(c.tableTier, 1) + ' to the Skill Check) · Effect: ' + esc(c.effect || 'Other') + ' · Skill needed: ' + esc(CRAFT_SKILL[c.effect] || '—') + '</p>'
        + '<p><strong>Enchantments (no property twice):</strong> ' + (c.enchantments || []).map(esc).join(', ') + '</p>'
        + '<div class="row"><label>Status <select onchange="DCC.storySet(\'crafting\',\'' + c.id + '\',\'status\',this.value)">'
        + ['planned', 'in-progress', 'done'].map(function (s) { return '<option value="' + s + '"' + (c.status === s ? ' selected' : '') + '>' + s + '</option>'; }).join('')
        + '</select></label>'
        + '<label>Table tier <input type="number" min="1" max="10" value="' + num(c.tableTier, 1) + '" onchange="DCC.storySet(\'crafting\',\'' + c.id + '\',\'tableTier\',this.value)"></label>'
        + '<label>Notes <input type="text" value="' + esc(c.notes || '') + '" onchange="DCC.storySet(\'crafting\',\'' + c.id + '\',\'notes\',this.value)"></label>'
        + '<label>Enchantment <input type="text" id="craft-ench-' + c.id + '" placeholder="e.g. +1 Strength"></label>'
        + '<button type="button" onclick="DCC.compListAdd(\'crafting\',\'' + c.id + '\',\'enchantments\',\'craft-ench-\')">Add enchantment</button>'
        + '<button type="button" onclick="DCC.storyDel(\'crafting\',\'' + c.id + '\')">Delete</button></div>'
        + (c.enchantments || []).map(function (e, ei) { return '<p>' + esc(e) + ' <button type="button" onclick="DCC.compListDel(\'crafting\',\'' + c.id + '\',\'enchantments\',' + ei + ')">Remove</button></p>'; }).join('')
        + '</div>';
    }).join('') || '<p class="hint">No crafting projects yet.</p>';
  }
  /* ---- Floor-3 race/class confirmation (?v=48) ----------------------
   * Book p.128: race + class are picked on entering the Third Floor.
   * Until the player confirms a race and a class, the sheet is locked
   * except for saving, loading, starting a new character, exporting and
   * importing; any other action re-opens this popup. The unconfirmed
   * state is stored on the character (state.raceClassConfirmed) and
   * applies on load too. The DM inspector is exempt (it renders a
   * character row, not the loaded sheet).
   * Re-confirmation rule: any race/class change via setRaceClass clears
   * the confirmation while the floor-3 requirement holds, so the
   * player re-confirms the new pick in this popup; confirming here
   * sets race/class and marks the sheet confirmed. */
  function floor3Required() {
    return R.floor3Required(state.floor, state.raceClassConfirmed);
  }
  function floor3Locked() {
    if (!floor3Required()) return false;
    if (window.Cloud && window.Cloud.isDm()) return false; // inspector exempt
    if (!$('levelup-modal').hidden) return false; // Level Up runs first
    if (!$('floor3-modal').hidden) return false; // popup already open
    if (state.dead) return false;
    return true;
  }
  function lockedGuard() {
    if (!floor3Locked()) return false;
    openFloor3Popup();
    return true;
  }
  // Prereq evaluation context for the pending pick. Stats are the
  // CURRENT displayed totals (the pending race/class is not applied
  // yet); skill ranks are the displayed rank via cardRank. Class
  // race-prereqs evaluate against the PENDING race; race prereqs
  // against the current race (the pending race cannot be its own
  // prerequisite).
  function floor3Ctx(pendingRace, dmApproved) {
    var totals = computeStats();
    var stats = {};
    R.STAT_KEYS.forEach(function (k) { stats[k] = totals[k].total; });
    var cards = state.skills.concat(state.spells);
    var skills = cards.map(function (c) {
      var lib = findLib(c.name);
      var st = lib && lib.stat ? (lib.stat || '').toLowerCase() : ((c.stat || '') + '').toLowerCase();
      var flags = R.prereqSkillFlags(c, lib);
      return { name: c.name, rank: cardRank(c), stat: st,
        isEdged: flags.isEdged, isTrap: flags.isTrap, isExplosive: flags.isExplosive };
    });
    return { stats: stats, skills: skills, popularity: state.popularity || 0,
      pkKills: state.pkKills || 0, clubs: (story().bio.clubs || []).slice(),
      deity: (story().faith && story().faith.deity) || '', race: pendingRace || state.race,
      dmApproved: !!dmApproved };
  }
  function floor3Parse(entry) {
    return R.parsePrereqs(entry && entry.prerequisites);
  }
  var f3 = null; // transient popup state; never saved
  function floor3Bank() { return R.statBank(state.level, state.statPointsSpent); }
  function openFloor3Popup() {
    if (state.dead) return;
    if (!floor3Required()) return;
    if (window.Cloud && window.Cloud.isDm()) return;
    if (!$('floor3-modal').hidden) { renderFloor3(); return; }
    ensureRaces().then(function () { if (f3) renderFloor3(); });
    f3 = { race: state.race || '', cls: state.class || '', alloc: { str: 0, con: 0, dex: 0, int: 0, cha: 0 }, dm: false };
    $('floor3-modal').hidden = false;
    renderFloor3();
  }
  function floor3Close() {
    $('floor3-modal').hidden = true;
    f3 = null;
    saveSoon(); renderAll();
  }
  function floor3Evaluate() {
    // Returns { raceRes, classRes, ok } for the current f3 pick.
    var ctx = floor3Ctx(f3.race, f3.dm);
    var raceEntry = f3.race ? findRaceClass(f3.race, 'race') : null;
    var classEntry = f3.cls ? findRaceClass(f3.cls, 'class') : null;
    var raceRes = raceEntry ? R.checkPrereqs(floor3Parse(raceEntry).checks, ctx) : { results: [], pass: true };
    var classRes = classEntry ? R.checkPrereqs(floor3Parse(classEntry).checks, ctx) : { results: [], pass: true };
    return { raceRes: raceRes, classRes: classRes, ok: raceRes.pass && classRes.pass };
  }
  function floor3Select(kind, name) {
    if (kind === 'race') f3.race = name;
    else f3.cls = name;
    renderFloor3();
  }
  function floor3AllocDelta(key, delta) {
    var bank = floor3Bank();
    var used = 0;
    R.STAT_KEYS.forEach(function (k) { used += f3.alloc[k]; });
    var next = Math.max(0, Math.min(bank - used + f3.alloc[key], f3.alloc[key] + delta));
    f3.alloc[key] = next;
    renderFloor3();
  }
  function floor3ClubToggle(name, on) {
    // The popup checkboxes set the Bio clubs directly — the Bio tab is
    // the single source of truth, so the prereq check reads them at once.
    bioClubSet(name, on);
    renderFloor3();
  }
  function floor3DmToggle(on) {
    f3.dm = !!on;
    renderFloor3();
  }
  function floor3NeedsClubCheck() {
    // Show the club checkboxes only when a club prereq exists on the
    // pending pick — otherwise the Bio checkboxes are the place to set them.
    var ev = floor3Evaluate();
    return ev.raceRes.results.concat(ev.classRes.results).some(function (r) { return r.check.type === 'club'; });
  }
  function floor3ResultHtml(label, res, parsed) {
    var html = '<h4>' + esc(label) + '</h4>';
    if (!res.results.length) {
      html += '<p class="hint">No prerequisites.</p>';
    } else {
      html += '<ul>' + res.results.map(function (r) {
        return '<li>' + (r.pass ? '✓ ' : '✗ ') + esc(r.label) + '</li>';
      }).join('') + '</ul>';
    }
    if (parsed.display.length) {
      html += '<p class="hint">Also required (not checkable here): ' + parsed.display.map(esc).join('; ') + '.</p>';
    }
    return html;
  }
  function renderFloor3() {
    if (!f3) return;
    var bank = floor3Bank();
    var used = 0;
    R.STAT_KEYS.forEach(function (k) { used += f3.alloc[k]; });
    var races = (cache.races || []).filter(function (e) { return e.kind === 'race'; });
    var classes = (cache.races || []).filter(function (e) { return e.kind === 'class'; });
    function opts(list, cur) {
      return '<option value="">— none —</option>' + list.map(function (e) {
        return '<option value="' + esc(e.name) + '"' + (e.name === cur ? ' selected' : '') + '>' + esc(e.name) + '</option>';
      }).join('');
    }
    $('floor3-race').innerHTML = opts(races, f3.race);
    $('floor3-class').innerHTML = opts(classes, f3.cls);
    $('floor3-bank').textContent = 'Banked stat points: ' + (bank - used) + ' of ' + bank + ' left (Level ' + state.level + ', ' + state.statPointsSpent + ' spent).';
    $('floor3-alloc').innerHTML = R.STAT_KEYS.map(function (k) {
      return '<p>' + k.toUpperCase() + ' (own base ' + state.ownBase[k] + '): <button type="button" onclick="DCC.floor3AllocDelta(\'' + k + '\',-1)">−</button> ' + f3.alloc[k] + ' <button type="button" onclick="DCC.floor3AllocDelta(\'' + k + '\',1)">+</button></p>';
    }).join('');
    var ev = floor3Evaluate();
    var raceEntry = f3.race ? findRaceClass(f3.race, 'race') : null;
    var classEntry = f3.cls ? findRaceClass(f3.cls, 'class') : null;
    var raceParsed = raceEntry ? floor3Parse(raceEntry) : { checks: [], display: [] };
    var classParsed = classEntry ? floor3Parse(classEntry) : { checks: [], display: [] };
    $('floor3-results').innerHTML = floor3ResultHtml('Race: ' + (f3.race || '— none —'), ev.raceRes, raceParsed)
      + floor3ResultHtml('Class: ' + (f3.cls || '— none —'), ev.classRes, classParsed);
    var needDm = ev.raceRes.results.concat(ev.classRes.results).some(function (r) { return r.check.type === 'dmApproval'; });
    $('floor3-dm-row').hidden = !needDm;
    $('floor3-dm').checked = !!f3.dm;
    var needClubs = floor3NeedsClubCheck();
    $('floor3-clubs-row').hidden = !needClubs;
    if (needClubs) {
      $('floor3-clubs').innerHTML = R.CLUBS.map(function (c) {
        var checked = (story().bio.clubs || []).some(function (cl) { return R.normName(cl) === R.normName(c); });
        return '<label><input type="checkbox" data-floor3-club="' + esc(c) + '"' + (checked ? ' checked' : '') + '> ' + esc(c) + '</label>';
      }).join('<br>');
      $('floor3-clubs').querySelectorAll('input[data-floor3-club]').forEach(function (cb) {
        cb.addEventListener('change', function () { floor3ClubToggle(cb.getAttribute('data-floor3-club'), cb.checked); });
      });
    }
    $('floor3-msg').textContent = '';
    $('floor3-confirm').disabled = false;
  }
  async function floor3Confirm() {
    if (!f3) return;
    var ev = floor3Evaluate();
    if (!ev.ok) {
      var missing = ev.raceRes.results.concat(ev.classRes.results).filter(function (r) { return !r.pass; }).map(function (r) { return r.label; });
      $('floor3-msg').textContent = 'Missing: ' + missing.join('; ') + '.';
      return;
    }
    var total = 0;
    R.STAT_KEYS.forEach(function (k) { total += f3.alloc[k]; });
    if (total > 0) {
      R.STAT_KEYS.forEach(function (k) { state.ownBase[k] += f3.alloc[k]; });
      state.statPointsSpent += total;
    }
    var race = f3.race, cls = f3.cls;
    var hadRace = state.race, hadClass = state.class;
    // Apply the picks without tripping the re-confirmation rule in
    // setRaceClass (the popup itself is the confirmation).
    if (race !== hadRace) await setRaceClass('race', race, true);
    if (cls !== hadClass) await setRaceClass('class', cls, true);
    state.raceClassConfirmed = true;
    floor3Close();
  }
  function floor3Dismiss() {
    floor3Close();
  }
  /* Bio club tracking (?v=48): the sheet's club set. Club membership
   * is player-ticked here; race/class club grants are TEXT-ONLY and do
   * NOT auto-check these boxes. The floor-3 popup reads these for its
   * club prereqs. */
  function bioClubSet(name, on) {
    var b = story().bio;
    if (!Array.isArray(b.clubs)) b.clubs = [];
    var idx = b.clubs.findIndex(function (c) { return R.normName(c) === R.normName(name); });
    if (on && idx === -1) b.clubs.push(name);
    if (!on && idx !== -1) b.clubs.splice(idx, 1);
    saveSoon();
  }
  function renderBioClubs() {
    var el = $('bio-clubs');
    if (!el) return;
    var b = story().bio;
    el.innerHTML = R.CLUBS.map(function (c) {
      var checked = (b.clubs || []).some(function (cl) { return R.normName(cl) === R.normName(c); });
      return '<label><input type="checkbox" data-bio-club="' + esc(c) + '"' + (checked ? ' checked' : '') + '> ' + esc(c) + '</label>';
    }).join('<br>');
    el.querySelectorAll('input[data-bio-club]').forEach(function (cb) {
      cb.addEventListener('change', function () { bioClubSet(cb.getAttribute('data-bio-club'), cb.checked); });
    });
  }

  function renderBio() {
    var b = story().bio;
    $('bio-appearance').value = b.appearance || '';
    $('bio-personality').value = b.personality || '';
    $('bio-backstory').value = b.backstory || '';
    $('bio-past-trauma').value = b.pastTrauma || '';
    $('bio-loose-ends').value = b.looseEnds || '';
    $('bio-regrets').value = b.regrets || '';
    $('bio-notes').value = b.notes || '';
    renderBioClubs();
    // Creation background, as chosen in the wizard: category, background
    // name, the two skills picked from it and their starting rank, plus
    // the combat choice (Unarmed Combat Rank 3 and any weapon/spell
    // Rank 3). This is a record of the choices, not editable here —
    // re-running the wizard changes it.
    var bg = state.backgrounds;
    var el = $('bio-background');
    if (el) {
      if (!bg) {
        el.innerHTML = '<p class="hint">No background choices recorded yet. They appear here after you finish the guided creation wizard.</p>';
      } else {
        var cats = [
          { id: 'childhood', label: 'Childhood', rank: 1 },
          { id: 'adolescence', label: 'Adolescence', rank: 1 },
          { id: 'career', label: 'Career', rank: 3 },
          { id: 'hobby', label: 'Hobby', rank: 2 }
        ];
        var html = cats.map(function (cat) {
          var sel = bg[cat.id] || {};
          var skills = (sel.skills || []).join(', ') || '—';
          return '<p><strong>' + cat.label + ':</strong> ' + esc(sel.bg || '—') + ' — ' + esc(skills) + ' (Rank ' + cat.rank + ')</p>';
        }).join('');
        var combat = bg.combat || {};
        var combatLine = 'Unarmed Combat (Rank 3)';
        if (combat.type === 'weapon' && combat.name) combatLine += ' + ' + combat.name + ' (Rank 3)';
        else if (combat.type === 'spell' && combat.name) combatLine += ' + ' + combat.name + ' spell (Rank 3)';
        html += '<p><strong>Combat:</strong> ' + esc(combatLine) + '</p>';
        el.innerHTML = html;
      }
    }
  }
  /* Derived attacks: every ranked skill whose Chapter 4 Type line says
   * "Melee Attack" or "Ranged Attack", and every ranked spell whose
   * Chapter 4 keywords include "Attack", appears in the Attacks tab
   * automatically. These are not separate attacks to edit or delete
   * here — change the rank or stat on the Skills/Spells tab and this
   * list follows. A name already present as one of your own attacks
   * is shown once, as your own attack, never twice. (UNARMED COMBAT
   * is never a manual attack: it is derived from its skill card, so
   * it appears here and nowhere else.) Custom skills/spells have no
   * Type line or keyword list, so
   * they never appear here on their own; add them as your own attacks
   * instead. Hand-to-hand Damage Effects (Choke Out, Smush, etc.) are
   * Passive, not Melee/Ranged Attack, so they never appear here. */
  function isAttackCard(card) {
    if (card.kind === 'skill') return R.isAttackSkill(card.name);
    if (card.kind === 'spell') return R.isAttackSpell(keywordCache[R.normName(card.name)] || []);
    return false;
  }
  /* Ranked Damage Effects that apply to this attack, if any. A Damage
   * Effect is conditional on its parent attack and its own condition,
   * so it is shown here, under the attack it modifies, with its full
   * book condition text — never as an attack of its own. */
  function damageEffectsFor(attackName) {
    var key = R.normName(attackName);
    var found = state.skills.filter(function (c) {
      if (cardRank(c) < 1) return false;
      var lib = findLib(c.name);
      if (!lib) return false;
      return R.damageEffectParents(lib.base_effect || '').some(function (p) { return R.normName(p) === key; });
    });
    // Available effects: every library Damage Effect whose parents
    // include this attack, even if you have not ranked it yet. Without
    // this, an attack card only ever showed effects you already had —
    // Wrasslin' showed nothing about Choke Out / Dirty Fighting /
    // Toss until you happened to rank one of them.
    var rankedNames = {};
    found.forEach(function (c) { rankedNames[R.normName(c.name)] = true; });
    var available = (cache.skills || []).filter(function (e) {
      if (rankedNames[R.normName(e.name)]) return false;
      return R.damageEffectParents(e.base_effect || '').some(function (p) { return R.normName(p) === key; });
    });
    var out = '';
    if (found.length) {
      out += '<p><strong>Damage Effects you have ranked for this attack:</strong> ' + found.map(function (c) {
        var lib = findLib(c.name);
        return esc(c.name) + ' (Rank ' + cardRank(c) + ') — ' + esc(lib.base_effect || '');
      }).join('; ') + '</p>';
    }
    if (available.length) {
      out += '<p><strong>Damage Effects available for this attack:</strong> ' + available.map(function (e) { return esc(e.name); }).join(', ') + ' — add them on the Skills tab to use them.</p>';
    }
    return out;
  }
  /* ---- Damage Effect use flow ----
   * Rolling an attack skill that has Damage Effects first asks which
   * effect, if any, to use (the book says choose before rolling).
   * With no effect chosen, the roll is just a roll. With one chosen,
   * the sheet then asks whether it passed the DM's check — the sheet
   * cannot know the target's threshold, so the player confirms it.
   * On a pass: a Rank 0 effect becomes Rank 1; a Rank 1+ effect is
   * marked Used (for levelling later); and the modified damage is
   * held as pending damage on the Attacks tab, where it can be
   * rolled (which resets it) or cleared manually (reference only). */
  function closeModalEl(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }
  function openOverlay(title, bodyHtml, buttons) {
    var overlay = document.createElement('div');
    overlay.className = 'overlay';
    var modal = document.createElement('div');
    modal.className = 'modal wide';
    var h = document.createElement('h2');
    h.textContent = title;
    modal.appendChild(h);
    var body = document.createElement('div');
    body.innerHTML = bodyHtml;
    modal.appendChild(body);
    var row = document.createElement('div');
    row.className = 'btn-row';
    buttons.forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = b.label;
      btn.addEventListener('click', function () { closeModalEl(overlay); b.onClick(); });
      row.appendChild(btn);
    });
    modal.appendChild(row);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    return overlay;
  }
  function effectsForAttack(attackName) {
    var key = R.normName(attackName);
    return (cache.skills || []).filter(function (e) {
      return R.damageEffectParents(e.base_effect || '').some(function (p) { return R.normName(p) === key; });
    });
  }
  function effectCardRank(name) {
    var card = state.skills.find(function (c) { return c.kind === 'skill' && R.normName(c.name) === R.normName(name); });
    return card ? cardRank(card) : 0;
  }
  function promptEffectThenRoll(attackName, statKey, statMod, parentInfo, rank) {
    ensureSkills().then(function () {
      var effects = effectsForAttack(attackName);
      if (!effects.length) { rollD20Check(attackName + ' — to hit', statMod, rank); return; }
      var overlay = openOverlay('Roll ' + attackName + ' — use a Damage Effect?', '', []);
      var body = overlay.querySelector('.modal > div');
      var html = '<p class="hint">Choose before rolling, as the book requires. Picking an effect does not use it yet — it only applies if the attack then passes.</p>';
      html += '<label><input type="radio" name="eff-choice" value="" checked> No Damage Effect</label><br>';
      effects.forEach(function (e, i) {
        html += '<label><input type="radio" name="eff-choice" value="' + i + '"> ' + esc(e.name) + ' (Rank ' + effectCardRank(e.name) + ') — ' + esc(e.base_effect || '') + '</label><br>';
      });
      body.innerHTML = html;
      var row = document.createElement('div');
      row.className = 'btn-row';
      var rollBtn = document.createElement('button');
      rollBtn.type = 'button';
      rollBtn.textContent = 'Roll to hit';
      rollBtn.addEventListener('click', function () {
        var sel = overlay.querySelector('input[name="eff-choice"]:checked');
        var chosen = sel && sel.value !== '' ? effects[parseInt(sel.value, 10)].name : null;
        closeModalEl(overlay);
        rollD20Check(attackName + ' — to hit', statMod, rank);
        if (chosen) promptSuccess(attackName, statKey, statMod, chosen, parentInfo);
      });
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', function () { closeModalEl(overlay); });
      row.appendChild(rollBtn);
      row.appendChild(cancelBtn);
      overlay.querySelector('.modal').appendChild(row);
    }).catch(function () { rollD20Check(attackName + ' — to hit', statMod, rank); });
  }
  function promptSuccess(attackName, statKey, statMod, effectName, parentInfo) {
    openOverlay('Did ' + attackName + ' hit?', '<p>' + esc(lastRollText) + '</p><p class="hint">The sheet does not know the DM\'s check threshold, so confirm the result yourself. A miss changes nothing — the effect is not used, ranked, or marked.</p>', [
      { label: 'Yes, it hit', onClick: function () { applyEffectSuccess(attackName, statKey, statMod, effectName, parentInfo); } },
      { label: 'No, it missed', onClick: function () {} }
    ]);
  }
  function applyEffectSuccess(attackName, statKey, statMod, effectName, parentInfo) {
    var effectLib = findLib(effectName);
    var card = state.skills.find(function (c) { return c.kind === 'skill' && R.normName(c.name) === R.normName(effectName); });
    var wasRank = card ? cardRank(card) : 0;
    if (!card) {
      card = { id: uid(), name: effectLib ? effectLib.name : effectName, kind: 'skill', ownRank: 1, stat: effectLib && effectLib.stat ? effectLib.stat.toLowerCase() : 'str', checkType: 'Passive Effect', effect: '', used: false, gearGrants: {} };
      state.skills.push(card);
    } else if (wasRank < 1) {
      card.ownRank = R.ownRankForTotal(1, gearGivenFor(card), raceGivenFor(card), groupGivenFor(card), backgroundGivenFor(card));
    } else {
      card.used = true;
    }
    var newRank = cardRank(card);
    var parentCard = state.skills.find(function (c) { return c.kind === 'skill' && R.normName(c.name) === R.normName(attackName); });
    var parentLib = findLib(attackName);
    var parentRank = parentCard ? cardRank(parentCard) : (parentInfo && parentInfo.rank ? parentInfo.rank : 1);
    var calc = R.effectDamage(parentLib, parentRank, effectLib, newRank);
    if (parentInfo && parentInfo.manualDamage && !parentLib) {
      // A manual attack with no library entry: run the same damage
      // maths against its typed damage string instead of returning
      // an unrollable formula.
      calc = R.effectDamage({ base_damage: parentInfo.manualDamage, upgrades: {} }, 1, effectLib, newRank);
    }
    // Damage modifier is the DAMAGE stat's mod, not the to-hit mod:
    // Pugilism hits with DEX but damages with STR, Noggin Nocker
    // hits with STR but damages with CON. Fall back to the to-hit
    // mod only when the damage text names no stat.
    var dmgStat = R.damageStatFromText(parentLib ? parentLib.base_damage : (parentInfo && parentInfo.manualDamage ? parentInfo.manualDamage : ''));
    var dmgStats = computeStats();
    var dmgMod = (dmgStat && dmgStats[dmgStat]) ? dmgStats[dmgStat].mod : statMod;
    state.pendingDamage = {
      attackName: attackName, effectName: effectLib ? effectLib.name : effectName, effectRank: newRank,
      dice: calc.dice, flat: calc.flat, statMod: dmgMod, statLabel: dmgStat ? dmgStat.toUpperCase() : statKey.toUpperCase(),
      multiplier: calc.multiplier, diceMultiplier: calc.diceMultiplier,
      formula: calc.formula, note: calc.note || ''
    };
    saveSoon(); renderAll();
    showRoll((wasRank < 1 ? effectName + ' is now Rank 1' : effectName + ' marked Used') + ' — damage ready on the Attacks tab: ' + calc.formula);
  }
  function pendingDamageHtml() {
    var p = state.pendingDamage;
    if (!p) return '';
    return '<div class="card"><h4>Damage ready: ' + esc(p.attackName) + ' + ' + esc(p.effectName) + ' (Rank ' + p.effectRank + ')</h4>'
      + '<p><strong>' + esc(p.formula) + '</strong></p>'
      + (p.note ? '<p class="hint">' + esc(p.note) + '</p>' : '')
      + '<p class="hint">Roll it to get the result — rolling resets the formula to the attack\'s normal damage. Or Clear it to use the formula as reference only.</p>'
      + '<button type="button" onclick="DCC.rollPendingDamage()">Roll damage</button>'
      + '<button type="button" onclick="DCC.clearPendingDamage()">Clear</button></div>';
  }
  function renderAttacks() {
    // The library is needed to tell Attack Skills from other skills, and
    // it is only loaded on demand — fetch it on first visit to this tab
    // (after a reload the cards are loaded but the library is not yet)
    // and re-render once it arrives, rather than showing an empty list.
    if (!cache.skills) { ensureSkills().then(function () { renderAll(); }).catch(function () {}); }
    var stats = computeStats();
    var manual = state.attacks.map(function (a) {
      var override = R.attackDamageStat(a.name, state.race, state.class);
      var mod = stats[a.toHitStat] ? stats[a.toHitStat].mod : 0;
      return '<div class="card"><h4>' + esc(a.name) + '</h4>'
        + '<p>To hit: d20 + ' + esc((a.toHitStat || '').toUpperCase()) + ' Mod (+' + mod + ')</p>'
        + '<p>Damage: ' + esc(a.damage) + (override ? ' — damage uses ' + override.toUpperCase() + ' Mod instead (race/class override; to-hit unchanged)' : '') + '</p>'
        + damageEffectsFor(a.name)
        + '<p>' + esc(a.notes || '') + '</p>'
        + '<button type="button" onclick="DCC.rollAttack(\'' + a.id + '\')">Roll to hit</button>'
        + '<button type="button" onclick="DCC.delAttack(\'' + a.id + '\')">Delete</button></div>';
    }).join('') || '<p class="hint">No attacks of your own yet. Add one below, or rank an attack skill or spell and it will appear under "Attack skills &amp; spells".</p>';
    var manualNames = {};
    state.attacks.forEach(function (a) { manualNames[R.normName(a.name)] = true; });
    var derived = state.skills.concat(state.spells).filter(function (c) {
      return cardRank(c) >= 1 && isAttackCard(c) && !manualNames[R.normName(c.name)];
    }).map(function (c) {
      var lib = findLib(c.name);
      // ?v=49: a library entry with no stat (BEAK) rolls d20 + rank with
      // no stat mod (see rollCard) — the display must not print an empty
      // stat label with a borrowed mod.
      // ?v=54: a card whose stat was explicitly overridden shows the
      // override's modifier; untouched no-stat cards still show none.
      var noStat = !!(lib && !lib.stat) && !c.statOverride;
      var mod = noStat ? 0 : (stats[c.stat] ? stats[c.stat].mod : 0);
      var override = R.attackDamageStat(c.name, state.race, state.class);
      var adj = lib ? R.adjustedDamage(lib.base_damage, lib.upgrades, cardRank(c)) : { damage: '—', additions: [] };
      var adjNote = adj.additions.length ? ' (includes ' + adj.additions.map(function (a) { return '+' + a.count + 'd' + a.sides + ' at Rank ' + a.tier; }).join(', ') + ')' : '';
      return '<div class="card"><h4>' + esc(c.name) + '</h4>'
        + '<p>' + (c.kind === 'spell' ? 'Attack spell' : esc(R.skillAttackType(c.name) || 'Attack skill')) + ' — Rank ' + cardRank(c) + '</p>'
        + '<p>To hit: d20 + ' + cardRank(c) + (noStat ? '' : ' + ' + esc((c.stat || '').toUpperCase()) + ' Mod (+' + mod + ')') + '</p>'
        + '<p>Damage: ' + esc(adj.damage) + adjNote + (override ? ' — damage uses ' + override.toUpperCase() + ' Mod instead (race/class override; to-hit unchanged)' : '')
        + ((lib && lib.mana_cost) ? ' — Mana: ' + esc(shownManaCost(lib.mana_cost)) : '') + '</p>'
        + (c.kind === 'skill' ? damageEffectsFor(c.name) : '')
        + '<p class="hint">From your ' + (c.kind === 'spell' ? 'Spells' : 'Skills') + ' tab — edit rank or stat there.</p>'
        + '<button type="button" onclick="DCC.rollCard(\'' + c.kind + '\',\'' + c.id + '\')">Roll to hit</button></div>';
    }).join('');
    $('attack-list').innerHTML = pendingDamageHtml() + manual
      + '<h3>Attack skills &amp; spells</h3>'
      + '<p class="hint">Every skill you have ranks in whose Type line says Melee Attack or Ranged Attack, and every spell with the Attack keyword, listed automatically. Damage Effects do not appear here — they are Passive, not attacks.</p>'
      + (derived || '<p class="hint">No ranked attack skills or attack spells yet.</p>');
  }
  function bonusRowHtml(item, bi) {
    var b = item.bonuses[bi];
    return '<div class="bonus-row"><select onchange="DCC.setBonusType(\'' + item.id + '\',' + bi + ',this.value)">'
      + ['stat', 'grant', 'dr', 'evade'].map(function (t) { return '<option value="' + t + '"' + (b.type === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select>'
      + (b.type === 'stat' ? '<select onchange="DCC.setBonusStat(\'' + item.id + '\',' + bi + ',this.value)">' + R.STAT_KEYS.map(function (k) { return '<option value="' + k + '"' + (b.stat === k ? ' selected' : '') + '>' + k.toUpperCase() + '</option>'; }).join('') + '</select>' : '')
      + (b.type === 'grant' ? '<input type="text" placeholder="Skill/spell name" value="' + esc(b.skillName || '') + '" oninput="DCC.grantSkillInput(this,\'' + item.id + '\',' + bi + ')" onblur="DCC.hideGrantSuggest()" onkeydown="if(event.key===\'Escape\')DCC.hideGrantSuggest()" onchange="DCC.setBonusSkill(\'' + item.id + '\',' + bi + ',this.value)">'
        + '<button type="button" onclick="DCC.pickBonusSkill(\'' + item.id + '\',' + bi + ')">Pick</button>'
        + '<select onchange="DCC.setBonusKind(\'' + item.id + '\',' + bi + ',this.value)"><option value="skill"' + ((b.kind || 'skill') === 'skill' ? ' selected' : '') + '>skill</option><option value="spell"' + (b.kind === 'spell' ? ' selected' : '') + '>spell</option></select>' : '')
      + '<label>Amount <input type="number" value="' + num(b.amount, 0) + '" onchange="DCC.setBonusAmount(\'' + item.id + '\',' + bi + ',this.value)"></label>'
      + '<button type="button" onclick="DCC.delBonus(\'' + item.id + '\',' + bi + ')">Remove bonus</button></div>';
  }
  function kindLabel(kind) { return R.itemKindLabel(kind); }
  function bonusSummary(it) {
    return (it.bonuses || []).map(function (b) {
      if (b.type === 'stat') return '+' + num(b.amount, 0) + ' ' + String(b.stat || 'str').toUpperCase();
      if (b.type === 'grant') return esc(b.skillName || '') + ' +' + num(b.amount, 0);
      if (b.type === 'dr') return '+' + num(b.amount, 0) + ' DR';
      if (b.type === 'evade') return '+' + num(b.amount, 0) + ' Evade';
      return '';
    }).filter(Boolean).join(', ');
  }
  /* Consumable use fields in the Inventory editor: quantity plus the
   * subtype-specific details the use flow reads. */
  function consumableUseFieldsHtml(it) {
    var use = it.use || {};
    var set = function (field) { return 'DCC.setItemUseField(\'' + it.id + '\',\'' + field + '\',this.value)'; };
    var html = '<label>Qty <input type="number" min="1" value="' + getQty(it) + '" onchange="' + set('qty') + '"></label>';
    if (it.subtype === 'Scroll' || it.subtype === 'Spellbook') {
      html += '<label>Spell <input type="text" value="' + esc(use.spell || '') + '" placeholder="e.g. Fireball" onchange="' + set('spell') + '"></label>'
        + '<label>Rank <input type="number" min="1" value="' + Math.max(1, num(use.spellRank, 1)) + '" onchange="' + set('spellRank') + '"></label>';
    } else if (it.subtype === 'Potion') {
      var pkOpts = [['heal', 'Heal slots'], ['manaFull', 'Restore mana fully'], ['manaOverTime', 'Mana over time'], ['skillBoost', 'Skill boost'], ['healPet', 'Heal pet'], ['removeDebuff', 'Remove debuff'], ['food', 'Food'], ['other', 'Other']];
      html += '<label>Potion effect <select onchange="' + set('potionKind') + '"><option value="">Choose an effect…</option>' + pkOpts.map(function (o) { return '<option value="' + o[0] + '"' + (use.potionKind === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>';
      if (use.potionKind === 'heal' || use.potionKind === 'manaOverTime' || use.potionKind === 'skillBoost') html += '<label>Amount <input type="number" min="0" value="' + num(use.potionAmount, 0) + '" onchange="' + set('potionAmount') + '"></label>';
      if (use.potionKind === 'manaOverTime') html += '<label>Rounds <input type="number" min="1" value="' + Math.max(1, num(use.potionRounds, 1)) + '" onchange="' + set('potionRounds') + '"></label>';
      if (use.potionKind === 'skillBoost') html += '<label>Skill (optional) <input type="text" value="' + esc(use.potionSkill || '') + '" placeholder="Blank = choose when used" onchange="' + set('potionSkill') + '"></label>';
      if (use.potionKind === 'removeDebuff') html += '<label>Debuff it removes <input type="text" value="' + esc(use.potionMatch || '') + '" placeholder="e.g. poison" onchange="' + set('potionMatch') + '"></label>';
      if (use.potionKind === 'heal') html += '<label>Note <input type="text" value="' + esc(use.potionNote || '') + '" placeholder="e.g. Mends one Minor Injury" onchange="' + set('potionNote') + '"></label>';
    } else if (it.subtype === 'Explosive') {
      html += '<label>Damage formula <input type="text" value="' + esc(use.damage || '') + '" placeholder="e.g. 2d6" onchange="' + set('damage') + '"></label>'
        + '<label>Damage type <input type="text" value="' + esc(use.damageType || '') + '" placeholder="e.g. Bludgeoning" onchange="' + set('damageType') + '"></label>'
        + '<label>Blast radius <input type="text" value="' + esc(use.blast || '') + '" placeholder="e.g. 5ft" onchange="' + set('blast') + '"></label>'
        + '<label>Splash <input type="text" value="' + esc(use.splash || '') + '" placeholder="e.g. +5ft" onchange="' + set('splash') + '"></label>';
    }
    return html;
  }
  /* Inventory item card (?v=57, Antony 2026-12-11): a collapsible
   * <details> card mirroring the skill/spell cards, collapsed by
   * default (state.itemOpen; absent = closed). The summary carries
   * the scan line (name, qty, EQUIPPED badge, kind · slot/subtype
   * meta) plus the Use / Equip / Unequip button, so an item can be
   * used in play without expanding it; the button click cancels the
   * toggle (preventDefault) so acting never opens or closes the
   * card. The full editor (effect, fields, Delete, rulebook box,
   * bonuses) is the expanded body. New items arrive collapsed —
   * no add path sets itemOpen. */
  function itemHtml(it) {
    var lib = null;
    if (cache.items) {
      var n = R.normName(it.name);
      lib = cache.items.find(function (e) { return R.normName(e.name) === n; }) || null;
    }
    var kindOpts = [['gear', 'Gear'], ['consumable', 'Consumable'], ['coupon', 'Coupon'], ['material', 'Material/Misc']];
    var open = !!(state.itemOpen && state.itemOpen[it.id]);
    var act = 'event.preventDefault();event.stopPropagation();';
    var actionBtn = it.kind === 'gear'
      ? (it.equipped
        ? '<button type="button" onclick="' + act + 'DCC.setEquipped(\'' + it.id + '\',false)">Unequip</button>'
        : '<button type="button" onclick="' + act + 'DCC.setEquipped(\'' + it.id + '\',true)">Equip</button>')
      : (it.kind === 'consumable'
        ? '<button type="button" onclick="' + act + 'DCC.useConsumable(\'' + it.id + '\')">Use</button>'
        : '');
    var html = '<details class="card item-card"' + (open ? ' open' : '') + ' ontoggle="DCC.setItemOpen(\'' + it.id + '\',this.open)">'
      + '<summary><span class="item-summary-text">' + esc(R.itemSummaryLabel(it)) + ' <span class="hint">' + esc(R.itemMetaText(it)) + '</span></span>' + actionBtn + '</summary>'
      + '<label>Effect / notes <textarea rows="3" onchange="DCC.setItemEffect(\'' + it.id + '\',this.value)">' + esc(it.effect || '') + '</textarea></label>'
      + '<div class="row"><label>Name <input type="text" value="' + esc(it.name) + '" onchange="DCC.renameItem(\'' + it.id + '\',this.value)"></label>'
      + '<label>Category <select onchange="DCC.setItemKind(\'' + it.id + '\',this.value)">'
      + kindOpts.map(function (k) { return '<option value="' + k[0] + '"' + (it.kind === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select></label>'
      + (it.kind === 'gear'
        ? '<label>Slot <select onchange="DCC.setItemSlot(\'' + it.id + '\',this.value)">'
          + '<option value="">Choose a slot…</option>'
          + R.GEAR_SLOT_LABELS.map(function (s) { return '<option' + (it.slot === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></label>'
        : '')
      + (it.kind === 'consumable'
        ? '<label>Type <select onchange="DCC.setItemSubtype(\'' + it.id + '\',this.value)">'
          + '<option value="">Choose a type…</option>'
          + R.CONSUMABLE_SUBTYPES.map(function (s) { return '<option' + (it.subtype === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></label>'
        : '')
      + ((it.kind === 'coupon' || it.kind === 'material')
        ? '<label>Type <input type="text" value="' + esc(it.subtype || '') + '" placeholder="Free form, e.g. Tavern coupon" onchange="DCC.setItemSubtype(\'' + it.id + '\',this.value)"></label>'
        : '')
      + (it.kind === 'material'
        ? '<label>Qty <input type="number" min="1" value="' + getQty(it) + '" onchange="DCC.setItemUseField(\'' + it.id + '\',\'qty\',this.value)"></label>'
        : '')
      + (it.kind === 'consumable' ? consumableUseFieldsHtml(it) : '')
      + '<button type="button" onclick="DCC.delItem(\'' + it.id + '\')">Delete</button></div>';
    if (lib) html += '<div class="rulebook"><strong>Rulebook:</strong> ' + esc(lib.effect || '') + (lib.source ? ' — ' + esc(lib.source) : '') + (lib.source_book_page ? ' (p.' + lib.source_book_page + ')' : '') + '</div>';
    html += '<p><strong>Bonuses (apply only while equipped, up to 5):</strong></p>'
      + (it.bonuses || []).map(function (b, bi) { return bonusRowHtml(it, bi); }).join('')
      + ((it.bonuses || []).length < 5 ? '<button type="button" onclick="DCC.addBonus(\'' + it.id + '\')">Add bonus</button>' : '')
      + '</details>';
    return html;
  }
  var invKindFilter = 'all';
  function renderItems() {
    var filters = [['all', 'All'], ['gear', 'Gear'], ['consumable', 'Consumables'], ['coupon', 'Coupons'], ['material', 'Material/Misc']];
    $('item-filters').innerHTML = filters.map(function (f) {
      return '<button type="button"' + (invKindFilter === f[0] ? ' class="active-filter"' : '') + ' onclick="DCC.setInvKindFilter(\'' + f[0] + '\')">' + f[1] + '</button>';
    }).join('');
    var list = state.items.filter(function (it) { return invKindFilter === 'all' || it.kind === invKindFilter; });
    /* Equipped gear gets its own section at the top; everything is A–Z
     * within its section. A section only renders when it has items. */
    var equipped = list.filter(function (it) { return it.equipped; }).sort(byName);
    var rest = list.filter(function (it) { return !it.equipped; }).sort(byName);
    var html = '';
    if (equipped.length) html += '<h3>Equipped Gear</h3>' + equipped.map(itemHtml).join('');
    if (rest.length) html += (equipped.length ? '<h3>Unequipped Items</h3>' : '') + rest.map(itemHtml).join('');
    $('item-list').innerHTML = html || '<p class="hint">Nothing in this category yet.</p>';
  }
  /* ---------------- Gear tab: loadouts, slot board, bonuses, catalog ---------------- */
  function clearActiveLoadout() { state.activeLoadoutId = null; }
  function gearOptionsCount(slotLabel) {
    return state.items.filter(function (it) {
      if (it.kind !== 'gear' || it.equipped) return false;
      if (slotLabel === 'Hands/Holding') return R.slotFamily(it.slot) === 'Hands/Holding';
      return it.slot === slotLabel;
    }).length;
  }
  function gearSlotBox(placement, label, placed, occupantOverride) {
    var occupant = occupantOverride || null;
    if (!occupant) Object.keys(placed).forEach(function (id) { if (placed[id] === placement) occupant = state.items.find(function (it) { return it.id === id; }); });
    var fam = R.placementFamily(placement);
    var opts = gearOptionsCount(fam);
    var html = '<div class="gear-slot' + (occupant ? ' filled' : '') + '"><div class="gear-slot-head"><strong>' + label.toUpperCase() + '</strong><span class="hint">' + opts + ' options</span></div>';
    if (occupant) {
      html += '<p>' + esc(occupant.name) + (placed[occupant.id] === 'Both Hands' ? ' — 2 Hand' : '') + '</p><button type="button" onclick="DCC.setEquipped(\'' + occupant.id + '\',false)">Unequip</button>';
    } else {
      html += '<button type="button" onclick="DCC.openSlotPicker(\'' + placement + '\')">+ Equip ' + label + '</button>';
    }
    return html + '</div>';
  }
  function gearBoardHtml(placed) {
    var eqCount = state.items.filter(function (it) { return it.equipped; }).length;
    var accFree = 10 - R.slotOccupants(state.items, 'Accessories').length;
    var overflow = state.items.filter(function (it) { return it.equipped && !placed[it.id]; });
    var center = state.avatarUrl
      ? '<img src="' + esc(state.avatarUrl) + '" alt="Crawler avatar">'
      : '<div class="avatar-placeholder">?</div>';
    // A 2 Hand weapon shows in BOTH hand boxes (it occupies both).
    var rightItem = null, leftItem = null, bothHandsItem = null;
    Object.keys(placed).forEach(function (id) {
      var it = state.items.find(function (x) { return x.id === id; });
      if (!it) return;
      if (placed[id] === 'Both Hands') bothHandsItem = it;
      else if (placed[id] === 'Right Hand') rightItem = it;
      else if (placed[id] === 'Left Hand') leftItem = it;
    });
    var html = '<div class="gear-head"><div><strong>Active Loadout</strong><br><span class="hint">' + eqCount + ' equipped · ' + accFree + ' accessory slots free</span></div></div>'
      + '<div class="gear-board"><div class="gear-col">'
      + gearSlotBox('Head', 'Head', placed) + gearSlotBox('Arms', 'Arms', placed) + gearSlotBox('Right Hand', 'Right Hand', placed, rightItem || bothHandsItem) + gearSlotBox('Legs', 'Legs', placed)
      + '</div><div class="gear-center">' + center + '<p><strong>' + esc(state.name || 'Unnamed Crawler') + '</strong></p></div><div class="gear-col">'
      + gearSlotBox('Torso', 'Torso', placed) + gearSlotBox('Hands/Gloves', 'Hands / Gloves', placed) + gearSlotBox('Left Hand', 'Left Hand', placed, leftItem || bothHandsItem) + gearSlotBox('Feet', 'Feet', placed)
      + '</div></div>';
    html += '<div class="gear-acc-head"><strong>Accessories</strong><span class="hint">' + (10 - accFree) + ' / 10 equipped</span></div><div class="gear-acc-grid">';
    for (var i = 1; i <= 10; i++) html += gearSlotBox('Accessory ' + i, 'Accessory ' + i, placed);
    html += '</div>';
    if (overflow.length) {
      html += '<div class="gear-overflow"><strong>Equipped, no slot to show:</strong><span class="hint"> These keep their bonuses until unequipped. Give each one a slot in Inventory (or unequip it) to place it on the board.</span>'
        + overflow.map(function (it) { return '<div class="cloud-row"><span>' + esc(it.name) + ' — ' + esc(kindLabel(it.kind)) + (it.slot ? ' · ' + it.slot : ' · No slot') + '</span><span><button type="button" onclick="DCC.setEquipped(\'' + it.id + '\',false)">Unequip</button></span></div>'; }).join('') + '</div>';
    }
    return html;
  }
  function gearBonusesHtml(stats) {
    var rows = R.STAT_KEYS.map(function (k) {
      var s = stats[k];
      var before = R.statTotal(s.derived, s.ownEnh, 0, s.raceClass, R.statCapFor(state.race, state.class, k));
      var after = s.total;
      var delta = after - before;
      return '<div class="gear-bonus-stat"><strong>' + k.toUpperCase() + '</strong><br>' + before + ' → ' + after + (delta ? ' (+' + delta + ')' : '') + '</div>';
    }).join('');
    var eb = equippedBonuses();
    var grants = {};
    state.items.forEach(function (it) {
      if (!it.equipped) return;
      (it.bonuses || []).forEach(function (b) {
        if (b.type === 'grant' && b.skillName) grants[b.skillName + '|' + grantKindFor(b)] = (grants[b.skillName + '|' + grantKindFor(b)] || 0) + num(b.amount, 0);
      });
    });
    var extra = [];
    if (eb.dr) extra.push('Damage Resistance +' + eb.dr);
    if (eb.evade) extra.push('Evade +' + eb.evade);
    Object.keys(grants).forEach(function (key) { extra.push(key.split('|')[0] + ' +' + grants[key]); });
    return '<h3>Gear Bonuses</h3><p class="hint">Stats with equipped gear applied (before → after). Only equipped gear counts.</p>'
      + '<div class="gear-bonus-grid">' + rows + '</div>'
      + (extra.length ? '<p>' + esc(extra.join(' · ')) + '</p>' : '');
  }
  function gearCatalogHtml() {
    var fams = ['Head', 'Torso', 'Arms', 'Hands/Gloves', 'Hands/Holding', 'Legs', 'Feet', 'Accessories'];
    return '<h3>Gear Catalog</h3><p class="hint">Browse compatible inventory by equipment slot. Search and sort inside each slot; Equip puts the item in the first free place for that slot.</p>'
      + fams.map(function (fam) {
        var rows = state.items.filter(function (it) {
          if (it.kind !== 'gear' || it.equipped) return false;
          if (fam === 'Hands/Holding') return R.slotFamily(it.slot) === 'Hands/Holding';
          return it.slot === fam;
        });
        var rowsHtml = rows.map(function (it) {
          return '<div class="catalog-row" data-name="' + esc(it.name.toLowerCase()) + '" data-bonus="' + (it.bonuses || []).length + '"><span>' + esc(it.name) + (bonusSummary(it) ? ' — <span class="hint">' + esc(bonusSummary(it)) + '</span>' : '') + '</span><button type="button" onclick="DCC.equipFirstFree(\'' + it.id + '\')">Equip</button></div>';
        }).join('') || '<p class="hint">Empty</p>';
        return '<div class="catalog-slot" data-slot="' + esc(fam) + '"><div class="catalog-slot-head"><strong>' + fam.toUpperCase() + '</strong><span class="hint">' + rows.length + ' items</span></div>'
          + '<div class="row"><input type="text" placeholder="Search this slot…" oninput="DCC.catalogSearch(this)"><select onchange="DCC.catalogSort(this)"><option value="name">Sort: Name</option><option value="bonus">Sort: Most bonuses</option></select></div>'
          + '<div class="catalog-rows">' + rowsHtml + '</div></div>';
      }).join('');
  }
  function loadoutBarHtml() {
    var chips = (state.loadouts || []).map(function (l) {
      var active = state.activeLoadoutId === l.id;
      return '<span class="loadout-chip' + (active ? ' active' : '') + '"><input type="text" value="' + esc(l.name) + '" onchange="DCC.renameLoadout(\'' + l.id + '\',this.value)">'
        + '<button type="button" onclick="DCC.applyLoadout(\'' + l.id + '\')">Apply</button>'
        + '<button type="button" onclick="DCC.saveLoadout(\'' + l.id + '\')">Save current</button>'
        + ((state.loadouts || []).length > 1 ? '<button type="button" onclick="DCC.delLoadout(\'' + l.id + '\')">×</button>' : '')
        + (active ? ' <span class="hint">active</span>' : '') + '</span>';
    }).join('');
    return '<div class="loadout-bar">' + chips
      + ((state.loadouts || []).length < 5 ? '<button type="button" onclick="DCC.addLoadout()">+ Add loadout</button>' : '')
      + '<span class="hint">Apply swaps your whole arrangement at once. Save current stores what is equipped right now into that loadout.</span></div>';
  }
  function renderGear() {
    var stats = computeStats();
    var placed = R.derivePlacements(state.items);
    $('loadout-bar').innerHTML = loadoutBarHtml();
    $('gear-board').innerHTML = gearBoardHtml(placed);
    $('gear-bonuses').innerHTML = gearBonusesHtml(stats);
    $('gear-catalog').innerHTML = gearCatalogHtml();
  }
  function renderChoices() {
    var sections = choiceSections();
    var btn = $('choices-tab-btn');
    btn.hidden = sections.length === 0;
    if (activeTab === 'choices' && sections.length === 0) showTab('vitals');
    $('choices-content').innerHTML = sections.map(function (s) {
      if (s.type === 'split') {
        var rows = s.pool.stats.map(function (k) {
          var v = num((s.cur.split || {})[k], 0);
          return '<p>' + k.toUpperCase() + ': <button type="button" onclick="DCC.setSplit(\'' + s.cid + '\',\'' + k + '\',-1,' + s.pool.pool + ')">−</button> ' + v + ' <button type="button" onclick="DCC.setSplit(\'' + s.cid + '\',\'' + k + '\',1,' + s.pool.pool + ')">+</button></p>';
        }).join('');
        return '<div class="card"><strong>Source: ' + esc(s.entry.name) + ' (' + s.kind + ') — +' + s.pool.pool + ' split between ' + s.pool.stats.map(function (k) { return k.toUpperCase(); }).join(', ') + '</strong><p>Assigned ' + s.total + ' / ' + s.pool.pool + '.</p>' + rows + '</div>';
      }
      if (s.type === 'cap') {
        var cur = s.cur;
        return '<div class="card"><strong>Source: ' + esc(s.entry.name) + ' (' + s.kind + ') — ' + esc(s.capGrant.label) + ' can be raised to Rank 20</strong><br>'
          + '<button type="button" onclick="DCC.openCapPicker(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\')">Pick from rulebook</button> '
          + '<input type="text" placeholder="or custom name" value="' + esc(cur && cur.name ? cur.name : '') + '" onchange="DCC.pickCapChoice(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\',this.value)">'
          + (cur && cur.name ? ' <button type="button" onclick="DCC.pickCapChoice(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\',\'\')">Clear pick</button>' : '')
          + '</div>';
      }
      var cur = s.cur;
      return '<div class="card"><strong>Source: ' + esc(s.entry.name) + ' (' + s.kind + ') — +' + s.grant.amount + ' ' + esc(s.grant.label) + '</strong><br>'
        + '<button type="button" onclick="DCC.openChoicePicker(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\',' + s.grant.amount + ',\'' + s.grant.category + '\')">Pick from rulebook</button> '
        + '<input type="text" placeholder="or custom name" value="' + esc(cur && cur.name ? cur.name : '') + '" onchange="DCC.pickChoice(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\',' + s.grant.amount + ',\'' + s.grant.category + '\',this.value)">'
        + (cur && cur.name ? ' <button type="button" onclick="DCC.pickChoice(\'' + s.cid + '\',\'' + s.kind + '\',\'' + jsq(s.entry.name) + '\',' + s.grant.amount + ',\'' + s.grant.category + '\',\'\')">Clear pick</button>' : '')
        + '</div>';
    }).join('') || '<p class="hint">No choices right now.</p>';
  }
  function renderAllPanel(stats) {
    var html = '<p><strong>' + esc(state.name || 'Unnamed Crawler') + '</strong> — Level ' + state.level + ', Floor ' + state.floor + ', ' + esc(state.race || 'no race') + ' / ' + esc(state.class || 'no class') + '</p>';
    html += '<p>Stats: ' + R.STAT_KEYS.map(function (k) { return k.toUpperCase() + ' ' + stats[k].total + ' (+' + stats[k].mod + ')'; }).join(', ') + '</p>';
    html += '<p>Skills: ' + state.skills.filter(function (c) { return cardRank(c) >= 1; }).map(function (c) { return esc(c.name) + ' ' + cardRank(c); }).join(', ') + '</p>';
    html += '<p>Spells: ' + state.spells.filter(function (c) { return cardRank(c) >= 1; }).map(function (c) { return esc(c.name) + ' ' + cardRank(c); }).join(', ') + '</p>';
    html += '<p>Equipped: ' + state.items.filter(function (i) { return i.equipped; }).map(function (i) { return esc(i.name); }).join(', ') + '</p>';
    var st = story();
    html += '<p>Quests active: ' + st.quests.filter(function (q) { return q.status === 'active'; }).length + ' of ' + st.quests.length
      + ' · Journal entries: ' + st.journal.length + ' · Pets: ' + st.pets.length + ' · Mounts: ' + st.mounts.length
      + ' · Sponsors: ' + st.sponsors.length + ' · Crafting: ' + st.crafting.length + '</p>';
    $('all-content').innerHTML = html;
  }

  /* Rank 0 cards are never shown in the Skills/Spells lists: a skill
   * or spell only becomes visible there once it reaches Rank 1. That
   * is why Damage Effects are not listed in Skills at Rank 0 — they
   * first appear there when a successful use raises one to Rank 1.
   * Until then they are offered only in the roll prompt and in the
   * "available" line on attack cards. */
  /* ---------------- item taxonomy migration ----------------
   * One-shot, idempotent: old sheets carry pre-taxonomy kinds
   * (mundane/other/map) and slot labels (Hands, Accessory, Weapon,
   * Other). New sheets already match, so later runs are no-ops.
   * Non-gear items carry no slot; gear with no mappable slot stays
   * unassigned (grandfathered bonuses still apply while equipped,
   * but it cannot be newly equipped until a slot is picked). */
  function migrateItems() {
    var changed = false;
    if (!Array.isArray(state.loadouts)) {
      state.loadouts = [{ id: 'loadout-1', name: 'Loadout 1', placements: {} }, { id: 'loadout-2', name: 'Loadout 2', placements: {} }];
      changed = true;
    }
    if (state.activeLoadoutId && !state.loadouts.some(function (l) { return l.id === state.activeLoadoutId; })) { state.activeLoadoutId = null; changed = true; }
    (state.items || []).forEach(function (it) {
      if (!it.id) { it.id = uid(); changed = true; }
      var nk = R.normalizeKind(it.kind);
      if (it.kind !== nk) { it.kind = nk; changed = true; }
      if (nk !== 'gear') {
        if (it.slot) { it.slot = null; changed = true; }
      } else {
        var ns = R.normalizeSlot(it.slot);
        if (it.slot !== ns) { it.slot = ns; changed = true; }
      }
      if (it.subtype === undefined) { it.subtype = null; changed = true; }
      if (it.placement === undefined) { it.placement = null; changed = true; }
      if (it.use === undefined) { it.use = {}; changed = true; }
    });
    return changed;
  }
  /* Old hotlist entries were plain strings; new entries are refs
   * ({type:'item'|'skill'|'spell', id, name}) or notes. Strings
   * migrate to notes (display-only) so nothing is lost. */
  function migrateHotlist() {
    var changed = false;
    (state.hotlist || []).forEach(function (x, i) {
      if (typeof x === 'string') { state.hotlist[i] = { type: 'note', name: x }; changed = true; }
    });
    return changed;
  }
  /* Quantity lives on Consumables and Material/Misc alike, in
   * use.qty (default 1). Gear and Coupons have no quantity. */
  /* Freeform text boxes grow with what you type, up to a cap, then
   * scroll internally like a chat box — so a long backstory never
   * turns the whole page into one text box. Hidden panels and
   * modals are left alone (their scrollHeight reads 0 while hidden);
   * they get fitted when they open or render. */
  var TEXTAREA_MAX_HEIGHT = 240;
  function fitTextarea(el) {
    if (!el || el.tagName !== 'TEXTAREA') return;
    if (!el.offsetParent) return;
    el.style.height = 'auto';
    var h = Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT);
    el.style.height = h + 'px';
    el.style.overflowY = el.scrollHeight > TEXTAREA_MAX_HEIGHT ? 'auto' : 'hidden';
  }
  function fitAllTextareas() {
    Array.prototype.forEach.call(document.querySelectorAll('textarea'), fitTextarea);
  }
  function getQty(it) { return R.itemQty(it); }
  function pruneHotlistRefs() {
    var before = state.hotlist.length;
    state.hotlist = (state.hotlist || []).filter(function (x) {
      if (!x || x.type === 'note') return true;
      if (x.type === 'item') return state.items.some(function (it) { return it.id === x.id; });
      if (x.type === 'skill') return state.skills.some(function (c) { return c.id === x.id; });
      if (x.type === 'spell') return state.spells.some(function (c) { return c.id === x.id; });
      return true;
    });
    return state.hotlist.length !== before;
  }
  /* Consume one unit: quantity down, or the item leaves the sheet
   * at zero (and its hotlist entry goes with it). */
  function consumeOne(id) {
    var it = state.items.find(function (i) { return i.id === id; });
    if (!it) return;
    var q = getQty(it) - 1;
    if (q <= 0) {
      state.items = state.items.filter(function (i) { return i.id !== id; });
      state.hotlist = (state.hotlist || []).filter(function (x) { return !(x.type === 'item' && x.id === id); });
    } else {
      it.use = it.use || {};
      it.use.qty = q;
    }
    saveSoon(); renderAll();
  }

  /* ---------------- render orchestration ---------------- */
  function renderAll() {
    var mig = migrateItems();
    mig = migrateHotlist() || mig;
    if (mig) saveSoon();
    var stats = computeStats();
    renderSidebar();
    renderCounters(stats);
    // Keywords are needed for Lifebringer's Heal group bonus; load them
    // lazily on first render and re-render once they arrive.
    if (cache.keywords === null) {
      ensureKeywords().then(function (kw) { keywordCache = kw; renderAll(); }).catch(function () {});
    }
    // The race/class library is needed for EVERY derived race/class
    // effect (fixed stats like Human +2 all, split pools, race/class DR,
    // Evade dice, fixed skill bonuses, Choices) — but nothing loaded it
    // on render. Previously it was only loaded when a picker was opened,
    // so on a fresh load of a sheet whose race was already Human, every
    // derived benefit silently computed as zero until a picker was
    // opened. The original sheet could never do this: its library was
    // embedded in the single file. Load it here, same lazy pattern.
    if (cache.races === null) {
      ensureRaces().then(function () { renderAll(); }).catch(function () {});
    }
    // The items library is needed for the "Rulebook:" reference box
    // under rulebook items in the Inventory editor (?v=51: the item's
    // own effect is editable, the Rulebook box is the book reference).
    // Same gap as races above: it was only loaded when the item picker
    // was opened, so after a reload the box was missing until the
    // picker was opened again. Load it here, same lazy pattern.
    if (cache.items === null) {
      ensureItems().then(function () { renderAll(); }).catch(function () {});
    }
    if (activeTab === 'vitals') renderVitals(stats);
    else if (activeTab === 'attacks') renderAttacks();
    else if (activeTab === 'gear') renderGear();
    else if (activeTab === 'skills') renderSkills();
    else if (activeTab === 'spells') renderSpells();
    else if (activeTab === 'inventory') renderItems();
    else if (activeTab === 'quests') renderQuests();
    else if (activeTab === 'journal') renderJournal();
    else if (activeTab === 'pets') renderPets();
    else if (activeTab === 'mounts') renderMounts();
    else if (activeTab === 'sponsors') renderSponsors();
    else if (activeTab === 'faith') renderFaith();
    else if (activeTab === 'crafting') renderCrafting();
    else if (activeTab === 'bio') renderBio();
    else if (activeTab === 'choices') renderChoices();
    else if (activeTab === 'all') renderAllPanel(stats);
    renderChoices(); // keeps the Choices tab button visibility current
    // Keep Choices button in sync even when another tab is active.
    var btn = $('choices-tab-btn');
    if (choiceSections().length === 0 && activeTab === 'choices') { /* renderChoices already fell back */ }
    // Deceased lock: a dead crawler's sheet is view-only for its player.
    // Tabs live outside .panel/.sidebar, so they stay clickable and the
    // player can cycle through and see the character; every control that
    // would change it is deadened by CSS instead, and the DM edits
    // through the Inspector. DM mode never locks (the DM has no sheet).
    var deadLocked = !!state.dead && !(window.Cloud && window.Cloud.isDm());
    document.body.classList.toggle('dead-lock', deadLocked);
    var stamp = $('dead-stamp'); if (stamp) stamp.hidden = !deadLocked;
    fitAllTextareas();
  }
  function showTab(tab) {
    // Floor-3 lock (?v=48): while the race/class confirmation is
    // outstanding, a tab switch re-opens the popup instead. The sheet
    // behind is still rendered so the popup never opens over a blank page.
    if (floor3Locked()) { renderAll(); openFloor3Popup(); return; }
    // Tab guards, ported from the original sheet: DM-only tabs fall back to
    // Vitals for non-DMs, and in DM mode every character-sheet tab falls
    // back to the DM Dashboard (DM tabs are dm/manage/inspect/sendbox/
    // sendach, plus Messages, which both sides use; the player Campaign
    // tab is replaced by Management for DMs, and Dead Party member is a
    // player-only tab). The cloud layer refreshes tab content via onTabShown.
    if (window.Cloud) {
      if ((tab === 'dm' || tab === 'manage' || tab === 'inspect' || tab === 'sendbox' || tab === 'sendach') && !window.Cloud.isDm()) tab = 'vitals';
      else if (window.Cloud.isDm() && ['dm', 'manage', 'inspect', 'sendbox', 'sendach', 'messages'].indexOf(tab) === -1) tab = 'dm';
      if (typeof window.Cloud.onTabShown === 'function') window.Cloud.onTabShown(tab);
    }
    activeTab = tab;
    state.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    document.querySelectorAll('.panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-' + tab); });
    saveSoon();
    renderAll();
  }

  /* ---------------- pickers & info modal ---------------- */
  var pickerMode = null; // {type, onPick}
  var pendingUseConfirm = null;
  function openUseConfirm(title, bodyHtml, extraHtml, onConfirm) {
    $('use-confirm-title').textContent = title;
    $('use-confirm-body').innerHTML = bodyHtml;
    $('use-confirm-extra').innerHTML = extraHtml || '';
    pendingUseConfirm = onConfirm;
    $('use-confirm-modal').hidden = false;
  }
  /* Permanent trained-rank increase (skill potions). Unknown skills
   * become known at the boosted rank. */
  function applySkillBoost(skill, bump) {
    var lib = findLib(skill);
    var card = state.skills.find(function (c) { return R.normName(c.name) === R.normName(skill); });
    if (!card) {
      card = { id: uid(), name: lib ? lib.name : skill, kind: 'skill', ownRank: bump, stat: lib && lib.stat ? lib.stat.toLowerCase() : 'str', checkType: 'Active Check', effect: '', used: false, gearGrants: {} };
      state.skills.push(card);
    } else card.ownRank += bump;
  }
  function openPicker(title, candidates, onPick) {
    pickerMode = { onPick: onPick };
    $('picker-title').textContent = title;
    $('picker-search').value = '';
    renderPickerList(candidates);
    $('picker-modal').hidden = false;
    $('picker-search').focus();
  }
  function renderPickerList(candidates) {
    var q = R.normName($('picker-search').value);
    var list = candidates.filter(function (c) {
      return !q || R.normName(c.name).indexOf(q) >= 0 || (c.effect && R.normName(c.effect).indexOf(q) >= 0) || (c.benefits && R.normName(c.benefits).indexOf(q) >= 0);
    });
    $('picker-list').innerHTML = list.map(function (c, i) {
      var idx = candidates.indexOf(c);
      return '<button type="button" class="picker-item" onclick="DCC.pickerPick(' + idx + ')"><strong>' + esc(c.name) + '</strong><small>' + esc(c.kind || '') + (c.source ? ' · ' + esc(c.source) : '') + (c.source_book_page ? ' · p.' + esc(c.source_book_page) : '') + '</small><small>' + esc((c.base_effect || c.effect || c.benefits || '').slice(0, 160)) + '</small></button>';
    }).join('') || '<p class="hint">No matches.</p>';
    pickerMode.candidates = candidates;
  }
  function pickerPick(idx) {
    var c = pickerMode.candidates[idx];
    $('picker-modal').hidden = true;
    if (pickerMode.onPick) pickerMode.onPick(c);
  }
  function showInfo(title, bodyHtml) {
    $('info-title').textContent = title;
    $('info-body').innerHTML = bodyHtml;
    $('info-modal').hidden = false;
  }
  async function openSkillPicker(kind) {
    var list = await ensureSkills();
    try { await ensureBookChecks(); } catch (e) {}
    var cands = list.filter(function (e) { return kind === 'spell' ? e.kind === 'spell' : e.kind !== 'spell'; });
    openPicker(kind === 'spell' ? 'Pick a spell' : 'Pick a skill', cands, function (c) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var existing = list.find(function (x) { return R.normName(x.name) === R.normName(c.name); });
      if (existing && cardRank(existing) < 1) {
        existing.ownRank = R.ownRankForTotal(1, gearGivenFor(existing), raceGivenFor(existing), groupGivenFor(existing), backgroundGivenFor(existing));
      } else {
        var bc = bookCheckFor(c.name);
        var card = { id: uid(), name: c.name, kind: kind === 'spell' ? 'spell' : 'skill', ownRank: 1, stat: c.stat ? c.stat.toLowerCase() : (kind === 'spell' ? 'int' : 'str'), checkType: (bc && bc.check) || 'Active Check', effect: '', used: false, gearGrants: {} };
        list.push(card);
      }
      saveSoon(); renderAll(); refreshWizard();
    });
  }
  /* Picker for a grant bonus's skill/spell: the full Chapter 4 library
   * (skills and spells), searchable, showing each entry's kind — so a
   * spell is picked as a spell and never has to be spelled right. */
  async function openGrantSkillPicker(onPick) {
    var list = await ensureSkills();
    openPicker('Pick a skill or spell', list, function (c) { onPick(c.name); });
  }
  /* Grant-name autocomplete: as the player types a skill/spell name in
   * a grant bonus row, matching Chapter 4 entries appear under the
   * input (name + Skill/Spell). Picking one fills the canonical name
   * and snaps the kind to the library kind. No match = a custom name,
   * and the kind box decides as before. One shared floating box serves
   * the creation form and the Inventory editor. */
  var grantSuggestCtx = null; // {input, onPick, matches}
  function hideGrantSuggest() { var box = $('grant-suggest'); if (box) box.hidden = true; grantSuggestCtx = null; }
  function showGrantSuggest(input, onPick) {
    grantSuggestCtx = { input: input, onPick: onPick, matches: [] };
    updateGrantSuggest();
  }
  function updateGrantSuggest() {
    var box = $('grant-suggest');
    if (!box || !grantSuggestCtx || !document.contains(grantSuggestCtx.input)) { hideGrantSuggest(); return; }
    var q = R.normName(grantSuggestCtx.input.value);
    if (!q) { box.hidden = true; return; }
    if (!cache.skills) { ensureSkills().then(function () { updateGrantSuggest(); }).catch(function () {}); box.hidden = true; return; }
    var matches = cache.skills.filter(function (e) { return R.normName(e.name).indexOf(q) >= 0; }).slice(0, 8);
    grantSuggestCtx.matches = matches;
    if (!matches.length) { box.hidden = true; return; }
    var r = grantSuggestCtx.input.getBoundingClientRect();
    box.style.left = r.left + 'px';
    box.style.top = (r.bottom + 2) + 'px';
    box.style.minWidth = Math.max(r.width, 220) + 'px';
    box.innerHTML = matches.map(function (e, i) {
      return '<button type="button" class="picker-item" onmousedown="DCC.pickGrantSuggest(' + i + ')"><strong>' + esc(e.name) + '</strong><small>' + (e.kind === 'spell' ? 'Spell' : 'Skill') + '</small></button>';
    }).join('');
    box.hidden = false;
  }
  async function openItemPicker() {
    var list = await ensureItems();
    var skills = [];
    try { skills = await ensureSkills(); } catch (e) { skills = []; }
    openPicker('Pick an item', list, function (c) {
      var kind = R.normalizeKind(c.kind);
      var pick = kind === 'consumable' ? R.consumablePickFor(c.name) : null;
      state.items.push({ id: uid(), name: c.name, kind: kind, source: c.source, slot: kind === 'gear' ? R.normalizeSlot(c.gear_slot) : null, subtype: pick ? pick.subtype : null, placement: null, effect: c.effect || '', bonuses: R.parseItemBonuses(c.effect || '', skills), use: pick ? pick.use : {}, equipped: false });
      saveSoon(); renderAll(); refreshWizard();
    });
  }
  /* Custom item creation is a form, not an instant blank row, because
   * kind is required and gear needs a slot / consumables need a type:
   * the form refuses to create until those are chosen. */
  function openItemCreate() {
    $('item-create-name').value = '';
    $('item-create-kind').value = '';
    $('item-create-slot').value = '';
    $('item-create-subtype').value = '';
    $('item-create-freetype').value = '';
    $('item-create-effect').value = '';
    $('item-create-qty').value = '1';
    $('item-create-spell').value = '';
    $('item-create-spellrank').value = '1';
    $('item-create-potionkind').value = 'heal';
    $('item-create-potionamount').value = '';
    $('item-create-potionrounds').value = '';
    $('item-create-potionskill').value = '';
    $('item-create-potionmatch').value = '';
    $('item-create-potionnote').value = '';
    $('item-create-damage').value = '';
    $('item-create-damagetype').value = '';
    $('item-create-blast').value = '';
    $('item-create-splash').value = '';
    $('item-create-bonuses').innerHTML = '';
    syncCreateBonusAdd();
    $('item-create-error').hidden = true;
    syncItemCreateFields();
    $('item-create-modal').hidden = false;
    fitAllTextareas();
    $('item-create-name').focus();
  }
  /* Bonus rows on the creation form mirror the Inventory bonus
   * editor (same four types, same shapes), collected on Create. */
  function syncCreateBonusRow(row) {
    var type = row.querySelector('.create-bonus-type').value;
    row.querySelector('.create-bonus-stat').style.display = type === 'stat' ? '' : 'none';
    row.querySelector('.create-bonus-skill').style.display = type === 'grant' ? '' : 'none';
    row.querySelector('.create-bonus-pick').style.display = type === 'grant' ? '' : 'none';
    row.querySelector('.create-bonus-kind').style.display = type === 'grant' ? '' : 'none';
  }
  function syncCreateBonusAdd() {
    var btn = $('item-create-bonus-add');
    if (btn) btn.hidden = document.querySelectorAll('#item-create-bonuses .create-bonus-row').length >= 5;
  }
  function addCreateBonusRow() {
    var box = $('item-create-bonuses');
    if (box.querySelectorAll('.create-bonus-row').length >= 5) return;
    var row = document.createElement('div');
    row.className = 'bonus-row create-bonus-row';
    row.innerHTML = '<select class="create-bonus-type"><option value="stat">Stat bonus</option><option value="grant">Skill grant</option><option value="dr">Damage Resistance</option><option value="evade">Evade</option></select>'
      + '<select class="create-bonus-stat">' + R.STAT_KEYS.map(function (k) { return '<option value="' + k + '">' + k.toUpperCase() + '</option>'; }).join('') + '</select>'
      + '<input type="text" class="create-bonus-skill" placeholder="Skill/spell name" style="display:none">'
      + '<button type="button" class="create-bonus-pick" style="display:none">Pick</button>'
      + '<select class="create-bonus-kind" style="display:none"><option value="skill">skill</option><option value="spell">spell</option></select>'
      + '<label>Amount <input type="number" class="create-bonus-amount" value="0"></label>'
      + '<button type="button" class="create-bonus-remove">Remove bonus</button>';
    row.querySelector('.create-bonus-type').addEventListener('change', function () { syncCreateBonusRow(row); });
    function fillGrantSkill(name) {
      row.querySelector('.create-bonus-skill').value = name;
      // Snap the kind box to the library kind for the picked name.
      var lib = findLib(name);
      if (lib) row.querySelector('.create-bonus-kind').value = lib.kind === 'spell' ? 'spell' : 'skill';
    }
    row.querySelector('.create-bonus-pick').addEventListener('click', function () {
      openGrantSkillPicker(fillGrantSkill);
    });
    // Type-ahead: matching rulebook skills/spells appear under the
    // input as you type; picking one fills the canonical name.
    row.querySelector('.create-bonus-skill').addEventListener('input', function () {
      showGrantSuggest(this, fillGrantSkill);
    });
    row.querySelector('.create-bonus-skill').addEventListener('blur', function () { hideGrantSuggest(); });
    row.querySelector('.create-bonus-skill').addEventListener('keydown', function (e) { if (e.key === 'Escape') hideGrantSuggest(); });
    row.querySelector('.create-bonus-remove').addEventListener('click', function () { row.remove(); syncCreateBonusAdd(); });
    box.appendChild(row);
    syncCreateBonusRow(row);
    syncCreateBonusAdd();
  }
  function syncItemCreateFields() {
    var k = $('item-create-kind').value;
    var sub = $('item-create-subtype').value;
    $('item-create-gear').hidden = k !== 'gear';
    $('item-create-consumable').hidden = k !== 'consumable';
    $('item-create-freetypegroup').hidden = !(k === 'coupon' || k === 'material');
    var cons = k === 'consumable';
    $('item-create-qtygroup').hidden = !(cons || k === 'material');
    $('item-create-spellgroup').hidden = !(cons && (sub === 'Scroll' || sub === 'Spellbook'));
    $('item-create-potiongroup').hidden = !(cons && sub === 'Potion');
    $('item-create-damagegroup').hidden = !(cons && sub === 'Explosive');
    if (cons && sub === 'Potion') {
      var pk = $('item-create-potionkind').value;
      $('item-create-potionamount-wrap').hidden = !(pk === 'heal' || pk === 'manaOverTime' || pk === 'skillBoost');
      $('item-create-potionrounds-wrap').hidden = pk !== 'manaOverTime';
      $('item-create-potionskill-wrap').hidden = pk !== 'skillBoost';
      $('item-create-potionmatch-wrap').hidden = pk !== 'removeDebuff';
      $('item-create-potionnote-wrap').hidden = pk !== 'heal';
    }
  }
  function createCustomItem() {
    var name = $('item-create-name').value.trim();
    var kind = $('item-create-kind').value;
    var err = $('item-create-error');
    function fail(msg) { err.textContent = msg; err.hidden = false; }
    if (!name) return fail('Give the item a name first.');
    if (!kind) return fail('Choose a category: Gear, Consumable, Coupon, or Material/Misc.');
    var slot = null, subtype = null;
    if (kind === 'gear') {
      slot = $('item-create-slot').value || null;
      if (!slot) return fail('Gear needs a slot: Head, Torso, Arms, Hands/Gloves, Hands/Holding, Weapon 1 Hand, Weapon 2 Hand, Legs, Feet, or Accessories.');
    } else if (kind === 'consumable') {
      /* Subtype is optional: blank means a general consumable (e.g.
       * bandages), used from its effect text. The subtypes that need
       * data validate their fields below. */
      subtype = $('item-create-subtype').value || null;
    } else {
      subtype = $('item-create-freetype').value.trim() || null;
    }
    var bonuses = [];
    var bonusErr = null;
    document.querySelectorAll('#item-create-bonuses .create-bonus-row').forEach(function (row) {
      if (bonusErr) return;
      var type = row.querySelector('.create-bonus-type').value;
      var amount = num(row.querySelector('.create-bonus-amount').value, 0);
      if (type === 'stat') bonuses.push({ type: 'stat', stat: row.querySelector('.create-bonus-stat').value, amount: amount });
      else if (type === 'grant') {
        var skill = row.querySelector('.create-bonus-skill').value.trim();
        if (!skill) { bonusErr = 'Give the skill grant a skill/spell name.'; return; }
        // The library decides the kind when the name matches it.
        bonuses.push({ type: 'grant', skillName: skill, kind: grantKindFor({ skillName: skill, kind: row.querySelector('.create-bonus-kind').value }), amount: amount });
      }
      else if (type === 'dr') bonuses.push({ type: 'dr', amount: amount });
      else if (type === 'evade') bonuses.push({ type: 'evade', amount: amount });
    });
    if (bonusErr) return fail(bonusErr);
    var use = {};
    if (kind === 'consumable' || kind === 'material') {
      use.qty = Math.max(1, num($('item-create-qty').value, 1));
    }
    if (kind === 'consumable') {
      if (subtype === 'Scroll' || subtype === 'Spellbook') {
        var spell = $('item-create-spell').value.trim();
        if (!spell) return fail('Scrolls and spellbooks need a designated spell.');
        use.spell = spell;
        use.spellRank = Math.max(1, num($('item-create-spellrank').value, 1));
      } else if (subtype === 'Potion') {
        var pk = $('item-create-potionkind').value;
        use.potionKind = pk;
        if (pk === 'heal' || pk === 'manaOverTime' || pk === 'skillBoost') {
          var amt = $('item-create-potionamount').value.trim();
          if (amt === '' || num(amt, 0) < 0) return fail('Give this potion an amount.');
          use.potionAmount = num(amt, 0);
        }
        if (pk === 'manaOverTime') {
          var rnd = $('item-create-potionrounds').value.trim();
          if (rnd === '' || num(rnd, 0) < 1) return fail('Give this potion a number of rounds.');
          use.potionRounds = num(rnd, 1);
        }
        if (pk === 'skillBoost') use.potionSkill = $('item-create-potionskill').value.trim() || null;
        if (pk === 'removeDebuff') {
          var m = $('item-create-potionmatch').value.trim();
          if (!m) return fail('Say which debuff this potion removes, e.g. poison.');
          use.potionMatch = m;
        }
        if (pk === 'heal') use.potionNote = $('item-create-potionnote').value.trim() || null;
      } else if (subtype === 'Explosive') {
        var dmg = $('item-create-damage').value.trim();
        if (!dmg) return fail('Explosives need a damage formula, e.g. 2d6.');
        use.damage = dmg;
        use.damageType = $('item-create-damagetype').value.trim() || null;
        use.blast = $('item-create-blast').value.trim() || null;
        use.splash = $('item-create-splash').value.trim() || null;
      }
    }
    state.items.push({ id: uid(), name: name, kind: kind, slot: slot, subtype: subtype, effect: $('item-create-effect').value.trim(), bonuses: bonuses, use: use, equipped: false, placement: null });
    $('item-create-modal').hidden = true;
    saveSoon(); renderAll(); showTab('inventory');
  }
  /* Custom skill/spell creation (?v=54): same modal pattern as custom
   * items. The old placeholder push ("New Skill"/"New Spell" with no
   * form) is gone — the builder opens first and nothing is created
   * until Create is pressed with a name. */
  function openSkillCreate(kind) {
    $('skill-create-name').value = '';
    $('skill-create-type').value = kind;
    $('skill-create-stat').value = kind === 'spell' ? 'int' : 'str';
    $('skill-create-check').value = 'Active Check';
    $('skill-create-rank').value = '1';
    $('skill-create-effect').value = '';
    $('skill-create-error').hidden = true;
    $('skill-create-title').textContent = kind === 'spell' ? 'Add custom spell' : 'Add custom skill';
    $('skill-create-modal').hidden = false;
    fitAllTextareas();
    $('skill-create-name').focus();
  }
  function createCustomSkill() {
    var name = $('skill-create-name').value.trim();
    var err = $('skill-create-error');
    function fail(msg) { err.textContent = msg; err.hidden = false; }
    if (!name) return fail('Give the skill a name first.');
    var kind = $('skill-create-type').value === 'spell' ? 'spell' : 'skill';
    var rank = Math.max(1, Math.min(15, num($('skill-create-rank').value, 1)));
    var card = { id: uid(), name: name, kind: kind, ownRank: rank, stat: $('skill-create-stat').value, checkType: $('skill-create-check').value, effect: $('skill-create-effect').value.trim(), used: false, gearGrants: {} };
    (kind === 'spell' ? state.spells : state.skills).push(card);
    state.cardOpen = state.cardOpen || {};
    state.cardOpen[card.id] = true;
    $('skill-create-modal').hidden = true;
    saveSoon(); renderAll(); showTab(kind === 'spell' ? 'spells' : 'skills');
  }
  async function openRaceClassPicker(kind) {
    if (lockedGuard()) return;
    var list = await ensureRaces();
    openPicker(kind === 'race' ? 'Pick a race' : 'Pick a class', list.filter(function (e) { return e.kind === kind; }), function (c) {
      setRaceClass(kind, c.name);
    });
  }
  /* Render race/class benefit text for the "?" popup: bullet lines
   * (starting with "\u2022", and "\u2013" sub-bullets) are left-aligned,
   * while lore/credit paragraphs in a bulleted entry keep the centered
   * look of the old sheet. Entries without bullets render exactly as
   * before (one plain paragraph). */
  function formatRaceClassBenefits(benefits) {
    var text = esc(benefits || '');
    var paras = text.split('\n\n');
    var hasBullets = paras.some(function (para) {
      return para.split('\n').some(function (l) { return l.charAt(0) === '\u2022' || l.charAt(0) === '\u2013'; });
    });
    return paras.map(function (para) {
      var lines = para.split('\n');
      var bullet = lines.some(function (l) { return l.charAt(0) === '\u2022' || l.charAt(0) === '\u2013'; });
      if (!bullet) {
        return hasBullets
          ? '<p style="text-align:center">' + lines.join('<br>') + '</p>'
          : '<p>' + lines.join('<br>') + '</p>';
      }
      var out = '';
      var open = false;
      lines.forEach(function (l) {
        var isBullet = l.charAt(0) === '\u2022' || l.charAt(0) === '\u2013';
        var isSub = l.charAt(0) === '\u2013';
        if (isBullet && !open) { out += '<div style="text-align:left">'; open = true; }
        if (!isBullet && open) { out += '</div>'; open = false; }
        out += isBullet
          ? '<div' + (isSub ? ' style="padding-left:1.2em"' : '') + '>' + l + '</div>'
          : l + '<br>';
      });
      if (open) out += '</div>';
      return out.replace(/<br>$/, '');
    }).join('');
  }
  async function showRaceClassInfo(kind) {
    var name = kind === 'race' ? state.race : state.class;
    if (!name) { alert('No ' + kind + ' selected yet.'); return; }
    var list = await ensureRaces();
    var entry = list.find(function (e) { return e.kind === kind && R.normName(e.name) === R.normName(name); });
    if (!entry) { alert('No rulebook entry found for ' + name + '.'); return; }
    showInfo(entry.name + (entry.source_book_page ? ' (' + kind + ')' : ' (Custom ' + kind + ')'), formatRaceClassBenefits(entry.benefits)
      + (entry.prerequisites ? '<p><strong>Prerequisites:</strong> ' + esc(entry.prerequisites) + '</p>' : '')
      + (entry.source_book_page ? '<p>Book p.' + entry.source_book_page + '</p>' : '')
      + '<p class="hint">Text shown here is book text for reference. Only the auto-applied effects listed in the README are applied automatically; everything else is shown, not auto-applied.</p>');
  }
  var choiceGrantByCid = {};
  function openChoicePicker(cid, kind, sourceName, amount, category) {
    var grant = choiceGrantByCid[cid];
    ensureSkills().then(function (list) {
      var cands;
      if (grant && grant.options) {
        cands = grant.options.map(function (n) {
          var lib = findLib(n);
          return lib || { name: n, kind: category === 'spell' ? 'spell' : 'utility', base_effect: 'Custom / choice option (not a Chapter 4 library entry, or matched by name).' };
        });
      } else if (category === 'spell') {
        cands = list.filter(function (e) { return e.kind === 'spell'; });
      } else if (category === 'weapon') {
        cands = list.filter(function (e) { return e.kind === 'attack'; });
      } else {
        cands = list.filter(function (e) { return e.kind !== 'spell'; });
      }
      openPicker('Pick a choice for ' + sourceName, cands, function (c) {
        setChoice(cid, kind, sourceName, grant || { amount: amount, category: category }, 0, c.name);
      });
    });
  }

  var capGrantByCid = {};
  /* Picker for a cap choice: which skill/spell this race/class clause
   * raises to Rank 20. Candidates depend on the clause: weapon = the 26
   * attack skills (not the 7 hand-to-hand Damage Effects), crafting =
   * the skills with a crafting table, cha = Charisma-based skills,
   * skill with options = the named options. */
  function openCapPicker(cid, kind, sourceName) {
    var capGrant = capGrantByCid[cid];
    ensureSkills().then(function (list) {
      var cands;
      if (capGrant && capGrant.options) {
        cands = capGrant.options.map(function (n) {
          var lib = findLib(n);
          return lib || { name: n, kind: 'utility', base_effect: 'Custom / choice option (not a Chapter 4 library entry, or matched by name).' };
        });
      } else if (capGrant && capGrant.category === 'weapon') {
        cands = list.filter(function (e) { return e.kind === 'attack' && R.isAttackSkill(e.name); });
      } else if (capGrant && capGrant.category === 'crafting') {
        cands = R.CRAFTING_SKILLS.map(function (n) { return findLib(n); }).filter(Boolean);
      } else if (capGrant && capGrant.category === 'cha') {
        cands = list.filter(function (e) { return e.kind !== 'spell' && (e.stat || '').toLowerCase() === 'cha'; });
      } else {
        cands = list.filter(function (e) { return e.kind !== 'spell'; });
      }
      openPicker('Pick a skill to raise to Rank 20 (' + sourceName + ')', cands, function (c) {
        setCapChoice(cid, kind, sourceName, capGrant || { category: 'skill' }, 0, c.name);
      });
    });
  }

  /* ---------------- skill advancement (Level Up) ----------------
   * The book's Skill Advancement Check: roll 1d20 against the skill's
   * current (base/trained) rank; roll equal to or higher to gain 1 rank.
   * Base rank 0–4 rolls from the Level Up button on the Skills/Spells
   * tabs; base rank 5+ rolls when advancing a floor. After resolving,
   * the Used mark clears either way ("erase all marks and start fresh").
   * A rank never levels past its cap. */
  var levelUpContext = { kind: null, minBase: 0, maxBase: 4 };
  var levelUpResults = {};
  function levelUpEligible(card, minBase, maxBase) {
    var own = parseInt(card.ownRank, 10) || 0;
    // A floor-driven attack's rank is the floor, not a trained rank: it never rolls.
    if (isFloorAttackCard(card)) return false;
    // A descent-driven skill's rank is the grant + floors descended, not a trained rank: it never rolls.
    if (isDescentSkillCard(card)) return false;
    return !!card.used && own >= minBase && own <= maxBase && own < rankCapFor(card);
  }
  function levelUpRows() {
    var ctx = levelUpContext;
    var list = [];
    if (!ctx.kind || ctx.kind === 'skill') state.skills.forEach(function (c) { if (levelUpEligible(c, ctx.minBase, ctx.maxBase)) list.push(c); });
    if (!ctx.kind || ctx.kind === 'spell') state.spells.forEach(function (c) { if (levelUpEligible(c, ctx.minBase, ctx.maxBase)) list.push(c); });
    list.sort(function (a, b) {
      var d = (parseInt(b.ownRank, 10) || 0) - (parseInt(a.ownRank, 10) || 0);
      return d || (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase());
    });
    return list;
  }
  function openLevelUp(kind, minBase, maxBase) {
    levelUpContext = { kind: kind, minBase: minBase, maxBase: maxBase };
    levelUpResults = {};
    $('levelup-title').textContent = kind === 'skill' ? 'Level Up — Skills' : kind === 'spell' ? 'Level Up — Spells' : 'Floor ' + state.floor + ' Advancement';
    $('levelup-help').textContent = kind
      ? 'Roll a d20 against the Trained rank for each Used ' + (kind === 'skill' ? 'skill' : 'spell') + ' at base rank ' + minBase + '–' + maxBase + '. Roll equal to or higher than the Trained rank to gain 1 rank. The Used mark clears whether the roll succeeds or not.'
      : 'You advanced to Floor ' + state.floor + '. Roll a d20 against the Trained rank for each Used skill or spell at base rank 5 or higher. Roll equal to or higher than the Trained rank to gain 1 rank. The Used mark clears whether the roll succeeds or not.';
    renderLevelUp();
    $('levelup-modal').hidden = false;
  }
  function renderLevelUp() {
    var rows = levelUpRows();
    var resolved = Object.keys(levelUpResults).map(function (id) { return levelUpResults[id]; });
    var all = rows.map(function (c) { return { card: c, res: null }; })
      .concat(resolved.map(function (r) { return { card: null, res: r }; }));
    all.sort(function (a, b) {
      var ra = a.res ? a.res.base : (parseInt(a.card.ownRank, 10) || 0);
      var rb = b.res ? b.res.base : (parseInt(b.card.ownRank, 10) || 0);
      var d = rb - ra;
      if (d) return d;
      var na = a.res ? a.res.name : a.card.name;
      var nb = b.res ? b.res.name : b.card.name;
      return (na || '').toLowerCase().localeCompare((nb || '').toLowerCase());
    });
    if (!all.length) {
      $('levelup-list').innerHTML = '<p class="hint">' + (levelUpContext.kind
        ? 'No Used ' + (levelUpContext.kind === 'skill' ? 'skills' : 'spells') + ' at base rank ' + levelUpContext.minBase + '–' + levelUpContext.maxBase + ' right now. Tick the Used box on a card to roll for it here.'
        : 'No Used skills or spells at base rank 5 or higher.') + '</p>';
    } else {
      $('levelup-list').innerHTML = all.map(function (row) {
        if (row.res) {
          var r = row.res;
          return '<div class="cloud-row"><span><strong>' + esc(r.name) + '</strong>' + (levelUpContext.kind ? '' : ' (' + (r.kind === 'spell' ? 'Spell' : 'Skill') + ')') + ' — Rank ' + r.displayed + ' (Trained ' + r.base + ')</span><span>Rolled ' + r.roll + ' vs Trained ' + r.base + ' — ' + (r.success ? 'Rank up! Now Trained ' + r.newRank : 'no gain') + '</span></div>';
        }
        var c = row.card;
        return '<div class="cloud-row"><span><strong>' + esc(c.name) + '</strong>' + (levelUpContext.kind ? '' : ' (' + (c.kind === 'spell' ? 'Spell' : 'Skill') + ')') + ' — Rank ' + cardRank(c) + ' (Trained ' + (parseInt(c.ownRank, 10) || 0) + ')</span><span><button type="button" onclick="DCC.rollLevelUp(\'' + c.kind + '\',\'' + c.id + '\')">Roll d20</button></span></div>';
      }).join('');
    }
    $('levelup-rollall').hidden = rows.length === 0;
  }
  function rollLevelUp(kind, id) {
    var list = kind === 'spell' ? state.spells : state.skills;
    var card = list.find(function (c) { return c.id === id; });
    if (!card || !levelUpEligible(card, levelUpContext.minBase, levelUpContext.maxBase)) return;
    var base = parseInt(card.ownRank, 10) || 0;
    var displayed = cardRank(card);
    var roll = R.rollDie(20);
    var success = roll >= base;
    var newRank = success ? Math.min(base + 1, rankCapFor(card)) : base;
    card.ownRank = newRank;
    card.used = false;
    levelUpResults[id] = { name: card.name, kind: card.kind, displayed: displayed, base: base, roll: roll, success: success, newRank: newRank };
    saveSoon();
    renderLevelUp();
    renderAll();
  }
  function rollAllLevelUp() {
    levelUpRows().slice().forEach(function (c) { rollLevelUp(c.kind, c.id); });
  }
  var levelUpOnClose = null; // one-shot callback run when the Level Up popup closes (?v=48)
  function closeLevelUp() {
    $('levelup-modal').hidden = true;
    levelUpResults = {};
    var cb = levelUpOnClose; levelUpOnClose = null;
    if (cb) cb();
  }
  function advanceFloor() {
    if (lockedGuard()) return;
    var next = state.floor + 1;
    if (!confirm('Advance to Floor ' + next + '? Used skills and spells at base rank 5 or higher get an advancement roll next.')) return;
    state.floor = next;
    syncFloorAttackRank();
    syncDescentSkillRanks(); // ?v=50: HIJACK / FLASH CRAFTING +1 per floor descended
    saveSoon();
    renderAll();
    // Entering floor 3: after the Level Up popup closes, the race/class
    // confirmation popup opens (book p.128).
    if (next >= 3 && !state.raceClassConfirmed) levelUpOnClose = function () { openFloor3Popup(); };
    openLevelUp(null, 5, Infinity);
  }

  /* ---------------- distribute dialog ---------------- */
  var distAlloc = { str: 0, con: 0, dex: 0, int: 0, cha: 0 };
  function openDistribute() {
    distAlloc = { str: 0, con: 0, dex: 0, int: 0, cha: 0 };
    renderDistribute();
    $('distribute-modal').hidden = false;
  }
  function renderDistribute() {
    var bank = R.statBank(state.level, state.statPointsSpent);
    var used = 0;
    R.STAT_KEYS.forEach(function (k) { used += distAlloc[k]; });
    $('dist-remaining').textContent = bank - used;
    $('dist-rows').innerHTML = R.STAT_KEYS.map(function (k) {
      return '<p>' + k.toUpperCase() + ' (own base ' + state.ownBase[k] + '): <button type="button" onclick="DCC.distStep(\'' + k + '\',-1)">−</button> ' + distAlloc[k] + ' <button type="button" onclick="DCC.distStep(\'' + k + '\',1)">+</button></p>';
    }).join('');
  }
  function distStep(key, delta) {
    var bank = R.statBank(state.level, state.statPointsSpent);
    var used = 0;
    R.STAT_KEYS.forEach(function (k) { used += distAlloc[k]; });
    if (delta > 0 && used >= bank) return;
    distAlloc[key] = Math.max(0, distAlloc[key] + delta);
    renderDistribute();
  }

  /* ---------------- dice + rest ---------------- */
  var lastRollText = '';
  /* Mana type-in (?v=56): while the player is typing a new current
   * mana, renderVitals re-renders the input (not the plain text) so a
   * renderAll mid-edit keeps the typed value. */
  var editingMana = false;
  var editingManaValue = '';
  /* While renderVitals rebuilds the mana input, blurs caused by that
   * rebuild must not commit (see the blur handler below). */
  var manaSuppressBlur = false;
  function showRoll(text) {
    lastRollText = text;
    var el = $('roll-result');
    if (el) el.textContent = text;
    // The Dice Tray lives on the Vitals tab, so a roll made from the
    // Skills, Spells, or Attacks tab used to show nothing at all until
    // the player switched back to Vitals — which reads as a dead
    // button. Show the result immediately, on whatever tab is open,
    // as a dismissible toast; the Dice Tray keeps the same result for
    // later, and Copy result still copies it from there.
    var toast = $('roll-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'roll-toast';
      toast.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#141414;color:#f2f2ec;padding:10px 16px;border:1px solid #a855f7;border-radius:8px;z-index:9999;max-width:92vw;text-align:center;';
      document.body.appendChild(toast);
    }
    toast.innerHTML = '';
    var span = document.createElement('span');
    span.textContent = text;
    var close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Dismiss';
    close.style.marginLeft = '12px';
    close.addEventListener('click', function () { if (toast.parentNode) toast.parentNode.removeChild(toast); });
    toast.appendChild(span);
    toast.appendChild(close);
  }
  function rollD20Check(label, mod, rank) {
    var die = R.rollDie(20);
    if (rank) {
      showRoll(label + ': d20 + ' + rank + ' + ' + mod + ' = ' + die + ' + ' + rank + ' + ' + mod + ' = ' + (die + rank + mod));
    } else {
      showRoll(label + ': d20 + ' + mod + ' = ' + die + ' + ' + mod + ' = ' + (die + mod));
    }
  }
  /* Mana line (?v=56): refreshes the mana text + fill directly. The
   * elements live in the Vitals panel, which exists in the DOM on every
   * tab, so a mana change made from another tab can update the display
   * without a full vitals render. Skips the text while the player is
   * typing (editingMana) so it never wipes the input. */
  function renderManaLine() {
    var maxMana = R.maxMana(computeStats().int.total);
    var el = $('mana-text');
    if (el && !editingMana) el.textContent = state.manaCurrent + ' / ' + maxMana + ' Mana';
    var fill = $('mana-fill');
    if (fill) fill.style.width = (maxMana ? Math.round(state.manaCurrent / maxMana * 100) : 0) + '%';
  }
  /* Mana type-in (?v=56, Antony 2026-12-08): tapping the mana number
   * turns it into an inline input showing the current value. Enter or
   * blur saves the typed value, clamped to 0..maxMana; Escape cancels
   * without saving. Non-numeric text cancels too (keeps the old
   * value). The −1 / +1 / Full Mana buttons are unchanged. */
  function manaEditStart() {
    if (editingMana) { var ex = $('mana-edit'); if (ex) { ex.focus(); ex.select(); } return; }
    editingMana = true;
    editingManaValue = String(state.manaCurrent);
    renderAll();
    var inp = $('mana-edit');
    if (inp) { inp.focus(); inp.select(); }
  }
  function manaEditCommit() {
    if (!editingMana) return;
    var maxMana = R.maxMana(computeStats().int.total);
    var v = R.clampManaInput(editingManaValue, maxMana);
    editingMana = false;
    if (v !== null) { state.manaCurrent = v; saveSoon(); }
    renderAll();
  }
  function manaEditCancel() {
    if (!editingMana) return;
    editingMana = false;
    renderAll();
  }
  function doRest(type, label) {
    var maxMana = R.maxMana(computeStats().int.total);
    var beforeHp = state.hpCurrent, beforeMana = state.manaCurrent, beforeDebuffs = state.debuffs.slice();
    var res = R.applyRest(type, state.hpCurrent, state.manaCurrent, maxMana, state.debuffs);
    state.hpCurrent = res.hp; state.manaCurrent = res.mana; state.debuffs = res.debuffs;
    var ended = beforeDebuffs.filter(function (d) { return res.debuffs.indexOf(d) < 0; });
    var msg = label + ': Health ' + beforeHp + ' → ' + res.hp + ' slots, Mana ' + beforeMana + ' → ' + res.mana
      + (ended.length ? ', ended: ' + ended.join(', ') : ', no injuries ended');
    var el = $('rest-result');
    if (el) el.textContent = msg;
    saveSoon(); renderAll();
    if (el) el.textContent = msg; // renderAll rebuilds Vitals text, not this line, but keep it safe
  }

  /* ---------------- public API (used by inline handlers & wizard) ---------------- */
  /* ------------------------------------------------------------------
   * sanitizeIds(st) — ?v=47.9. Imported and cloud-loaded state used to
   * adopt record ids verbatim. Ids are interpolated raw into inline
   * onclick="DCC.xxx('...','<id>',...)" handlers and id="...-<id>"
   * attributes, so a crafted id such as
   * '"><img src=x onerror=alert(1)>' would execute on render.
   * uid()-generated ids are always safe; this only rewrites ids that
   * fail /^[A-Za-z0-9_-]+$/ and remaps every reference to them (hotlist,
   * loadout placements, active loadout). Returns the state object.
   * ------------------------------------------------------------------ */
  var SAFE_ID = /^[A-Za-z0-9_-]+$/;
  function sanitizeIds(d) {
    if (!d || typeof d !== 'object') return d;
    var remap = {};
    function fix(list) {
      (list || []).forEach(function (it) {
        if (!it || typeof it !== 'object' || typeof it.id !== 'string') return;
        if (!SAFE_ID.test(it.id)) { var nid = uid(); remap[it.id] = nid; it.id = nid; }
      });
    }
    fix(d.skills); fix(d.spells); fix(d.attacks); fix(d.items); fix(d.loadouts);
    (d.loadouts || []).forEach(function (l) {
      if (!l || typeof l !== 'object') return;
      var pl = l.placements || {};
      Object.keys(pl).forEach(function (slot) { if (remap[pl[slot]]) pl[slot] = remap[pl[slot]]; });
    });
    if (d.activeLoadoutId && remap[d.activeLoadoutId]) d.activeLoadoutId = remap[d.activeLoadoutId];
    (d.hotlist || []).forEach(function (x) { if (x && x.id && remap[x.id]) x.id = remap[x.id]; });
    var st = d.story || {};
    ['quests', 'journal', 'pets', 'mounts', 'sponsors', 'crafting'].forEach(function (k) { fix(st[k]); });
    (st.pets || []).forEach(function (c) { fix(c.skills); });
    if (st.faith) { fix(st.faith.offerings); fix(st.faith.tithes); }
    return d;
  }
  window.DCC = {
    getState: function () { return state; },
    baseTotal: function () { var st = computeStats(); return R.STAT_KEYS.reduce(function (a, k) { return a + st[k].base; }, 0); },
    syncGearGrants: syncGearGrants, syncTendrilsRank: syncTendrilsRank, ensureUnarmed: ensureUnarmed, migrateRanksOn: migrateRanksOn, sanitizeIds: sanitizeIds,
    setState: function (s) { state = s; },
    blankState: blankState,
    renderAll: renderAll, showTab: showTab, saveNow: saveNow, saveSoon: saveSoon, fitAllTextareas: fitAllTextareas,
    ensureSkills: ensureSkills, ensureItems: ensureItems, ensureRaces: ensureRaces, ensureKeywords: ensureKeywords,
    findLib: findLib, cardRank: cardRank, remoteCardRank: remoteCardRank, remoteRankCap: remoteRankCapFor, setRaceClass: setRaceClass, choiceSections: choiceSections,
    getExportData: getExportData,
    openSkillPicker: openSkillPicker, openItemPicker: openItemPicker, openRaceClassPicker: openRaceClassPicker,
    showRaceClassInfo: showRaceClassInfo, openChoicePicker: openChoicePicker, openCapPicker: openCapPicker, pickerPick: pickerPick,
    setOwnBase: setOwnBase, setBaseTotal: setBaseTotal, setOwnEnh: setOwnEnh,
    setCardOpen: function (id, open) {
      // Collapsed by default; a card the user opened stays open on reload.
      // No re-render here: re-rendering would rebuild the element mid-toggle.
      state.cardOpen = state.cardOpen || {};
      if (open) state.cardOpen[id] = true; else delete state.cardOpen[id];
      saveSoon();
    },
    setItemOpen: function (id, open) {
      // Inventory cards (?v=57): collapsed by default, same pattern as
      // the skill/spell cards. Separate map from cardOpen so an item
      // id can never alias a card id. No re-render (see setCardOpen).
      state.itemOpen = state.itemOpen || {};
      if (open) state.itemOpen[id] = true; else delete state.itemOpen[id];
      saveSoon();
    },
    levelDelta: function (delta) {
      state.level = Math.max(1, Math.min(250, state.level + delta));
      saveSoon(); renderAll();
    },
    floorDelta: function (delta) {
      state.floor = Math.max(1, state.floor + delta);
      syncFloorAttackRank();
      if (delta > 0) syncDescentSkillRanks(); // ?v=50: descent bump only on descent
      saveSoon(); renderAll();
    },
    advanceFloor: advanceFloor,
    rollLevelUp: rollLevelUp,
    rollAllLevelUp: rollAllLevelUp,
    closeLevelUp: closeLevelUp,
    killDelta: function (which, delta) {
      // Boss/Player kills are raised one at a time (a kill is an event,
      // not a number to type); the number input stays for corrections.
      if (which === 'boss') state.bossKills = Math.max(0, state.bossKills + delta);
      else state.pkKills = Math.max(0, state.pkKills + delta);
      saveSoon(); renderAll();
    },
    setRank: function (kind, id, value) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (!card) return;
      // A floor-driven attack's rank is the floor, not a trained rank.
      if (isFloorAttackCard(card)) return;
      // A descent-driven skill's rank is the grant + floors descended, not a trained rank.
      if (isDescentSkillCard(card)) return;
      // The displayed rank cannot be set above the cap (15, or 20 for a
      // skill/spell a race/class clause raises).
      var total = Math.min(num(value, 1), rankCapFor(card));
      card.ownRank = R.ownRankForTotal(total, gearGivenFor(card), raceGivenFor(card), groupGivenFor(card), backgroundGivenFor(card));
      // Background protection: the trained rank can never drop below the
      // rank the card came with at creation (the DM inspector is exempt).
      if (card.background) card.ownRank = Math.max(card.ownRank, card.backgroundRank || 0);
      // Race/class protection: the trained rank can never drop below the
      // ranks a held race/class granted (same exemption as backgrounds).
      card.ownRank = Math.max(card.ownRank, raceClassGrantFor(card));
      saveSoon(); renderAll();
    },
    setCardStat: function (kind, id, value) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (!card) return;
      card.stat = value;
      // ?v=54: the book stat is only a default. Picking a different stat
      // overrides it for this card (rollCard honours the override);
      // picking the book stat again clears the override. A library entry
      // with no stat has no book value to return to, so any explicit
      // pick is an override of the no-modifier default. Untouched cards
      // carry no flag and roll exactly as before.
      var lib = findLib(card.name);
      var bookStat = lib && lib.stat ? String(lib.stat).toLowerCase() : null;
      card.statOverride = bookStat === null ? true : (String(value).toLowerCase() !== bookStat);
      saveSoon(); renderAll();
    },
    setCardCheck: function (kind, id, value) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (card) { card.checkType = value; saveSoon(); renderAll(); }
    },
    setCardEffect: function (kind, id, value) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (card) { card.effect = value; saveSoon(); }
    },
    renameCard: function (kind, id, value) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (card && value.trim()) { card.name = value.trim(); saveSoon(); renderAll(); }
    },
    toggleUsed: function (kind, id, checked) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      // Re-render like every other card control: the (Used) suffix in the
      // card header is only recomputed on render, so without this it
      // stayed hidden until the next reload.
      if (card) { card.used = checked; saveSoon(); renderAll(); }
    },
    delCard: function (kind, id) {
      // Manual delete is blocked while a source still gives the card:
      // a bonus-granted card is removed by removing its source, not here.
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (!card) return;
      // Background protection: a background skill/spell cannot be deleted
      // (the DM inspector is exempt — see dmInspDelCard in cloud.js).
      if (card.background && (card.backgroundRank || 0) > 0) { alert('This skill came from your background and cannot be deleted.'); return; }
      // Race/class protection: a card a held race/class granted cannot
      // be deleted (same exemption as backgrounds).
      if (raceClassGrantFor(card) > 0) { alert('This card is granted by a race or class. Remove that race or class to remove the card.'); return; }
      if (cardFloor(card) > 0) { alert('This card is granted by a race, class, choice, or equipped item. Remove that source (or unequip the item) to remove the card.'); return; }
      if (kind === 'spell') state.spells = state.spells.filter(function (c) { return c.id !== id; });
      else state.skills = state.skills.filter(function (c) { return c.id !== id; });
      saveSoon(); renderAll();
    },
    delAttack: function (id) { state.attacks = state.attacks.filter(function (a) { return a.id !== id; }); saveSoon(); renderAll(); },
    addLootItem: function (item, qty) {
      var n = Math.max(1, parseInt(qty, 10) || 1);
      var bonuses = (item.bonuses || []).map(function (b) {
        var amount = parseInt(b.amount, 10) || 0;
        if (b.type === 'stat') return { type: 'stat', stat: (b.stat || 'str').toLowerCase(), amount: amount };
        // The library decides the kind when the name matches it (a DM-picked
        // spell grant must land in Spells, not Skills).
        if (b.type === 'grant') return { type: 'grant', skillName: b.skill || '', kind: grantKindFor({ skillName: b.skill || '', kind: 'skill' }), amount: amount };
        if (b.type === 'dr') return { type: 'dr', amount: amount };
        if (b.type === 'evade') return { type: 'evade', amount: amount };
        return { type: 'stat', stat: 'str', amount: amount };
      }).slice(0, 5);
      // DM-sent items now carry the same taxonomy as player-created
      // ones (kind/slot/subtype/use from the Send Box form); loot rows
      // sent before that change have none and arrive as Material/Misc.
      var lootKind = item.kind ? R.normalizeKind(item.kind) : 'material';
      if (lootKind === 'consumable' || lootKind === 'material') {
        // Consumables and Material/Misc stack: one entry carrying
        // the quantity, so using a consumable can count down and
        // remove it at zero, and a material pile shows its count.
        var useIn = item.use || {};
        state.items.push({ id: uid(), name: item.name, kind: lootKind, slot: null, subtype: item.subtype || null, placement: null, effect: item.notes || '', bonuses: JSON.parse(JSON.stringify(bonuses)), use: Object.assign({}, useIn, { qty: n }), equipped: false });
      } else {
        for (var i = 0; i < n; i++) state.items.push({ id: uid(), name: item.name, kind: lootKind, slot: lootKind === 'gear' ? (item.slot ? R.normalizeSlot(item.slot) : null) : null, subtype: item.subtype || null, placement: null, effect: item.notes || '', bonuses: JSON.parse(JSON.stringify(bonuses)), use: {}, equipped: false });
      }
      syncGearGrants(); saveSoon(); renderAll();
    },
    delItem: function (id) {
      var doomed = state.items.find(function (i) { return i.id === id; });
      if (doomed && doomed.equipped) clearActiveLoadout();
      state.items = state.items.filter(function (i) { return i.id !== id; });
      if (state.itemOpen) delete state.itemOpen[id];
      syncGearGrants(); saveSoon(); renderAll();
    },
    renameItem: function (id, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it && value.trim()) { it.name = value.trim(); syncGearGrants(); saveSoon(); renderAll(); }
    },
    setItemKind: function (id, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (!it) return;
      it.kind = value;
      if (value !== 'gear') {
        it.slot = null;
        if (it.equipped) { R.unequip(state.items, id); clearActiveLoadout(); }
      }
      syncGearGrants(); saveSoon(); renderAll();
    },
    setItemSlot: function (id, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (!it) return;
      var nv = value || null;
      // Changing the slot of an equipped item unequips it: its old
      // placement no longer means anything, and silently keeping it
      // equipped could break another slot's limit.
      if (it.equipped && it.slot !== nv) { R.unequip(state.items, id); clearActiveLoadout(); }
      it.slot = nv;
      syncGearGrants(); saveSoon(); renderAll();
    },
    setItemSubtype: function (id, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it) { it.subtype = value || null; saveSoon(); renderAll(); }
    },
    setInvKindFilter: function (k) { invKindFilter = k; renderAll(); },
    setEquipped: function (id, on) {
      if (on) { this.equipFirstFree(id); return; }
      R.unequip(state.items, id);
      clearActiveLoadout();
      syncGearGrants(); saveSoon(); renderAll();
    },
    equipFirstFree: function (id) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (!it) return;
      if (it.kind !== 'gear') { alert('Only gear can be equipped.'); return; }
      if (!it.slot) { alert('Assign a slot to this gear first (Inventory).'); return; }
      var free = R.freePlacement(state.items, it.slot);
      if (!free) { alert(it.slot === 'Weapon 2 Hand' ? 'A 2 Hand weapon needs both hands free.' : it.slot + ' is full. Unequip something there first, or use a loadout.'); return; }
      this.equipIntoPlacement(id, free);
    },
    equipIntoPlacement: function (id, placement) {
      var err = R.equipInto(state.items, id, placement);
      if (err) { alert(err); return; }
      clearActiveLoadout();
      syncGearGrants(); saveSoon(); renderAll();
    },
    openSlotPicker: function (placement) {
      var fam = R.placementFamily(placement);
      var placed = R.derivePlacements(state.items);
      var cands = state.items.filter(function (it) {
        if (it.kind !== 'gear' || it.equipped) return false;
        if (fam === 'Hands/Holding') {
          if (R.slotFamily(it.slot) !== 'Hands/Holding') return false;
          // A 2 Hand weapon needs both hands free: if the other hand
          // is taken, it cannot be picked from this box.
          if (it.slot === 'Weapon 2 Hand') {
            var other = placement === 'Right Hand' ? 'Left Hand' : 'Right Hand';
            var otherTaken = Object.keys(placed).some(function (id) { return placed[id] === other || placed[id] === 'Both Hands'; });
            if (otherTaken) return false;
          }
          return true;
        }
        return it.slot === fam;
      });
      if (!cands.length) { alert('Nothing in your inventory fits ' + fam + '. Add or pick an item with that slot first.'); return; }
      openPicker('Equip ' + placement, cands, function (c) {
        // Picking a 2 Hand weapon from a hand box equips it across both hands.
        if (c.slot === 'Weapon 2 Hand') this.equipIntoPlacement(c.id, 'Both Hands');
        else this.equipIntoPlacement(c.id, placement);
      }.bind(this));
    },
    catalogSearch: function (input) {
      var block = input.closest('.catalog-slot');
      if (!block) return;
      var q = input.value.trim().toLowerCase();
      block.querySelectorAll('.catalog-row').forEach(function (row) {
        row.hidden = !!q && row.getAttribute('data-name').indexOf(q) < 0;
      });
    },
    catalogSort: function (select) {
      var block = select.closest('.catalog-slot');
      if (!block) return;
      var box = block.querySelector('.catalog-rows');
      var rows = Array.prototype.slice.call(box.querySelectorAll('.catalog-row'));
      rows.sort(function (a, b) {
        if (select.value === 'bonus') {
          var d = parseInt(b.getAttribute('data-bonus'), 10) - parseInt(a.getAttribute('data-bonus'), 10);
          if (d) return d;
        }
        return a.getAttribute('data-name').localeCompare(b.getAttribute('data-name'));
      });
      rows.forEach(function (r) { box.appendChild(r); });
      var input = block.querySelector('input[type="text"]');
      if (input) this.catalogSearch(input);
    },
    applyLoadout: function (id) {
      var l = (state.loadouts || []).find(function (x) { return x.id === id; });
      if (!l) return;
      state.items.forEach(function (it) { it.equipped = false; it.placement = null; });
      var skipped = 0;
      Object.keys(l.placements || {}).forEach(function (placement) {
        var it = state.items.find(function (x) { return x.id === l.placements[placement]; });
        if (!it || it.kind !== 'gear' || !R.placementFitsItem(placement, it.slot)) { skipped++; return; }
        it.equipped = true; it.placement = placement;
      });
      state.activeLoadoutId = id;
      syncGearGrants(); saveSoon(); renderAll();
      if (skipped) alert('Loadout applied. ' + skipped + ' item(s) skipped (no longer in inventory, or their slot changed).');
    },
    saveLoadout: function (id) {
      var l = (state.loadouts || []).find(function (x) { return x.id === id; });
      if (!l) return;
      var placed = R.derivePlacements(state.items);
      var map = {};
      Object.keys(placed).forEach(function (itemId) { if (placed[itemId]) map[placed[itemId]] = itemId; });
      l.placements = map;
      state.activeLoadoutId = id;
      saveSoon(); renderAll();
    },
    renameLoadout: function (id, value) {
      var l = (state.loadouts || []).find(function (x) { return x.id === id; });
      if (l && value.trim()) { l.name = value.trim(); saveSoon(); renderAll(); }
    },
    delLoadout: function (id) {
      state.loadouts = (state.loadouts || []).filter(function (x) { return x.id !== id; });
      if (state.activeLoadoutId === id) state.activeLoadoutId = null;
      saveSoon(); renderAll();
    },
    addLoadout: function () {
      if ((state.loadouts || []).length >= 5) { alert('Up to 5 loadouts.'); return; }
      state.loadouts.push({ id: uid(), name: 'Loadout ' + ((state.loadouts || []).length + 1), placements: {} });
      saveSoon(); renderAll();
    },
    addBonus: function (id) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it && (it.bonuses || []).length < 5) { it.bonuses.push({ type: 'stat', stat: 'str', amount: 0 }); saveSoon(); renderAll(); }
    },
    delBonus: function (id, bi) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it) { it.bonuses.splice(bi, 1); syncGearGrants(); saveSoon(); renderAll(); }
    },
    setBonusType: function (id, bi, v) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it && it.bonuses[bi]) { it.bonuses[bi].type = v; syncGearGrants(); saveSoon(); renderAll(); }
    },
    setBonusStat: function (id, bi, v) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it && it.bonuses[bi]) { it.bonuses[bi].stat = v; saveSoon(); renderAll(); }
    },
    setBonusSkill: function (id, bi, v) {
      var it = state.items.find(function (i) { return i.id === id; });
      // The stored kind snaps to the library kind when the name matches
      // it, so the kind box always shows the kind the grant applies as.
      if (it && it.bonuses[bi]) { it.bonuses[bi].skillName = v; it.bonuses[bi].kind = grantKindFor(it.bonuses[bi]); syncGearGrants(); saveSoon(); renderAll(); }
    },
    setBonusKind: function (id, bi, v) {
      var it = state.items.find(function (i) { return i.id === id; });
      // The kind box only decides for custom names; a library name keeps
      // its library kind (see grantKindFor).
      if (it && it.bonuses[bi]) { it.bonuses[bi].kind = v; it.bonuses[bi].kind = grantKindFor(it.bonuses[bi]); syncGearGrants(); saveSoon(); renderAll(); }
    },
    pickBonusSkill: function (id, bi) {
      openGrantSkillPicker(function (name) { window.DCC.setBonusSkill(id, bi, name); });
    },
    grantSkillInput: function (input, id, bi) {
      showGrantSuggest(input, function (name) { window.DCC.setBonusSkill(id, bi, name); });
    },
    pickGrantSuggest: function (i) {
      var ctx = grantSuggestCtx;
      if (!ctx || !ctx.matches || !ctx.matches[i]) return;
      var name = ctx.matches[i].name;
      hideGrantSuggest();
      if (ctx.onPick) ctx.onPick(name);
    },
    hideGrantSuggest: hideGrantSuggest,
    setBonusAmount: function (id, bi, v) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it && it.bonuses[bi]) { it.bonuses[bi].amount = num(v, 0); syncGearGrants(); saveSoon(); renderAll(); }
    },
    setSplit: setSplit,
    pickChoice: function (cid, kind, sourceName, amount, category, name) {
      var grant = choiceGrantByCid[cid] || { amount: amount, category: category };
      setChoice(cid, kind, sourceName, grant, 0, name);
    },
    pickCapChoice: function (cid, kind, sourceName, name) {
      var capGrant = capGrantByCid[cid] || { category: 'skill' };
      setCapChoice(cid, kind, sourceName, capGrant, 0, name);
    },
    delNote: function (kind, i) {
      if (kind === 'buff') state.buffs.splice(i, 1); else state.debuffs.splice(i, 1);
      saveSoon(); renderAll();
    },
    delHotlist: function (i) { state.hotlist.splice(i, 1); saveSoon(); renderAll(); },
    openHotlistPicker: function (type) {
      var cands = [];
      var title = '';
      if (type === 'item') { cands = state.items.filter(function (it) { return it.kind === 'consumable'; }); title = 'Add a consumable to the hotlist'; }
      else if (type === 'skill') { cands = state.skills.filter(function (c) { return cardRank(c) >= 1; }); title = 'Add a skill to the hotlist'; }
      else { cands = state.spells.filter(function (c) { return cardRank(c) >= 1; }); title = 'Add a spell to the hotlist'; }
      if (!cands.length) { alert(type === 'item' ? 'No consumables in your inventory.' : 'No known ' + type + 's yet.'); return; }
      openPicker(title, cands, function (c) {
        if (state.hotlist.length >= 10) { alert('Hotlist holds up to 10 entries.'); return; }
        if (state.hotlist.some(function (x) { return x.type === type && x.id === c.id; })) { alert('Already on the hotlist.'); return; }
        state.hotlist.push({ type: type, id: c.id, name: c.name });
        saveSoon(); renderAll();
      });
    },
    setItemUseField: function (id, field, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (!it) return;
      it.use = it.use || {};
      if (field === 'qty') it.use.qty = Math.max(1, num(value, 1));
      else if (field === 'spellRank') it.use.spellRank = Math.max(1, num(value, 1));
      else if (field === 'potionAmount') it.use.potionAmount = Math.max(0, num(value, 0));
      else if (field === 'potionRounds') it.use.potionRounds = Math.max(1, num(value, 1));
      else it.use[field] = (typeof value === 'string' ? value.trim() : value) || null;
      saveSoon(); renderAll();
    },
    setItemEffect: function (id, value) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (it) { it.effect = (typeof value === 'string' ? value.trim() : value) || ''; saveSoon(); renderAll(); }
    },
    /* Using a consumable: a confirmation window shows the effect
     * being applied first; confirming applies it, then drops the
     * quantity by one (removing the item at zero). */
    useConsumable: function (id) {
      var it = state.items.find(function (i) { return i.id === id; });
      if (!it) return;
      if (it.kind !== 'consumable') { alert('Only consumables can be used.'); return; }
      var use = it.use || {};
      var qtyNote = getQty(it) > 1 ? ' (' + getQty(it) + ' in inventory; one will be used)' : '';
      function done() { consumeOne(id); }
      /* Spellbook: the spell joins the known Spells at the book's rank. */
      if (it.subtype === 'Spellbook' && use.spell) {
        var rank = Math.max(1, num(use.spellRank, 1));
        var known = state.spells.find(function (c) { return R.normName(c.name) === R.normName(use.spell); });
        if (known && known.ownRank >= rank) { alert(use.spell + ' is already known at Rank ' + known.ownRank + ' or higher, so this book would teach nothing new.'); return; }
        var lib = findLib(use.spell);
        openUseConfirm('Use ' + it.name, '<p><strong>' + esc(use.spell) + ' learned at Rank ' + rank + '.</strong> The spell joins your known Spells; the book is consumed.' + qtyNote + '</p>' + (lib ? '<p class="hint">' + esc(lib.base_effect || lib.effect || '') + '</p>' : ''), '', function () {
          var card = state.spells.find(function (c) { return R.normName(c.name) === R.normName(use.spell); });
          if (!card) {
            card = { id: uid(), name: lib ? lib.name : use.spell, kind: 'spell', ownRank: rank, stat: lib && lib.stat ? lib.stat.toLowerCase() : 'int', checkType: 'Active Check', effect: '', used: false, gearGrants: {} };
            state.spells.push(card);
          } else if (card.ownRank < rank) card.ownRank = rank;
          done();
        });
        return;
      }
      /* Scroll: one-shot cast, no Mana, spell NOT learned (book: the
       * scroll turns to dust after use). */
      if (it.subtype === 'Scroll' && use.spell) {
        var srank = Math.max(1, num(use.spellRank, 1));
        var slib = findLib(use.spell);
        openUseConfirm('Use ' + it.name, '<p><strong>' + esc(use.spell) + ' (Rank ' + srank + ') cast.</strong> One-shot, no Mana cost; the spell is NOT added to your known Spells. The scroll turns to dust.' + qtyNote + '</p>' + (slib ? '<p class="hint">' + esc(slib.base_effect || slib.effect || '') + '</p>' : ''), '', done);
        return;
      }
      /* Potions: what the sheet can apply mechanically, it does. */
      if (it.subtype === 'Potion' && use.potionKind) {
        var pk = use.potionKind;
        if (pk === 'heal') {
          var n = Math.max(0, num(use.potionAmount, 0));
          var before = state.hpCurrent;
          var after = Math.min(10, before + n);
          openUseConfirm('Use ' + it.name, '<p><strong>Heals ' + n + ' Health Bar slots (' + before + ' → ' + after + ').</strong>' + qtyNote + '</p>' + (use.potionNote ? '<p>' + esc(use.potionNote) + ' — apply that part with your DM.</p>' : ''), '', function () { state.hpCurrent = after; done(); });
          return;
        }
        if (pk === 'manaFull') {
          var maxM = R.maxMana(computeStats().int.total);
          openUseConfirm('Use ' + it.name, '<p><strong>Fully restores Mana (' + state.manaCurrent + ' → ' + maxM + ').</strong>' + qtyNote + '</p>', '', function () { state.manaCurrent = maxM; renderManaLine(); done(); });
          return;
        }
        if (pk === 'manaOverTime') {
          var amt = Math.max(0, num(use.potionAmount, 0));
          var rounds = Math.max(1, num(use.potionRounds, 1));
          openUseConfirm('Use ' + it.name, '<p><strong>Restores ' + amt + ' Mana per round for ' + rounds + ' rounds.</strong> Added to your Buffs — track the rounds with your DM.' + qtyNote + '</p>', '', function () { state.buffs.push('Mana Refill: +' + amt + ' Mana/round for ' + rounds + ' rounds'); done(); });
          return;
        }
        if (pk === 'skillBoost') {
          var bump = Math.max(0, num(use.potionAmount, 0));
          var skill = (use.potionSkill || '').trim();
          if (skill) {
            var sc = state.skills.find(function (c) { return R.normName(c.name) === R.normName(skill); });
            var newRank = (sc ? sc.ownRank : 0) + bump;
            openUseConfirm('Use ' + it.name, '<p><strong>' + esc(skill) + ' permanently +' + bump + ' (trained rank ' + (sc ? sc.ownRank : 0) + ' → ' + newRank + ').</strong>' + qtyNote + '</p>', '', function () { applySkillBoost(skill, bump); done(); });
          } else {
            var knownSkills = state.skills.filter(function (c) { return cardRank(c) >= 1; });
            var extra = knownSkills.length
              ? '<label>Skill <select id="use-confirm-skill">' + knownSkills.map(function (c) { return '<option>' + esc(c.name) + '</option>'; }).join('') + '</select></label>'
              : '<label>Skill <input type="text" id="use-confirm-skill" placeholder="Skill name"></label>';
            openUseConfirm('Use ' + it.name, '<p><strong>One Skill permanently +' + bump + '.</strong> Pick which one.' + qtyNote + '</p>', extra, function () {
              var chosen = $('use-confirm-skill') ? $('use-confirm-skill').value.trim() : '';
              if (!chosen) { alert('Pick a skill first.'); return; }
              applySkillBoost(chosen, bump); done();
            });
          }
          return;
        }
        if (pk === 'healPet') {
          openUseConfirm('Use ' + it.name, '<p><strong>Heals ' + Math.max(0, num(use.potionAmount, 0)) + ' Health Bar slots on a pet.</strong> Pets do not track current HP on this sheet, so apply it to the pet with your DM.' + qtyNote + '</p>', '', done);
          return;
        }
        if (pk === 'removeDebuff') {
          var match = (use.potionMatch || '').trim();
          if (!match) { alert('This potion does not say which debuff it removes. Set it in Inventory first.'); return; }
          openUseConfirm('Use ' + it.name, '<p><strong>Removes debuffs mentioning "' + esc(match) + '".</strong>' + qtyNote + '</p>', '', function () {
            var ml = match.toLowerCase();
            state.debuffs = state.debuffs.filter(function (d) { return String(d).toLowerCase().indexOf(ml) < 0; });
            done();
          });
          return;
        }
        if (pk === 'food') {
          openUseConfirm('Use ' + it.name, '<p><strong>Eaten.</strong> Food for crawlers; no mechanical effect on the sheet.' + qtyNote + '</p>' + (it.effect ? '<p class="hint">' + esc(it.effect) + '</p>' : ''), '', done);
          return;
        }
        /* potionKind 'other': falls through to the generic confirmation. */
      }
      /* Explosives: show the damage formula (book area rules: the
       * blast area takes full damage, the splash zone takes half). */
      if (it.subtype === 'Explosive' && use.damage) {
        var dmgLine = '<strong>' + esc(use.damage) + (use.damageType ? ' ' + esc(use.damageType) : '') + ' damage</strong>';
        if (use.blast) dmgLine += ' · Blast ' + esc(use.blast) + ' (full damage)';
        if (use.splash) dmgLine += ' · Splash ' + esc(use.splash) + ' (half damage)';
        openUseConfirm('Use ' + it.name, '<p>' + dmgLine + '.</p>' + (it.effect ? '<p class="hint">' + esc(it.effect) + '</p>' : '') + '<p class="hint">Area attacks: the blast area takes full damage, the splash zone takes half.' + qtyNote + '</p>', '', done);
        return;
      }
      /* Standalone debuff removal (e.g. Bandages) and anything else:
       * show the effect, consume one. */
      if (use.removeDebuff) {
        var mm = use.removeDebuff;
        openUseConfirm('Use ' + it.name, '<p><strong>Removes debuffs mentioning "' + esc(mm) + '".</strong>' + qtyNote + '</p>', '', function () {
          var ml2 = String(mm).toLowerCase();
          state.debuffs = state.debuffs.filter(function (d) { return String(d).toLowerCase().indexOf(ml2) < 0; });
          done();
        });
        return;
      }
      openUseConfirm('Use ' + it.name, '<p>' + esc(it.effect || 'Consumable used.') + '</p><p class="hint">No mechanical effect the sheet can apply — apply the rest with your DM.' + qtyNote + '</p>', '', done);
    },
    rollCard: function (kind, id) {
      var list = kind === 'spell' ? state.spells : state.skills;
      var card = list.find(function (c) { return c.id === id; });
      if (!card) return;
      var lib = findLib(card.name);
      /* Mana on cast (?v=56, Antony 2026-12-08): casting a spell costs
       * its shown mana cost (shownManaCost — Lajabless day/night
       * scaling from ?v=55; spells with no mana_cost in the data cost
       * 0). The mana is spent to cast whether the roll succeeds or
       * fails, so deduct here, before rolling. Insufficient mana
       * BLOCKS the cast: no roll, no deduction. Only kind 'spell'
       * deducts — skill rolls, Level Up rolls (rollLevelUp, a separate
       * function) and scroll casts (useConsumable, a separate flow)
       * never do. All three roll entry points (Hotlist, card, Attacks
       * tab) come through here, so a cast deducts exactly once. */
      if (kind === 'spell') {
        var cost = shownManaCost(lib ? lib.mana_cost : null);
        var spend = R.spendMana(state.manaCurrent, cost);
        if (spend.blocked) {
          showRoll('Not enough mana to cast ' + card.name + ' — needs ' + parseInt(cost, 10) + ', you have ' + state.manaCurrent + '.');
          return;
        }
        state.manaCurrent = spend.remaining;
        saveSoon(); renderManaLine();
      }
      var stats = computeStats();
      // ?v=54: a card whose stat was explicitly overridden rolls with the
      // chosen stat's modifier. Untouched cards keep exactly the old
      // rule — a library entry with no stat rolls with no modifier.
      var mod = (card.statOverride || !(lib && !lib.stat)) ? (stats[card.stat] ? stats[card.stat].mod : 0) : 0;
      if (kind === 'skill' && R.isAttackSkill(card.name)) {
        promptEffectThenRoll(card.name, card.stat, mod, null, cardRank(card));
      } else {
        // Attack spells roll with rank too (d20 + rank + stat mod); every
        // other card rolls d20 + stat mod as before.
        rollD20Check(card.name + ' — ' + card.checkType, mod, isAttackCard(card) ? cardRank(card) : 0);
      }
    },
    rollAttack: function (id) {
      var a = state.attacks.find(function (x) { return x.id === id; });
      if (!a) return;
      var stats = computeStats();
      var mod = stats[a.toHitStat] ? stats[a.toHitStat].mod : 0;
      if (R.isAttackSkill(a.name)) {
        promptEffectThenRoll(a.name, a.toHitStat, mod, { rank: 1, manualDamage: a.damage });
      } else {
        rollD20Check(a.name + ' — to hit', mod);
      }
    },
    rollPendingDamage: function () {
      var p = state.pendingDamage;
      if (!p) return;
      var rolls = [];
      (p.dice || []).forEach(function (d) { for (var i = 0; i < d.count; i++) rolls.push(R.rollDie(d.sides)); });
      var diceSum = rolls.reduce(function (a, b) { return a + b; }, 0);
      var total = diceSum * (p.diceMultiplier || 1) + (p.flat || 0) + (p.statMod || 0);
      total = total * (p.multiplier || 1);
      showRoll(p.attackName + ' + ' + p.effectName + ' damage: [' + rolls.join(', ') + ']' + (p.flat ? ' + ' + p.flat : '') + ' + ' + (p.statLabel || 'STR') + ' Mod (+' + (p.statMod || 0) + ')' + (p.diceMultiplier > 1 ? ' (dice ×' + p.diceMultiplier + ')' : '') + (p.multiplier > 1 ? ' (×' + p.multiplier + ' total)' : '') + ' = ' + total);
      state.pendingDamage = null;
      saveSoon(); renderAll();
    },
    clearPendingDamage: function () {
      state.pendingDamage = null;
      saveSoon(); renderAll();
    },
    storySet: function (type, id, field, value) {
      var item = story()[type].find(function (x) { return x.id === id; });
      if (item) { item[field] = value; saveSoon(); renderAll(); }
    },
    storyDel: function (type, id) {
      story()[type] = story()[type].filter(function (x) { return x.id !== id; });
      saveSoon(); renderAll();
    },
    compSkillAdd: function (type, id) {
      // Pet attack/spell ranks equal the current Floor (book, p.231);
      // no rank is stored, so the rendered rank always follows the Floor.
      var comp = story()[type].find(function (x) { return x.id === id; });
      if (!comp) return;
      var nameEl = $('comp-skill-name-' + id);
      var name = nameEl ? nameEl.value.trim() : '';
      if (!name) return;
      if (!comp.skills) comp.skills = [];
      comp.skills.push({ id: uid(), name: name });
      saveSoon(); renderAll();
    },
    compListAdd: function (type, id, field, prefix) {
      var comp = story()[type].find(function (x) { return x.id === id; });
      if (!comp) return;
      var el = $(prefix + id);
      var v = el ? el.value.trim() : '';
      if (!v) return;
      if (!comp[field]) comp[field] = [];
      comp[field].push(v);
      saveSoon(); renderAll();
    },
    compListDel: function (type, id, field, index) {
      var comp = story()[type].find(function (x) { return x.id === id; });
      if (comp && comp[field]) comp[field].splice(index, 1);
      saveSoon(); renderAll();
    },
    compSelectAdd: function (type, id, field, prefix) {
      var comp = story()[type].find(function (x) { return x.id === id; });
      if (!comp) return;
      var el = $(prefix + id);
      var v = el ? el.value : '';
      if (!v) return;
      if (!comp[field]) comp[field] = [];
      comp[field].push(v);
      saveSoon(); renderAll();
    },
    faithSet: function (field, value) {
      story().faith[field] = value;
      saveSoon(); renderAll();
    },
    faithOffered: function () {
      var f = story().faith;
      f.offerings.push({ id: uid(), name: 'Daily offering', date: new Date().toISOString().slice(0, 10), notes: '' });
      f.missed = 0; f.streak = num(f.streak, 0) + 1;
      saveSoon(); renderAll();
    },
    faithMissed: function () {
      var f = story().faith;
      f.missed = num(f.missed, 0) + 1; f.streak = 0;
      saveSoon(); renderAll();
    },
    compSkillDel: function (type, compId, skillId) {
      var comp = story()[type].find(function (x) { return x.id === compId; });
      if (comp && comp.skills) comp.skills = comp.skills.filter(function (s) { return s.id !== skillId; });
      saveSoon(); renderAll();
    },
    sponsorBanner: function (id, delta) {
      var s = story().sponsors.find(function (x) { return x.id === id; });
      if (s) { s.banners = Math.max(0, num(s.banners, 0) + delta); saveSoon(); renderAll(); }
    },
    sponsorSend: function (id) {
      var s = story().sponsors.find(function (x) { return x.id === id; });
      if (s) { s.banners = num(s.banners, 0) + 1; saveSoon(); renderAll(); showRoll(s.name + ': Sponsor Banner sent. Banner Count is now ' + s.banners + '.'); }
    },
    faithDel: function (kind, id) {
      var f = story().faith;
      f[kind] = (f[kind] || []).filter(function (x) { return x.id !== id; });
      saveSoon(); renderAll();
    },
    bioSet: function (field, value) {
      story().bio[field] = value;
      saveSoon();
    },
    rollQuick: function (sides) {
      showRoll('d' + sides + ': rolled ' + R.rollDie(sides));
    },
    rollEvade: function () {
      var stats = computeStats();
      var dice = R.evadeDiceCount(raceEntry(), classEntry());
      var modTotal = stats.dex.mod + state.evadeBuffs + equippedBonuses().evade + skillEvadeTotal();
      var d20 = R.rollDie(20), d4s = [];
      for (var i = 0; i < dice; i++) d4s.push(R.rollDie(4));
      var parts = [d20].concat(d4s);
      var total = parts.reduce(function (a, b) { return a + b; }, 0) + modTotal;
      var formula = 'd20' + (dice ? ' + ' + dice + 'd4' : '') + ' + ' + modTotal;
      showRoll('Evade: ' + formula + ' = ' + parts.concat([modTotal]).join(' + ') + ' = ' + total);
    },
    distStep: distStep,
    renderPickerList: renderPickerList,
    floor3Select: floor3Select, floor3AllocDelta: floor3AllocDelta, floor3Confirm: floor3Confirm, floor3Dismiss: floor3Dismiss,
    floor3Required: floor3Required, floor3Locked: floor3Locked, openFloor3Popup: openFloor3Popup
  };
  /* Floor-3 lock (?v=48): while the race/class confirmation is
   * outstanding, the mutating sheet actions below re-open the popup
   * instead of acting. Left alone: read-only actions (rolls, filters,
   * sorting, the display-only race/class "?" popup), the Level Up flow
   * (closeLevelUp / rollLevelUp / rollAllLevelUp — the lock is suspended
   * while that popup is open), and internal/load paths (setState,
   * sync*, migrate*, sanitizeIds, blankState, addLootItem — the last
   * is how cloud.js applies an incoming loot box, not a user action). */
  ['setOwnBase', 'setBaseTotal', 'setOwnEnh', 'levelDelta', 'floorDelta', 'killDelta',
    'setRank', 'delCard', 'toggleUsed', 'setCardStat', 'setCardEffect', 'setCardCheck', 'setCardOpen', 'setItemOpen',
    'renameCard', 'addBonus', 'delBonus', 'setBonusAmount', 'setBonusKind', 'setBonusSkill', 'setBonusStat', 'setBonusType',
    'pickBonusSkill', 'setSplit', 'delItem', 'renameItem', 'setItemKind', 'setItemSlot', 'setItemSubtype', 'setItemUseField', 'setItemEffect',
    'setEquipped', 'equipIntoPlacement', 'equipFirstFree', 'delAttack', 'useConsumable', 'clearPendingDamage', 'rollPendingDamage',
    'addLoadout', 'delLoadout', 'renameLoadout', 'saveLoadout', 'applyLoadout', 'delHotlist', 'delNote',
    'storySet', 'storyDel', 'compListAdd', 'compListDel', 'compSelectAdd', 'compSkillAdd', 'compSkillDel',
    'faithSet', 'faithOffered', 'faithMissed', 'faithDel', 'bioSet', 'sponsorBanner', 'sponsorSend',
    'pickerPick', 'pickChoice', 'pickCapChoice', 'pickGrantSuggest',
    'openSkillPicker', 'openItemPicker', 'openHotlistPicker', 'openSlotPicker', 'openChoicePicker', 'openCapPicker',
    'distStep'].forEach(function (name) {
    var orig = window.DCC[name];
    if (typeof orig !== 'function') return;
    window.DCC[name] = function () {
      if (lockedGuard()) return;
      return orig.apply(window.DCC, arguments);
    };
  });
  // Keep the choice-grant maps current for the pickers.
  var origRenderChoices = renderChoices;
  renderChoices = function () {
    choiceGrantByCid = {};
    capGrantByCid = {};
    choiceSections().forEach(function (s) {
      if (s.type === 'grant') choiceGrantByCid[s.cid] = s.grant;
      if (s.type === 'cap') capGrantByCid[s.cid] = s.capGrant;
    });
    origRenderChoices();
  };

  /* ---------------- static wiring & init ---------------- */
  function bind() {
    // Every freeform box grows as you type (see fitTextarea).
    document.addEventListener('input', function (e) {
      if (e.target && e.target.tagName === 'TEXTAREA') fitTextarea(e.target);
    });
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.addEventListener('click', function () { showTab(b.dataset.tab); });
    });
    function onChange(id, fn) { var el = $(id); if (el) el.addEventListener('change', function () { if (lockedGuard()) { renderAll(); return; } fn(el.value); saveSoon(); renderAll(); }); }
    onChange('f-name', function (v) { state.name = v; });
    onChange('f-number', function (v) { state.number = v; });
    onChange('f-level', function (v) { state.level = Math.max(1, Math.min(250, num(v, 1))); });
    onChange('f-floor', function (v) { state.floor = Math.max(1, num(v, 1)); syncFloorAttackRank(); });
    onChange('f-armor', function (v) { state.ownArmor = Math.max(0, num(v, 0)); });
    onChange('f-evade-buffs', function (v) { state.evadeBuffs = num(v, 0); });
    onChange('f-dr-buffs', function (v) { state.drBuffs = num(v, 0); });
    onChange('t-gold', function (v) { state.gold = num(v, 0); });
    onChange('t-pop', function (v) { state.popularity = num(v, 0); });
    onChange('t-favor', function (v) { state.aiFavor = num(v, 0); });
    onChange('t-move', function (v) { state.moveVal = Math.max(0, num(v, 20)); });
    onChange('t-step', function (v) { state.stepVal = Math.max(0, num(v, 10)); });
    // Floor-3 lock (?v=48): while the race/class confirmation is
    // outstanding, most sheet buttons re-open the popup instead of
    // acting. These stay usable: save, load, new character, export,
    // import, and closing/cancelling a modal, plus the popup's own
    // buttons and the read-only race/class "?" and dice buttons.
    var FLOOR3_CLICK_ALLOW = ['btn-new', 'btn-start-screen', 'btn-export', 'btn-export-orig', 'btn-import', 'btn-clear', 'daynight-toggle',
      'gw-blank', 'gw-guided', 'gw-import', 'gw-close', 'picker-close', 'info-close', 'use-confirm-cancel',
      'dist-cancel', 'item-create-cancel', 'levelup-close', 'levelup-rollall', 'roll-copy', 'dice-roll', 'dice-evade',
      'race-info', 'class-info', 'floor3-confirm', 'floor3-dismiss'];
    function click(id, fn) {
      var el = $(id); if (!el) return;
      el.addEventListener('click', function (e) {
        if (floor3Locked() && FLOOR3_CLICK_ALLOW.indexOf(id) === -1) { openFloor3Popup(); return; }
        fn(e);
      });
    }
    click('btn-export', exportJSON);
    click('btn-export-orig', exportOriginalJSON);
    click('btn-import', function () { $('import-file').click(); });
    click('btn-clear', function () {
      if (!confirm('Clear the current sheet? Export a backup first if you want to keep it.')) return;
      state = blankState();
      ensureUnarmed();
      saveNow();
      $('gateway').hidden = false;
      renderAll();
    });
    click('btn-new', function () { $('gateway').hidden = false; });
    click('btn-start-screen', function () { if (window.Cloud) window.Cloud.showLanding(); else $('gateway').hidden = false; });
    /* Day/Night toggle (?v=55): player-controlled — the DM says
     * in-game whether it is day or night, the player flips it here.
     * Only a Lajabless crawler's mechanics change with it. */
    click('daynight-toggle', function () {
      state.dayNight = dayNight() === 'night' ? 'day' : 'night';
      saveSoon(); renderAll();
    });
    click('gw-close', function () { $('gateway').hidden = true; });
    click('gw-blank', function () {
      if ((state.name || state.skills.length || state.spells.length) && !confirm('Start a blank sheet? This replaces the current sheet. Your cloud crawler is kept as-is.')) return;
      // Detach first: the blank sheet that follows is local-only, so it
      // can never autosave over the cloud character it replaced.
      if (window.Cloud && window.Cloud.detach) window.Cloud.detach();
      state = blankState(); ensureUnarmed(); saveNow();
      $('gateway').hidden = true; renderAll();
    });
    click('gw-import', function () { $('import-file').click(); });
    click('gw-guided', function () {
      if ((state.name || state.skills.length || state.spells.length) && !confirm('Start guided creation? This replaces the current sheet with a blank one for the wizard. Your cloud crawler is kept as-is.')) return;
      if (window.Cloud && window.Cloud.detach) window.Cloud.detach();
      state = blankState(); ensureUnarmed(); saveNow();
      $('gateway').hidden = true;
      if (window.Wizard) window.Wizard.start();
      renderAll();
    });
    click('race-pick', function () { openRaceClassPicker('race'); });
    click('class-pick', function () { openRaceClassPicker('class'); });
    click('race-info', function () { showRaceClassInfo('race'); });
    click('class-info', function () { showRaceClassInfo('class'); });
    click('race-clear', function () { setRaceClass('race', ''); });
    click('class-clear', function () { setRaceClass('class', ''); });
    click('picker-close', function () { $('picker-modal').hidden = true; });
    click('info-close', function () { $('info-modal').hidden = true; });
    click('hp-minus', function () { state.hpCurrent = Math.max(0, state.hpCurrent - 1); saveSoon(); renderAll(); });
    click('hp-plus', function () { state.hpCurrent = Math.min(10, state.hpCurrent + 1); saveSoon(); renderAll(); });
    click('hp-full', function () { state.hpCurrent = 10; saveSoon(); renderAll(); });
    click('mana-minus', function () { state.manaCurrent = Math.max(0, state.manaCurrent - 1); saveSoon(); renderAll(); });
    click('mana-plus', function () { state.manaCurrent = state.manaCurrent + 1; saveSoon(); renderAll(); });
    click('mana-full', function () { state.manaCurrent = R.maxMana(computeStats().int.total); saveSoon(); renderAll(); });
    click('mana-text', function (e) { if (e.target && e.target.id === 'mana-edit') return; manaEditStart(); });
    click('rest-short', function () { doRest('short', 'Short Rest'); });
    click('rest-long', function () { doRest('long', 'Long Rest'); });
    click('rest-fullday', function () { doRest('fullday', "Full Day's Rest"); });
    click('rest-mend', function () { doRest('mend', 'Mend'); });
    click('dice-evade', function () { window.DCC.rollEvade(); });
    click('dice-roll', function () {
      var v = $('dice-formula') ? $('dice-formula').value : '';
      var res = R.rollFormula(v);
      if (!res) { showRoll("That formula didn't parse — try e.g. 2d6+3 (up to 20 dice)."); return; }
      var f = res.count + 'd' + res.sides + (res.mod ? (res.mod > 0 ? '+' : '') + res.mod : '');
      showRoll(f + ': rolled [' + res.rolls.join(', ') + ']' + (res.mod ? ' + ' + res.mod : '') + ' = ' + res.total);
    });
    click('roll-copy', function () {
      var btn = $('roll-copy');
      if (!lastRollText || !navigator.clipboard) return;
      navigator.clipboard.writeText(lastRollText).then(function () {
        btn.textContent = 'Copied!';
        setTimeout(function () { btn.textContent = 'Copy result'; }, 2000);
      }).catch(function () {});
    });
    click('quest-add', function () {
      var v = $('quest-name').value.trim(); if (!v) return;
      story().quests.push({ id: uid(), name: v, status: 'active', notes: $('quest-notes').value.trim() });
      $('quest-name').value = ''; $('quest-notes').value = ''; saveSoon(); renderAll();
    });
    click('journal-add', function () {
      var t = $('journal-title').value.trim(), x = $('journal-text').value.trim(); if (!t && !x) return;
      story().journal.push({ id: uid(), date: $('journal-date').value || new Date().toISOString().slice(0, 10), title: t, text: x });
      $('journal-title').value = ''; $('journal-text').value = ''; saveSoon(); renderAll();
    });
    click('pet-add', function () {
      var v = $('pet-name').value.trim(); if (!v) return;
      story().pets.push({ id: uid(), name: v, kind: $('pet-kind').value.trim(), notes: '', level: 1, size: 3, attitude: 'Calm', role: 'None', skills: [], abilities: [] });
      $('pet-name').value = ''; $('pet-kind').value = ''; saveSoon(); renderAll();
    });
    click('mount-add', function () {
      var v = $('mount-name').value.trim(); if (!v) return;
      story().mounts.push({ id: uid(), name: v, kind: $('mount-kind').value.trim(), notes: '', size: 5, move: 30, step: 10, attitude: 'Calm', upgrades: [] });
      $('mount-name').value = ''; $('mount-kind').value = ''; saveSoon(); renderAll();
    });
    click('sponsor-add', function () {
      var v = $('sponsor-name').value.trim(); if (!v) return;
      story().sponsors.push({ id: uid(), name: v, banners: 0, notes: $('sponsor-notes').value.trim() });
      $('sponsor-name').value = ''; $('sponsor-notes').value = ''; saveSoon(); renderAll();
    });
    click('offering-add', function () {
      var v = $('offering-name').value.trim(); if (!v) return;
      story().faith.offerings.push({ id: uid(), name: v, date: $('offering-date').value || new Date().toISOString().slice(0, 10), notes: $('offering-notes').value.trim() });
      $('offering-name').value = ''; $('offering-notes').value = ''; saveSoon(); renderAll();
    });
    click('tithe-add', function () {
      story().faith.tithes.push({ id: uid(), amount: Math.max(0, num($('tithe-amount').value, 0)), notes: $('tithe-notes').value.trim() });
      $('tithe-amount').value = '0'; $('tithe-notes').value = ''; saveSoon(); renderAll();
    });
    click('craft-add', function () {
      var v = $('craft-name').value.trim(); if (!v) return;
      story().crafting.push({ id: uid(), name: v, status: 'planned', tableType: $('craft-table').value, tableTier: Math.min(10, Math.max(1, num($('craft-tier').value, 1))), effect: $('craft-effect').value, notes: $('craft-notes').value.trim(), enchantments: [] });
      $('craft-name').value = ''; $('craft-notes').value = ''; saveSoon(); renderAll();
    });
    (function () {
      var deity = $('faith-deity');
      if (deity) deity.addEventListener('change', function () { story().faith.deity = deity.value.trim(); saveSoon(); });
      var tier = $('faith-tier');
      if (tier) tier.addEventListener('change', function () { window.DCC.faithSet('tier', tier.value); });
      var looted = $('faith-looted');
      if (looted) looted.addEventListener('change', function () { window.DCC.faithSet('looted', Math.max(0, num(looted.value, 0))); });
      click('faith-offered', function () { window.DCC.faithOffered(); });
      click('faith-missed', function () { window.DCC.faithMissed(); });
      ['appearance', 'personality', 'backstory', 'regrets', 'notes'].forEach(function (f) {
        var el = $('bio-' + f);
        if (el) el.addEventListener('change', function () { window.DCC.bioSet(f, el.value); });
      });
      // Paper-sheet fields whose ids are hyphenated: state keys are camelCase.
      [['pastTrauma', 'past-trauma'], ['looseEnds', 'loose-ends']].forEach(function (pair) {
        var el = $('bio-' + pair[1]);
        if (el) el.addEventListener('change', function () { window.DCC.bioSet(pair[0], el.value); });
      });
      var jd = $('journal-date');
      if (jd && !jd.value) jd.value = new Date().toISOString().slice(0, 10);
      var od = $('offering-date');
      if (od && !od.value) od.value = new Date().toISOString().slice(0, 10);
    })();
    click('buff-add', function () { var v = $('buff-name').value.trim(); if (v) { state.buffs.push(v); $('buff-name').value = ''; saveSoon(); renderAll(); } });
    click('debuff-add', function () { var v = $('debuff-name').value.trim(); if (v) { state.debuffs.push(v); $('debuff-name').value = ''; saveSoon(); renderAll(); } });
    click('hotlist-add-item', function () { DCC.openHotlistPicker('item'); });
    click('hotlist-add-skill', function () { DCC.openHotlistPicker('skill'); });
    click('hotlist-add-spell', function () { DCC.openHotlistPicker('spell'); });
    click('btn-distribute', openDistribute);
    click('dist-cancel', function () { $('distribute-modal').hidden = true; });
    click('dist-apply', function () {
      var total = 0;
      R.STAT_KEYS.forEach(function (k) { total += distAlloc[k]; state.ownBase[k] += distAlloc[k]; });
      state.statPointsSpent += total;
      $('distribute-modal').hidden = true;
      saveSoon(); renderAll();
    });
    click('skill-pick', function () { openSkillPicker('skill'); });
    click('spell-pick', function () { openSkillPicker('spell'); });
    click('skill-levelup', function () { openLevelUp('skill', 0, 4); });
    click('spell-levelup', function () { openLevelUp('spell', 0, 4); });
    click('levelup-close', function () { closeLevelUp(); });
    // Floor-3 confirmation popup (?v=48). The selects are static
    // elements whose options are re-rendered, so one listener each is
    // enough; the confirm/dismiss buttons are in the lock allowlist.
    click('floor3-confirm', function () { floor3Confirm(); });
    click('floor3-dismiss', function () { floor3Dismiss(); });
    var f3r = $('floor3-race'); if (f3r) f3r.addEventListener('change', function () { if (f3) floor3Select('race', f3r.value); });
    var f3c = $('floor3-class'); if (f3c) f3c.addEventListener('change', function () { if (f3) floor3Select('class', f3c.value); });
    var f3d = $('floor3-dm'); if (f3d) f3d.addEventListener('change', function () { if (f3) floor3DmToggle(f3d.checked); });
    click('levelup-rollall', function () { rollAllLevelUp(); });
    click('item-pick', openItemPicker);
    click('skill-add', function () { openSkillCreate('skill'); });
    click('spell-add', function () { openSkillCreate('spell'); });
    click('skill-create-save', function () { createCustomSkill(); });
    click('skill-create-cancel', function () { $('skill-create-modal').hidden = true; });
    click('item-add', function () { openItemCreate(); });
    click('item-create-save', function () { createCustomItem(); });
    click('item-create-cancel', function () { $('item-create-modal').hidden = true; });
    click('item-create-bonus-add', function () { addCreateBonusRow(); });
    (function () { var k = $('item-create-kind'); if (k) k.addEventListener('change', syncItemCreateFields); })();
    (function () { var s = $('item-create-subtype'); if (s) s.addEventListener('change', syncItemCreateFields); })();
    (function () { var p = $('item-create-potionkind'); if (p) p.addEventListener('change', syncItemCreateFields); })();
    click('use-confirm-ok', function () { var fn = pendingUseConfirm; pendingUseConfirm = null; $('use-confirm-modal').hidden = true; if (fn) fn(); });
    click('use-confirm-cancel', function () { pendingUseConfirm = null; $('use-confirm-modal').hidden = true; });
    click('atk-add', function () {
      var name = $('atk-name').value.trim();
      if (!name) { alert('Give the attack a name first.'); return; }
      state.attacks.push({ id: uid(), name: name, toHitStat: $('atk-stat').value, damage: $('atk-damage').value, notes: $('atk-notes').value });
      $('atk-name').value = ''; $('atk-damage').value = ''; $('atk-notes').value = '';
      saveSoon(); renderAll();
    });
    var imp = $('import-file');
    if (imp) imp.addEventListener('change', function () { if (imp.files[0]) importFile(imp.files[0]); imp.value = ''; });
    var av = $('avatar-file');
    var avBox = $('avatar-box');
    if (av && avBox) {
      avBox.addEventListener('click', function () { av.click(); });
      avBox.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); av.click(); }
      });
    }
    if (av) av.addEventListener('change', function () {
      var f = av.files[0];
      if (!f) return;
      av.value = '';
      // ?v=47.9: accept images only (a file with no type at all is
      // allowed through and validated by the image decoder below).
      if (f.type && f.type.indexOf('image/') !== 0) {
        if (typeof showMsgToast === 'function') showMsgToast('That file is not an image. Choose an image file for your avatar.');
        else alert('That file is not an image. Choose an image file for your avatar.');
        return;
      }
      var rd = new FileReader();
      rd.onerror = function () {
        if (typeof showMsgToast === 'function') showMsgToast('Could not read that image. Try a different file.');
        else alert('Could not read that image. Try a different file.');
      };
      rd.onload = function () {
        var img = new Image();
        img.onerror = function () {
          if (typeof showMsgToast === 'function') showMsgToast('That image could not be opened. Try a different file.');
          else alert('That image could not be opened. Try a different file.');
        };
        img.onload = function () {
          var w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
          var maxSide = Math.max(w0, h0);
          // Already small enough and already a web-friendly format:
          // keep the original file as-is (no re-encode quality loss).
          if (maxSide <= 256 && (f.type === 'image/png' || f.type === 'image/jpeg')) {
            state.avatarUrl = rd.result; saveSoon(); renderAll(); return;
          }
          var scale = Math.min(1, 256 / maxSide);
          var w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
          var canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          // PNG keeps its format only if it actually uses transparency;
          // opaque images go to JPEG (~0.85), which is far smaller.
          var usePng = false;
          if (f.type === 'image/png') {
            try {
              var px = ctx.getImageData(0, 0, w, h).data;
              for (var i = 3; i < px.length; i += 4) { if (px[i] < 255) { usePng = true; break; } }
            } catch (e) { usePng = true; }
          }
          try {
            state.avatarUrl = usePng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
          } catch (e) {
            if (typeof showMsgToast === 'function') showMsgToast('That image could not be saved as an avatar. Try a different file.');
            else alert('That image could not be saved as an avatar. Try a different file.');
            return;
          }
          saveSoon(); renderAll();
        };
        img.src = rd.result;
      };
      rd.readAsDataURL(f);
    });
    click('avatar-remove', function () { state.avatarUrl = ''; saveSoon(); renderAll(); });
    var ps = $('picker-search');
    if (ps) ps.addEventListener('input', function () { if (pickerMode) renderPickerList(pickerMode.candidates); });
    document.querySelectorAll('.overlay').forEach(function (ov) {
      ov.addEventListener('click', function (e) {
        if (e.target === ov) {
          // Dismissing the Level Up popup by clicking outside it must
          // still run its on-close hook (?v=48: the floor-3 popup chain).
          if (ov.id === 'levelup-modal') closeLevelUp();
          else ov.hidden = true;
        }
      });
    });
    // A scrolling page detaches the floating grant suggestions from
    // their input; hide them (scrolling inside the list itself is fine).
    document.addEventListener('scroll', function (e) {
      if (grantSuggestCtx && !(e.target && e.target.closest && e.target.closest('#grant-suggest'))) hideGrantSuggest();
    }, true);
  }

  document.addEventListener('DOMContentLoaded', function () {
    var had = loadSaved();
    ensureUnarmed();
    bind();
    if (had) {
      if (state.activeTab) showTab(state.activeTab); else renderAll();
      // Keep any bonus-created cards consistent with current sources.
      syncGearGrants();
      syncFloorAttackRank();
      renderAll();
    } else {
      state.manaCurrent = 1;
      renderAll();
      $('gateway').hidden = false;
    }
  });
})();
