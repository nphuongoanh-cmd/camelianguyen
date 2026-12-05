// Papier Pivoine one-click polls: a Google Apps Script web app backed by the
// Google Sheet it is attached to. sondage.html sends votes here; the sheet
// holds the poll questions ("Polls" tab) and every vote ("Votes" tab).
// Setup steps are in README.md.

const POLLS_SHEET = 'Polls';
const VOTES_SHEET = 'Votes';
const MAX_OPTIONS = 8;
const MAX_TEXT = 2000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Columns are found by their header, so they can be in any order.
const POLL_COLUMNS = ['id', 'intro (above the question)', 'question'];
for (let i = 1; i <= MAX_OPTIONS; i++) POLL_COLUMNS.push('option ' + i);
POLL_COLUMNS.push('free-text option # (optional)', 'note (under the answers)', 'thank-you message', 'show results (yes/no)');
const VOTE_COLUMNS = ['date', 'poll', 'option #', 'answer', 'email', 'message', 'vote id'];

// Feedback forms (avis.html): one row per person and form, filled in as they answer.
const AVIS_SHEET = 'Avis';
const AVIS_FIELDS = ['prénom', 'carnet', 'note', 'avis', 'partage'];
const AVIS_COLUMNS = ['date', 'form', 'email'].concat(AVIS_FIELDS, ['vote id']);

const WELCOME = {
  'id': 'bienvenue',
  'intro (above the question)': 'Avant de te laisser, j’aimerais savoir une chose',
  'question': 'Qu’est-ce qui te pèse le plus en ce moment\u00a0?',
  'option 1': 'Ma tête ne s’arrête jamais vraiment',
  'option 2': 'Je rejoue les conversations le soir',
  'option 3': 'Je rentre vidée, sans toujours savoir pourquoi',
  'option 4': 'Je me parle plus durement qu’à une amie',
  'option 5': 'Je dis oui alors que je voudrais dire non',
  'option 6': 'Je me sens seule, même entourée',
  'option 7': 'Autre chose (je te raconte)',
  'free-text option # (optional)': 7,
  'note (under the answers)': 'Un clic suffit. Ou réponds-moi directement\u00a0: je lis tout.',
  'thank-you message': 'Merci, ça m’aide à t’écrire des lettres qui te ressemblent.',
  'show results (yes/no)': 'no',
};
const OLD_EXAMPLE_QUESTION = 'Qu’est-ce qui t’amène ici ?';

// Run from the Apps Script editor. Creates both tabs, or adds any missing
// columns to existing ones without touching what is already there. It also
// fills in the welcome poll, unless you have already changed its question.
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const polls = ss.getSheetByName(POLLS_SHEET) || ss.insertSheet(POLLS_SHEET);
  addMissingColumns_(polls, POLL_COLUMNS);
  // A short-lived version split votes into "Votes bienvenue" and "Votes mensuels":
  // bring the welcome votes back under their usual name.
  if (!ss.getSheetByName(VOTES_SHEET) && ss.getSheetByName('Votes bienvenue')) ss.getSheetByName('Votes bienvenue').setName(VOTES_SHEET);
  const votes = ss.getSheetByName(VOTES_SHEET) || ss.insertSheet(VOTES_SHEET);
  addMissingColumns_(votes, VOTE_COLUMNS);
  addMissingColumns_(ss.getSheetByName(AVIS_SHEET) || ss.insertSheet(AVIS_SHEET), AVIS_COLUMNS);

  const header = headerOf_(polls);
  const rows = polls.getDataRange().getDisplayValues();
  let r = rows.findIndex((row, i) => i > 0 && row[header['id']].trim() === WELCOME.id);
  if (r < 0) r = rows.length;
  else if (![WELCOME.question, OLD_EXAMPLE_QUESTION, ''].includes(rows[r][header['question']].trim())) return;
  Object.keys(WELCOME).forEach(name => polls.getRange(r + 1, header[name] + 1).setValue(WELCOME[name]));
}

function addMissingColumns_(sheet, names) {
  let header = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0] : [];
  const has = name => header.some(h => h.trim().toLowerCase() === name);
  names.forEach((name, i) => {
    if (has(name)) return;
    // Put a new option column right after the previous option, everything else at the end.
    const prev = /^option (\d+)$/.test(name) ? header.findIndex(h => h.trim().toLowerCase() === names[i - 1]) : -1;
    if (prev >= 0) {
      sheet.insertColumnAfter(prev + 1);
      sheet.getRange(1, prev + 2).setValue(name);
    } else {
      sheet.getRange(1, header.length + 1).setValue(name);
    }
    header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  });
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, header.length).setFontWeight('bold');
}

// { 'header name': column index (0-based) }
function headerOf_(sheet) {
  const header = {};
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0]
    .forEach((h, i) => { header[h.trim().toLowerCase()] = i; });
  return header;
}

// GET ?poll=<id>: the poll's question and options (no vote recorded).
function doGet(e) {
  const poll = findPoll_((e.parameter.poll || '').trim());
  if (!poll) return json_({ ok: false, error: 'unknown_poll' });
  if (!poll.showResults) return json_({ ok: true, poll: poll, results: null });
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(VOTES_SHEET);
  const col = headerOf_(sheet);
  const rows = sheet.getDataRange().getValues().map(row => ({ poll: row[col['poll']], n: row[col['option #']] }));
  return json_({ ok: true, poll: poll, results: tally_(poll, rows) });
}

// POST {poll, choice, email, vid, text}: records the vote. One vote per person
// per poll: voting again replaces the earlier answer. A person is their email,
// or, without a valid email (a forwarded email, a test send), the random vote
// id their browser tab sends. `text` is the free-text answer, when there is one.
function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad_request' }); }
  if (body.type === 'avis') return json_(saveAvis_(body));
  if (body.type === 'survey') return json_(saveSurvey_(body));

  const poll = findPoll_(String(body.poll || '').trim());
  if (!poll) return json_({ ok: false, error: 'unknown_poll' });
  const option = poll.options.find(o => o.n === Number(body.choice));
  if (!option) return json_({ ok: false, error: 'unknown_option' });
  const email = String(body.email || '').trim().toLowerCase();
  const validEmail = EMAIL_RE.test(email) && email.length <= 254 ? email : '';
  const vid = validEmail ? '' : String(body.vid || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT) : null;

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let results = null;
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(VOTES_SHEET);
    const col = headerOf_(sheet);
    const width = sheet.getLastColumn();
    // Read the votes once: to find this person's earlier vote, and to count.
    const values = sheet.getDataRange().getValues();
    const voteRows = values.map(row => ({ poll: row[col['poll']], n: row[col['option #']] }));
    let existing = -1;
    if (validEmail || vid) {
      for (let i = values.length - 1; i >= 1; i--) {
        const same = validEmail ? values[i][col['email']] === validEmail : values[i][col['vote id']] === vid;
        if (values[i][col['poll']] === poll.id && same) { existing = i; break; }
      }
    }
    // A message already sent is kept, even if the answer changes afterwards.
    const keep = existing > 0 ? values[existing][col['message']] : '';
    const row = new Array(width).fill('');
    if (existing > 0) values[existing].forEach((v, i) => { row[i] = v; });
    row[col['date']] = new Date();
    row[col['poll']] = poll.id;
    row[col['option #']] = option.n;
    row[col['answer']] = option.label;
    row[col['email']] = asText_(validEmail);
    row[col['message']] = asText_(text !== null ? text : keep);
    row[col['vote id']] = vid;

    if (existing > 0) {
      sheet.getRange(existing + 1, 1, 1, width).setValues([row]);
      voteRows[existing] = { poll: poll.id, n: option.n };
    } else {
      sheet.appendRow(row);
      voteRows.push({ poll: poll.id, n: option.n });
    }
    if (poll.showResults) results = tally_(poll, voteRows);
    SpreadsheetApp.flush(); // so the next vote, once it gets the lock, sees this one
  } finally {
    lock.releaseLock();
  }

  return json_({ ok: true, poll: poll, choice: option.n, results: results });
}

// Poll questions are kept in memory for a minute, so most votes skip reading
// the Polls tab. An edit to the Polls tab can take up to a minute to show.
function findPoll_(id) {
  if (!id) return null;
  const cache = CacheService.getScriptCache();
  const key = 'poll2:' + id;
  const cached = cache.get(key);
  if (cached) return JSON.parse(cached);
  const poll = readPoll_(id);
  if (poll) cache.put(key, JSON.stringify(poll), 60);
  return poll;
}

function readPoll_(id) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(POLLS_SHEET);
  const col = headerOf_(sheet);
  const cell = (row, name) => name in col ? String(row[col[name]] || '').trim() : '';
  const rows = sheet.getDataRange().getDisplayValues();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (cell(row, 'id') !== id) continue;
    const options = [];
    for (let i = 1; i <= MAX_OPTIONS; i++) {
      const label = cell(row, 'option ' + i);
      if (label) options.push({ n: i, label: label });
    }
    const freeText = Number(cell(row, 'free-text option # (optional)')) || null;
    return {
      id: id,
      intro: cell(row, 'intro (above the question)'),
      question: cell(row, 'question'),
      options: options,
      freeText: options.some(o => o.n === freeText) ? freeText : null,
      note: cell(row, 'note (under the answers)'),
      thanks: cell(row, 'thank-you message'),
      showResults: /^(yes|oui|y|true|1)$/i.test(cell(row, 'show results (yes/no)')),
    };
  }
  return null;
}

// rows: [{ poll, n }], the first one being the header.
function tally_(poll, rows) {
  const counts = {};
  poll.options.forEach(o => { counts[o.n] = 0; });
  let total = 0;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].poll === poll.id && rows[i].n in counts) { counts[rows[i].n]++; total++; }
  }
  return { counts: counts, total: total };
}

// POST {type: 'avis', form, email, vid, answers: {carnet, note, avis, partage, prénom}}:
// saves the answers sent, keeping the ones sent earlier by the same person
// for the same form (their email, or their tab's vote id without an email).
function saveAvis_(body) {
  const form = String(body.form || '').toLowerCase();
  if (!/^[a-z0-9-]{1,40}$/.test(form)) return { ok: false, error: 'unknown_form' };
  const email = String(body.email || '').trim().toLowerCase();
  const validEmail = EMAIL_RE.test(email) && email.length <= 254 ? email : '';
  const vid = validEmail ? '' : String(body.vid || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let sheet = ss.getSheetByName(AVIS_SHEET);
    if (!sheet) { sheet = ss.insertSheet(AVIS_SHEET); addMissingColumns_(sheet, AVIS_COLUMNS); }
    const col = headerOf_(sheet);
    const width = sheet.getLastColumn();
    const values = sheet.getDataRange().getValues();
    let existing = -1;
    if (validEmail || vid) {
      for (let i = values.length - 1; i >= 1; i--) {
        const same = validEmail ? values[i][col['email']] === validEmail : values[i][col['vote id']] === vid;
        if (values[i][col['form']] === form && same) { existing = i; break; }
      }
    }
    const row = existing > 0 ? values[existing].map(asText_) : new Array(width).fill('');
    row[col['date']] = new Date();
    row[col['form']] = form;
    row[col['email']] = asText_(validEmail);
    row[col['vote id']] = vid;
    AVIS_FIELDS.forEach(field => {
      const v = answers[field];
      if (v === undefined || v === null || !(field in col)) return;
      if (field === 'note') {
        const n = Number(v);
        if (n >= 1 && n <= 5 && Math.round(n) === n) row[col[field]] = n;
      } else {
        const text = String(v).trim().slice(0, MAX_TEXT);
        if (text) row[col[field]] = asText_(text);
      }
    });
    if (existing > 0) sheet.getRange(existing + 1, 1, 1, width).setValues([row]);
    else sheet.appendRow(row);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

// ---- Surveys: a click, then a few optional questions (sondage.html?p=<id>&c=<n>).
// Each survey has its own tab, named like the survey. One row per click, with
// the date and the answer; « Envoyer » fills in the rest of that row. No email,
// no name: a random id made by the page ties a click to its « Envoyer ».
// The codes must match the ones in data/merci.json.
const SURVEYS = {
  'decembre-2026': {
    title: 'Newsletter sur papier (lettre du 6 décembre 2026)',
    choices: { 1: 'Oui', 2: 'Peut-être', 3: 'Non' },
    fields: [
      { name: 'contenu', choix: [1], multi: true, label: '« Oui » : ce qu’elle aimerait trouver dans l’enveloppe', codes: {
        page: 'Une jolie page d’écriture à remplir', newsletter: 'Une jolie lettre de ma part, comme ma newsletter mais sur papier', papierlettres: 'Du papier à lettres', carte: 'Une carte à garder ou à offrir',
        carteecriture: 'Une carte d’écriture à tirer', marquepage: 'Un marque-page', autre: 'Autre chose' } },
      { name: 'contenu_autre', choix: [1], text: 200, label: '« Oui » : autre chose dans l’enveloppe' },
      { name: 'rythme', choix: [1], label: '« Oui » : rythme', codes: { saison: 'Une par saison (4 par an)', '2mois': 'Une tous les deux mois', mois: 'Une par mois' } },
      { name: 'prix', choix: [1], label: '« Oui » : prix, frais de port compris', codes: { '5-8': '5 à 8 €', '8-12': '8 à 12 €', '12-15': '12 à 15 €', '15+': 'Plus de 15 €' } },
      { name: 'raisons', choix: [2], multi: true, label: '« Peut-être » : ce qui lui donnerait envie', codes: {
        contenu: 'Savoir ce qu’il y aurait dans l’enveloppe', prix: 'Un prix qui me convient', arreter: 'Pouvoir arrêter quand je veux',
        rythme: 'Qu’elle n’arrive pas trop souvent', offrir: 'Pouvoir l’offrir à quelqu’un', autre: 'Autre chose' } },
      { name: 'raisons_autre', choix: [2], text: 200, label: '« Peut-être » : autre chose' },
      { name: 'changer', choix: [3], label: '« Non » : ce qui la ferait changer d’avis', codes: {
        rien: 'Rien, l’e-mail me va très bien', prix: 'Un prix plus doux', rythme: 'Qu’elle arrive moins souvent',
        essai: 'Pouvoir l’essayer une fois avant', autre: 'Autre chose' } },
      { name: 'changer_autre', choix: [3], text: 200, label: '« Non » : autre chose' },
      { name: 'mot', choix: [1, 2], text: MAX_TEXT, label: 'Mot libre' },
    ],
  },
};

function surveyColumns_(s) {
  return ['date', 'choix', 'envoyé'].concat(s.fields.map(f => f.name), ['vote id']);
}

// The survey's tab, created the first time it is needed. Answer columns are
// plain text, so Sheets never turns a code like 5-8 into a date.
function surveySheet_(id, s) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(id);
  if (!sheet) {
    sheet = ss.insertSheet(id);
    addMissingColumns_(sheet, surveyColumns_(s));
    const col = headerOf_(sheet);
    s.fields.concat([{ name: 'vote id' }]).forEach(f => sheet.getRange(1, col[f.name] + 1, sheet.getMaxRows(), 1).setNumberFormat('@'));
  }
  return sheet;
}

// POST {type: 'survey', survey, choix, vid, envoye, answers}: a click (without
// envoye) or « Envoyer » (envoye: true, with the answers given, maybe none).
function saveSurvey_(body) {
  const id = String(body.survey || '');
  const s = Object.prototype.hasOwnProperty.call(SURVEYS, id) ? SURVEYS[id] : null;
  if (!s) return { ok: false, error: 'unknown_poll' };
  const choix = Number(body.choix);
  if (!s.choices[choix]) return { ok: false, error: 'unknown_option' };
  const vid = String(body.vid || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  if (!vid) return { ok: false, error: 'bad_request' };
  const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};

  // Keep only known codes and the fields that belong to this answer.
  const clean = {};
  s.fields.forEach(f => {
    if (f.choix.indexOf(choix) < 0) return;
    const v = answers[f.name];
    if (f.text) {
      if (typeof v === 'string' && v.trim()) clean[f.name] = asText_(v.trim().slice(0, f.text));
    } else if (f.multi) {
      const picked = Array.isArray(v) ? v.map(String) : [];
      const codes = Object.keys(f.codes).filter(c => picked.indexOf(c) >= 0);
      if (codes.length) clean[f.name] = codes.join(', ');
    } else if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(f.codes, v)) {
      clean[f.name] = v;
    }
  });
  // A text in « Autre chose » means « autre » was chosen.
  s.fields.forEach(f => {
    const other = s.fields.find(g => g.name === f.name + '_autre');
    if (!f.codes || !other || !clean[other.name]) return;
    const list = clean[f.name] ? clean[f.name].split(', ') : [];
    if (list.indexOf('autre') < 0) clean[f.name] = f.multi ? list.concat('autre').join(', ') : (clean[f.name] || 'autre');
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = surveySheet_(id, s);
    const col = headerOf_(sheet);
    const width = sheet.getLastColumn();
    const values = sheet.getDataRange().getValues();
    let existing = -1;
    for (let i = values.length - 1; i >= 1; i--) if (values[i][col['vote id']] === vid) { existing = i; break; }
    const row = existing > 0 ? values[existing].slice() : new Array(width).fill('');
    if (existing < 0) row[col['date']] = new Date();
    row[col['choix']] = choix;
    row[col['vote id']] = vid;
    if (body.envoye === true) {
      row[col['envoyé']] = new Date();
      s.fields.forEach(f => { row[col[f.name]] = clean[f.name] || ''; });
    }
    if (existing > 0) sheet.getRange(existing + 1, 1, 1, width).setValues([row]);
    else sheet.appendRow(row);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

// A "Sondages" menu in the Sheet, to make a survey's summary.
function onOpen() {
  const menu = SpreadsheetApp.getUi().createMenu('Sondages');
  Object.keys(SURVEYS).forEach(id => menu.addItem('Résumé ' + id, 'resume_' + id.replace(/-/g, '_')));
  menu.addToUi();
}
function resume_decembre_2026() { writeSummary_('decembre-2026'); }

// Writes (or rewrites) the tab "<id> résumé": clicks per answer, the counts
// for each question, then every free text. Run it again for fresh numbers.
function writeSummary_(id) {
  const s = SURVEYS[id];
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const data = ss.getSheetByName(id);
  const col = data ? headerOf_(data) : {};
  const rows = data ? data.getDataRange().getValues().slice(1) : [];
  const sent = rows.filter(r => r[col['envoyé']] !== '' && r[col['envoyé']] !== null);
  const out = [];
  const add = (a, b, c) => out.push([a, b === undefined ? '' : b, c === undefined ? '' : c]);

  add(s.title);
  add('Mis à jour le ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy à HH:mm'));
  add('');
  add('Réponse dans l’e-mail', 'Clics', '« Envoyer »');
  Object.keys(s.choices).forEach(n => add(s.choices[n],
    rows.filter(r => Number(r[col['choix']]) === Number(n)).length,
    sent.filter(r => Number(r[col['choix']]) === Number(n)).length));
  add('Total', rows.length, sent.length);

  s.fields.filter(f => f.codes).forEach(f => {
    const who = sent.filter(r => f.choix.indexOf(Number(r[col['choix']])) >= 0);
    add('');
    add(f.label + (f.multi ? ' (plusieurs choix possibles)' : ''), 'Réponses', 'sur « Envoyer »');
    Object.keys(f.codes).forEach(code => add(f.codes[code] + ' [' + code + ']',
      who.filter(r => String(r[col[f.name]]).split(', ').indexOf(code) >= 0).length, who.length));
    add('Sans réponse', who.filter(r => String(r[col[f.name]]) === '').length, who.length);
  });

  add('');
  add('Textes libres', 'Réponse dans l’e-mail', 'Texte');
  s.fields.filter(f => f.text).forEach(f => sent.forEach(r => {
    const t = String(r[col[f.name]] || '');
    if (t) add(f.label, s.choices[Number(r[col['choix']])] || '', t);
  }));

  const name = id + ' résumé';
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  sheet.getRange(1, 1, out.length, 3).setValues(out.map(r => r.map(asText_))).setVerticalAlignment('top');
  sheet.getRange(3 + 1, 1, out.length - 3, 3).setWrap(true);
  sheet.setColumnWidth(1, 380); sheet.setColumnWidth(2, 150); sheet.setColumnWidth(3, 420);
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(13);
  out.forEach((r, i) => { if (/^(Réponse dans|Textes libres|« )/.test(r[0])) sheet.getRange(i + 1, 1, 1, 3).setFontWeight('bold'); });
  ss.setActiveSheet(sheet);
}

// Stops Sheets from reading what a subscriber typed as a formula.
function asText_(s) {
  return typeof s === 'string' && /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
