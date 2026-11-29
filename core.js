'use strict';
/*
 * Exam Prep core logic. Pure functions only (no DOM, no Electron), so it runs in the
 * app and in Node tests. Every time-dependent function takes `now` (ms) as an argument.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const APP_VERSION = '2.1.0';
  const FORMAT_VERSION = 2; // import/backup format. Files with version 1 or 2 are accepted.
  const DB_VERSION = 2;
  const MAX_ERRORS = 40;

  // ---------- small helpers ----------
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
  const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s);
  const isPosInt = (n) => Number.isInteger(n) && n > 0;
  const isPosNum = (n) => typeof n === 'number' && isFinite(n) && n > 0;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const uniq = (arr) => Array.from(new Set(arr));

  function pushErr(errors, msg) {
    if (errors.length < MAX_ERRORS) errors.push(msg);
    else if (errors.length === MAX_ERRORS) errors.push('More errors were found but are not shown. Fix these first and import again.');
  }

  function checkVersion(obj, errors) {
    if (typeof obj.formatVersion !== 'number' || !Number.isInteger(obj.formatVersion)) {
      pushErr(errors, '"formatVersion" is required and must be a whole number (use ' + FORMAT_VERSION + ').');
    } else if (obj.formatVersion > FORMAT_VERSION) {
      pushErr(errors, 'This file uses format version ' + obj.formatVersion + ', which is newer than this app supports (' + FORMAT_VERSION + '). Update the app.');
    } else if (obj.formatVersion < 1) {
      pushErr(errors, '"formatVersion" must be 1 or higher.');
    }
  }

  // ---------- validation ----------
  function validateProfile(p) {
    const errors = [];
    const warnings = [];
    if (!isObj(p)) return { ok: false, errors: ['The profile must be a JSON object.'], warnings };
    if (p.format !== 'exam-profile') pushErr(errors, '"format" must be "exam-profile".');
    checkVersion(p, errors);
    if (!isId(p.id)) pushErr(errors, '"id" is required and may use letters, numbers, dots, dashes and underscores only (for example "my-exam-2026").');
    if (!nonEmpty(p.name)) pushErr(errors, '"name" is required.');
    if (!isPosInt(p.questionCount)) pushErr(errors, '"questionCount" must be a whole number greater than 0.');
    if (!isPosNum(p.timeLimitMinutes)) pushErr(errors, '"timeLimitMinutes" must be a number greater than 0.');
    if (!(typeof p.passPercent === 'number' && p.passPercent >= 0 && p.passPercent <= 100)) {
      pushErr(errors, '"passPercent" must be a number from 0 to 100.');
    }
    if (p.scaledScore !== undefined) {
      const s = p.scaledScore;
      if (!isObj(s) || [s.min, s.max, s.pass].some((v) => typeof v !== 'number' || !isFinite(v)) || !(s.min < s.pass && s.pass <= s.max)) {
        pushErr(errors, '"scaledScore" must be an object with numbers "min", "pass" and "max", where min < pass <= max.');
      }
    }
    if (p.multiSelectScoring !== undefined && p.multiSelectScoring !== 'all-or-nothing') {
      pushErr(errors, '"multiSelectScoring" must be "all-or-nothing" in format version 1.');
    }
    if (!Array.isArray(p.domains) || p.domains.length === 0) {
      pushErr(errors, '"domains" must be a list with at least one domain.');
    } else {
      const seen = new Set();
      let sum = 0;
      p.domains.forEach((d, i) => {
        const label = 'Domain ' + (i + 1);
        if (!isObj(d)) return pushErr(errors, label + ': must be an object.');
        if (!isId(d.id)) pushErr(errors, label + ': "id" is required (letters, numbers, dots, dashes, underscores).');
        else if (seen.has(d.id)) pushErr(errors, label + ': duplicate id "' + d.id + '".');
        else seen.add(d.id);
        if (!nonEmpty(d.name)) pushErr(errors, label + ': "name" is required.');
        if (typeof d.weightPercent !== 'number' || d.weightPercent < 0 || d.weightPercent > 100) {
          pushErr(errors, label + ': "weightPercent" must be a number from 0 to 100.');
        } else sum += d.weightPercent;
      });
      if (errors.length === 0 && Math.abs(sum - 100) > 0.5) warnings.push('Domain weights add up to ' + sum + ', not 100.');
    }
    return { ok: errors.length === 0, errors, warnings };
  }

  function validateQuestionSet(s, profile) {
    const errors = [];
    const warnings = [];
    if (!isObj(s)) return { ok: false, errors: ['The question set must be a JSON object.'], warnings };
    if (s.format !== 'question-set') pushErr(errors, '"format" must be "question-set".');
    checkVersion(s, errors);
    if (!isId(s.examId)) pushErr(errors, '"examId" is required and must match the id of an exam profile.');
    if (!isId(s.id)) pushErr(errors, '"id" is required (letters, numbers, dots, dashes, underscores).');
    if (!nonEmpty(s.title)) pushErr(errors, '"title" is required.');
    if (!Array.isArray(s.questions) || s.questions.length === 0) {
      pushErr(errors, '"questions" must be a list with at least one question.');
      return { ok: false, errors, warnings };
    }
    const domainIds = profile ? new Set(profile.domains.map((d) => d.id)) : null;
    const seenIds = new Set();
    const seenText = new Set();
    s.questions.forEach((q, i) => {
      const label = 'Question ' + (i + 1) + (isObj(q) && q.id ? ' ("' + q.id + '")' : '');
      if (!isObj(q)) return pushErr(errors, label + ': must be an object.');
      if (!isId(q.id)) pushErr(errors, label + ': "id" is required (letters, numbers, dots, dashes, underscores).');
      else if (seenIds.has(q.id)) pushErr(errors, label + ': duplicate question id "' + q.id + '".');
      else seenIds.add(q.id);
      if (!nonEmpty(q.text)) pushErr(errors, label + ': "text" is required.');
      else {
        const key = q.text.trim().toLowerCase();
        if (seenText.has(key)) warnings.push(label + ': same text as an earlier question.');
        seenText.add(key);
      }
      if (!nonEmpty(q.domain)) pushErr(errors, label + ': "domain" is required.');
      else if (domainIds && !domainIds.has(q.domain)) {
        pushErr(errors, label + ': domain "' + q.domain + '" is not in the exam profile (' + Array.from(domainIds).join(', ') + ').');
      }
      if (q.topic !== undefined && typeof q.topic !== 'string') pushErr(errors, label + ': "topic" must be text.');
      if (q.difficulty !== undefined && !['easy', 'medium', 'hard'].includes(q.difficulty)) {
        pushErr(errors, label + ': "difficulty" must be "easy", "medium" or "hard".');
      }
      if (q.fixedOrder !== undefined && typeof q.fixedOrder !== 'boolean') pushErr(errors, label + ': "fixedOrder" must be true or false.');
      if (q.explanation !== undefined && typeof q.explanation !== 'string') pushErr(errors, label + ': "explanation" must be text.');
      else if (!nonEmpty(q.explanation)) warnings.push(label + ': has no explanation.');
      const optIds = [];
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) {
        pushErr(errors, label + ': "options" must be a list of 2 to 8 options.');
      } else {
        q.options.forEach((o, j) => {
          if (!isObj(o) || !isId(o.id) || !nonEmpty(o.text)) {
            pushErr(errors, label + ': option ' + (j + 1) + ' needs an "id" and non-empty "text".');
          } else if (optIds.includes(o.id)) {
            pushErr(errors, label + ': duplicate option id "' + o.id + '".');
          } else optIds.push(o.id);
        });
      }
      if (!Array.isArray(q.correct) || q.correct.length === 0) {
        pushErr(errors, label + ': "correct" must list at least one correct option id.');
      } else {
        const bad = q.correct.filter((c) => !optIds.includes(c));
        if (bad.length) pushErr(errors, label + ': correct answer "' + bad.join('", "') + '" is not one of the option ids.');
        else if (uniq(q.correct).length !== q.correct.length) pushErr(errors, label + ': "correct" lists the same option twice.');
        else if (q.correct.length >= optIds.length) pushErr(errors, label + ': every option is marked correct.');
        if (q.selectCount !== undefined && q.selectCount !== q.correct.length) {
          pushErr(errors, label + ': "selectCount" (' + q.selectCount + ') does not match the number of correct answers (' + q.correct.length + ').');
        }
      }
      if (q.optionNotes !== undefined) {
        if (!isObj(q.optionNotes)) pushErr(errors, label + ': "optionNotes" must be an object keyed by option id.');
        else {
          const badKeys = Object.keys(q.optionNotes).filter((k) => !optIds.includes(k));
          if (badKeys.length) warnings.push(label + ': optionNotes has keys that are not option ids (' + badKeys.join(', ') + ').');
        }
      }
    });
    if (!errors.length) {
      s.questions.forEach((q, i) => {
        const why = fixedOrderReason(q);
        if (why && q.fixedOrder !== true) warnings.push('Question ' + (i + 1) + ' ("' + q.id + '"): answer order will stay fixed (' + why + '). Add "fixedOrder": false to shuffle it anyway.');
      });
    }
    return { ok: errors.length === 0, errors, warnings };
  }

  // Decide what kind of file the text is, then validate it. `db` is optional and is used to find the profile.
  function parseImport(text, db) {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, errors: ['The file is empty.'], warnings: [] };
    let obj;
    try {
      obj = JSON.parse(text.replace(/^﻿/, ''));
    } catch (e) {
      return { ok: false, errors: ['The file is not valid JSON: ' + e.message], warnings: [] };
    }
    if (!isObj(obj)) return { ok: false, errors: ['The file must contain one JSON object.'], warnings: [] };
    if (obj.format === 'exam-profile') {
      const v = validateProfile(obj);
      return { ok: v.ok, kind: 'profile', data: obj, errors: v.errors, warnings: v.warnings };
    }
    if (obj.format === 'question-set') {
      const profile = db && db.profiles ? db.profiles[obj.examId] : null;
      if (!profile) {
        const known = db && db.profiles ? Object.keys(db.profiles) : [];
        return {
          ok: false,
          kind: 'questions',
          errors: [
            'This question set is for exam "' + obj.examId + '", which is not in your library. Import its exam profile first.' +
              (known.length ? ' Exams in your library: ' + known.join(', ') + '.' : '')
          ],
          warnings: []
        };
      }
      const v = validateQuestionSet(obj, profile);
      return { ok: v.ok, kind: 'questions', data: obj, errors: v.errors, warnings: v.warnings };
    }
    if (obj.format === 'backup') {
      const v = validateBackup(obj);
      return { ok: v.ok, kind: 'backup', data: obj, errors: v.errors, warnings: [] };
    }
    return {
      ok: false,
      errors: ['Unrecognized file. The top level needs "format" set to "exam-profile", "question-set" or "backup".'],
      warnings: []
    };
  }

  // ---------- shuffling ----------
  // Why a question's answer order must not be shuffled (or null). Explicit "fixedOrder" wins either way.
  function fixedOrderReason(q) {
    if (q.fixedOrder === true) return 'marked fixedOrder';
    if (q.fixedOrder === false) return null;
    const opts = Array.isArray(q.options) ? q.options : [];
    for (const o of opts) {
      const t = String((o && o.text) || '').trim();
      if (/^(all|none|both|neither) of (the above|these|them)\b/i.test(t) || /^(all|none) of the (above|options|answers)\b/i.test(t)) return 'an option says "' + t.slice(0, 30) + '"';
      if (/\b(both|either|neither)\s+(option\s+)?[A-H]\s+(and|or|nor)\s+[A-H]\b/i.test(t)) return 'an option refers to other options by letter';
      if (/^(options?\s+)?[A-H](\s*(,|and|&|or)\s*[A-H])+\.?$/i.test(t)) return 'an option is a combination of letters';
      if (/\b(option|answer|choice)s?\s+[A-H]\b/i.test(t)) return 'an option refers to another option by letter';
    }
    if (/\b(option|answer|choice)s?\s+[A-H]\b/i.test(String(q.explanation || ''))) return 'the explanation refers to options by letter';
    return null;
  }

  // Fisher-Yates. rng returns a number in [0,1).
  function shuffleCopy(arr, rng) {
    const a = arr.slice();
    const r = rng || Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.floor(r() * (i + 1)));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // Small stable hash (FNV-1a) of what the question says, so edited questions do not inherit old history.
  function fingerprint(q) {
    const parts = [String(q.text || '').trim(), (q.options || []).slice().sort((a, b) => (a.id < b.id ? -1 : 1)).map((o) => o.id + '=' + String(o.text || '').trim()).join('|'), (q.correct || []).slice().sort().join(',')];
    const str = parts.join('\u0001');
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  const optionLabel = (i) => String.fromCharCode(65 + i);
  const correctLabels = (q) => q.options.map((o, i) => (q.correct.includes(o.id) ? optionLabel(i) : null)).filter(Boolean);

  // History key of a question inside an attempt (stable across shuffles and across sets that reuse ids).
  function questionKey(attempt, q) {
    const setId = q.origin ? q.origin.setId : attempt.setId;
    const qid = q.origin ? q.origin.qid : q.id;
    return attempt.examId + '::' + setId + '::' + qid + '::' + (q.fp || fingerprint(q));
  }

  // ---------- scoring ----------
  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const s = new Set(a);
    return b.every((x) => s.has(x));
  }

  function gradeQuestion(q, selected) {
    const sel = Array.isArray(selected) ? selected : [];
    const answered = sel.length > 0;
    return { answered, correct: answered && sameSet(sel, q.correct) };
  }

  function estimateScaled(percent, profile) {
    const s = profile && profile.scaledScore;
    if (!s) return null;
    const pass = profile.passPercent;
    let v;
    if (percent >= pass) v = pass >= 100 ? s.max : s.pass + ((percent - pass) / (100 - pass)) * (s.max - s.pass);
    else v = pass <= 0 ? s.min : s.min + (percent / pass) * (s.pass - s.min);
    return Math.round(Math.max(s.min, Math.min(s.max, v)));
  }

  // ---------- attempts and the clock ----------
  function makeId(prefix, now) {
    return prefix + '_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function createAttempt(opts) {
    const { profile, set, mode, now } = opts;
    if (mode !== 'exam' && mode !== 'study') throw new Error('mode must be "exam" or "study"');
    const byId = {};
    set.questions.forEach((q) => (byId[q.id] = q));
    const ids = opts.questionIds && opts.questionIds.length ? opts.questionIds : set.questions.map((q) => q.id);
    let questions = ids.map((id) => byId[id]).filter(Boolean).map(clone);
    if (!questions.length) throw new Error('No questions selected.');
    const rng = opts.rng || Math.random;
    const shuffleQuestions = !!opts.shuffleQuestions;
    const shuffleOptions = !!opts.shuffleOptions;
    questions.forEach((q) => {
      if (!q.fp) q.fp = fingerprint(q); // computed before any shuffle
      if (shuffleOptions && !fixedOrderReason(q)) q.options = shuffleCopy(q.options, rng);
    });
    if (shuffleQuestions) questions = shuffleCopy(questions, rng);
    const limitMs = mode === 'exam' ? Math.round(profile.timeLimitMinutes * 60000 * (questions.length / profile.questionCount)) : null;
    const kind = opts.kind || (opts.retakeOf ? 'retake' : 'normal');
    return {
      id: opts.id || makeId('a', now),
      appVersion: APP_VERSION,
      kind,
      examId: profile.id,
      setId: set.id,
      setTitle: set.title || set.id,
      mode,
      status: 'in-progress',
      questions,
      shuffle: { questions: shuffleQuestions, options: shuffleOptions },
      answers: {},
      flagged: {},
      checked: {},
      currentIndex: 0,
      startedAt: now,
      finishedAt: null,
      limitMs,
      pauseAllowed: mode === 'exam' ? !!opts.pauseAllowed : true,
      showTimer: mode === 'study' ? !!opts.showTimer : true,
      clock: { activeMs: 0, pausedMs: 0, lastTick: now, running: true },
      timedOut: false,
      retakeOf: opts.retakeOf || null
    };
  }

  function tick(attempt, now) {
    const c = attempt.clock;
    const dt = Math.max(0, now - c.lastTick);
    if (attempt.status === 'in-progress') {
      if (c.running) c.activeMs += dt;
      else c.pausedMs += dt;
    }
    c.lastTick = now;
    return attempt;
  }

  function pauseAttempt(attempt, now) {
    if (attempt.status !== 'in-progress' || !attempt.pauseAllowed || !attempt.clock.running) return false;
    tick(attempt, now);
    attempt.clock.running = false;
    return true;
  }

  function resumeAttempt(attempt, now) {
    if (attempt.status !== 'in-progress' || attempt.clock.running) return false;
    tick(attempt, now);
    attempt.clock.running = true;
    return true;
  }

  function activeMs(attempt, now) {
    const c = attempt.clock;
    return c.activeMs + (c.running && attempt.status === 'in-progress' ? Math.max(0, now - c.lastTick) : 0);
  }

  function remainingMs(attempt, now) {
    if (attempt.limitMs == null) return null;
    return Math.max(0, attempt.limitMs - activeMs(attempt, now));
  }

  function isExpired(attempt, now) {
    return attempt.status === 'in-progress' && attempt.limitMs != null && remainingMs(attempt, now) <= 0;
  }

  function finishAttempt(attempt, now, timedOut) {
    if (attempt.status === 'finished') return attempt;
    tick(attempt, now);
    attempt.status = 'finished';
    attempt.finishedAt = now;
    attempt.timedOut = !!timedOut;
    attempt.clock.running = false;
    return attempt;
  }

  // Called when an unfinished attempt is loaded from storage: closed-app time is not counted.
  function restoreAttempt(attempt, now) {
    if (attempt.status === 'in-progress') {
      attempt.clock.running = false;
      attempt.clock.lastTick = now;
    }
    return attempt;
  }

  function currentQuestion(attempt) {
    return attempt.questions[attempt.currentIndex];
  }

  function goTo(attempt, index) {
    if (index < 0 || index >= attempt.questions.length) return false;
    attempt.currentIndex = index;
    return true;
  }

  function toggleOption(attempt, q, optionId) {
    if (attempt.status !== 'in-progress' || attempt.checked[q.id]) return false;
    if (!q.options.some((o) => o.id === optionId)) return false;
    const n = q.selectCount || q.correct.length;
    if (n === 1) {
      attempt.answers[q.id] = [optionId];
      return true;
    }
    const cur = (attempt.answers[q.id] || []).slice();
    const i = cur.indexOf(optionId);
    if (i >= 0) cur.splice(i, 1);
    else {
      if (cur.length >= n) return false;
      cur.push(optionId);
    }
    const order = q.options.map((o) => o.id);
    cur.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (cur.length) attempt.answers[q.id] = cur;
    else delete attempt.answers[q.id];
    return true;
  }

  function clearAnswer(attempt, q) {
    if (attempt.status !== 'in-progress' || attempt.checked[q.id]) return false;
    delete attempt.answers[q.id];
    return true;
  }

  function toggleFlag(attempt, q) {
    if (attempt.status !== 'in-progress') return false;
    if (attempt.flagged[q.id]) delete attempt.flagged[q.id];
    else attempt.flagged[q.id] = true;
    return true;
  }

  // Study mode: lock in the answer and reveal the explanation.
  function checkQuestion(attempt, q) {
    if (attempt.status !== 'in-progress' || attempt.mode !== 'study') return false;
    if (!attempt.answers[q.id] || !attempt.answers[q.id].length) return false;
    attempt.checked[q.id] = true;
    return true;
  }

  function progressCounts(attempt) {
    let answered = 0;
    let flagged = 0;
    attempt.questions.forEach((q) => {
      if (attempt.answers[q.id] && attempt.answers[q.id].length) answered++;
      if (attempt.flagged[q.id]) flagged++;
    });
    return { total: attempt.questions.length, answered, unanswered: attempt.questions.length - answered, flagged };
  }

  // ---------- results ----------
  function summarize(attempt, profile) {
    const total = attempt.questions.length;
    let correctCount = 0;
    let answeredCount = 0;
    let flaggedCount = 0;
    const domainMap = {};
    const topicMap = {};
    const items = attempt.questions.map((q, index) => {
      const selected = attempt.answers[q.id] || [];
      const g = gradeQuestion(q, selected);
      const status = g.correct ? 'correct' : g.answered ? 'incorrect' : 'unanswered';
      if (g.correct) correctCount++;
      if (g.answered) answeredCount++;
      const flagged = !!attempt.flagged[q.id];
      if (flagged) flaggedCount++;
      const dKey = q.domain;
      domainMap[dKey] = domainMap[dKey] || { id: dKey, total: 0, correct: 0 };
      domainMap[dKey].total++;
      if (g.correct) domainMap[dKey].correct++;
      const tKey = q.topic && q.topic.trim() ? q.topic.trim() : '(no topic)';
      topicMap[tKey] = topicMap[tKey] || { topic: tKey, total: 0, correct: 0 };
      topicMap[tKey].total++;
      if (g.correct) topicMap[tKey].correct++;
      return { id: q.id, index, status, flagged, selected, correct: q.correct };
    });
    const pct = (c, t) => (t ? (c / t) * 100 : null);
    const perDomain = profile.domains.map((d) => {
      const m = domainMap[d.id] || { total: 0, correct: 0 };
      return { id: d.id, name: d.name, weightPercent: d.weightPercent, total: m.total, correct: m.correct, percent: pct(m.correct, m.total) };
    });
    Object.keys(domainMap).forEach((k) => {
      if (!profile.domains.some((d) => d.id === k)) {
        const m = domainMap[k];
        perDomain.push({ id: k, name: k, weightPercent: null, total: m.total, correct: m.correct, percent: pct(m.correct, m.total) });
      }
    });
    const perTopic = Object.values(topicMap)
      .map((t) => ({ topic: t.topic, total: t.total, correct: t.correct, percent: pct(t.correct, t.total) }))
      .sort((a, b) => a.percent - b.percent || b.total - a.total || a.topic.localeCompare(b.topic));
    const percent = pct(correctCount, total);
    return {
      total,
      answeredCount,
      unansweredCount: total - answeredCount,
      correctCount,
      incorrectCount: answeredCount - correctCount,
      flaggedCount,
      percent,
      passed: percent >= profile.passPercent,
      scaledEstimate: estimateScaled(percent, profile),
      perDomain,
      perTopic,
      items,
      timeUsedMs: attempt.clock.activeMs,
      pausedMs: attempt.clock.pausedMs,
      timedOut: !!attempt.timedOut
    };
  }

  function filterItems(items, filter) {
    switch (filter) {
      case 'missed': return items.filter((i) => i.status !== 'correct');
      case 'incorrect': return items.filter((i) => i.status === 'incorrect');
      case 'unanswered': return items.filter((i) => i.status === 'unanswered');
      case 'flagged': return items.filter((i) => i.flagged);
      default: return items.slice();
    }
  }

  function missedQuestionIds(summary) {
    return summary.items.filter((i) => i.status !== 'correct').map((i) => i.id);
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  function exportMissedMarkdown(attempt, profile, now) {
    const sum = summarize(attempt, profile);
    const missed = sum.items.filter((i) => i.status !== 'correct');
    const lines = [];
    lines.push('# Missed questions: ' + profile.name);
    lines.push('');
    lines.push('Set: ' + attempt.setTitle + ' (' + attempt.mode + ' mode)');
    lines.push('Exported: ' + new Date(now).toISOString().slice(0, 10));
    lines.push('Score: ' + sum.correctCount + ' of ' + sum.total + ' (' + sum.percent.toFixed(1) + '%)');
    lines.push('');
    if (!missed.length) {
      lines.push('No missed questions.');
      return lines.join('\n') + '\n';
    }
    const domainName = (id) => (profile.domains.find((d) => d.id === id) || { name: id }).name;
    missed.forEach((item, n) => {
      const q = attempt.questions[item.index];
      lines.push('## ' + (n + 1) + '. ' + domainName(q.domain) + (q.topic ? ' / ' + q.topic : '') + ' (question ' + (item.index + 1) + ', ' + item.status + ')');
      lines.push('');
      lines.push(q.text);
      lines.push('');
      q.options.forEach((o, oi) => {
        const marks = [];
        if (item.selected.includes(o.id)) marks.push('your answer');
        if (q.correct.includes(o.id)) marks.push('correct');
        lines.push('- ' + optionLabel(oi) + '. ' + o.text + (marks.length ? '  [' + marks.join(', ') + ']' : ''));
      });
      lines.push('');
      if (q.explanation) lines.push('Explanation: ' + q.explanation);
      if (q.optionNotes) {
        Object.keys(q.optionNotes).forEach((k) => {
          const oi = q.options.findIndex((o) => o.id === k);
          if (oi >= 0) lines.push('- Note on "' + q.options[oi].text.slice(0, 50) + (q.options[oi].text.length > 50 ? '...' : '') + '" (' + optionLabel(oi) + '): ' + q.optionNotes[k]);
        });
      }
      lines.push('');
    });
    return lines.join('\n');
  }

  // ---------- library (db) ----------
  const DEFAULT_EXAM_PREFS = { pauseAllowed: true, showStudyTimer: false, shuffleQuestions: true, shuffleOptions: true, keepMissingMinMisses: 2 };

  function createEmptyDb() {
    return { dbVersion: DB_VERSION, appVersion: APP_VERSION, seeded: false, migratedFromV1: null, profiles: {}, sets: {}, attempts: {}, prefs: { pauseAllowed: true, showStudyTimer: false }, examPrefs: {} };
  }

  function normalizeDb(db) {
    const base = createEmptyDb();
    if (!isObj(db)) return base;
    base.dbVersion = typeof db.dbVersion === 'number' ? db.dbVersion : 1;
    base.seeded = !!db.seeded;
    if (isObj(db.migratedFromV1)) base.migratedFromV1 = db.migratedFromV1;
    if (isObj(db.profiles)) base.profiles = db.profiles;
    if (isObj(db.sets)) base.sets = db.sets;
    if (isObj(db.attempts)) base.attempts = db.attempts;
    if (isObj(db.prefs)) base.prefs = Object.assign(base.prefs, db.prefs);
    if (isObj(db.examPrefs)) base.examPrefs = db.examPrefs;
    return base;
  }

  // Upgrades older data in place to the current version. Safe to run more than once.
  function migrateDb(db) {
    let changed = false;
    if (db.dbVersion < 2) {
      Object.keys(db.profiles).forEach((id) => {
        if (!db.examPrefs[id]) {
          db.examPrefs[id] = { pauseAllowed: db.prefs.pauseAllowed !== false, showStudyTimer: !!db.prefs.showStudyTimer, shuffleQuestions: true, shuffleOptions: true, keepMissingMinMisses: 2 };
        }
      });
      Object.keys(db.attempts).forEach((id) => {
        const a = db.attempts[id];
        if (isObj(a) && !a.kind) a.kind = a.retakeOf ? 'retake' : 'normal';
      });
      db.dbVersion = 2;
      changed = true;
    }
    return changed;
  }

  function getExamPrefs(db, examId) {
    const legacy = { pauseAllowed: db.prefs.pauseAllowed !== false, showStudyTimer: !!db.prefs.showStudyTimer };
    return Object.assign({}, DEFAULT_EXAM_PREFS, legacy, (db.examPrefs && db.examPrefs[examId]) || {});
  }

  function setExamPref(db, examId, key, value) {
    if (!(key in DEFAULT_EXAM_PREFS)) return false;
    db.examPrefs[examId] = Object.assign(getExamPrefs(db, examId), { [key]: value });
    return true;
  }

  function seedDb(db, seedProfiles) {
    if (db.seeded) return db;
    seedProfiles.forEach((p) => {
      if (!db.profiles[p.id]) db.profiles[p.id] = clone(p);
    });
    db.seeded = true;
    return db;
  }

  function setKey(examId, setId) {
    return examId + '::' + setId;
  }

  function addProfile(db, profile, opts) {
    const exists = !!db.profiles[profile.id];
    if (exists && !(opts && opts.overwrite)) return { ok: false, conflict: true, message: 'An exam with id "' + profile.id + '" already exists.' };
    db.profiles[profile.id] = clone(profile);
    return { ok: true, replaced: exists, message: (exists ? 'Replaced exam "' : 'Added exam "') + profile.name + '".' };
  }

  function addQuestionSet(db, set, opts) {
    if (!db.profiles[set.examId]) return { ok: false, message: 'Exam "' + set.examId + '" is not in your library.' };
    const key = setKey(set.examId, set.id);
    const exists = !!db.sets[key];
    if (exists && !(opts && opts.overwrite)) return { ok: false, conflict: true, message: 'A question set with id "' + set.id + '" already exists for this exam.' };
    db.sets[key] = clone(set);
    return { ok: true, replaced: exists, message: (exists ? 'Replaced "' : 'Added "') + set.title + '" (' + set.questions.length + ' questions).' };
  }

  function setsForExam(db, examId) {
    return Object.values(db.sets).filter((s) => s.examId === examId).sort((a, b) => a.title.localeCompare(b.title));
  }

  function attemptsForExam(db, examId) {
    return Object.values(db.attempts).filter((a) => a.examId === examId).sort((a, b) => b.startedAt - a.startedAt);
  }

  function inProgressAttempts(db) {
    return Object.values(db.attempts).filter((a) => a.status === 'in-progress').sort((a, b) => b.startedAt - a.startedAt);
  }

  function saveAttempt(db, attempt) {
    db.attempts[attempt.id] = attempt;
  }

  function deleteAttempt(db, id) {
    delete db.attempts[id];
  }

  function deleteSet(db, examId, setId) {
    delete db.sets[setKey(examId, setId)];
  }

  function deleteExam(db, examId) {
    delete db.profiles[examId];
    delete db.examPrefs[examId];
    Object.keys(db.sets).forEach((k) => db.sets[k].examId === examId && delete db.sets[k]);
    Object.keys(db.attempts).forEach((k) => db.attempts[k].examId === examId && delete db.attempts[k]);
  }

  // ---------- backup ----------
  function makeBackup(db, now) {
    return { format: 'backup', formatVersion: FORMAT_VERSION, appVersion: APP_VERSION, createdAt: new Date(now).toISOString(), data: clone(db) };
  }

  function validateBackup(b) {
    const errors = [];
    if (!isObj(b) || b.format !== 'backup') pushErr(errors, '"format" must be "backup".');
    if (isObj(b)) checkVersion(b, errors);
    if (!isObj(b) || !isObj(b.data) || !isObj(b.data.profiles) || !isObj(b.data.sets) || !isObj(b.data.attempts)) {
      pushErr(errors, 'The backup is missing its "data" (profiles, sets, attempts).');
    } else if (typeof b.data.dbVersion === 'number' && b.data.dbVersion > DB_VERSION) {
      pushErr(errors, 'This backup was made by a newer version of the app. Update the app.');
    }
    return { ok: errors.length === 0, errors };
  }

  // mode "merge": incoming items win on matching ids; "replace": library becomes the backup.
  // Backups made by version 1 are upgraded on the way in.
  function restoreBackup(db, backup, mode) {
    const v = validateBackup(backup);
    if (!v.ok) return { ok: false, errors: v.errors, db };
    const incoming = normalizeDb(backup.data);
    migrateDb(incoming);
    const out = mode === 'replace' ? createEmptyDb() : normalizeDb(clone(db));
    const warnings = [];
    Object.keys(incoming.profiles).forEach((id) => {
      const r = validateProfile(incoming.profiles[id]);
      if (r.ok) out.profiles[id] = clone(incoming.profiles[id]);
      else warnings.push('Skipped exam "' + id + '": ' + r.errors[0]);
    });
    Object.keys(incoming.sets).forEach((k) => {
      const s = incoming.sets[k];
      const p = out.profiles[s.examId];
      const r = p ? validateQuestionSet(s, p) : { ok: false, errors: ['its exam is missing'] };
      if (r.ok) out.sets[k] = clone(s);
      else warnings.push('Skipped question set "' + k + '": ' + r.errors[0]);
    });
    Object.keys(incoming.attempts).forEach((id) => {
      const a = incoming.attempts[id];
      if (isObj(a) && Array.isArray(a.questions) && isObj(a.clock) && out.profiles[a.examId]) out.attempts[id] = clone(a);
      else warnings.push('Skipped attempt "' + id + '".');
    });
    Object.keys(incoming.examPrefs).forEach((id) => { if (out.profiles[id]) out.examPrefs[id] = clone(incoming.examPrefs[id]); });
    out.seeded = true;
    out.dbVersion = DB_VERSION;
    out.prefs = Object.assign(out.prefs, incoming.prefs);
    migrateDb(out);
    return { ok: true, db: out, warnings };
  }

  // ---------- storage text <-> db ----------
  // Returns { db, corrupt, tooNew, migrated }. A file from a newer app is never loaded or overwritten.
  function parseDbText(text) {
    if (text == null || text === '') return { db: createEmptyDb(), corrupt: false, tooNew: false, migrated: false };
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return { db: createEmptyDb(), corrupt: true, tooNew: false, migrated: false };
    }
    if (!isObj(raw)) return { db: createEmptyDb(), corrupt: true, tooNew: false, migrated: false };
    if (typeof raw.dbVersion === 'number' && raw.dbVersion > DB_VERSION) return { db: createEmptyDb(), corrupt: false, tooNew: true, migrated: false };
    const db = normalizeDb(raw);
    const migrated = migrateDb(db);
    return { db, corrupt: false, tooNew: false, migrated };
  }

  function serializeDb(db) {
    return JSON.stringify(db);
  }

  // ---------- history and trends ----------
  const finishedOf = (db, examId) => attemptsForExam(db, examId).filter((a) => a.status === 'finished');

  // filter: { mode: 'all'|'exam'|'study', setId: 'all'|<set id> }. Only normal attempts (no retakes or keep-missing runs).
  function historyStats(db, examId, filter) {
    const profile = db.profiles[examId];
    const f = Object.assign({ mode: 'all', setId: 'all' }, filter || {});
    const attempts = finishedOf(db, examId)
      .filter((a) => (a.kind || (a.retakeOf ? 'retake' : 'normal')) === 'normal')
      .filter((a) => f.mode === 'all' || a.mode === f.mode)
      .filter((a) => f.setId === 'all' || a.setId === f.setId)
      .reverse(); // oldest first
    const points = attempts.map((a) => {
      const s = summarize(a, profile);
      return { id: a.id, startedAt: a.startedAt, mode: a.mode, setId: a.setId, setTitle: a.setTitle, percent: s.percent, passed: s.passed, correct: s.correctCount, total: s.total, scaled: s.scaledEstimate, timeUsedMs: s.timeUsedMs, pausedMs: s.pausedMs, perDomain: s.perDomain, perTopic: s.perTopic };
    });
    const domains = profile.domains.map((d) => ({
      id: d.id, name: d.name,
      series: points.map((pt) => { const x = pt.perDomain.find((y) => y.id === d.id); return x && x.total ? x.percent : null; })
    }));
    const topicMap = {};
    points.forEach((pt) => pt.perTopic.forEach((t) => {
      topicMap[t.topic] = topicMap[t.topic] || { topic: t.topic, total: 0, correct: 0 };
      topicMap[t.topic].total += t.total;
      topicMap[t.topic].correct += t.correct;
    }));
    const topics = Object.values(topicMap).map((t) => ({ topic: t.topic, total: t.total, correct: t.correct, percent: t.total ? (t.correct / t.total) * 100 : null }))
      .sort((a, b) => a.percent - b.percent || b.total - a.total || a.topic.localeCompare(b.topic));
    const n = points.length;
    const sum = (arr) => arr.reduce((x, y) => x + y, 0);
    return {
      points, domains, topics,
      count: n,
      averagePercent: n ? sum(points.map((x) => x.percent)) / n : null,
      bestPercent: n ? Math.max.apply(null, points.map((x) => x.percent)) : null,
      latestPercent: n ? points[n - 1].percent : null,
      averageTimeMs: n ? sum(points.map((x) => x.timeUsedMs)) / n : null,
      passCount: points.filter((x) => x.passed).length
    };
  }

  // Questions missed (wrong or unanswered) in at least `minMisses` of the last `window` times they were asked.
  function keepMissing(db, examId, opts) {
    const o = Object.assign({ window: 3, minMisses: 2 }, opts || {});
    const profile = db.profiles[examId];
    const seen = {};
    finishedOf(db, examId).forEach((a) => { // newest first
      a.questions.forEach((q) => {
        const key = questionKey(a, q);
        const rec = (seen[key] = seen[key] || { key, question: q, origin: q.origin || { setId: a.setId, qid: q.id }, outcomes: [], lastMissedAt: 0 });
        if (rec.outcomes.length >= o.window) return;
        const missed = !gradeQuestion(q, a.answers[q.id]).correct;
        rec.outcomes.push(missed);
        if (missed && !rec.lastMissedAt) rec.lastMissedAt = a.finishedAt || a.startedAt;
      });
    });
    return Object.values(seen)
      .map((r) => ({ key: r.key, question: r.question, origin: r.origin, misses: r.outcomes.filter(Boolean).length, seen: r.outcomes.length, lastMissedAt: r.lastMissedAt, domain: r.question.domain, topic: r.question.topic || '' }))
      .filter((r) => r.misses >= o.minMisses && !!profile)
      .sort((a, b) => b.misses - a.misses || b.lastMissedAt - a.lastMissedAt);
  }

  // A synthetic question set holding copies of the given keepMissing entries (ids are renumbered; origin keeps history keys).
  function buildKeepMissingSet(list) {
    return {
      id: 'keep-missing',
      title: 'Questions I keep missing',
      questions: list.map((r, i) => Object.assign(clone(r.question), { id: 'km' + (i + 1), origin: r.origin, fp: r.question.fp || fingerprint(r.question) }))
    };
  }


  // ---------- batch import helpers (v2.1) ----------
  // Natural order: "part2" sorts before "part10".
  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' });
  }

  // "aws-saa-set-02-part3" -> { base: "aws-saa-set-02", part: 3 }, otherwise null.
  function partInfo(setId) {
    const m = /^(.+?)[-_ ]?part[-_ ]?(\d+)$/i.exec(String(setId));
    return m ? { base: m[1], part: Number(m[2]) } : null;
  }

  // Groups of sets (same exam) whose ids look like parts of one set. Only groups with at least 2 parts.
  // `onlyKeys` (optional): keep only groups that include at least one of these set keys.
  function findPartGroups(db, examId, onlyKeys) {
    const groups = {};
    Object.values(db.sets).filter((s) => s.examId === examId).forEach((s) => {
      const pi = partInfo(s.id);
      if (!pi) return;
      const g = (groups[pi.base.toLowerCase()] = groups[pi.base.toLowerCase()] || { base: pi.base, examId, sets: [] });
      g.sets.push({ part: pi.part, set: s });
    });
    return Object.values(groups)
      .filter((g) => g.sets.length >= 2)
      .filter((g) => !onlyKeys || g.sets.some((x) => onlyKeys.indexOf(setKey(examId, x.set.id)) >= 0))
      .map((g) => {
        g.sets.sort((a, b) => a.part - b.part);
        const nums = g.sets.map((x) => x.part);
        const dupes = nums.filter((n, i) => nums.indexOf(n) !== i);
        const missing = [];
        for (let n = 1; n <= Math.max.apply(null, nums); n++) if (nums.indexOf(n) < 0) missing.push(n);
        return { base: g.base, examId, sets: g.sets.map((x) => x.set), parts: nums, missing, duplicates: dupes, questionCount: g.sets.reduce((a, x) => a + x.set.questions.length, 0) };
      });
  }

  function mergedTitle(group) {
    const t = group.sets[0].title || group.base;
    const cleaned = t.replace(/[\s\-:,(]*\bpart[\s\-]*\d+\)?\s*$/i, '').trim();
    return cleaned || group.base;
  }

  // Build one set from a group. Ids become q1..qN in part order; nothing else about the questions changes.
  // Returns { ok, set } or { ok:false, errors }. Does not touch the library.
  function buildMergedSet(db, group) {
    const profile = db.profiles[group.examId];
    if (!profile) return { ok: false, errors: ['Exam "' + group.examId + '" is not in your library.'] };
    if (group.duplicates && group.duplicates.length) return { ok: false, errors: ['Two parts have the same number (' + group.duplicates.join(', ') + '). Fix or delete one first.'] };
    const questions = [];
    group.sets.forEach((s) => s.questions.forEach((q) => questions.push(clone(q))));
    questions.forEach((q, i) => { q.id = 'q' + (i + 1); });
    const set = { format: 'question-set', formatVersion: FORMAT_VERSION, examId: group.examId, id: group.base, title: mergedTitle(group), questions };
    const descs = group.sets.map((s) => s.description).filter(Boolean);
    if (descs.length) set.description = descs[0];
    const v = validateQuestionSet(set, profile);
    if (!v.ok) return { ok: false, errors: v.errors };
    return { ok: true, set };
  }

  // Merge a group into the library. opts.removeParts deletes the part sets afterwards (past results stay).
  function mergePartGroup(db, group, opts) {
    const o = opts || {};
    const key = setKey(group.examId, group.base);
    if (db.sets[key] && !o.overwrite) return { ok: false, conflict: true, message: 'A set with id "' + group.base + '" already exists.' };
    const b = buildMergedSet(db, group);
    if (!b.ok) return { ok: false, message: b.errors.join(' ') };
    db.sets[key] = b.set;
    if (o.removeParts) group.sets.forEach((s) => { if (setKey(s.examId, s.id) !== key) delete db.sets[setKey(s.examId, s.id)]; });
    return { ok: true, message: 'Merged ' + group.sets.length + ' parts into "' + b.set.title + '" (' + b.set.questions.length + ' questions).' + (o.removeParts ? ' The parts were removed.' : ' The parts were kept.') };
  }

  // ---------- study by topic (v2.1) ----------
  function normTopic(t) { return String(t || '').trim().toLowerCase(); }

  // Topics and domains available across all of an exam's sets. Optional setId limits to one set.
  function topicSummary(db, examId, setId) {
    const profile = db.profiles[examId];
    const topics = {};
    const domains = {};
    let total = 0;
    Object.values(db.sets).filter((s) => s.examId === examId && (!setId || setId === 'all' || s.id === setId)).forEach((s) => {
      s.questions.forEach((q) => {
        total++;
        domains[q.domain] = (domains[q.domain] || 0) + 1;
        const k = normTopic(q.topic);
        if (!k) return;
        const t = (topics[k] = topics[k] || { key: k, topic: String(q.topic).trim(), count: 0, domains: {} });
        t.count++;
        t.domains[q.domain] = (t.domains[q.domain] || 0) + 1;
      });
    });
    return {
      total,
      domains: ((profile && profile.domains) || []).map((d) => ({ id: d.id, name: d.name, count: domains[d.id] || 0 })),
      topics: Object.values(topics).sort((a, b) => a.topic.localeCompare(b.topic))
    };
  }

  // A synthetic set of copies of matching questions. opts: { domain, topic (key), setId, count, weakestFirst }.
  // Each copy keeps `origin` and `fp`, so history and "keep missing" still track the original question.
  function buildTopicSet(db, examId, opts) {
    const o = opts || {};
    const history = {};
    if (o.weakestFirst) keepStats(db, examId).forEach((r) => { history[r.key] = r; });
    const picked = [];
    Object.values(db.sets).filter((s) => s.examId === examId && (!o.setId || o.setId === 'all' || s.id === o.setId))
      .sort((a, b) => naturalCompare(a.id, b.id)).forEach((s) => {
        s.questions.forEach((q) => {
          if (o.domain && o.domain !== 'all' && q.domain !== o.domain) return;
          if (o.topic && o.topic !== 'all' && normTopic(q.topic) !== o.topic) return;
          const fp = q.fp || fingerprint(q);
          const h = history[examId + '::' + s.id + '::' + q.id + '::' + fp];
          picked.push({ q, setId: s.id, fp, rate: h && h.seen ? h.misses / h.seen : -1, seen: h ? h.seen : 0 });
        });
      });
    if (o.weakestFirst) picked.sort((a, b) => (b.rate - a.rate) || (a.seen - b.seen)); // highest recent miss rate first; questions never asked sort last
    const n = Math.max(1, Math.min(picked.length, Math.floor(Number(o.count)) || picked.length));
    const chosen = picked.slice(0, n);
    return {
      id: 'topic-study',
      title: 'Study by topic',
      questions: chosen.map((x, i) => Object.assign(clone(x.q), { id: 't' + (i + 1), origin: { setId: x.setId, qid: x.q.id }, fp: x.fp }))
    };
  }

  // Per-question recent miss counts for every question that has history (window 3).
  function keepStats(db, examId) {
    return keepMissing(db, examId, { window: 3, minMisses: 0 }).map((r) => ({ key: r.key, misses: r.misses, seen: r.seen }));
  }

  return {
    APP_VERSION,
    FORMAT_VERSION,
    DB_VERSION,
    fixedOrderReason,
    shuffleCopy,
    fingerprint,
    optionLabel,
    correctLabels,
    questionKey,
    getExamPrefs,
    setExamPref,
    migrateDb,
    historyStats,
    keepMissing,
    buildKeepMissingSet,
    naturalCompare,
    partInfo,
    findPartGroups,
    buildMergedSet,
    mergePartGroup,
    topicSummary,
    buildTopicSet,
    validateProfile,
    validateQuestionSet,
    parseImport,
    gradeQuestion,
    estimateScaled,
    createAttempt,
    tick,
    pauseAttempt,
    resumeAttempt,
    activeMs,
    remainingMs,
    isExpired,
    finishAttempt,
    restoreAttempt,
    currentQuestion,
    goTo,
    toggleOption,
    clearAnswer,
    toggleFlag,
    checkQuestion,
    progressCounts,
    summarize,
    filterItems,
    missedQuestionIds,
    formatDuration,
    exportMissedMarkdown,
    createEmptyDb,
    normalizeDb,
    seedDb,
    setKey,
    addProfile,
    addQuestionSet,
    setsForExam,
    attemptsForExam,
    inProgressAttempts,
    saveAttempt,
    deleteAttempt,
    deleteSet,
    deleteExam,
    makeBackup,
    validateBackup,
    restoreBackup,
    parseDbText,
    serializeDb
  };
});
