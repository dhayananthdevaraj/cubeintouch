// src/pages/TaggyMcq.jsx
//
// Taggy's MCQ space — rendered inside Taggy.jsx's own "COD / MCQ" tab (see
// that file), kept in its own file/state tree on purpose so re-adding MCQ
// support here can never touch Taggy's already-working COD/programming flow.
//
// A QB's own question list (fetchQuestionsForQb) already carries everything
// update_mcq_question needs, tags included, with no per-id fetch at all —
// that path is ready the instant the one search call returns, same as
// Taggy's own QB-MCQ path already does.
//
// Test search here uses fetchTestQuestionsList (GET /api/questions/test/
// {testId}), NOT Taggy.jsx's fetchTestDetail (GET /api/v2/test/{testId}) —
// confirmed via a real test where the latter came back without usable MCQ
// data while the former carried it in full. That's the opposite of the
// COD-side finding that made fetchTestDetail the reliable source there, so
// the COD space's own call is untouched; extractTestSections itself accepts
// either response shape, so no second parser was needed.
//
// IMPORTANT: a test's own per-question item (either endpoint) has NO `tags`
// field at all — confirmed via a real captured response. normalizeMcqTestListItem
// leaves tags as [] for that reason. Real tags DO exist for these questions
// though — GET /api/mcq_question/{q_id} (fetchRawMcqQuestion) carries them
// under entity.learning[0].tags, confirmed via a real captured response.
// fetchRealTagsForTestItems below fetches that, per test-sourced question,
// right after the list loads, and merges the real tags in — same per-id-GET
// pattern Taggy.jsx's COD space already uses for its own detail fetch, batched
// the same way to avoid hammering the API. Until that resolves for a given
// question, its tags are shown as loading, and "Add to existing tags" is
// blocked for it specifically rather than risking a silent overwrite with an
// empty "existing" list.
import { useState } from "react";
import {
  searchQuestionBanksByName,
  fetchQuestionsForQb,
  searchTestsByName,
  fetchTestQuestionsList,
  extractTestSections,
  classifyTestListItemType,
  classifyQuestionType,
  normalizeMcqListItem,
  normalizeMcqTestListItem,
  fetchRawMcqQuestion,
  buildMcqUpdatePayload,
  updateMcqQuestion,
  extractQuestionText,
} from "../services/examlyQbClient";
import { useGlobalToken } from "../context/useGlobalToken";
import { DEPARTMENT_IDS } from "../config";
import { UNIVERSITY_DEPARTMENT_IDS } from "../configUniversity";
import "./Taggy.css";

const APPLY_CONCURRENCY = 3;
const MAX_BATCH_SOURCES = 10;
const TAG_FETCH_BATCH_SIZE = 3; // how many per-id tag GETs run concurrently per batch — mirrors Taggy.jsx's own COD detail-fetch batching
const TAG_FETCH_COOLDOWN_MS = 700;

function parseBatchNames(input) {
  return [...new Set(input.split("\n").map((n) => n.trim()).filter(Boolean))].slice(0, MAX_BATCH_SOURCES);
}

const STEPS = [
  { key: "search", label: "Find source", sub: "Select QB or Test" },
  { key: "candidates", label: "Pick exact match", sub: "Validate destination" },
  { key: "results", label: "Update tags", sub: "Apply to Examly" },
];

const RECENT_KEY_PREFIX = "tgy_recent_mcq_";
const MAX_RECENT = 5;

/** Last few distinct search terms per method, kept in localStorage (own prefix — doesn't share Taggy's COD-space recent list). */
function loadRecent(method) {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY_PREFIX + method) || "[]"); } catch { return []; }
}
function saveRecent(method, name) {
  const next = [name, ...loadRecent(method).filter((n) => n.toLowerCase() !== name.toLowerCase())].slice(0, MAX_RECENT);
  try { localStorage.setItem(RECENT_KEY_PREFIX + method, JSON.stringify(next)); } catch { /* storage unavailable — recent search list just won't persist */ }
  return next;
}

function parseTagInput(input) {
  return [...new Set(input.split(",").map((t) => t.trim()).filter(Boolean))];
}

/** Same add/replace semantics as Taggy's COD space. For a test-sourced question existingTags is always [] (tags aren't visible from that source), so "add" naturally collapses to "exactly what was typed" instead of silently pretending to merge with tags it can't see. */
function computeNewTags(existingTags, tagsToApply, mode) {
  if (mode === "replace") return [...new Set(tagsToApply)];
  const seen = new Set();
  const result = [];
  [...existingTags, ...tagsToApply].forEach((t) => {
    const key = t.toLowerCase();
    if (!seen.has(key)) { seen.add(key); result.push(t); }
  });
  return result;
}

/** Which ids in these test sections are confirmed MCQ — the inverse of Taggy.jsx's excludeMcqFromSections (that space is COD-only; this one is MCQ-only). */
function onlyMcqSections(sections, itemsById) {
  return sections
    .map((s) => ({ name: s.name, ids: s.ids.filter((id) => classifyTestListItemType(itemsById.get(id)) === "mcq") }))
    .filter((s) => s.ids.length > 0);
}

function Loader({ message }) {
  return (
    <div className="tgy-loader">
      <div className="tgy-loader-ring" />
      <div className="tgy-loader-body">
        <p className="tgy-loader-text">{message}</p>
        <div className="tgy-loader-track tgy-loader-track--indeterminate">
          <div className="tgy-loader-fill" />
        </div>
      </div>
    </div>
  );
}

function Stepper({ current }) {
  const idx = STEPS.findIndex((s) => s.key === current);
  return (
    <div className="tgy-stepper">
      {STEPS.map((s, i) => (
        <div key={s.key} className={`tgy-step ${i === idx ? "tgy-step--active" : i < idx ? "tgy-step--done" : ""}`}>
          <span className="tgy-step-dot">{i < idx ? "✓" : i + 1}</span>
          <span className="tgy-step-text">
            <span className="tgy-step-label">{s.label}</span>
            <span className="tgy-step-sub">{s.sub}</span>
          </span>
          {i < STEPS.length - 1 && <span className="tgy-step-line" />}
        </div>
      ))}
    </div>
  );
}

export default function TaggyMcq() {
  const { token } = useGlobalToken();

  const [view, setView] = useState("search"); // "search" | "candidates" | "results"
  const [orgType, setOrgType] = useState("university");
  const [method, setMethod] = useState("qb"); // "qb" | "test"

  const [inputMode, setInputMode] = useState("single"); // "single" | "batch"
  const [qbName, setQbName] = useState("");
  const [qbCandidates, setQbCandidates] = useState(null);
  const [testName, setTestName] = useState("");
  const [testCandidates, setTestCandidates] = useState(null);
  const [batchInput, setBatchInput] = useState("");
  const [batchIssues, setBatchIssues] = useState([]);

  const [recentQb, setRecentQb] = useState(() => loadRecent("qb"));
  const [recentTest, setRecentTest] = useState(() => loadRecent("test"));

  const [sourceLabel, setSourceLabel] = useState("");
  const [testSections, setTestSections] = useState([]);
  const [testQuestionsById, setTestQuestionsById] = useState(() => new Map());
  const [checkedSections, setCheckedSections] = useState(() => new Set());
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const [questions, setQuestions] = useState([]); // {id, questionText, raw, error, source: "qb"|"test", sourceLabel?}
  const [selected, setSelected] = useState(() => new Set());

  // ── Tag update popup ────────────────────────────────────────────────────
  const [modalOpen, setModalOpen] = useState(false);
  const [phase, setPhase] = useState("idle"); // "idle" | "confirm" | "running" | "done"
  const [tagInput, setTagInput] = useState("");
  const [tagMode, setTagMode] = useState("add"); // "add" | "replace"
  const [tagTargets, setTagTargets] = useState([]);
  const [applyResults, setApplyResults] = useState({});
  const [applyDone, setApplyDone] = useState(0);

  const departmentIds = orgType === "university" ? UNIVERSITY_DEPARTMENT_IDS : DEPARTMENT_IDS;
  const readyQuestions = questions.filter((q) => !q.error && q.raw);
  const selectedQuestions = readyQuestions.filter((q) => selected.has(q.id));
  const allReadySelected = readyQuestions.length > 0 && selectedQuestions.length === readyQuestions.length;
  const tagsToApply = parseTagInput(tagInput);
  const distinctSources = new Set(questions.map((q) => q.sourceLabel).filter(Boolean)).size;
  const candidates = method === "qb" ? qbCandidates : testCandidates;
  const recentNames = method === "qb" ? recentQb : recentTest;
  function selectRecent(name) {
    if (method === "qb") { setQbName(name); handleSearchQb(name); }
    else { setTestName(name); handleSearchTest(name); }
  }

  function toggleSelected(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function selectAllReady() { setSelected(new Set(readyQuestions.map((q) => q.id))); }
  function selectNone() { setSelected(new Set()); }

  function resetAllDownstream() {
    setQuestions([]);
    setSelected(new Set());
    setApplyResults({});
    setTestSections([]);
    setTestQuestionsById(new Map());
    setCheckedSections(new Set());
    setSourceLabel("");
    setBatchIssues([]);
    setError("");
    setStatus("");
  }

  function clearEverything() {
    setQbCandidates(null);
    setTestCandidates(null);
    setBatchInput("");
    resetAllDownstream();
  }

  function switchMethod(next) {
    if (next === method) return;
    setMethod(next);
    clearEverything();
    setView("search");
  }
  function switchOrg(next) {
    if (next === orgType) return;
    setOrgType(next);
    clearEverything();
    setView("search");
  }

  function backToSearch() { setView("search"); }
  function backToCandidates() { setView(candidates ? "candidates" : "search"); }

  /** Loads (or reloads, on a section-checkbox toggle) a set of test-sourced MCQ ids straight from the already-fetched itemsById — no network call for the question content itself, since the test detail call already carries everything but tags. Real tags are fetched separately right after, per id (see fetchRealTagsForTestItems). */
  function loadTestQuestions(ids, itemsMap) {
    const initial = ids.map((id) => {
      const item = itemsMap.get(id);
      return {
        id, error: null, source: "test", tagsLoading: true, tagsError: null,
        questionText: extractQuestionText(item?.question_data),
        raw: normalizeMcqTestListItem(item || {}, token),
      };
    });
    setQuestions(initial);
    setSelected(new Set(initial.map((q) => q.id)));
    fetchRealTagsForTestItems(ids);
  }

  /**
   * GET /api/mcq_question/{q_id} per test-sourced id, batched the same way
   * Taggy.jsx's COD space batches its own detail fetch — confirmed via a
   * real captured response to carry the question's real tags
   * (entity.learning[0].tags), which a test's own list item never has at
   * all. Only touches `tags` on the matching question — every other field
   * stays sourced from the test list item, which is already confirmed
   * reliable for those. A per-id failure only affects that one question
   * (tagsError set, tagsLoading cleared) — the rest of the batch continues.
   */
  async function fetchRealTagsForTestItems(ids) {
    for (let start = 0; start < ids.length; start += TAG_FETCH_BATCH_SIZE) {
      const batch = ids.slice(start, start + TAG_FETCH_BATCH_SIZE);
      await Promise.all(batch.map(async (id) => {
        try {
          const entity = await fetchRawMcqQuestion({ token, qId: id });
          setQuestions((prev) => prev.map((q) => (q.id === id && q.source === "test"
            ? { ...q, tagsLoading: false, tagsError: null, raw: { ...q.raw, tags: entity.tags || [] } }
            : q)));
        } catch (err) {
          setQuestions((prev) => prev.map((q) => (q.id === id && q.source === "test"
            ? { ...q, tagsLoading: false, tagsError: err.message || "Failed to load tags" }
            : q)));
        }
      }));
      if (start + TAG_FETCH_BATCH_SIZE < ids.length) {
        await new Promise((resolve) => setTimeout(resolve, TAG_FETCH_COOLDOWN_MS));
      }
    }
  }

  // ── Method 1: QB search ──────────────────────────────────────────────────
  async function handleSearchQb(nameOverride) {
    const name = (nameOverride ?? qbName).trim();
    if (!name) { setError("Enter a QB name."); return; }
    setQbName(name);
    setError("");
    setStatus(`Searching for "${name}"...`);
    try {
      const banks = await searchQuestionBanksByName({ token, departmentIds, qbName: name });
      setStatus("");
      if (!banks.length) { setError(`No question banks found matching "${name}".`); return; }
      setRecentQb(saveRecent("qb", name));
      setQbCandidates(banks);
      setView("candidates");
    } catch (err) {
      setError(err.message || "Failed to search."); setStatus("");
    }
  }

  async function handleSelectQb(qb) {
    resetAllDownstream();
    setView("results");
    setSourceLabel(qb.qb_name);
    setStatus(`Fetching questions from "${qb.qb_name}"...`);
    try {
      const fetched = await fetchQuestionsForQb({ token, qb });
      const mcqOnly = fetched.filter((q) => classifyQuestionType(q.questionType) === "mcq");
      setStatus("");
      if (!mcqOnly.length) { setError(`QB "${qb.qb_name}" has no MCQ questions (use the COD tab for programming questions).`); return; }
      setQuestions(mcqOnly.map((q) => ({
        id: q.id, questionText: q.questionText, error: null, source: "qb",
        raw: normalizeMcqListItem(q.raw, token),
      })));
      setSelected(new Set(mcqOnly.map((q) => q.id)));
    } catch (err) {
      setError(err.message || "Failed to fetch."); setStatus("");
    }
  }

  // ── Method 2: Test search ────────────────────────────────────────────────
  async function handleSearchTest(nameOverride) {
    const name = (nameOverride ?? testName).trim();
    if (!name) { setError("Enter a test name."); return; }
    setTestName(name);
    setError("");
    setStatus(`Searching for "${name}"...`);
    try {
      const tests = await searchTestsByName({ token, departmentIds, testName: name });
      setStatus("");
      if (!tests.length) { setError(`No tests found matching "${name}".`); return; }
      setRecentTest(saveRecent("test", name));
      setTestCandidates(tests);
      setView("candidates");
    } catch (err) {
      setError(err.message || "Failed to search."); setStatus("");
    }
  }

  async function handleSelectTest(test) {
    resetAllDownstream();
    setView("results");
    setSourceLabel(test.testName);
    setStatus(`Fetching test "${test.testName}"...`);
    try {
      const detail = await fetchTestQuestionsList({ token, testId: test.testId });
      const { sections: allSections, itemsById } = extractTestSections(detail);
      const sections = onlyMcqSections(allSections, itemsById);
      setTestSections(sections);
      setTestQuestionsById(itemsById);

      if (!allSections.length) { setStatus(""); setError(`Test "${test.testName}" has no question sections.`); return; }
      if (!sections.length) {
        setStatus("");
        setError(`Test "${test.testName}" has no MCQ questions (use the COD tab for programming questions).`);
        return;
      }

      setCheckedSections(new Set(sections.map((s) => s.name)));
      loadTestQuestions(sections.flatMap((s) => s.ids), itemsById);
      setStatus("");
    } catch (err) {
      setError(err.message || "Failed to fetch."); setStatus("");
    }
  }

  function toggleTestSection(name) {
    const next = new Set(checkedSections);
    if (next.has(name)) next.delete(name); else next.add(name);
    setCheckedSections(next);

    const ids = testSections.filter((s) => next.has(s.name)).flatMap((s) => s.ids);
    if (ids.length) loadTestQuestions(ids, testQuestionsById);
    else { setQuestions([]); setSelected(new Set()); }
  }

  // ── Method 3: Batch (up to MAX_BATCH_SOURCES QB or Test names) ──────────
  async function handleBatchProcess() {
    const names = parseBatchNames(batchInput);
    if (!names.length) { setError(`Enter at least one ${method === "qb" ? "QB" : "test"} name (one per line).`); return; }
    setError("");
    resetAllDownstream();
    setView("results");

    const combined = [];
    const issues = [];

    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      setStatus(`Resolving ${i + 1}/${names.length}: "${name}"...`);
      try {
        if (method === "qb") {
          const banks = await searchQuestionBanksByName({ token, departmentIds, qbName: name });
          if (!banks.length) { issues.push({ name, message: "No QB found" }); continue; }
          if (banks.length > 1) { issues.push({ name, message: `${banks.length} QBs matched — ambiguous, use Single search to pick one` }); continue; }
          const qb = banks[0];
          const fetched = await fetchQuestionsForQb({ token, qb });
          const mcqOnly = fetched.filter((q) => classifyQuestionType(q.questionType) === "mcq");
          if (!mcqOnly.length) { issues.push({ name, message: "QB has no MCQ questions" }); continue; }
          mcqOnly.forEach((q) => combined.push({
            id: q.id, questionText: q.questionText, error: null, source: "qb", sourceLabel: qb.qb_name,
            raw: normalizeMcqListItem(q.raw, token),
          }));
        } else {
          const tests = await searchTestsByName({ token, departmentIds, testName: name });
          if (!tests.length) { issues.push({ name, message: "No test found" }); continue; }
          if (tests.length > 1) { issues.push({ name, message: `${tests.length} tests matched — ambiguous, use Single search to pick one` }); continue; }
          const test = tests[0];
          const detail = await fetchTestQuestionsList({ token, testId: test.testId });
          const { sections: allSections, itemsById } = extractTestSections(detail);
          const sections = onlyMcqSections(allSections, itemsById);
          if (!allSections.length) { issues.push({ name, message: "Test has no question sections" }); continue; }
          if (!sections.length) { issues.push({ name, message: "No MCQ questions (use the COD tab for programming)" }); continue; }
          sections.flatMap((s) => s.ids).forEach((id) => {
            const item = itemsById.get(id);
            combined.push({
              id, error: null, source: "test", sourceLabel: test.testName, tagsLoading: true, tagsError: null,
              questionText: extractQuestionText(item?.question_data),
              raw: normalizeMcqTestListItem(item || {}, token),
            });
          });
        }
      } catch (err) {
        issues.push({ name, message: err.message || "Failed" });
      }
    }

    setBatchIssues(issues);
    setSourceLabel(`Batch — ${names.length - issues.length} of ${names.length} source(s) resolved`);

    if (!combined.length) { setStatus(""); setError(`No MCQ questions found across any of the ${names.length} name(s) provided.`); return; }
    setQuestions(combined);
    setSelected(new Set(combined.map((q) => q.id)));
    setStatus("");
    fetchRealTagsForTestItems(combined.filter((q) => q.source === "test").map((q) => q.id));
  }

  // ── Tag update popup ─────────────────────────────────────────────────────
  function openModal() {
    setTagInput("");
    setTagMode("add");
    setPhase("idle");
    setApplyResults({});
    setApplyDone(0);
    setModalOpen(true);
  }
  function closeModal() { setModalOpen(false); }

  function handleContinueToConfirm() {
    if (!tagsToApply.length) return;
    setTagTargets(selectedQuestions);
    setPhase("confirm");
  }

  async function runTagUpdate() {
    setPhase("running");
    const pending = {};
    tagTargets.forEach((q) => { pending[q.id] = { status: "pending" }; });
    setApplyResults(pending);
    setApplyDone(0);

    let idx = 0;
    let done = 0;
    async function worker() {
      while (idx < tagTargets.length) {
        const q = tagTargets[idx++];
        try {
          const existing = q.raw.tags || [];
          const newTags = computeNewTags(existing, tagsToApply, tagMode);
          const payload = buildMcqUpdatePayload(q.raw);
          payload.tags = newTags;
          await updateMcqQuestion({ token, qId: q.id, payload });
          setQuestions((prev) => prev.map((qq) => (qq.id === q.id ? { ...qq, raw: { ...qq.raw, tags: newTags } } : qq)));
          setApplyResults((prev) => ({ ...prev, [q.id]: { status: "done" } }));
        } catch (err) {
          setApplyResults((prev) => ({ ...prev, [q.id]: { status: "error", message: err.message || "Failed" } }));
        } finally {
          done++;
          setApplyDone(done);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(APPLY_CONCURRENCY, tagTargets.length) }, worker));
    setPhase("done");
  }

  const appliedDone = Object.values(applyResults).filter((r) => r.status === "done").length;
  const appliedError = Object.values(applyResults).filter((r) => r.status === "error").length;

  return (
    <div>
      <p className="tgy-subtitle" style={{ marginTop: -4, marginBottom: 16 }}>
        Bulk-update tags on MCQ questions found by QB or Test name — writes directly to Examly via
        update_mcq_question. Test-sourced questions don't carry tags in their own list, so their current
        tags are fetched per question right after — if that fails for one, typed tag(s) are applied
        directly for it rather than merged with an "existing" list that couldn't be confirmed.
      </p>

      <Stepper current={view} />

      {view === "search" && (
        <>
        <div className="tgy-card tgy-card--hero">
          <p className="tgy-sec-label"><span className="tgy-sec-num">1</span> Organization sector</p>
          <div className="tgy-segmented">
            <button className={orgType === "university" ? "tgy-seg-btn tgy-seg-btn--active" : "tgy-seg-btn"} onClick={() => switchOrg("university")}>University</button>
            <button className={orgType === "corporate" ? "tgy-seg-btn tgy-seg-btn--active" : "tgy-seg-btn"} onClick={() => switchOrg("corporate")}>Corporate</button>
          </div>

          <p className="tgy-sec-label"><span className="tgy-sec-num">2</span> Search target</p>
          <div className="tgy-method-tabs">
            <button className={`tgy-method-tab ${method === "qb" ? "tgy-method-tab--active" : ""}`} onClick={() => switchMethod("qb")}>
              <span className="tgy-method-icon">📚</span>
              <span>
                <strong>Search by QB</strong><span className="tgy-method-badge">MCQ Only</span>
                <small>Find a Question Bank by name — its MCQ questions carry real tags.</small>
              </span>
              <span className="tgy-method-radio" />
            </button>
            <button className={`tgy-method-tab ${method === "test" ? "tgy-method-tab--active" : ""}`} onClick={() => switchMethod("test")}>
              <span className="tgy-method-icon">📝</span>
              <span>
                <strong>Search by Test</strong><span className="tgy-method-badge">MCQ Only</span>
                <small>Find an assessment/test by name — tags aren't visible from this source.</small>
              </span>
              <span className="tgy-method-radio" />
            </button>
          </div>

          <p className="tgy-sec-label">
            <span className="tgy-sec-num">3</span> Query mode
            <span className="tgy-sec-hint">Process up to {MAX_BATCH_SOURCES} {method === "qb" ? "banks" : "tests"} simultaneously</span>
          </p>
          <div className="tgy-segmented" style={{ marginTop: 0 }}>
            <button className={inputMode === "single" ? "tgy-seg-btn tgy-seg-btn--active" : "tgy-seg-btn"} onClick={() => setInputMode("single")}>Single</button>
            <button className={inputMode === "batch" ? "tgy-seg-btn tgy-seg-btn--active" : "tgy-seg-btn"} onClick={() => setInputMode("batch")}>Batch (up to {MAX_BATCH_SOURCES})</button>
          </div>

          <p className="tgy-sec-label"><span className="tgy-sec-num">4</span> {method === "qb" ? "Question bank name" : "Test name"}</p>
          {inputMode === "single" ? (
            method === "qb" ? (
              <>
                <div className="tgy-actions-row" style={{ marginTop: 0 }}>
                  <div className="tgy-search-wrap">
                    <span className="tgy-search-icon">🔍</span>
                    <input className="tgy-input" value={qbName} onChange={(e) => setQbName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchQb()} placeholder="Exact or near QB name..." autoFocus />
                  </div>
                  <button className="tgy-btn tgy-btn--primary" onClick={() => handleSearchQb()} disabled={!!status}>🔍 Search QBs</button>
                </div>
              </>
            ) : (
              <>
                <div className="tgy-actions-row" style={{ marginTop: 0 }}>
                  <div className="tgy-search-wrap">
                    <span className="tgy-search-icon">🔍</span>
                    <input className="tgy-input" value={testName} onChange={(e) => setTestName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchTest()} placeholder="Exact or near test name..." autoFocus />
                  </div>
                  <button className="tgy-btn tgy-btn--primary" onClick={() => handleSearchTest()} disabled={!!status}>🔍 Search Tests</button>
                </div>
              </>
            )
          ) : (
            <>
              <label className="tgy-label">
                {method === "qb" ? "Question Bank names" : "Test names"} — one per line, up to {MAX_BATCH_SOURCES}.
                A name matching anything other than exactly one {method === "qb" ? "QB" : "test"} is skipped (shown after processing) — use Single search for those.
              </label>
              <textarea className="tgy-input tgy-batch-textarea" value={batchInput} onChange={(e) => setBatchInput(e.target.value)}
                placeholder={method === "qb" ? "QB name 1\nQB name 2\n..." : "Test name 1\nTest name 2\n..."} rows={6} />
              <div className="tgy-actions-row">
                <span className="tgy-muted">{parseBatchNames(batchInput).length}/{MAX_BATCH_SOURCES} name(s) ready</span>
                <button className="tgy-btn tgy-btn--primary" onClick={handleBatchProcess} disabled={!!status || !parseBatchNames(batchInput).length}>
                  Process All
                </button>
              </div>
            </>
          )}

          {inputMode === "single" && recentNames.length > 0 && (
            <div className="tgy-recent-row">
              <span className="tgy-recent-label">Recent searches:</span>
              {recentNames.map((n) => (
                <button key={n} type="button" className="tgy-recent-chip" onClick={() => selectRecent(n)} disabled={!!status}>{n}</button>
              ))}
            </div>
          )}

          <div className="tgy-tip-box">
            <span className="tgy-tip-icon">⚡</span>
            <span>
              <strong>Pro Tip:</strong> Search matches a partial or near-exact {method === "qb" ? "QB" : "test"} name —
              you don't need the exact full title.
            </span>
          </div>

          {status && <Loader message={status} />}
          {error && <p className="tgy-alert tgy-alert--error">{error}</p>}
        </div>

        <div className="tgy-empty-preview">
          <div className="tgy-empty-preview-icon">ℹ️</div>
          <p className="tgy-empty-preview-title">Results will appear in Step 2: Pick exact match</p>
          <p className="tgy-empty-preview-text">
            {method === "qb"
              ? "Once you initiate the search, Question Banks with their question counts will load here for verification."
              : "Once you initiate the search, Tests matching your search will load here for verification."}
          </p>
        </div>
        </>
      )}

      {view === "candidates" && candidates && (
        <div className="tgy-card">
          <button className="tgy-back" onClick={backToSearch}>← Back</button>
          <h2 className="tgy-section-title">{candidates.length} {method === "qb" ? "question bank" : "test"}{candidates.length > 1 ? "s" : ""} matched</h2>
          <p className="tgy-muted">The same name can exist in more than one department — pick the right one.</p>
          <div className="tgy-candidate-grid">
            {method === "qb"
              ? candidates.map((qb) => (
                <button key={qb.qb_id} className="tgy-candidate" onClick={() => handleSelectQb(qb)}>
                  <span className="tgy-candidate-name">{qb.qb_name}</span>
                  <span className="tgy-muted">{qb.qb_id}{qb.questionCount != null ? ` · ${qb.questionCount} questions` : ""}</span>
                </button>
              ))
              : candidates.map((t) => (
                <button key={t.testId} className="tgy-candidate" onClick={() => handleSelectTest(t)}>
                  <span className="tgy-candidate-name">{t.testName}</span>
                  <span className="tgy-muted">{t.testCode} · {t.testType}</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {view === "results" && (
        <div className="tgy-card">
          <button className="tgy-back" onClick={backToCandidates}>← Back</button>

          <div className="tgy-result-header">
            <div>
              <strong>{sourceLabel}</strong>
              {questions.length > 0 && (
                <span className="tgy-muted">
                  {" "}— {questions.length} MCQ question(s) found, {selectedQuestions.length} selected
                </span>
              )}
            </div>
            {questions.length > 0 && (
              <div className="tgy-actions-row">
                <label className="tgy-checkbox">
                  <input type="checkbox" checked={allReadySelected} onChange={(e) => (e.target.checked ? selectAllReady() : selectNone())} />
                  Select all
                </label>
                <button className="tgy-btn tgy-btn--primary" onClick={openModal}
                  disabled={!selectedQuestions.length || selectedQuestions.some((q) => q.tagsLoading)}>
                  🏷️ Update Tags ({selectedQuestions.length})
                </button>
              </div>
            )}
          </div>

          {batchIssues.length > 0 && (
            <div className="tgy-alert tgy-alert--warn" style={{ display: "block" }}>
              <strong>{batchIssues.length} name(s) skipped:</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {batchIssues.map((issue) => <li key={issue.name}>{issue.name} — {issue.message}</li>)}
              </ul>
            </div>
          )}

          {method === "test" && testSections.length > 0 && (
            <div className="tgy-sections-filter">
              <span className="tgy-label" style={{ marginBottom: 0 }}>
                Sections ({testSections.reduce((sum, s) => sum + s.ids.length, 0)} MCQ question(s) total) —
                a section's name doesn't reliably indicate type either way.
              </span>
              <div className="tgy-sections-chips">
                {testSections.map((s) => (
                  <label key={s.name} className="tgy-section-chip">
                    <input
                      type="checkbox"
                      checked={checkedSections.has(s.name)}
                      onChange={() => toggleTestSection(s.name)}
                    />
                    {s.name} ({s.ids.length})
                  </label>
                ))}
              </div>
            </div>
          )}

          {status && <Loader message={status} />}
          {error && <p className="tgy-alert tgy-alert--error">{error}</p>}

          {questions.length > 0 && (
            <div className="tgy-list">
              {questions.map((q) => {
                const result = applyResults[q.id];
                return (
                  <div className="tgy-q-item" key={q.id}>
                    <input type="checkbox" className="tgy-q-checkbox" checked={selected.has(q.id)}
                      onChange={() => toggleSelected(q.id)} disabled={!q.raw} />
                    <div className="tgy-q-body">
                      <div className="tgy-q-head">
                        <span className="tgy-qid">{q.id}</span>
                        <span className="tgy-qtext">{q.questionText || "..."}</span>
                        {distinctSources > 1 && q.sourceLabel && <span className="tgy-muted">· {q.sourceLabel}</span>}
                        {result && (
                          <span className={`tgy-badge tgy-badge--${result.status}`}>
                            {result.status === "pending" ? "Updating…" : result.status === "done" ? "Updated" : `Failed: ${result.message}`}
                          </span>
                        )}
                      </div>
                      {q.error && <p className="tgy-alert tgy-alert--error">{q.error}</p>}
                      {q.raw && (
                        <div className="tgy-tags">
                          {q.source === "test" && q.tagsLoading
                            ? <span className="tgy-muted">Loading tags…</span>
                            : q.source === "test" && q.tagsError
                            ? <span className="tgy-muted">Tags unavailable ({q.tagsError}) — typed tag(s) will be applied directly</span>
                            : (q.raw.tags?.length
                              ? q.raw.tags.map((t) => <span key={t} className="tgy-tag-chip">{t}</span>)
                              : <span className="tgy-muted">No tags</span>)}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {modalOpen && (
        <div className="tgy-modal-backdrop" onClick={(phase === "idle" || phase === "confirm") ? closeModal : undefined}>
          <div className="tgy-modal" onClick={(e) => e.stopPropagation()}>
            {phase === "idle" && (
              <>
                <h3 className="tgy-modal-title">Update Tags</h3>
                <p className="tgy-muted">Applies to {selectedQuestions.length} selected question(s).</p>
                {selectedQuestions.some((q) => q.tagsError) && (
                  <p className="tgy-alert tgy-alert--warn">
                    Current tags failed to load for {selectedQuestions.filter((q) => q.tagsError).length} selected
                    question(s) — "Add to existing tags" will simply set exactly what you type below for those.
                  </p>
                )}
                <label className="tgy-label">Tag(s) — comma separated</label>
                <input className="tgy-input" style={{ width: "100%" }} autoFocus value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleContinueToConfirm()}
                  placeholder="e.g. Recursion, Arrays" />
                <div className="tgy-radio-row">
                  <label><input type="radio" checked={tagMode === "add"} onChange={() => setTagMode("add")} /> Add to existing tags</label>
                  <label><input type="radio" checked={tagMode === "replace"} onChange={() => setTagMode("replace")} /> Replace all tags</label>
                </div>
                <div className="tgy-modal-actions">
                  <button className="tgy-btn tgy-btn--ghost" onClick={closeModal}>Cancel</button>
                  <button className="tgy-btn tgy-btn--primary" disabled={!tagsToApply.length} onClick={handleContinueToConfirm}>Continue</button>
                </div>
              </>
            )}
            {phase === "confirm" && (
              <>
                <h3 className="tgy-modal-title">Confirm update</h3>
                <p className="tgy-alert tgy-alert--warn">
                  Writes directly to {tagTargets.length} live question(s) on Examly — not reversible from here.
                </p>
                <p className="tgy-muted">
                  {tagMode === "replace" ? "Replace all tags with:" : "Add tag(s):"} <strong>{tagsToApply.join(", ")}</strong>
                </p>
                <div className="tgy-modal-actions">
                  <button className="tgy-btn tgy-btn--ghost" onClick={() => setPhase("idle")}>Back</button>
                  <button className="tgy-btn tgy-btn--danger" onClick={runTagUpdate}>Confirm — Update {tagTargets.length}</button>
                </div>
              </>
            )}
            {phase === "running" && (
              <div className="tgy-progress">
                <div className="tgy-spinner" />
                <p>Updating... {applyDone}/{tagTargets.length}</p>
                <div className="tgy-progress-track"><div className="tgy-progress-fill" style={{ width: `${tagTargets.length ? (applyDone / tagTargets.length) * 100 : 0}%` }} /></div>
              </div>
            )}
            {phase === "done" && (
              <>
                <h3 className="tgy-modal-title">Done</h3>
                <p className="tgy-muted">{appliedDone} updated, {appliedError} failed.</p>
                <div className="tgy-modal-actions">
                  <button className="tgy-btn tgy-btn--primary" onClick={closeModal}>Close</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
