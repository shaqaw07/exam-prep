'use strict';
/* Exam Prep v2.2.1 Mobile: logic that only the phone build uses (kept out of core.js so core.js stays identical to the
   desktop app). Pure functions: the catalog list, Quick 10, and the text size setting. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MobileLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // ---------- catalog ----------
  const CATALOG_FORMAT = 'exam-catalog';

  // Check a downloaded catalog.json and return only the usable entries.
  function parseCatalog(text) {
    let d;
    try { d = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { return { ok: false, error: 'The list could not be read.' }; }
    if (!d || d.format !== CATALOG_FORMAT || !Array.isArray(d.exams)) return { ok: false, error: 'The list is not in the expected format.' };
    const exams = [];
    d.exams.forEach((e) => {
      if (!e || typeof e.file !== 'string' || typeof e.id !== 'string' || typeof e.examId !== 'string' || typeof e.title !== 'string' || typeof e.hash !== 'string') return;
      if (!/^exams\/[^/]+\.json$/.test(e.file)) return; // only files inside the exams folder of this site
      exams.push({ file: e.file, id: e.id, examId: e.examId, title: e.title, questions: Number(e.questions) || 0, hash: e.hash, domains: e.domains || {} });
    });
    return { ok: true, exams };
  }

  // 'new' | 'added' | 'update' | 'inlibrary' | 'noexam'
  function catalogStatus(entry, db, added) {
    if (!db.profiles[entry.examId]) return 'noexam';
    const key = entry.examId + '::' + entry.id;
    if (!db.sets[key]) return 'new';
    const rec = (added || {})[key];
    if (!rec) return 'inlibrary';
    return rec === entry.hash ? 'added' : 'update';
  }

  // ---------- Quick 10 ----------
  function shuffleCopy(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  // 10 questions: first the ones you missed recently (worst first), then ones you have never been asked, then the rest.
  // C is the Core module. Returns { set, counts: { missed, unseen, other } } or null when there are no questions.
  function quickTen(C, db, examId, opts) {
    const o = opts || {};
    const rng = o.rng || Math.random;
    const size = o.size || 10;
    const stats = {};
    C.keepMissing(db, examId, { window: 3, minMisses: 0 }).forEach((r) => { stats[r.key] = r; });
    const missed = []; const unseen = []; const other = [];
    Object.values(db.sets).filter((s) => s.examId === examId).forEach((s) => {
      s.questions.forEach((q) => {
        const fp = q.fp || C.fingerprint(q);
        const row = stats[examId + '::' + s.id + '::' + q.id + '::' + fp];
        const item = { q, setId: s.id, fp };
        if (!row || !row.seen) unseen.push(item);
        else if (row.misses > 0) { item.rate = row.misses / row.seen; item.seen = row.seen; missed.push(item); }
        else other.push(item);
      });
    });
    if (!missed.length && !unseen.length && !other.length) return null;
    // equal miss rates are put in random order so repeated runs are not identical
    const missedSorted = shuffleCopy(missed, rng).sort((a, b) => (b.rate - a.rate) || (b.seen - a.seen));
    const chosen = [];
    const counts = { missed: 0, unseen: 0, other: 0 };
    const take = (list, key) => { for (const it of list) { if (chosen.length >= size) break; chosen.push(it); counts[key]++; } };
    take(missedSorted, 'missed');
    take(shuffleCopy(unseen, rng), 'unseen');
    take(shuffleCopy(other, rng), 'other');
    const set = {
      id: 'quick-10', title: 'Quick ' + size,
      questions: chosen.map((x, i) => Object.assign(JSON.parse(JSON.stringify(x.q)), { id: 't' + (i + 1), origin: { setId: x.setId, qid: x.q.id }, fp: x.fp }))
    };
    return { set, counts };
  }

  function quickSummary(counts) {
    const bits = [];
    if (counts.missed) bits.push(counts.missed + ' you missed recently');
    if (counts.unseen) bits.push(counts.unseen + ' you have not seen yet');
    if (counts.other) bits.push(counts.other + ' you answered right before');
    return bits.join(', ');
  }

  // ---------- text size ----------
  const TEXT_SIZES = [{ id: 'normal', label: 'Normal' }, { id: 'large', label: 'Large' }, { id: 'xlarge', label: 'Extra large' }];
  function cleanTextSize(v) { return TEXT_SIZES.some((t) => t.id === v) ? v : 'normal'; }

  return { CATALOG_FORMAT, parseCatalog, catalogStatus, quickTen, quickSummary, TEXT_SIZES, cleanTextSize };
});
