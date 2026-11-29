'use strict';
/* Exam Prep v2.2.1 Mobile UI (phone build; shares its logic with the desktop app's core.js). Uses Core for all logic. All text goes in via textContent (no innerHTML). */
(function () {
  const C = window.Core;
  const V1_KEY = 'examprep.db.v1'; // where version 1 kept its data (browser storage)
  const ML = window.MobileLogic;
  const MOBILE_VERSION = '2.2.1';
  const V2_KEY = 'examprep.db.v2'; // used only when there is no desktop file storage (tests, plain browser)
  const $ = (id) => document.getElementById(id);

  let db = C.createEmptyDb();
  let view = { name: 'home' };
  let attempt = null; // the attempt being taken (also lives in db.attempts)
  let timerHandle = null;
  let storageOk = true;
  let lastSaveError = false;
  let readOnly = false; // true when saved data could not be read or is from a newer app: nothing is written
  let saveTimer = null;

  // ---------- tiny DOM helper ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach((k) => {
        const v = props[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'disabled' || k === 'checked' || k === 'value') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    kids.flat(Infinity).forEach((c) => {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return el;
  }

  // ---------- storage ----------
  // Desktop app: window.ExamStore (file in the app data folder). Otherwise: browser localStorage.
  const adapter = window.ExamStore ? {
    kind: window.ExamStore.kind || 'file',
    load: () => window.ExamStore.loadSync(),
    save: (text) => window.ExamStore.saveSync(text),
    backupRaw: (name, text) => window.ExamStore.backupRawSync(name, text)
  } : {
    kind: 'browser',
    load: () => {
      try { const t = localStorage.getItem(V2_KEY); return t == null ? { status: 'empty', text: null } : { status: 'ok', text: t }; } catch (e) { return { status: 'empty', text: null }; }
    },
    save: (text) => { try { localStorage.setItem(V2_KEY, text); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
    backupRaw: (name, text) => { try { localStorage.setItem('examprep.backup.' + name + '.' + Date.now(), text); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } }
  };

  function readV1Text() {
    try { return localStorage.getItem(V1_KEY); } catch (e) { return null; }
  }

  function load() {
    const r = adapter.load();
    let loaded = null;
    if (r.status === 'ok' || r.status === 'recovered') {
      loaded = C.parseDbText(r.text);
      if (loaded.tooNew) {
        readOnly = true;
        db = C.createEmptyDb();
        toast('Your saved data was made by a newer version of Exam Prep. Nothing will be saved. Please use the newer app.');
        return;
      }
      if (loaded.corrupt) loaded = null; // fall through to the empty/corrupt handling below
    }
    if (loaded) {
      db = loaded.db;
      if (r.status === 'recovered') toast('Your main data file could not be read, so the latest automatic backup was loaded (' + (r.recoveredFrom || 'backup') + ').');
    } else if (r.status === 'corrupt' || r.status === 'ok' || r.status === 'recovered') {
      readOnly = true; // data exists but is unusable: never overwrite it silently
      db = C.createEmptyDb();
      toast('Saved data could not be read. Nothing will be saved until you choose "Start fresh" or restore a backup file.');
    } else {
      db = C.createEmptyDb();
      migrateFromV1();
    }
    if (readOnly) return;
    const seed = window.SEED || { profiles: [], sets: [] };
    const wasSeeded = db.seeded;
    C.seedDb(db, seed.profiles);
    if (!wasSeeded) seed.sets.forEach((x) => { if (db.profiles[x.examId]) C.addQuestionSet(db, x); });
    saveNow();
  }

  // First run of v2: bring over version 1 data once. The version 1 data itself is never changed or deleted.
  function migrateFromV1() {
    const v1 = readV1Text();
    if (!v1) return;
    const parsed = C.parseDbText(v1);
    if (parsed.corrupt || parsed.tooNew) { toast('Version 1 data was found but could not be read, so it was not moved. Use "Save backup file" in v1 and restore that file here.'); return; }
    adapter.backupRaw('v1-before-migration', v1);
    parsed.db.migratedFromV1 = { at: Date.now(), bytes: v1.length };
    const res = adapter.save(C.serializeDb(parsed.db));
    const check = res && res.ok ? adapter.load() : null;
    if (!check || !check.text || C.parseDbText(check.text).db.migratedFromV1 == null) {
      toast('Could not move your version 1 data into v2 (' + ((res && res.error) || 'check failed') + '). Your v1 data is untouched. Use "Save backup file" in v1 and restore that file here.');
      return;
    }
    db = parsed.db;
    toast('Your version 1 data was moved into v2. Version 1 was left untouched; use v2 from now on.');
  }

  // save() is cheap and can be called often: it writes soon after. saveNow() writes immediately.
  function save() {
    if (readOnly) return;
    if (saveTimer) return;
    saveTimer = setTimeout(saveNow, 400);
  }
  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (readOnly) return;
    const res = adapter.save(C.serializeDb(db));
    if (res && res.ok) { lastSaveError = false; storageOk = true; return; }
    storageOk = false;
    if (!lastSaveError) toast('Could not save your progress (' + ((res && res.error) || 'unknown error') + '). Save a backup file to be safe.');
    lastSaveError = true;
  }

  // ---------- small UI pieces ----------
  function toast(msg) {
    const t = h('div', { class: 'toast' }, msg);
    $('toastRoot').appendChild(t);
    setTimeout(() => t.remove(), 4500);
  }

  function modal(title, body, buttons) {
    return new Promise((resolve) => {
      const root = $('modalRoot');
      const close = (v) => { back.remove(); resolve(v); };
      const row = h('div', { class: 'row end' }, buttons.map((b) =>
        h('button', { class: b.kind || '', onclick: () => close(b.value) }, b.label)));
      const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true' },
        h('div', { class: 'modal' }, h('h2', { style: 'margin-top:0' }, title), body, row));
      back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(buttons[0] && buttons[0].value); });
      root.appendChild(back);
      const first = row.querySelector('button.primary') || row.querySelector('button');
      if (first) first.focus();
    });
  }

  const confirmBox = (title, text, yes, kind) =>
    modal(title, h('p', null, text), [{ label: 'Cancel', value: false }, { label: yes, value: true, kind: kind || 'primary' }]);

  // Small settings kept outside the main data (last backup time). IndexedDB when available, else localStorage.
  const META_LS = 'examprep.mobile.meta';
  function getMeta() {
    if (window.ExamStore && window.ExamStore.getMeta) return window.ExamStore.getMeta();
    try { return JSON.parse(localStorage.getItem(META_LS) || '{}') || {}; } catch (e) { return {}; }
  }
  function setMeta(patch) {
    if (window.ExamStore && window.ExamStore.setMeta) return window.ExamStore.setMeta(patch);
    try { localStorage.setItem(META_LS, JSON.stringify(Object.assign(getMeta(), patch))); } catch (e) { /* ignore */ }
  }
  const BACKUP_REMIND_MS = 14 * 24 * 3600 * 1000;
  function applyTextSize(id) { document.documentElement.setAttribute('data-textsize', ML.cleanTextSize(id)); }
  applyTextSize(getMeta().textSize);

  // Save a file. On a phone this opens the share sheet (Save to Files, AirDrop...); otherwise a normal download.
  // onDone(how) runs only when the file was really handed over ('shared' or 'downloaded').
  function download(filename, text, mime, onDone) {
    const anchor = () => { downloadViaLink(filename, text, mime); if (onDone) onDone('downloaded'); };
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    if (touch && typeof File === 'function' && navigator.share && navigator.canShare) {
      for (const type of [mime, 'text/plain']) {
        let file = null;
        try { file = new File([text], filename, { type }); } catch (e) { file = null; }
        if (file && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: filename }).then(() => { if (onDone) onDone('shared'); }).catch((e) => {
            if (e && e.name === 'AbortError') return; // the person closed the share sheet
            anchor();
          });
          return;
        }
      }
    }
    anchor();
  }
  function downloadViaLink(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const stamp = () => new Date().toISOString().slice(0, 10);
  const pctText = (p) => (p == null ? '-' : p.toFixed(p % 1 === 0 ? 0 : 1) + '%');
  const dateText = (ms) => new Date(ms).toLocaleString();
  const bar = (p) => h('div', { class: 'bar ' + (p == null ? '' : p < 50 ? 'low' : p >= 75 ? 'high' : '') }, h('i', { style: 'width:' + (p || 0) + '%' }));
  const examName = (id) => (db.profiles[id] ? db.profiles[id].name : id);

  // ---------- navigation ----------
  // Back button (Mobile 2.2.1). navStack holds the screens we came from. Going to a screen that is already in the stack
  // drops everything above it, so "Back to <exam>" buttons do not pile up screens. Home clears the stack.
  let navStack = [];
  const vkey = (v) => v.name + ':' + (v.examId || v.attemptId || '');
  function pushPrev(v) {
    if (!v || v.name === 'take' || v.name === 'home') return;
    if (navStack.length && vkey(navStack[navStack.length - 1]) === vkey(v)) navStack[navStack.length - 1] = v; else navStack.push(v);
    if (navStack.length > 20) navStack.shift();
  }
  function viewExists(v) {
    if (v.name === 'home') return true;
    if (v.name === 'results') return !!(db.attempts[v.attemptId] && db.profiles[db.attempts[v.attemptId].examId]);
    return !!db.profiles[v.examId];
  }
  function parentView(v) {
    if (v.name === 'results') { const a = db.attempts[v.attemptId]; return a && db.profiles[a.examId] ? { name: 'exam', examId: a.examId } : { name: 'home' }; }
    if (v.name === 'history') return db.profiles[v.examId] ? { name: 'exam', examId: v.examId } : { name: 'home' };
    return { name: 'home' };
  }
  function goBack() {
    if (view.name === 'home' || view.name === 'take') return;
    let target = null;
    if (!view.fresh) { while (navStack.length && !target) { const c = navStack.pop(); if (viewExists(c) && vkey(c) !== vkey(view)) target = c; } }
    if (!target) { target = parentView(view); navStack = []; }
    go(target, true);
  }
  function go(v, isBack) {
    stopTimer();
    if (attempt && attempt.status === 'in-progress') { C.tick(attempt, Date.now()); C.saveAttempt(db, attempt); saveNow(); }
    attempt = null;
    if (!isBack) {
      if (v.name === 'home') navStack = [];
      else {
        const at = navStack.findIndex((x) => vkey(x) === vkey(v));
        if (at >= 0) navStack.length = at; // going back to a screen we already passed: drop the ones above it
        else pushPrev(view);
      }
    }
    view = v;
    render();
  }

  function render(keepScroll) {
    const main = $('main');
    const top = main.scrollTop;
    main.replaceChildren();
    $('crumb').textContent = '';
    document.body.classList.toggle('taking', view.name === 'take'); // phone layout: a slimmer top bar while answering
    $('backBtn').hidden = !(view.name === 'exam' || view.name === 'results' || view.name === 'history');
    const fn = { home: renderHome, exam: renderExam, take: renderTake, results: renderResults, history: renderHistory }[view.name];
    if (readOnly) main.appendChild(readOnlyBanner());
    main.appendChild(fn());
    main.scrollTop = keepScroll ? top : 0;
    if (view.name === 'take') updateTimer();
  }

  // ---------- home ----------
  let featureResume = true; // the Resume card is shown the first time the home screen appears after the app opens
  function renderHome() {
    const root = h('div');
    root.appendChild(h('h1', null, 'Your exams'));
    const unfinished = C.inProgressAttempts(db).filter((a) => db.profiles[a.examId]);
    let featured = null;
    if (featureResume && unfinished.length) {
      featured = unfinished[0];
      const c = C.progressCounts(featured);
      root.appendChild(h('div', { class: 'card resumecard', id: 'resumeCard' },
        h('h3', { style: 'margin-top:0' }, 'Continue where you left off'),
        h('div', null, examName(featured.examId) + ' / ' + featured.setTitle),
        h('div', { class: 'small muted' }, featured.mode + ' mode. Question ' + (featured.currentIndex + 1) + ' of ' + c.total + ', ' + c.answered + ' answered.'),
        h('button', { class: 'primary big-btn', id: 'resumeBigBtn', onclick: () => resume(featured.id) }, 'Resume')));
    }
    featureResume = false;
    const lastBackup = getMeta().lastBackupAt;
    if (Object.keys(db.attempts).length && (!lastBackup || Date.now() - lastBackup > BACKUP_REMIND_MS)) {
      const days = lastBackup ? Math.floor((Date.now() - lastBackup) / 86400000) : 0;
      root.appendChild(h('div', { class: 'note', id: 'backupReminder' },
        h('div', null, lastBackup ? 'Your last backup was ' + days + ' days ago.' : 'You have results but no backup yet.'),
        h('div', { class: 'small' }, 'This phone keeps your data, and the browser can clear it. Save a backup file to Files.'),
        h('button', { class: 'primary', style: 'margin-top:6px', onclick: () => openData() }, 'Back up now')));
    }
    const ids = Object.keys(db.profiles);
    const inprog = C.inProgressAttempts(db).filter((a) => !featured || a.id !== featured.id);
    if (inprog.length) {
      const card = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Unfinished attempts'));
      inprog.forEach((a) => card.appendChild(h('div', { class: 'row between', style: 'margin:6px 0' },
        h('span', null, examName(a.examId) + ' / ' + a.setTitle + ' (' + a.mode + ', ' + C.progressCounts(a).answered + ' of ' + a.questions.length + ' answered)'),
        h('span', { class: 'row' },
          h('button', { class: 'primary', onclick: () => resume(a.id) }, 'Resume'),
          h('button', { class: 'danger', onclick: async () => { if (await confirmBox('Discard attempt?', 'This attempt will be deleted.', 'Discard', 'danger')) { C.deleteAttempt(db, a.id); save(); render(); } } }, 'Discard')))));
      root.appendChild(card);
    }
    if (!ids.length) root.appendChild(h('p', { class: 'muted' }, 'No exams yet. Use Import to add an exam profile.'));
    const grid = h('div', { class: 'grid' });
    ids.forEach((id) => {
      const p = db.profiles[id];
      const nSets = C.setsForExam(db, id).length;
      const nQ = C.setsForExam(db, id).reduce((n, s) => n + s.questions.length, 0);
      grid.appendChild(h('div', { class: 'card' },
        h('h3', { style: 'margin-top:0' }, p.name),
        h('div', { class: 'muted small' }, p.description || ''),
        h('div', { class: 'small', style: 'margin:8px 0' }, p.questionCount + ' questions, ' + p.timeLimitMinutes + ' min, pass ' + p.passPercent + '%'),
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, nSets + ' question set(s), ' + nQ + ' questions'),
        h('button', { class: 'primary', onclick: () => go({ name: 'exam', examId: id }) }, 'Open')));
    });
    root.appendChild(grid);
    return root;
  }

  function resume(id) {
    const a = db.attempts[id];
    if (!a || !db.profiles[a.examId]) return toast('That attempt cannot be opened.');
    C.restoreAttempt(a, Date.now());
    attempt = a;
    pushPrev(view);
    view = { name: 'take', idx: a.currentIndex };
    render();
    startTimer();
  }

  // ---------- exam page ----------
  function renderExam() {
    const p = db.profiles[view.examId];
    if (!p) return h('p', null, 'This exam no longer exists.');
    $('crumb').textContent = '/ ' + p.name;
    const root = h('div');
    root.appendChild(h('h1', null, p.name));
    if (p.description) root.appendChild(h('p', { class: 'muted' }, p.description));
    root.appendChild(h('div', { class: 'row small muted' },
      h('span', null, p.questionCount + ' questions'), h('span', null, p.timeLimitMinutes + ' minutes'), h('span', null, 'pass mark ' + p.passPercent + '%'),
      p.scaledScore ? h('span', null, 'scaled ' + p.scaledScore.min + ' to ' + p.scaledScore.max + ', pass ' + p.scaledScore.pass + ' (estimate only)') : null));
    root.appendChild(h('table', { style: 'margin:10px 0;max-width:520px' },
      h('thead', null, h('tr', null, h('th', null, 'Domain'), h('th', null, 'Weight'))),
      h('tbody', null, p.domains.map((d) => h('tr', null, h('td', null, d.name), h('td', null, d.weightPercent + '%'))))));

    const prefs = C.getExamPrefs(db, p.id);
    const prefBox = (key, label) => h('div', null, h('label', null, h('input', { type: 'checkbox', checked: !!prefs[key], onchange: (e) => { C.setExamPref(db, p.id, key, e.target.checked); save(); } }), ' ' + label));
    root.appendChild(h('div', { class: 'card' },
      prefBox('shuffleQuestions', 'Shuffle question order'),
      prefBox('shuffleOptions', 'Shuffle answer order (questions with "all of the above" style options keep their order)'),
      prefBox('pauseAllowed', 'Allow pause in exam mode'),
      prefBox('showStudyTimer', 'Show a timer in study mode (counts up)')));
    const kmCount = C.keepMissing(db, p.id, { minMisses: prefs.keepMissingMinMisses }).length;
    root.appendChild(h('div', { class: 'row', style: 'margin-bottom:6px' },
      h('button', { onclick: () => go({ name: 'history', examId: p.id, mode: 'all', setId: 'all' }) }, 'History and trends'),
      h('button', { disabled: !kmCount, onclick: () => go({ name: 'history', examId: p.id, mode: 'all', setId: 'all', focus: 'keep' }) }, 'Questions I keep missing (' + kmCount + ')'),
      h('button', { id: 'quick10Btn', class: 'primary', disabled: !C.topicSummary(db, p.id).total, onclick: () => openQuickTen(p) }, 'Quick 10'),
      h('button', { id: 'topicBtn', disabled: !C.topicSummary(db, p.id).total, onclick: () => openTopicStudy(p) }, 'Study by topic')));

    root.appendChild(h('h2', null, 'Question sets'));
    const sets = C.setsForExam(db, p.id);
    if (!sets.length) root.appendChild(h('p', { class: 'muted' }, 'No question sets yet. Ask an AI for a practice exam in the import format, then use Import.'));
    sets.forEach((s) => {
      const warn = s.questions.length !== p.questionCount;
      root.appendChild(h('div', { class: 'card' },
        h('div', { class: 'row between' },
          h('div', null, h('strong', null, s.title), h('div', { class: 'small muted' }, s.questions.length + ' questions' + (s.description ? ' - ' + s.description : '')),
            warn ? h('div', { class: 'small muted' }, 'Exam mode time is scaled to ' + Math.round(p.timeLimitMinutes * s.questions.length / p.questionCount) + ' min for ' + s.questions.length + ' questions.') : null),
          h('div', { class: 'row' },
            h('button', { class: 'primary', onclick: () => start(p, s, 'exam') }, 'Exam mode'),
            h('button', { onclick: () => start(p, s, 'study') }, 'Study mode'),
            h('button', { class: 'danger', onclick: async () => { if (await confirmBox('Delete question set?', 'Delete "' + s.title + '"? Past results stay.', 'Delete', 'danger')) { C.deleteSet(db, p.id, s.id); save(); render(); } } }, 'Delete')))));
    });

    root.appendChild(h('h2', null, 'History'));
    const past = C.attemptsForExam(db, p.id).filter((a) => a.status === 'finished');
    if (!past.length) root.appendChild(h('p', { class: 'muted' }, 'No finished attempts yet.'));
    else {
      const tb = h('tbody');
      past.forEach((a) => {
        const s = C.summarize(a, p);
        tb.appendChild(h('tr', null,
          h('td', null, dateText(a.startedAt)), h('td', null, a.setTitle), h('td', null, a.mode),
          h('td', null, pctText(s.percent) + ' (' + s.correctCount + '/' + s.total + ')'),
          h('td', null, h('span', { class: 'pill ' + (s.passed ? 'good' : 'bad') }, s.passed ? 'Pass' : 'Fail')),
          h('td', null, h('button', { onclick: () => go({ name: 'results', attemptId: a.id }) }, 'View'),
            ' ', h('button', { class: 'danger', onclick: async () => { if (await confirmBox('Delete this result?', 'It will be removed from history.', 'Delete', 'danger')) { C.deleteAttempt(db, a.id); save(); render(); } } }, 'Delete'))));
      });
      root.appendChild(h('table', null, h('thead', null, h('tr', null, ['Date', 'Set', 'Mode', 'Score', 'Result', ''].map((x) => h('th', null, x)))), tb));
    }
    root.appendChild(h('div', { style: 'margin-top:24px' },
      h('button', { class: 'danger', onclick: async () => { if (await confirmBox('Remove exam?', 'This deletes the exam, its question sets and all its attempts.', 'Remove everything', 'danger')) { C.deleteExam(db, p.id); save(); go({ name: 'home' }); } } }, 'Remove this exam')));
    return root;
  }

  // Quick 10 (Mobile 2.1.1): 10 study questions, weakest first.
  function openQuickTen(p) {
    const q = ML.quickTen(C, db, p.id);
    if (!q) return toast('No questions yet. Import a question set first.');
    modal('Quick 10', h('div', null, h('p', null, 'A short study run of ' + q.set.questions.length + ' questions: ' + ML.quickSummary(q.counts) + '.'), h('p', { class: 'small muted' }, 'Study mode shows the answer after each question. These runs are left out of your score trend.')),
      [{ label: 'Cancel', value: null }, { label: 'Start', value: 'go', kind: 'primary' }]).then((v) => {
      if (v !== 'go') return;
      start(p, q.set, 'study', { kind: 'quick', shuffleQuestions: false });
    });
  }

  // Study by topic (v2.1): pick a domain and/or topic (and optionally one set), then study those questions.
  function openTopicStudy(p) {
    let setId = 'all';
    const setSel = h('select', { 'aria-label': 'Question set' }, h('option', { value: 'all' }, 'All question sets'),
      C.setsForExam(db, p.id).map((s) => h('option', { value: s.id }, s.title)));
    const domSel = h('select', { 'aria-label': 'Domain' });
    const topicSel = h('select', { 'aria-label': 'Topic' });
    const countIn = h('input', { type: 'number', min: '1', value: '10', 'aria-label': 'How many questions', style: 'width:80px' });
    const weakest = h('input', { type: 'checkbox', checked: true });
    const info = h('p', { class: 'muted small' });
    let sum = C.topicSummary(db, p.id);
    const matching = () => {
      const topic = topicSel.value, domain = domSel.value;
      const set = C.buildTopicSet(db, p.id, { setId, domain, topic });
      return set.questions.length;
    };
    const refresh = () => {
      setId = setSel.value;
      sum = C.topicSummary(db, p.id, setId);
      const dom = domSel.value || 'all';
      domSel.replaceChildren(h('option', { value: 'all' }, 'All domains (' + sum.total + ')'), ...sum.domains.filter((d) => d.count).map((d) => h('option', { value: d.id }, d.name + ' (' + d.count + ')')));
      domSel.value = Array.from(domSel.options).some((o) => o.value === dom) ? dom : 'all';
      const topics = sum.topics.filter((t) => domSel.value === 'all' || t.domains[domSel.value]);
      const prev = topicSel.value;
      topicSel.replaceChildren(h('option', { value: 'all' }, 'All topics'), ...topics.map((t) => h('option', { value: t.key }, t.topic + ' (' + (domSel.value === 'all' ? t.count : t.domains[domSel.value]) + ')')));
      topicSel.value = Array.from(topicSel.options).some((o) => o.value === prev) ? prev : 'all';
      const n = matching();
      countIn.max = String(n);
      if (Number(countIn.value) > n) countIn.value = String(n);
      info.textContent = n + ' question' + (n === 1 ? '' : 's') + ' match. Study mode shows the answer and explanation after each question.';
    };
    setSel.addEventListener('change', refresh);
    domSel.addEventListener('change', refresh);
    topicSel.addEventListener('change', refresh);
    refresh();
    const body = h('div', null,
      h('div', { class: 'row' }, h('label', null, 'Set ', setSel)), h('div', { class: 'row' }, h('label', null, 'Domain ', domSel)), h('div', { class: 'row' }, h('label', null, 'Topic ', topicSel)),
      h('div', { class: 'row' }, h('label', null, 'How many ', countIn)),
      h('div', null, h('label', null, weakest, ' Weakest first (most recently missed first, never-asked questions last). Unchecked: use my shuffle setting.')),
      info);
    modal('Study by topic', body, [{ label: 'Cancel', value: null }, { label: 'Start study mode', value: 'go', kind: 'primary' }]).then((v) => {
      if (v !== 'go') return;
      const n = matching();
      if (!n) return toast('No questions match.');
      const set = C.buildTopicSet(db, p.id, { setId, domain: domSel.value, topic: topicSel.value, count: countIn.value, weakestFirst: weakest.checked });
      const extra = { kind: 'topic' };
      if (weakest.checked) extra.shuffleQuestions = false;
      start(p, set, 'study', extra);
    });
  }

  function start(profile, set, mode, extra) {
    const pr = C.getExamPrefs(db, profile.id);
    const opts = Object.assign({ profile, set, mode, now: Date.now(), pauseAllowed: !!pr.pauseAllowed, showTimer: !!pr.showStudyTimer, shuffleQuestions: !!pr.shuffleQuestions, shuffleOptions: !!pr.shuffleOptions }, extra || {});
    try { attempt = C.createAttempt(opts); } catch (e) { return toast(e.message); }
    C.saveAttempt(db, attempt);
    save();
    pushPrev(view);
    view = { name: 'take' };
    render();
    startTimer();
  }

  // ---------- timer ----------
  function startTimer() {
    stopTimer();
    timerHandle = setInterval(onTick, 500);
  }
  function stopTimer() {
    if (timerHandle) clearInterval(timerHandle);
    timerHandle = null;
  }
  let lastSaved = 0;
  function onTick() {
    if (!attempt || attempt.status !== 'in-progress') return stopTimer();
    const now = Date.now();
    if (C.isExpired(attempt, now)) return finish(true);
    updateTimer();
    if (now - lastSaved > 5000) { C.tick(attempt, now); C.saveAttempt(db, attempt); save(); lastSaved = now; }
  }
  function updateTimer() {
    const el = $('timerText');
    if (!el || !attempt) return;
    const now = Date.now();
    const rem = C.remainingMs(attempt, now);
    if (attempt.mode === 'exam') {
      el.textContent = C.formatDuration(rem);
      el.classList.toggle('low', rem < 5 * 60000);
    } else if (attempt.showTimer) el.textContent = C.formatDuration(C.activeMs(attempt, now));
  }

  // ---------- taking ----------
  function renderTake() {
    const a = attempt;
    const p = db.profiles[a.examId];
    $('crumb').textContent = '/ ' + p.name + ' / ' + a.setTitle + ' (' + a.mode + ' mode)';
    const q = C.currentQuestion(a);
    const n = q.selectCount || q.correct.length;
    const checked = !!a.checked[q.id];
    const sel = a.answers[q.id] || [];
    const c = C.progressCounts(a);
    const paused = !a.clock.running;
    const root = h('div');

    const head = h('div', { class: 'take-head' },
      (a.mode === 'exam' || a.showTimer) ? h('span', { id: 'timerText', class: 'timer', 'aria-label': 'time' }, '') : null,
      h('span', { class: 'muted' }, 'Question ' + (a.currentIndex + 1) + ' of ' + c.total),
      h('span', { class: 'pill' }, c.answered + ' answered'),
      h('span', { class: 'pill ' + (c.unanswered ? 'warn' : 'good') }, c.unanswered + ' unanswered'),
      h('span', { class: 'pill' }, c.flagged + ' flagged'),
      h('span', { style: 'flex:1' }),
      a.pauseAllowed ? h('button', { onclick: doPause }, 'Pause') : null,
      h('button', { class: 'primary', onclick: () => finishFlow() }, 'Finish'));
    root.appendChild(head);

    const left = h('div', { class: 'card' });
    left.appendChild(h('div', { class: 'row small muted' }, h('span', null, (p.domains.find((d) => d.id === q.domain) || { name: q.domain }).name), q.topic ? h('span', null, '/ ' + q.topic) : null));
    left.appendChild(h('div', { class: 'qtext' }, q.text));
    if (n > 1) left.appendChild(h('div', { class: 'note' }, 'Select ' + n + ' answers.'));
    q.options.forEach((o, i) => {
      let cls = 'opt';
      if (sel.includes(o.id)) cls += ' sel';
      if (checked) {
        if (q.correct.includes(o.id)) cls = 'opt good';
        else if (sel.includes(o.id)) cls = 'opt bad';
      }
      left.appendChild(h('button', { class: cls, disabled: checked, 'aria-pressed': sel.includes(o.id) ? 'true' : 'false', onclick: () => pick(q, o.id) },
        h('span', { class: 'key' }, C.optionLabel(i) + '.'), h('span', null, o.text)));
    });
    if (checked) {
      const g = C.gradeQuestion(q, sel);
      left.appendChild(h('div', { class: 'note', style: g.correct ? 'background:var(--good-bg);color:var(--good)' : 'background:var(--bad-bg);color:var(--bad)' },
        g.correct ? 'Correct.' : 'Incorrect. Correct answer: ' + C.correctLabels(q).join(', ') + '.'));
      left.appendChild(explainBlock(q));
    }
    const nav = h('div', { class: 'row takenav', style: 'margin-top:14px' },
      h('button', { disabled: a.currentIndex === 0, onclick: () => move(-1) }, 'Previous'),
      h('button', { disabled: a.currentIndex === c.total - 1, onclick: () => move(1) }, 'Next'),
      h('button', { onclick: () => { C.toggleFlag(a, q); persist(); render(true); startTimerKeep(); } }, a.flagged[q.id] ? 'Unflag' : 'Flag'),
      !checked ? h('button', { onclick: () => { C.clearAnswer(a, q); persist(); render(true); startTimerKeep(); } }, 'Clear answer') : null,
      a.mode === 'study' && !checked ? h('button', { class: 'primary', disabled: !sel.length, onclick: () => { C.checkQuestion(a, q); persist(); render(true); startTimerKeep(); } }, 'Check answer') : null);
    left.appendChild(nav);

    const right = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Questions'));
    const grid = h('div', { class: 'navgrid' });
    a.questions.forEach((qq, i) => {
      let cls = '';
      if (i === a.currentIndex) cls += ' cur';
      if (a.answers[qq.id] && a.answers[qq.id].length) cls += ' ans';
      if (a.flagged[qq.id]) cls += ' flg';
      grid.appendChild(h('button', { class: cls.trim(), 'aria-label': 'Go to question ' + (i + 1), onclick: () => jump(i) }, String(i + 1)));
    });
    right.appendChild(grid);
    right.appendChild(h('div', { class: 'small muted legend', style: 'margin-top:10px' }, 'Blue = answered. Flag mark = flagged.'));
    right.appendChild(h('div', { class: 'small muted', id: 'countsLine', style: 'margin-top:6px' }, c.answered + ' answered, ' + c.unanswered + ' unanswered, ' + c.flagged + ' flagged.'));
    
    root.appendChild(h('div', { class: 'take' }, left, right));

    if (paused) {
      root.appendChild(h('div', { class: 'overlay', id: 'pauseOverlay' }, h('div', { class: 'card', style: 'text-align:center;min-width:300px' },
        h('h2', { style: 'margin-top:0' }, a.clock.pausedMs > 0 || a.pauseAllowed ? 'Paused' : 'Ready to continue'),
        h('p', { class: 'muted' }, 'The clock is stopped. Questions are hidden while paused.'),
        h('button', { class: 'primary', id: 'resumeBtn', onclick: doResume }, 'Continue'))));
      setTimeout(() => { const b = $('resumeBtn'); if (b) b.focus(); }, 0);
    }
    return root;
  }

  // keep the interval running after a re-render (render does not stop it, so this is a no-op guard)
  function startTimerKeep() { if (!timerHandle && attempt && attempt.status === 'in-progress') startTimer(); }

  function explainBlock(q) {
    const box = h('div');
    if (q.explanation) box.appendChild(h('div', { class: 'explain' }, q.explanation));
    if (q.optionNotes) {
      const items = [];
      q.options.forEach((o, oi) => {
        if (q.optionNotes[o.id]) items.push(h('li', null, h('strong', null, C.optionLabel(oi) + '. ' + (o.text.length > 60 ? o.text.slice(0, 60) + '...' : o.text) + ': '), q.optionNotes[o.id]));
      });
      if (items.length) box.appendChild(h('ul', { class: 'small' }, items));
    }
    return box;
  }

  function persist() { if (attempt) { C.tick(attempt, Date.now()); C.saveAttempt(db, attempt); save(); } }
  function pick(q, id) {
    if (!attempt.clock.running) return;
    C.toggleOption(attempt, q, id);
    persist();
    render(true);
  }
  function move(d) { if (!attempt.clock.running) return; C.goTo(attempt, attempt.currentIndex + d); persist(); render(); }
  function jump(i) { if (!attempt.clock.running) return; C.goTo(attempt, i); persist(); render(); }
  function doPause() { if (C.pauseAttempt(attempt, Date.now())) { persist(); render(true); } }
  function doResume() { if (C.resumeAttempt(attempt, Date.now())) { persist(); render(true); startTimerKeep(); } }

  async function finishFlow() {
    if (!attempt.clock.running) return;
    const c = C.progressCounts(attempt);
    const wasRunning = true;
    const body = h('div', null,
      h('p', null, 'You answered ' + c.answered + ' of ' + c.total + ' questions.'),
      c.unanswered ? h('p', { class: 'note' }, c.unanswered + ' question(s) are unanswered.') : null,
      c.flagged ? h('p', { class: 'note' }, c.flagged + ' question(s) are flagged for review.') : null,
      h('p', null, attempt.mode === 'exam' ? 'You cannot change answers after finishing.' : 'Finish and see your results?'));
    const ok = await modal('Finish attempt?', body, [{ label: 'Keep working', value: false }, { label: 'Finish and see results', value: true, kind: 'primary' }]);
    if (ok && wasRunning && attempt && attempt.status === 'in-progress') finish(false);
  }

  function finish(timedOut) {
    if (!attempt || attempt.status !== 'in-progress') return;
    stopTimer();
    C.finishAttempt(attempt, Date.now(), timedOut);
    C.saveAttempt(db, attempt);
    saveNow();
    const id = attempt.id;
    attempt = null;
    document.querySelectorAll('.modal-back').forEach((m) => m.remove());
    view = { name: 'results', attemptId: id, filter: 'all', fresh: true }; // fresh: Back goes to the exam page, not into the attempt
    render();
    if (timedOut) toast('Time is up. Your attempt was submitted.');
  }

  // ---------- results ----------
  function renderResults() {
    const a = db.attempts[view.attemptId];
    if (!a) return h('p', null, 'This result no longer exists.');
    const p = db.profiles[a.examId];
    if (!p) return h('p', null, 'The exam for this result was removed.');
    $('crumb').textContent = '/ ' + p.name + ' / results';
    const s = C.summarize(a, p);
    const root = h('div');
    root.appendChild(h('div', { class: 'row between' }, h('h1', null, 'Results'),
      h('button', { onclick: () => go({ name: 'exam', examId: p.id }) }, 'Back to ' + p.name)));
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row', style: 'gap:30px' },
        h('div', null, h('div', { class: 'big' }, pctText(s.percent)), h('div', { class: 'muted small' }, s.correctCount + ' of ' + s.total + ' correct')),
        h('div', null, h('span', { class: 'pill ' + (s.passed ? 'good' : 'bad'), style: 'font-size:16px;padding:3px 14px' }, s.passed ? 'PASS' : 'FAIL'), h('div', { class: 'muted small' }, 'pass mark ' + p.passPercent + '%')),
        s.scaledEstimate != null ? h('div', null, h('div', { class: 'big' }, '~' + s.scaledEstimate), h('div', { class: 'muted small' }, 'estimated scaled score (' + p.scaledScore.min + '-' + p.scaledScore.max + ', pass ' + p.scaledScore.pass + '). An estimate only; the real exam scales differently.')) : null),
      h('div', { class: 'small muted', style: 'margin-top:10px' },
        'Mode: ' + a.mode + '. Time used: ' + C.formatDuration(s.timeUsedMs) + (a.limitMs ? ' of ' + C.formatDuration(a.limitMs) : '') +
        '. Paused: ' + C.formatDuration(s.pausedMs) + '. ' + s.unansweredCount + ' unanswered, ' + s.flaggedCount + ' flagged.' + (s.timedOut ? ' Submitted automatically when time ran out.' : '') +
        (a.shuffle && (a.shuffle.questions || a.shuffle.options) ? ' Order was shuffled (' + [a.shuffle.questions ? 'questions' : null, a.shuffle.options ? 'answers' : null].filter(Boolean).join(' and ') + ').' : '') +
        (a.kind === 'retake' ? ' This was a retake of missed questions.' : a.kind === 'keep-missing' ? ' This was a run of questions you keep missing.' : ''))));

    const dTable = h('table', null, h('thead', null, h('tr', null, ['Domain', 'Weight', 'Score', ''].map((x) => h('th', null, x)))),
      h('tbody', null, s.perDomain.map((d) => h('tr', null, h('td', null, d.name), h('td', null, d.weightPercent == null ? '-' : d.weightPercent + '%'),
        h('td', null, d.total ? d.correct + '/' + d.total + ' (' + pctText(d.percent) + ')' : 'no questions'), h('td', { style: 'width:160px' }, d.total ? bar(d.percent) : null)))));
    root.appendChild(h('h2', null, 'By domain')); root.appendChild(h('div', { class: 'card' }, dTable));
    const tTable = h('table', null, h('thead', null, h('tr', null, ['Topic (weakest first)', 'Score', ''].map((x) => h('th', null, x)))),
      h('tbody', null, s.perTopic.map((t) => h('tr', null, h('td', null, t.topic), h('td', null, t.correct + '/' + t.total + ' (' + pctText(t.percent) + ')'), h('td', { style: 'width:160px' }, bar(t.percent))))));
    root.appendChild(h('h2', null, 'By topic')); root.appendChild(h('div', { class: 'card' }, tTable));

    const missed = C.missedQuestionIds(s);
    root.appendChild(h('div', { class: 'row', style: 'margin:14px 0' },
      h('button', { class: 'primary', disabled: !missed.length, onclick: () => retake(a, p, missed) }, 'Retake missed questions (' + missed.length + ')'),
      h('button', { disabled: !missed.length, onclick: () => download('missed-' + p.id + '-' + stamp() + '.md', C.exportMissedMarkdown(a, p, Date.now()), 'text/markdown') }, 'Export missed questions'),
      h('button', { onclick: () => download('result-' + p.id + '-' + stamp() + '.json', JSON.stringify({ exam: p.id, set: a.setId, mode: a.mode, startedAt: new Date(a.startedAt).toISOString(), summary: Object.assign({}, s, { items: undefined }) }, null, 2), 'application/json') }, 'Export result summary')));

    const filter = view.filter || 'all';
    const sel = h('select', { 'aria-label': 'Filter', onchange: (e) => { view.filter = e.target.value; render(true); } },
      [['all', 'All questions'], ['missed', 'Missed (wrong + unanswered)'], ['incorrect', 'Wrong only'], ['unanswered', 'Unanswered'], ['flagged', 'Flagged']].map(([v, t]) => h('option', { value: v, selected: v === filter }, t)));
    sel.value = filter;
    root.appendChild(h('h2', null, 'Review'));
    root.appendChild(h('div', { class: 'row', style: 'margin-bottom:10px' }, sel));
    const items = C.filterItems(s.items, filter);
    if (!items.length) root.appendChild(h('p', { class: 'muted' }, 'Nothing in this filter.'));
    items.forEach((it) => {
      const q = a.questions[it.index];
      const card = h('div', { class: 'card' },
        h('div', { class: 'row' }, h('strong', null, 'Question ' + (it.index + 1)),
          h('span', { class: 'pill ' + (it.status === 'correct' ? 'good' : it.status === 'incorrect' ? 'bad' : 'warn') }, it.status),
          it.flagged ? h('span', { class: 'pill' }, 'flagged') : null,
          h('span', { class: 'muted small' }, (p.domains.find((d) => d.id === q.domain) || { name: q.domain }).name + (q.topic ? ' / ' + q.topic : ''))),
        h('div', { class: 'qtext' }, q.text));
      q.options.forEach((o, oi) => {
        const isC = q.correct.includes(o.id);
        const isS = it.selected.includes(o.id);
        card.appendChild(h('div', { class: 'opt ' + (isC ? 'good' : isS ? 'bad' : '') },
          h('span', { class: 'key' }, C.optionLabel(oi) + '.'), h('span', null, o.text + (isS ? '   (your answer)' : '') + (isC ? '   (correct)' : ''))));
      });
      card.appendChild(explainBlock(q));
      root.appendChild(card);
    });
    return root;
  }

  function retake(a, p, ids) {
    const set = { id: a.setId, title: a.setTitle + ' (missed)', questions: a.questions };
    start(p, set, a.mode, { questionIds: ids, retakeOf: a.id });
  }

  // ---------- banner ----------
  function readOnlyBanner() {
    return h('div', { class: 'card', style: 'border-color:var(--bad)' },
      h('strong', null, 'Saving is off.'), h('p', null, 'Your saved data could not be read (or was made by a newer app), so Exam Prep will not write over it. You can restore a backup file, or start fresh (this replaces the unreadable data).'),
      h('div', { class: 'row' },
        h('button', { onclick: openImport }, 'Restore from backup file...'),
        h('button', { class: 'danger', onclick: async () => {
          if (!(await confirmBox('Start fresh?', 'This replaces the saved data that could not be read. Automatic snapshots on this device are not deleted.', 'Start fresh', 'danger'))) return;
          readOnly = false; db = C.createEmptyDb(); C.seedDb(db, (window.SEED || { profiles: [] }).profiles);
          ((window.SEED || { sets: [] }).sets).forEach((x) => { if (db.profiles[x.examId]) C.addQuestionSet(db, x); });
          saveNow(); go({ name: 'home' });
        } }, 'Start fresh')));
  }

  // ---------- charts (plain SVG) ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, String(attrs[k])));
    kids.forEach((k) => { if (k != null) el.appendChild(typeof k === 'string' ? document.createTextNode(k) : k); });
    return el;
  }

  function scoreChart(points, passPercent) {
    const W = 680, H = 250, L = 40, R = 14, T = 14, B = 30;
    const y = (v) => T + (1 - v / 100) * (H - T - B);
    const x = (i) => (points.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1));
    const svg = svgEl('svg', { class: 'chart', viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img' });
    svg.appendChild(svgEl('title', {}, 'Score by attempt, oldest to newest. ' + points.map((p) => p.percent.toFixed(0) + '%').join(', ') + '. Pass mark ' + passPercent + '%.'));
    [0, 25, 50, 75, 100].forEach((v) => {
      svg.appendChild(svgEl('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      svg.appendChild(svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v + '%'));
    });
    svg.appendChild(svgEl('line', { class: 'passline', x1: L, x2: W - R, y1: y(passPercent), y2: y(passPercent) }));
    svg.appendChild(svgEl('text', { class: 'passlabel', x: W - R, y: y(passPercent) - 4, 'text-anchor': 'end' }, 'pass ' + passPercent + '%'));
    if (points.length > 1) svg.appendChild(svgEl('polyline', { class: 'line', points: points.map((p, i) => x(i) + ',' + y(p.percent)).join(' ') }));
    points.forEach((p, i) => {
      svg.appendChild(svgEl('circle', { class: 'pt ' + (p.passed ? 'good' : 'bad'), cx: x(i), cy: y(p.percent), r: 5 },
        svgEl('title', {}, dateText(p.startedAt) + ' - ' + p.setTitle + ' (' + p.mode + '): ' + p.percent.toFixed(1) + '%')));
      if (points.length <= 14 || i % Math.ceil(points.length / 14) === 0) svg.appendChild(svgEl('text', { x: x(i), y: H - 10, 'text-anchor': 'middle' }, String(i + 1)));
    });
    return svg;
  }

  function sparkline(series) {
    const W = 120, Hh = 28;
    const vals = series.filter((v) => v != null);
    const svg = svgEl('svg', { class: 'spark', viewBox: '0 0 ' + W + ' ' + Hh, width: W, height: Hh, role: 'img' },
      svgEl('title', {}, vals.length ? 'Trend: ' + vals.map((v) => v.toFixed(0) + '%').join(', ') : 'No data'));
    const n = series.length;
    const x = (i) => (n === 1 ? W / 2 : 3 + (i * (W - 6)) / (n - 1));
    const y = (v) => 3 + (1 - v / 100) * (Hh - 6);
    let seg = [];
    const flush = () => { if (seg.length > 1) svg.appendChild(svgEl('polyline', { class: 'line', points: seg.join(' ') })); seg = []; };
    series.forEach((v, i) => { if (v == null) flush(); else seg.push(x(i) + ',' + y(v)); });
    flush();
    for (let i = n - 1; i >= 0; i--) if (series[i] != null) { svg.appendChild(svgEl('circle', { class: 'pt', cx: x(i), cy: y(series[i]), r: 3 })); break; }
    return svg;
  }

  // ---------- history and trends ----------
  function renderHistory() {
    const p = db.profiles[view.examId];
    if (!p) return h('p', null, 'This exam no longer exists.');
    $('crumb').textContent = '/ ' + p.name + ' / history';
    const prefs = C.getExamPrefs(db, p.id);
    const root = h('div');
    root.appendChild(h('div', { class: 'row between' }, h('h1', null, 'History and trends'),
      h('button', { onclick: () => go({ name: 'exam', examId: p.id }) }, 'Back to ' + p.name)));

    const finished = C.attemptsForExam(db, p.id).filter((a) => a.status === 'finished' && (a.kind || (a.retakeOf ? 'retake' : 'normal')) === 'normal');
    const setMap = {};
    finished.forEach((a) => { setMap[a.setId] = a.setTitle; });
    const modeSel = h('select', { 'aria-label': 'Mode', onchange: (e) => { view.mode = e.target.value; render(true); } },
      [['all', 'All modes'], ['exam', 'Exam mode only'], ['study', 'Study mode only']].map(([v, t]) => h('option', { value: v }, t)));
    modeSel.value = view.mode || 'all';
    const setSel = h('select', { 'aria-label': 'Question set', onchange: (e) => { view.setId = e.target.value; render(true); } },
      [h('option', { value: 'all' }, 'All question sets')].concat(Object.keys(setMap).map((id) => h('option', { value: id }, setMap[id]))));
    setSel.value = setMap[view.setId] ? view.setId : 'all';
    if (setSel.value === 'all') view.setId = 'all';
    root.appendChild(h('div', { class: 'row', style: 'margin:8px 0' }, modeSel, setSel,
      h('span', { class: 'muted small' }, 'Scores count full attempts only. Retakes of missed questions and "keep missing" runs are left out so they do not inflate your trend.')));

    const st = C.historyStats(db, p.id, { mode: view.mode || 'all', setId: view.setId || 'all' });
    const tile = (label, value) => h('div', { class: 'card tile' }, h('div', { class: 'muted small' }, label), h('div', { class: 'big', style: 'font-size:24px' }, value));
    root.appendChild(h('div', { class: 'tiles' },
      tile('Attempts', String(st.count)),
      tile('Latest', st.count ? pctText(st.latestPercent) : '-'),
      tile('Average', st.count ? pctText(st.averagePercent) : '-'),
      tile('Best', st.count ? pctText(st.bestPercent) : '-'),
      tile('Passed', st.count ? st.passCount + ' of ' + st.count : '-'),
      tile('Avg time used', st.count ? C.formatDuration(st.averageTimeMs) : '-')));

    root.appendChild(h('h2', null, 'Score over time'));
    if (!st.count) root.appendChild(h('p', { class: 'muted' }, 'No finished attempts match these filters yet.'));
    else {
      root.appendChild(h('div', { class: 'card' }, scoreChart(st.points, p.passPercent), h('div', { class: 'small muted' }, 'Numbers along the bottom are attempt numbers (oldest first). Green dot = pass, red = below the pass mark.')));
      const tb = h('tbody');
      st.points.slice().reverse().forEach((pt, i) => tb.appendChild(h('tr', null,
        h('td', null, String(st.points.length - i)), h('td', null, dateText(pt.startedAt)), h('td', null, pt.setTitle), h('td', null, pt.mode),
        h('td', null, pctText(pt.percent) + ' (' + pt.correct + '/' + pt.total + ')'), h('td', null, pt.scaled != null ? '~' + pt.scaled : '-'),
        h('td', null, C.formatDuration(pt.timeUsedMs)), h('td', null, h('button', { onclick: () => go({ name: 'results', attemptId: pt.id }) }, 'View')))));
      root.appendChild(h('table', null, h('thead', null, h('tr', null, ['#', 'Date', 'Set', 'Mode', 'Score', 'Est. scaled', 'Time', ''].map((x) => h('th', null, x)))), tb));

      root.appendChild(h('h2', null, 'Domains'));
      root.appendChild(h('div', { class: 'card' }, h('table', null,
        h('thead', null, h('tr', null, ['Domain', 'Weight', 'Latest', 'Average', 'Trend'].map((x) => h('th', null, x)))),
        h('tbody', null, st.domains.map((d) => {
          const vals = d.series.filter((v) => v != null);
          const w = p.domains.find((x) => x.id === d.id).weightPercent;
          return h('tr', null, h('td', null, d.name), h('td', null, w + '%'),
            h('td', null, vals.length ? pctText(vals[vals.length - 1]) : '-'),
            h('td', null, vals.length ? pctText(vals.reduce((a, b) => a + b, 0) / vals.length) : '-'),
            h('td', null, sparkline(d.series)));
        })))));

      root.appendChild(h('h2', null, 'Weakest topics (all these attempts combined)'));
      const weak = st.topics.slice(0, 15);
      root.appendChild(h('div', { class: 'card' }, h('table', null,
        h('thead', null, h('tr', null, ['Topic', 'Score', ''].map((x) => h('th', null, x)))),
        h('tbody', null, weak.map((t) => h('tr', null, h('td', null, t.topic), h('td', null, t.correct + '/' + t.total + ' (' + pctText(t.percent) + ')'), h('td', { style: 'width:160px' }, bar(t.percent))))))));
    }

    // keep missing (uses every finished attempt, including retakes)
    const minSel = h('select', { 'aria-label': 'Minimum misses', onchange: (e) => { C.setExamPref(db, p.id, 'keepMissingMinMisses', Number(e.target.value)); save(); render(true); } },
      [1, 2, 3].map((n) => h('option', { value: String(n) }, 'missed at least ' + n + ' of the last 3 times')));
    minSel.value = String(prefs.keepMissingMinMisses);
    const km = C.keepMissing(db, p.id, { minMisses: prefs.keepMissingMinMisses });
    const kmSection = h('div', { id: 'keepSection' }, h('h2', null, 'Questions I keep missing'),
      h('div', { class: 'row', style: 'margin-bottom:8px' }, minSel, h('span', { class: 'muted small' }, 'Wrong or unanswered counts as a miss.')));
    if (!km.length) kmSection.appendChild(h('p', { class: 'muted' }, 'Nothing right now. Questions show up here when you miss them repeatedly.'));
    else {
      const countInput = h('input', { type: 'number', min: '1', max: String(km.length), value: String(Math.min(20, km.length)), 'aria-label': 'How many', style: 'width:70px' });
      const go2 = (mode) => {
        const n = Math.max(1, Math.min(km.length, Math.floor(Number(countInput.value)) || 1));
        start(p, C.buildKeepMissingSet(km.slice(0, n)), mode, { kind: 'keep-missing' });
      };
      kmSection.appendChild(h('div', { class: 'row', style: 'margin-bottom:8px' }, h('span', null, 'Retake the top'), countInput, h('span', null, 'of ' + km.length + ':'),
        h('button', { class: 'primary', onclick: () => go2('study') }, 'Study mode'), h('button', { onclick: () => go2('exam') }, 'Exam mode')));
      const dn = (id) => (p.domains.find((d) => d.id === id) || { name: id }).name;
      kmSection.appendChild(h('table', null, h('thead', null, h('tr', null, ['Question', 'Domain', 'Topic', 'Missed'].map((x) => h('th', null, x)))),
        h('tbody', null, km.slice(0, 50).map((r) => h('tr', null, h('td', null, r.question.text.length > 120 ? r.question.text.slice(0, 120) + '...' : r.question.text), h('td', null, dn(r.domain)), h('td', null, r.topic || '-'), h('td', null, r.misses + ' of ' + r.seen))))));
      if (km.length > 50) kmSection.appendChild(h('p', { class: 'muted small' }, 'Showing 50 of ' + km.length + '.'));
    }
    root.appendChild(kmSection);
    if (view.focus === 'keep') { view.focus = null; setTimeout(() => { if (kmSection.scrollIntoView) kmSection.scrollIntoView(); }, 0); }
    return root;
  }

  // ---------- import ----------
  function openImport(initialFiles) {
    const ta = h('textarea', { placeholder: 'Paste JSON here, or choose files below.', 'aria-label': 'Paste JSON' });
    const out = h('div');
    const file = h('input', { type: 'file', accept: '.txt,.json,application/json,text/plain', multiple: true, 'aria-label': 'Choose files' });
    const drop = h('div', { class: 'dropzone', id: 'dropzone' }, 'Drop files here, or choose several files with the button above. Files are imported in name order (part2 before part10), exam profiles first.');
    const catalogBox = h('div', { id: 'catalogBox' });
    const body = h('div', null,
      catalogBox,
      h('p', { class: 'muted small' }, 'Import exam profiles, question sets, or a backup (.txt or .json) from your Files app. You can pick many files at once.'),
      h('div', { class: 'row' }, file), drop, h('p', { class: 'muted small' }, 'or paste:'), ta, out);
    file.addEventListener('change', async () => {
      const files = Array.from(file.files);
      file.value = '';
      await importFiles(files, out);
    });
    ['dragenter', 'dragover'].forEach((ev) => body.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    body.addEventListener('dragleave', (e) => { if (!e.relatedTarget || !body.contains(e.relatedTarget)) drop.classList.remove('over'); });
    body.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.remove('over');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length) await importFiles(files, out);
    });
    const pasteBtn = h('button', { class: 'primary', onclick: async () => { out.replaceChildren(); await importTexts([{ name: 'pasted text', text: ta.value }], out); } }, 'Import pasted text');
    body.insertBefore(pasteBtn, out);
    renderCatalog(catalogBox, out);
    const shown = modal('Import', body, [{ label: 'Close', value: true }]);
    if (initialFiles && initialFiles.length) importFiles(initialFiles, out);
    return shown;
  }

  // ---------- built-in practice exams (catalog) ----------
  function catalogAdded() { const m = getMeta().catalogAdded; return m && typeof m === 'object' ? m : {}; }
  function recordCatalogAdded(entry) { const m = Object.assign({}, catalogAdded()); m[entry.examId + '::' + entry.id] = entry.hash; setMeta({ catalogAdded: m }); }

  async function fetchText(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  }

  async function renderCatalog(box, out) {
    box.replaceChildren(h('p', { class: 'muted small', id: 'catalogLoading' }, 'Loading the list of built-in practice exams...'));
    let cat;
    try { cat = ML.parseCatalog(await fetchText('catalog.json')); } catch (e) { cat = { ok: false, error: 'Could not load the list (are you offline?).' }; }
    if (!cat.ok) { box.replaceChildren(h('p', { class: 'muted small', id: 'catalogError' }, cat.error + ' You can still import files below.')); return; }
    if (!cat.exams.length) { box.replaceChildren(); return; }
    const paint = () => {
      const added = catalogAdded();
      const rows = cat.exams.map((e) => {
        const st = ML.catalogStatus(e, db, added);
        const label = { new: 'Add', update: 'Update', inlibrary: 'Replace', added: 'Added', noexam: 'Needs exam' }[st];
        const note = { new: '', update: 'Update available', inlibrary: 'Already in your library from a file', added: 'In your library', noexam: 'Import its exam profile first' }[st];
        return h('div', { class: 'catrow', 'data-status': st },
          h('div', { class: 'catinfo' }, h('strong', null, e.title), h('div', { class: 'small muted' }, e.questions + ' questions' + (note ? '. ' + note + '.' : ''))),
          h('button', { class: st === 'new' || st === 'update' ? 'primary' : '', disabled: st === 'added' || st === 'noexam', onclick: () => addFromCatalog([e], st === 'update' ? 'replace' : 'ask') }, label));
      });
      const todo = cat.exams.filter((e) => ['new', 'update'].indexOf(ML.catalogStatus(e, db, added)) >= 0);
      box.replaceChildren(h('div', { class: 'card' },
        h('h3', { style: 'margin-top:0' }, 'Built-in practice exams'),
        h('p', { class: 'small muted' }, 'Tap Add to put an exam on this phone. No file needed.'),
        ...rows,
        todo.length > 1 ? h('button', { class: 'primary', id: 'catalogAddAll', onclick: () => addFromCatalog(todo, 'ask') }, 'Add all (' + todo.length + ')') : null));
    };
    async function addFromCatalog(entries, policy) {
      const items = [];
      for (const e of entries) {
        try { items.push({ name: e.title, text: await fetchText(e.file), entry: e }); }
        catch (err) { out.appendChild(h('p', { class: 'note' }, e.title + ': could not be downloaded (are you offline?).')); }
      }
      if (!items.length) return;
      const results = await importTexts(items, out, policy === 'replace' ? 'replace' : undefined);
      results.forEach((r) => { if ((r.status === 'added' || r.status === 'replaced') && r.item && r.item.entry) recordCatalogAdded(r.item.entry); });
      paint();
    }
    paint();
  }

  // Read the chosen files (in natural name order), then import them as one batch.
  async function importFiles(files, out) {
    out.replaceChildren();
    const sorted = files.slice().sort((x, y) => C.naturalCompare(x.name, y.name));
    const items = [];
    for (const f of sorted) {
      try { items.push({ name: f.name, text: await f.text() }); }
      catch (e) { items.push({ name: f.name, text: null, readError: true }); }
    }
    await importTexts(items, out);
  }

  // What kind of thing is this text, without importing it? Used to order a batch and to find duplicates.
  function peekImport(text) {
    try {
      const d = JSON.parse(String(text).replace(/^\uFEFF/, ''));
      if (d && d.format === 'exam-profile') return { kind: 'profile', key: d.id };
      if (d && d.format === 'question-set') return { kind: 'questions', key: C.setKey(d.examId, d.id), id: d.id };
      if (d && d.format === 'backup') return { kind: 'backup' };
    } catch (e) { /* handleText shows the real error */ }
    return { kind: 'unknown' };
  }

  // Import several texts: profiles first, then everything else in the order given.
  async function importTexts(items, out, forcedPolicy) {
    const rank = { profile: 0, questions: 1, unknown: 1, backup: 2 };
    const list = items.map((it, i) => Object.assign({ i, peek: it.text == null ? { kind: 'unknown' } : peekImport(it.text) }, it))
      .sort((x, y) => (rank[x.peek.kind] - rank[y.peek.kind]) || (x.i - y.i));
    let policy = forcedPolicy || 'ask';
    if (!forcedPolicy && list.length > 1) {
      const dup = list.filter((it) => (it.peek.kind === 'profile' && db.profiles[it.peek.key]) || (it.peek.kind === 'questions' && db.sets[it.peek.key]));
      if (dup.length) {
        const names = dup.slice(0, 8).map((it) => h('li', null, it.name));
        const choice = await modal('Some of these already exist', h('div', null,
          h('p', null, dup.length + ' of ' + list.length + ' files have an id that is already in your library:'), h('ul', null, names), dup.length > 8 ? h('p', { class: 'small muted' }, 'and ' + (dup.length - 8) + ' more.') : null,
          h('p', null, 'Replacing keeps your past results.')),
          [{ label: 'Cancel import', value: null }, { label: 'Skip those', value: 'skip' }, { label: 'Decide one by one', value: 'ask' }, { label: 'Replace all', value: 'replace', kind: 'primary' }]);
        if (!choice) { out.appendChild(h('p', { class: 'note' }, 'Import cancelled. Nothing was changed.')); return []; }
        policy = choice;
      }
    }
    const results = [];
    const addedKeys = {};
    const holder = h('div');
    out.appendChild(holder);
    for (const it of list) {
      if (it.text == null) { const r = { label: it.name, status: 'failed' }; out.appendChild(h('p', { class: 'note' }, it.name + ': could not be read.')); results.push(r); continue; }
      const r = await handleText(it.text, it.name, out, policy);
      r.item = it;
      results.push(r);
      if (r.setKey) addedKeys[r.examId] = (addedKeys[r.examId] || []).concat(r.setKey);
    }
    if (list.length > 1) holder.replaceChildren(importSummary(results));
    Object.keys(addedKeys).forEach((examId) => offerMerges(examId, addedKeys[examId], out));
    return results;
  }

  function importSummary(results) {
    const n = (st) => results.filter((r) => r.status === st).length;
    const bits = [n('added') + ' added', n('replaced') + ' replaced', n('skipped') + ' skipped', n('failed') + ' failed'];
    const failed = results.filter((r) => r.status === 'failed');
    return h('div', { class: 'card', id: 'importSummary' },
      h('strong', null, results.length + ' files: ' + bits.join(', ')),
      failed.length ? h('div', { class: 'small' }, 'Failed: ' + failed.map((r) => r.label).join(', ') + '. Details are below.') : null);
  }

  // After an import, if some of the new sets look like parts of one set, offer to merge them.
  function offerMerges(examId, keys, out) {
    C.findPartGroups(db, examId, keys).forEach((g) => {
      const nums = g.parts.join(', ');
      const problems = []
        .concat(g.missing.length ? ['Part ' + g.missing.join(', ') + ' is missing.'] : [])
        .concat(g.duplicates.length ? ['Two files have part number ' + g.duplicates.join(', ') + '.'] : []);
      const card = h('div', { class: 'card mergecard' },
        h('strong', null, 'These look like parts of one set: ' + g.base),
        h('div', { class: 'small muted' }, g.sets.length + ' parts (' + nums + '), ' + g.questionCount + ' questions in total. Merging makes one set; history of the old parts stays, but the merged questions start fresh in "keep missing".'),
        problems.length ? h('div', { class: 'small', style: 'color:var(--warn)' }, problems.join(' ')) : null);
      const status = h('p', { class: 'small' });
      const run = async (removeParts) => {
        let res = C.mergePartGroup(db, g, { removeParts });
        if (res.conflict) {
          if (await confirmBox('Replace merged set?', 'A set with id "' + g.base + '" already exists. Replace it with the merged set?', 'Replace')) res = C.mergePartGroup(db, g, { removeParts, overwrite: true });
          else res = { ok: false, message: 'Skipped.' };
        }
        if (res.ok) { saveNow(); renderKeepModal(); }
        status.textContent = res.message;
        status.className = res.ok ? 'pill good' : 'note';
        if (res.ok) card.querySelectorAll('button').forEach((b) => b.remove());
      };
      card.appendChild(h('div', { class: 'row' },
        h('button', { class: 'primary', disabled: g.duplicates.length > 0, onclick: () => run(false) }, 'Merge and keep the parts'),
        h('button', { disabled: g.duplicates.length > 0, onclick: () => run(true) }, 'Merge and remove the parts'),
        h('button', { onclick: () => card.remove() }, 'Keep separate')));
      card.appendChild(status);
      out.appendChild(card);
    });
  }

  // Import one text. policy for a duplicate id: 'ask' (default), 'replace' or 'skip'.
  // Returns { label, status: 'added'|'replaced'|'skipped'|'failed', kind, examId, setKey }.
  async function handleText(text, label, out, policy) {
    const pol = policy || 'ask';
    const r = C.parseImport(text, db);
    if (!r.ok) {
      out.appendChild(h('div', { class: 'card' }, h('strong', null, label + ': cannot import'), h('ul', { class: 'errs' }, r.errors.map((e) => h('li', null, e)))));
      return { label, status: 'failed' };
    }
    if (r.warnings && r.warnings.length) out.appendChild(h('ul', { class: 'warns' }, r.warnings.map((w) => h('li', null, label + ': ' + w))));
    let res;
    const decide = async (title, msg) => (pol === 'replace' ? true : pol === 'skip' ? false : await confirmBox(title, msg, 'Replace'));
    if (r.kind === 'profile') {
      res = C.addProfile(db, r.data);
      if (res.conflict) {
        if (await decide('Replace exam?', 'An exam with id "' + r.data.id + '" already exists. Replace its settings? Question sets and history are kept.')) res = C.addProfile(db, r.data, { overwrite: true });
        else res = { ok: false, skipped: true, message: 'Skipped.' };
      }
    } else if (r.kind === 'questions') {
      res = C.addQuestionSet(db, r.data);
      if (res.conflict) {
        if (await decide('Replace question set?', 'A set with id "' + r.data.id + '" already exists. Replace it? Past results stay.')) res = C.addQuestionSet(db, r.data, { overwrite: true });
        else res = { ok: false, skipped: true, message: 'Skipped.' };
      }
    } else {
      const mode = await modal('Restore backup', h('p', null, 'Merge adds the backup to your library (matching ids are overwritten). Replace makes your library exactly the backup.'),
        [{ label: 'Cancel', value: null }, { label: 'Merge', value: 'merge', kind: 'primary' }, { label: 'Replace', value: 'replace', kind: 'danger' }]);
      if (!mode) return { label, status: 'skipped', kind: 'backup' };
      const rb = C.restoreBackup(db, r.data, mode);
      if (rb.ok) { db = rb.db; res = { ok: true, message: 'Backup restored.' + (rb.warnings.length ? ' ' + rb.warnings.length + ' item(s) skipped.' : '') }; rb.warnings.forEach((w) => out.appendChild(h('p', { class: 'note' }, w))); }
      else res = { ok: false, message: rb.errors.join(' ') };
    }
    if (res.ok) saveNow();
    out.appendChild(h('p', { class: res.ok ? 'pill good' : 'note' }, label + ': ' + res.message));
    if (res.ok) renderKeepModal();
    const out2 = { label, kind: r.kind, status: res.ok ? (res.replaced ? 'replaced' : 'added') : res.skipped ? 'skipped' : 'failed' };
    if (res.ok && r.kind === 'questions') { out2.examId = r.data.examId; out2.setKey = C.setKey(r.data.examId, r.data.id); }
    return out2;
  }

  function renderKeepModal() {
    // Re-render the page behind the dialog without touching an attempt in progress.
    if (view.name !== 'take') { const main = $('main'); main.replaceChildren(); main.appendChild({ home: renderHome, exam: renderExam, results: renderResults, history: renderHistory }[view.name]()); }
  }

  // ---------- backup / restore ----------
  function textSizeBox() {
    const current = ML.cleanTextSize(getMeta().textSize);
    const row = h('div', { class: 'row', id: 'textSizeRow' });
    ML.TEXT_SIZES.forEach((t) => row.appendChild(h('button', { 'data-size': t.id, 'aria-pressed': t.id === current ? 'true' : 'false', class: t.id === current ? 'primary' : '', onclick: () => {
      applyTextSize(t.id); setMeta({ textSize: t.id });
      row.querySelectorAll('button').forEach((b) => { const on = b.getAttribute('data-size') === t.id; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.className = on ? 'primary' : ''; });
    } }, t.label)));
    return h('div', null, h('h3', null, 'Text size'), row, h('p', { class: 'small muted' }, 'Changes the size of text in the whole app. Saved on this phone.'));
  }

  function openData() {
    const lastAt = getMeta().lastBackupAt;
    const usageLine = h('p', { class: 'small muted', id: 'usageLine' }, '');
    const body = h('div', null,
      h('p', null, 'Everything (exams, question sets, results, unfinished attempts) is stored on this phone, in this browser. Nothing is sent anywhere. Save a backup file now and then: it is your only copy if the browser clears its data.'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', id: 'saveBackupBtn', onclick: () => { download('exam-prep-backup-' + stamp() + '.json', JSON.stringify(C.makeBackup(db, Date.now()), null, 1), 'application/json', () => { setMeta({ lastBackupAt: Date.now() }); toast('Backup saved.'); }); } }, 'Save backup file'),
        h('button', { onclick: () => { document.querySelectorAll('.modal-back').forEach((m) => m.remove()); openImport(); } }, 'Restore from file...')),
      h('p', { class: 'small', id: 'lastBackupLine' }, lastAt ? 'Last backup: ' + dateText(lastAt) + '.' : 'No backup saved yet.'),
      h('p', { class: 'small muted' }, 'Exam Prep v2.2.1 Mobile ' + MOBILE_VERSION + ' (app logic ' + C.APP_VERSION + ', data format ' + C.DB_VERSION + '). ' + (adapter.kind === 'idb' ? 'Saved on this device (browser database), with automatic snapshots of older data.' : adapter.kind === 'file' ? 'Saved to a file in the app data folder, with automatic backups.' : 'Saved in browser storage.')),
      window.__storageNote ? h('p', { class: 'small', style: 'color:var(--warn)' }, window.__storageNote) : null,
      usageLine,
      textSizeBox(),
      db.migratedFromV1 ? h('p', { class: 'small muted' }, 'Your version 1 data was moved into v2 on ' + dateText(db.migratedFromV1.at) + '. Version 1 itself was not changed.') : null,
      h('p', { class: 'small ' + (storageOk && !readOnly ? 'muted' : ''), style: storageOk && !readOnly ? '' : 'color:var(--bad)' }, readOnly ? 'Saving is OFF because your saved data could not be used. Choose Start fresh or restore a backup.' : storageOk ? 'Storage: working.' : 'Storage: NOT working. Progress may be lost when the app closes. Save a backup.'));
    const st = window.ExamStore;
    if (st && st.usage) {
      Promise.all([st.usage(), st.isPersistent ? st.isPersistent() : null]).then(([u, persistent]) => {
        const bits = [];
        if (u && u.usage != null) bits.push('Using about ' + (u.usage >= 1048576 ? (u.usage / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(u.usage / 1024)) + ' KB') + (u.quota ? ' of roughly ' + Math.round(u.quota / 1048576) + ' MB available' : '') + '.');
        if (persistent === true) bits.push('This browser has promised to keep the data.');
        else if (persistent === false) bits.push('The browser has not promised to keep the data. Adding the app to your Home Screen helps; backups protect you.');
        usageLine.textContent = bits.join(' ');
      }).catch(() => {});
    }
    modal('Backup / Restore', body, [{ label: 'Close', value: true }]);
  }

  // ---------- drag and drop (v2.1) ----------
  // Never let the window navigate to a dropped file. Files dropped outside the Import dialog open it and import them.
  ['dragover', 'dragenter'].forEach((ev) => document.addEventListener(ev, (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0) e.preventDefault(); }));
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    if (e.target && e.target.closest && e.target.closest('.modal')) return; // the Import dialog handles its own drops
    if (view.name === 'take') return toast('Finish or pause the attempt before importing.');
    if (readOnly) return toast('Saving is OFF. Restore a backup first.');
    document.querySelectorAll('.modal-back').forEach((m) => m.remove());
    openImport(Array.from(e.dataTransfer.files));
  });

  // ---------- keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (view.name !== 'take' || !attempt || document.querySelector('.modal-back')) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (!attempt.clock.running) { if (k === 'enter' || k === ' ') { doResume(); e.preventDefault(); } return; }
    const q = C.currentQuestion(attempt);
    if (k === 'arrowright') { move(1); e.preventDefault(); }
    else if (k === 'arrowleft') { move(-1); e.preventDefault(); }
    else if (k === 'f') { C.toggleFlag(attempt, q); persist(); render(true); }
    else if (k === 'p' && attempt.pauseAllowed) doPause();
    else if (k === 'enter' && attempt.mode === 'study' && !attempt.checked[q.id]) { if (C.checkQuestion(attempt, q)) { persist(); render(true); } }
    else if (k.length === 1) {
      let idx = -1;
      if (/[a-h]/.test(k)) idx = k.charCodeAt(0) - 97;
      else if (/[1-8]/.test(k)) idx = Number(k) - 1;
      const opt = q.options[idx];
      if (opt) pick(q, opt.id);
    }
  });

  function flushAll() { if (attempt && attempt.status === 'in-progress') { C.tick(attempt, Date.now()); C.saveAttempt(db, attempt); } saveNow(); }
  window.addEventListener('beforeunload', flushAll);
  window.addEventListener('pagehide', flushAll);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });

  $('homeBtn').addEventListener('click', async () => {
    if (view.name === 'take' && attempt && attempt.status === 'in-progress') {
      if (!(await confirmBox('Leave this attempt?', 'Your progress is saved and you can resume it from the exam list. The clock stays stopped while you are away.', 'Leave'))) return;
    }
    go({ name: 'home' });
  });
  $('backBtn').addEventListener('click', goBack);
  $('importBtn').addEventListener('click', openImport);
  $('dataBtn').addEventListener('click', openData);

  load();
  render();

  // test hook
  window.__app = { get db() { return db; }, get attempt() { return attempt; }, get view() { return view; }, get readOnly() { return readOnly; }, go, start, finish, resume, handleText, importTexts, importFiles, openImport, openTopicStudy, save, saveNow, load };
})();
