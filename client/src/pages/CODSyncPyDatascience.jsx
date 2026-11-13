// src/pages/CODSyncPyDatascience.jsx
//
// Dedicated multi-file uploader for the "PyDatascience" language — kept as
// its own page rather than folded into CODSyncMultifile.jsx/CODSyncPlatform.jsx,
// since its payload needs something the generic multi-file flow doesn't:
// confirmed via a real captured POST /api/programming_question/create body,
// a PyDatascience question's solution[] carries a `structure` object the
// generic builder never sets at all. Without it, every uploaded file —
// including CSV data files that must stay fixed for the testcases to make
// sense — would show up fully editable/deletable in the student's own
// editor, same as the real main.py solution file.
//
// Convention (confirmed from that real payload, not guessed): the FIRST
// SOLUTION_FILE[PyDatascience] block is the actual editable solution
// (structure starts it blank/at INITIAL_QUERY, same as any other language);
// every SOLUTION_FILE[PyDatascience] block AFTER the first is a locked data
// file — `blockedit`/`blockdelete` both true, pre-filled with its real
// content for the student to read from (e.g. a CSV shipped with a .py
// filename). A TESTCASE/SAMPLE_IO's "input" is then the FILENAME of one of
// those data files, not literal stdin text — exactly like the real example's
// `"input": "test.py"`.
//
// UI reuses CODSync.css's structural components (cards, buttons, the preview
// modal, the results/stat-card screen) — same flow as COD Sync: search QB ->
// pick exact match -> configure batch defaults -> paste & upload -> results —
// but under its own emerald/sky color identity (scoped CSS var override
// below), not literally indigo-violet COD Sync, since this is a separate,
// fresh-designed page, not a reskinned clone.
import { useState } from "react";
import { searchQuestionBanksByName } from "../services/examlyQbClient";
import { parseMultifileQuestions } from "./CODSyncMultifile";
import { useGlobalToken } from "../context/useGlobalToken";
import { DEPARTMENT_IDS } from "../config";
import { UNIVERSITY_DEPARTMENT_IDS } from "../configUniversity";
import "./CODSync.css";

const API = "https://api.examly.io";
const LANGUAGE = "PyDatascience";
const BATCH_SIZE = 3;
const BATCH_COOLDOWN_MS = 400;
const BLOOMS_LEVELS = ["Knowledge", "Comprehension", "Application", "Analysis", "Synthesis", "Evaluation"];
const DIFFICULTIES = ["Easy", "Medium", "Hard"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const newFileId = (idx) => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `file_${idx}`);

function wrapHtml(text) {
  if (!text) return "";
  if (/^<(p|ul|ol|div|h[1-6]|br|b|strong|em|span|table)\b/i.test(text.trim())) return text;
  const esc = (s) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text.split(/\n\n+/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/** A 401 here means the global token is empty or stale — not a bug in this page — most likely from "Skip" (no token pasted yet) or an expired paste. Points the user at the actual fix instead of a bare HTTP code. */
function friendlyAuthError(err) {
  const msg = err?.message || "Request failed.";
  if (/\(HTTP 401\)/.test(msg)) {
    return `${msg} — your Examly token is missing or expired. Open the profile menu (top right) → "Update token" and paste a fresh one, then try again.`;
  }
  return msg;
}

/**
 * Build the POST /api/programming_question/create body for one parsed
 * PyDatascience question — grounded in the real captured payload, including
 * the `structure` object the generic buildMultifilePayload never sets.
 * `batchConfig` values (set on the Configuration step) only fill in where
 * the question itself didn't specify one — matching the generic multifile
 * builder's own override convention.
 */
export function buildPyDatascienceMultifilePayload(q, batchConfig, qbId, userId) {
  const files = q.solutionFiles[LANGUAGE] || [];

  const solutionfiles = files.map((f, idx) => ({
    filename: f.filename,
    content: f.content,
    id: idx === 0 ? "main" : newFileId(idx),
  }));

  const initialQuery = q.initialQueries?.[LANGUAGE] || null;

  // Main file starts blank (or at INITIAL_QUERY, if given) and stays fully
  // editable; every file after it is the exact same locked, pre-filled data
  // — matches the real payload's structure.files exactly.
  const structureFiles = solutionfiles.map((f, idx) => (
    idx === 0
      ? { filename: f.filename, content: initialQuery || "", id: f.id }
      : { filename: f.filename, content: f.content, id: f.id, blockedit: true, blockdelete: true }
  ));
  const firstDataFile = structureFiles[1];

  return {
    question_type: "programming_file_based",
    question_editor_type: 1,
    question_data: wrapHtml(q.description),
    multilanguage: [LANGUAGE],
    inputformat: wrapHtml(q.inputFmt),
    outputformat: wrapHtml(q.outputFmt),
    initialQuery,
    enablecustominput: true,
    line_token_evaluation: false,
    codeconstraints: wrapHtml(q.constraints) || null,
    timelimit: null, outputLimit: null, memorylimit: null, codesize: null,
    setLimit: false, enable_api: false,
    subject_id: null, topic_id: null, sub_topic_id: null,
    blooms_taxonomy: q.blooms || batchConfig.blooms || null, course_outcome: null, program_outcome: null,
    solution: [{
      language: LANGUAGE,
      hasSnippet: false,
      solutiondata: [{
        solution: null, solutionExp: null, solutionbest: true,
        isSolutionExp: false, solutionDebug: null,
        solutionfiles,
      }],
      structure: {
        files: structureFiles,
        currentfileid: firstDataFile ? firstDataFile.id : structureFiles[0].id,
        currentCode: firstDataFile ? firstDataFile.content : (structureFiles[0].content || ""),
      },
      hideHeader: false,
      hideFooter: false,
    }],
    testcases: q.testcases,
    hint: [],
    manual_difficulty: batchConfig.manual_difficulty || q.difficulty,
    linked_concepts: "",
    tags: q.tags,
    sample_io: JSON.stringify(q.sampleIO),
    question_media: [],
    qb_id: qbId,
    createdBy: userId,
  };
}

const FORMAT_EXAMPLE = `---QUESTION---
TITLE: Display Student Records
DIFFICULTY: Easy
LANGUAGE: PyDatascience
TAGS: pandas, csv

DESCRIPTION:
Demo

INPUT_FORMAT:
The first line contains the name of the CSV file.

The CSV file contains the following columns:
Name — name of the student.
Department — department of the student.
Marks — marks obtained by the student.

OUTPUT_FORMAT:
Display the complete Pandas DataFrame with the default integer index.

Refer to the sample output for formatting specifications.

CONSTRAINTS:
The CSV file contains between 3 and 20 records.
The CSV file contains the columns Name, Department, and Marks.
Name contains a valid student name.
Department contains a valid department name.
Marks is an integer between 0 and 100.
The file does not contain missing values.

SOLUTION_FILE[PyDatascience]:
<filename>main.py</filename>
<content>
import os
import sys
import pandas as pd

file_name = input()
file_path = os.path.join(sys.path[0], file_name)

df = pd.read_csv(file_path)

print(df)
</content>

SOLUTION_FILE[PyDatascience]:
<filename>test.py</filename>
<content>
Name,Department,Marks
Arun,CSE,85
Meena,ECE,92
Ravi,EEE,78
</content>

SOLUTION_FILE[PyDatascience]:
<filename>test2.py</filename>
<content>
Name,Department,Marks
Priya,IT,88
Karthik,CSE,76
Divya,ECE,95
Sanjay,MECH,81
</content>

TESTCASE: test.py|    Name Department  Marks\\n0   Arun        CSE     85\\n1  Meena        ECE     92\\n2   Ravi        EEE     78\\n|Hard|100
SAMPLE_IO: test.py|    Name Department  Marks\\n0   Arun        CSE     85\\n1  Meena        ECE     92\\n2   Ravi        EEE     78\\n
SAMPLE_IO: test2.py|      Name Department  Marks\\n0    Priya         IT     88\\n1  Karthik        CSE     76\\n2    Divya        ECE     95\\n3   Sanjay       MECH     81\\n
---END---`;

/** Py-D Sync's own brand identity, scoped to this page only — CSS custom-property overrides cascade into every reused cod-* component (cards, buttons, alerts, stat cards, the preview modal), so the whole shared design system picks up a fresh emerald/sky look here without duplicating any of its rules. */
function BrandScope() {
  return (
    <style>{`
      .pyd-scope {
        --cod-primary: #0d9488;
        --cod-primary-dim: rgba(13,148,136,0.10);
        --cod-primary-hover: #0f766e;
        --cod-grad-from: #10b981;
        --cod-grad-to: #0ea5e9;
        --cod-grad: linear-gradient(135deg, #10b981 0%, #0ea5e9 100%);
        --cod-grad-soft: linear-gradient(135deg, rgba(16,185,129,0.08) 0%, rgba(14,165,233,0.08) 100%);
        --cod-grad-glow: linear-gradient(135deg, rgba(16,185,129,0.15) 0%, rgba(14,165,233,0.15) 100%);
      }
      .pyd-hero {
        display: flex;
        align-items: center;
        gap: 16px;
        padding: 26px 28px;
        border-radius: var(--cod-radius-xl);
        background: linear-gradient(135deg, #0f172a 0%, #0d4d4a 55%, #0d9488 100%);
        box-shadow: var(--cod-shadow-lg);
        margin-bottom: 20px;
        position: relative;
        overflow: hidden;
      }
      .pyd-hero::after {
        content: "";
        position: absolute; inset: 0;
        background: radial-gradient(circle at 85% 20%, rgba(14,165,233,0.35), transparent 55%);
        pointer-events: none;
      }
      .pyd-hero-icon {
        font-size: 34px;
        width: 58px; height: 58px; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        background: rgba(255,255,255,0.12);
        border: 1px solid rgba(255,255,255,0.18);
        border-radius: 16px;
        position: relative; z-index: 1;
      }
      .pyd-hero-title { font-size: 21px; font-weight: 800; color: #fff; margin: 0; letter-spacing: -0.02em; position: relative; z-index: 1; }
      .pyd-hero-sub { font-size: 12.5px; color: rgba(255,255,255,0.72); margin: 4px 0 0; position: relative; z-index: 1; }
      .pyd-progress { display: flex; align-items: center; gap: 6px; margin-bottom: 18px; flex-wrap: wrap; }
      .pyd-progress-step {
        display: flex; align-items: center; gap: 6px;
        font-size: 12px; font-weight: 700; color: var(--cod-text3);
        padding: 6px 12px; border-radius: 20px;
        background: var(--cod-surface2); border: 1px solid var(--cod-border);
      }
      .pyd-progress-step--active { color: #fff; background: var(--cod-grad); border-color: transparent; }
      .pyd-progress-step--done { color: var(--cod-green); background: var(--cod-green-light); border-color: rgba(16,185,129,0.25); }
      .pyd-progress-arrow { color: var(--cod-text3); font-size: 12px; }
      .pyd-org-toggle { display: flex; gap: 6px; padding: 4px; background: var(--cod-surface3); border-radius: 12px; max-width: 280px; margin-bottom: 20px; }
      .pyd-org-btn { flex: 1; padding: 10px 16px; background: transparent; border: none; border-radius: 9px; color: var(--cod-text2); font-size: 13px; font-weight: 700; cursor: pointer; transition: all 0.2s; }
      .pyd-org-btn--active { background: #fff; color: var(--cod-primary); box-shadow: 0 2px 10px rgba(0,0,0,0.10); }
      .pyd-file-chip { font-size: 11.5px; font-weight: 600; padding: 3px 10px; border-radius: 20px; border: 1px solid var(--cod-border); }
      .pyd-file-chip--main { background: var(--cod-green-light); border-color: rgba(16,185,129,0.25); color: #065f46; }
      .pyd-file-chip--locked { background: var(--cod-surface3); color: var(--cod-text2); }
      .pyd-q-card { background: var(--cod-surface); border: 1.5px solid var(--cod-border); border-radius: var(--cod-radius-lg); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; transition: border-color 0.2s, transform 0.2s; }
      .pyd-q-card:hover { border-color: var(--cod-primary); transform: translateY(-1px); }
      .pyd-config-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
      @media (max-width: 640px) { .pyd-config-grid { grid-template-columns: 1fr; } }

      /* .cod-alert is a FIXED-position toast in CODSync.css — never usable as
         inline content (confirmed: reusing it that way made it float over the
         page instead of flowing in it). These are the inline equivalent,
         same color semantics, ordinary static positioning. */
      .pyd-inline-alert {
        position: static;
        display: block;
        padding: 12px 16px;
        border-radius: var(--cod-radius);
        font-family: var(--cod-sans);
        font-size: 12.5px;
        font-weight: 600;
        border-left: 4px solid;
        line-height: 1.6;
      }
      .pyd-inline-alert--danger  { background: var(--cod-red-light);   border-color: var(--cod-red);   color: #9f1239; }
      .pyd-inline-alert--warning { background: var(--cod-amber-light); border-color: var(--cod-amber); color: #92400e; }
      .pyd-inline-alert--info    { background: #eff6ff;                border-color: var(--cod-blue);  color: #1e40af; }
    `}</style>
  );
}

const STEPS = [
  { key: "search", label: "Find QB" },
  { key: "candidates", label: "Pick QB" },
  { key: "config", label: "Configure" },
  { key: "compose", label: "Paste & Upload" },
  { key: "results", label: "Results" },
];

function StepProgress({ current }) {
  const idx = STEPS.findIndex((s) => s.key === current);
  return (
    <div className="pyd-progress">
      {STEPS.map((s, i) => (
        <span key={s.key} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className={`pyd-progress-step ${i === idx ? "pyd-progress-step--active" : i < idx ? "pyd-progress-step--done" : ""}`}>
            {i < idx ? "✓" : i + 1}. {s.label}
          </span>
          {i < STEPS.length - 1 && <span className="pyd-progress-arrow">→</span>}
        </span>
      ))}
    </div>
  );
}

export default function CODSyncPyDatascience() {
  const { token } = useGlobalToken();

  const [ui, setUi] = useState("search"); // "search" | "candidates" | "config" | "compose" | "results"
  const [orgType, setOrgType] = useState("university");
  const [qbName, setQbName] = useState("");
  const [qbCandidates, setQbCandidates] = useState(null);
  const [activeQB, setActiveQB] = useState(null);
  const [batchConfig, setBatchConfig] = useState({ blooms: "", manual_difficulty: "" });

  const [pasteInput, setPasteInput] = useState("");
  const [parsedQuestions, setParsedQuestions] = useState([]);
  const [parseErrors, setParseErrors] = useState([]);
  const [parseWarnings, setParseWarnings] = useState([]);
  const [showGuide, setShowGuide] = useState(false);
  const [copied, setCopied] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(null); // null = modal closed, else index into parsedQuestions

  const [overlayText, setOverlayText] = useState("");
  const [error, setError] = useState("");
  const [uploadResults, setUploadResults] = useState(null);

  const departmentIds = orgType === "university" ? UNIVERSITY_DEPARTMENT_IDS : DEPARTMENT_IDS;
  const previewQ = previewIndex != null ? parsedQuestions[previewIndex] : null;

  function switchOrg(next) {
    if (next === orgType) return;
    setOrgType(next);
    setQbCandidates(null);
    setActiveQB(null);
    setUi("search");
  }

  async function handleSearchQb() {
    const name = qbName.trim();
    if (!name) { setError("Enter a QB name."); return; }
    setError("");
    setOverlayText(`🔍 Searching for "${name}"...`);
    try {
      const banks = await searchQuestionBanksByName({ token, departmentIds, qbName: name });
      setOverlayText("");
      if (!banks.length) { setError(`No question banks found matching "${name}".`); return; }
      setQbCandidates(banks);
      setUi("candidates");
    } catch (err) {
      setError(friendlyAuthError(err)); setOverlayText("");
    }
  }

  function handleSelectQb(qb) {
    setActiveQB({ qb_id: qb.qb_id, qb_name: qb.qb_name, createdBy: qb.user_id || "system" });
    setBatchConfig({ blooms: "", manual_difficulty: "" });
    setPasteInput(""); setParsedQuestions([]); setParseErrors([]); setParseWarnings([]);
    setUploadResults(null); setError("");
    setUi("config");
  }

  function backToSearch() { setUi("search"); }
  function backToCandidates() { setUi(qbCandidates ? "candidates" : "search"); }
  function backToConfig() { setUi("config"); }

  function handleCopyExample() {
    navigator.clipboard.writeText(FORMAT_EXAMPLE).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  function handleParse() {
    setError("");
    setUploadResults(null);
    if (!pasteInput.trim()) { setError("Paste at least one ---QUESTION--- block first."); return; }

    const { questions, errors, warnings } = parseMultifileQuestions(pasteInput);

    // This page is PyDatascience-only — a generic multifile block for any
    // other language is rejected here rather than silently mis-uploaded.
    const langErrors = [];
    questions.forEach((q, i) => {
      const langs = q.languages.filter((l) => l !== LANGUAGE);
      if (langs.length) langErrors.push(`Q${i + 1} "${q.title}": LANGUAGE must be exactly "${LANGUAGE}" (found ${q.languages.join(", ")})`);
      const files = q.solutionFiles[LANGUAGE] || [];
      if (files.length < 1) langErrors.push(`Q${i + 1} "${q.title}": needs at least one SOLUTION_FILE[${LANGUAGE}] block (the main solution file)`);
    });

    const allErrors = [...errors, ...langErrors];
    setParseErrors(allErrors);
    setParseWarnings(warnings);
    setParsedQuestions(allErrors.length ? [] : questions);
  }

  async function handleUpload() {
    if (!parsedQuestions.length) { setError("Parse first."); return; }
    if (!activeQB) { setError("No QB selected."); return; }
    setError("");

    const results = { total: parsedQuestions.length, success: 0, failed: 0, errors: [], ids: [] };
    const userId = activeQB.createdBy || "system";

    for (let i = 0; i < parsedQuestions.length; i += BATCH_SIZE) {
      const batch = parsedQuestions.slice(i, i + BATCH_SIZE);
      setOverlayText(`📦 Uploading ${i + 1}-${Math.min(i + BATCH_SIZE, parsedQuestions.length)} of ${parsedQuestions.length}...`);

      await Promise.all(batch.map(async (q, idx) => {
        const gi = i + idx;
        try {
          const payload = buildPyDatascienceMultifilePayload(q, batchConfig, activeQB.qb_id, userId);
          const res = await fetch(`${API}/api/programming_question/create`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: token },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (data.success) results.ids.push({ index: gi + 1, title: q.title, q_id: data.q_id });
          else throw new Error(data.message || "Upload failed");
          results.success++;
        } catch (err) {
          results.failed++;
          results.errors.push({ index: gi + 1, title: q.title, error: friendlyAuthError(err) });
        }
      }));

      if (i + BATCH_SIZE < parsedQuestions.length) await sleep(BATCH_COOLDOWN_MS);
    }

    setOverlayText("");
    setUploadResults(results);
    setUi("results");
  }

  function startNewUpload() {
    setUploadResults(null); setPasteInput(""); setParsedQuestions([]); setParseErrors([]); setParseWarnings([]);
    setUi("compose");
  }
  function changeQB() {
    setUploadResults(null); setActiveQB(null); setPasteInput(""); setParsedQuestions([]);
    setUi(qbCandidates ? "candidates" : "search");
  }
  function newBatch() {
    setUploadResults(null); setActiveQB(null); setQbCandidates(null); setQbName(""); setPasteInput(""); setParsedQuestions([]);
    setUi("search");
  }

  return (
    <div className="cod-uploader-container pyd-scope">
      <BrandScope />

      {overlayText && (
        <div className="cod-overlay">
          <div className="cod-overlay-content">
            <div className="cod-spinner"></div>
            <div className="cod-overlay-text">{overlayText}</div>
          </div>
        </div>
      )}

      {/* ── Preview modal ── */}
      {previewQ && (
        <div className="cod-preview-modal" onClick={() => setPreviewIndex(null)}>
          <div className="cod-preview-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="cod-preview-modal-header">
              <h3>Preview — Q{previewIndex + 1} of {parsedQuestions.length}</h3>
              <button className="cod-preview-close" onClick={() => setPreviewIndex(null)}>×</button>
            </div>
            <div className="cod-preview-modal-body">
              <div className="cod-preview-meta">
                <span className="cod-preview-difficulty">{previewQ.difficulty}</span>
                <span className="cod-preview-lang">🐼 {LANGUAGE}</span>
                {previewQ.blooms && <span className="cod-preview-lang">🧠 {previewQ.blooms}</span>}
                {previewQ.tags.filter((t) => t).map((t) => <span key={t} className="cod-preview-tag">🏷️ {t}</span>)}
              </div>
              <div className="cod-preview-section"><h4>Title</h4><p className="cod-preview-title-text">{previewQ.title}</p></div>
              <div className="cod-preview-section"><h4>Description</h4><div className="cod-preview-html" dangerouslySetInnerHTML={{ __html: wrapHtml(previewQ.description) }} /></div>
              <div className="cod-preview-2col">
                <div className="cod-preview-section"><h4>Input Format</h4><p>{previewQ.inputFmt}</p></div>
                <div className="cod-preview-section"><h4>Output Format</h4><p>{previewQ.outputFmt}</p></div>
              </div>
              {previewQ.constraints && <div className="cod-preview-section"><h4>Constraints</h4><p>{previewQ.constraints}</p></div>}

              <div className="cod-preview-section">
                <h4>Files ({(previewQ.solutionFiles[LANGUAGE] || []).length})</h4>
                {(previewQ.solutionFiles[LANGUAGE] || []).map((f, fi) => (
                  <div key={fi} className="cod-preview-lang-block">
                    <div className="cod-preview-lang-header">
                      <span className="cod-lang-pill">{f.filename}</span>
                      {fi === 0
                        ? <span className="cod-wl-badge">✏️ Editable solution</span>
                        : <span className="cod-bl-badge">🔒 Locked data file</span>}
                    </div>
                    <pre className="cod-preview-code"><code>{f.content}</code></pre>
                  </div>
                ))}
              </div>

              <div className="cod-preview-section">
                <h4>Test Cases ({previewQ.testcases.length}) + Sample I/O ({previewQ.sampleIO.length})</h4>
                <div className="cod-tc-grid">
                  {previewQ.testcases.map((tc, i) => (
                    <div key={i} className="cod-tc-row">
                      <span className="cod-tc-badge">TC{i + 1} · {tc.difficulty} · {tc.score}pts</span>
                      <span className="cod-tc-io">File: <code>{tc.input}</code></span>
                      <span className="cod-tc-io">Out: <code>{tc.output.trim()}</code></span>
                    </div>
                  ))}
                  {previewQ.sampleIO.map((s, i) => (
                    <div key={`s${i}`} className="cod-tc-row cod-tc-sample">
                      <span className="cod-tc-badge cod-tc-badge-sample">Sample {i + 1}</span>
                      <span className="cod-tc-io">File: <code>{s.input}</code></span>
                      <span className="cod-tc-io">Out: <code>{s.output.trim()}</code></span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="cod-preview-modal-footer">
              <button onClick={() => setPreviewIndex((p) => Math.max(0, p - 1))} disabled={previewIndex === 0} className="cod-button cod-button-secondary cod-button-small">← Prev</button>
              <span className="cod-preview-counter">{previewIndex + 1} / {parsedQuestions.length}</span>
              <button onClick={() => setPreviewIndex((p) => Math.min(parsedQuestions.length - 1, p + 1))} disabled={previewIndex === parsedQuestions.length - 1} className="cod-button cod-button-secondary cod-button-small">Next →</button>
            </div>
          </div>
        </div>
      )}

      <div className="pyd-hero">
        <div className="pyd-hero-icon">🐼</div>
        <div>
          <h1 className="pyd-hero-title">Py-D Sync</h1>
          <p className="pyd-hero-sub">Multi-file PyDatascience questions — main solution + locked CSV/data files, writes directly to Examly.</p>
        </div>
      </div>

      <StepProgress current={ui} />

      {ui === "search" && (
        <div className="cod-card">
          <div className="cod-header">
            <div>
              <h3 className="cod-title">📚 Find a Question Bank</h3>
              <p className="cod-subtitle">Search by name to start a Py-D Sync batch.</p>
            </div>
          </div>

          <div className="pyd-org-toggle">
            {[{ key: "university", label: "University" }, { key: "corporate", label: "Corporate" }].map((o) => (
              <button key={o.key} className={`pyd-org-btn ${orgType === o.key ? "pyd-org-btn--active" : ""}`} onClick={() => switchOrg(o.key)}>{o.label}</button>
            ))}
          </div>

          <div className="cod-form-group">
            <label className="cod-label">Question Bank Name <span className="cod-required">*</span></label>
            <div className="cod-search-row">
              <input type="text" className="cod-input" value={qbName} onChange={(e) => setQbName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSearchQb()} placeholder="Exact or near QB name..." autoFocus />
              <button onClick={handleSearchQb} disabled={!qbName.trim()} className={`cod-button cod-button-primary cod-button-small ${!qbName.trim() ? "cod-button-disabled" : ""}`}>🔍 Search</button>
            </div>
          </div>

          {error && <div className="pyd-inline-alert pyd-inline-alert--danger" style={{ marginTop: 14 }}>{error}</div>}
        </div>
      )}

      {ui === "candidates" && qbCandidates && (
        <div className="cod-card">
          <div className="cod-header">
            <div>
              <h3 className="cod-title">📚 {qbCandidates.length} question bank{qbCandidates.length > 1 ? "s" : ""} matched</h3>
              <p className="cod-subtitle">The same name can exist in more than one department — pick the right one.</p>
            </div>
            <div className="cod-header-actions">
              <button onClick={backToSearch} className="cod-button cod-button-secondary cod-button-small">← Back</button>
            </div>
          </div>

          <div className="cod-qb-results">
            <div className="cod-results-title">{qbCandidates.length} result(s)</div>
            <div className="cod-qb-list">
              {qbCandidates.map((qb) => (
                <div key={qb.qb_id} className="cod-qb-item">
                  <div className="cod-qb-info">
                    <div className="cod-qb-name">{qb.qb_name}</div>
                    <div className="cod-qb-meta"><span>{qb.questionCount || 0} questions</span><span>•</span><span className="cod-qb-id-pill">{qb.qb_id.slice(0, 8)}…</span></div>
                  </div>
                  <button onClick={() => handleSelectQb(qb)} className="cod-button cod-button-success cod-button-small">✓ Select</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {ui === "config" && activeQB && (
        <div className="cod-card">
          <div className="cod-header">
            <div>
              <h3 className="cod-title">⚙️ Batch Configuration</h3>
              <p className="cod-subtitle">📚 <strong>{activeQB.qb_name}</strong><span className="cod-qb-id-inline"> · {activeQB.qb_id.slice(0, 8)}…</span></p>
            </div>
            <div className="cod-header-actions">
              <button onClick={backToCandidates} className="cod-button cod-button-secondary cod-button-small">← QB</button>
            </div>
          </div>

          <div className="pyd-inline-alert pyd-inline-alert--info" style={{ marginBottom: 18 }}>
            Both fields below are optional overrides — leave them unset and each question's own <code>DIFFICULTY</code> (and <code>BLOOMS</code>, if given) is used as-is. Subject/Topic/Sub-Topic don't apply to PyDatascience questions.
          </div>

          <div className="pyd-config-grid">
            <div className="cod-form-group">
              <label className="cod-label">Bloom's Taxonomy override <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0, color: "#9ca3af" }}>(optional)</span></label>
              <select className="cod-input" value={batchConfig.blooms} onChange={(e) => setBatchConfig((p) => ({ ...p, blooms: e.target.value }))}>
                <option value="">— none —</option>
                {BLOOMS_LEVELS.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
            <div className="cod-form-group">
              <label className="cod-label">Manual Difficulty override <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0, color: "#9ca3af" }}>(optional)</span></label>
              <select className="cod-input" value={batchConfig.manual_difficulty} onChange={(e) => setBatchConfig((p) => ({ ...p, manual_difficulty: e.target.value }))}>
                <option value="">— use each question's own DIFFICULTY —</option>
                {DIFFICULTIES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
          </div>

          <button onClick={() => setUi("compose")} className="cod-button cod-button-primary" style={{ marginTop: 20, width: "auto" }}>Continue to Paste & Upload →</button>
        </div>
      )}

      {ui === "compose" && activeQB && (
        <div className="cod-card">
          <div className="cod-header">
            <div>
              <h3 className="cod-title">📋 Paste & Upload</h3>
              <p className="cod-subtitle">📚 <strong>{activeQB.qb_name}</strong><span className="cod-qb-id-inline"> · {activeQB.qb_id.slice(0, 8)}…</span></p>
            </div>
            <div className="cod-header-actions">
              <button onClick={backToConfig} className="cod-button cod-button-secondary cod-button-small">← Config</button>
            </div>
          </div>

          <div className="cod-format-hint" style={{ marginBottom: 18, padding: "16px 18px" }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 800, color: "var(--cod-text)" }}>PyDatascience Multi-File Format</div>
                <div style={{ fontSize: 11.5, color: "var(--cod-text2)", marginTop: 4, maxWidth: 520 }}>
                  The FIRST <code>SOLUTION_FILE</code> block is the editable solution; every block after it is a locked data file students can read but not edit or delete.
                </div>
              </div>
              <button className="cod-button cod-button-secondary cod-button-small" onClick={() => setShowGuide((v) => !v)}>{showGuide ? "▲ Hide example" : "▼ Show example"}</button>
            </div>
            {showGuide && (
              <div style={{ position: "relative", marginTop: 14 }}>
                <pre style={{
                  background: "#0f172a", color: "#e2e8f0", borderRadius: 10, padding: "14px 16px",
                  fontSize: 11, lineHeight: 1.6, overflowX: "auto", margin: 0, maxHeight: 420, overflowY: "auto",
                  fontFamily: "var(--cod-mono)",
                }}><code>{FORMAT_EXAMPLE}</code></pre>
                <button
                  onClick={handleCopyExample}
                  style={{
                    position: "absolute", top: 10, right: 10,
                    background: copied ? "var(--cod-green)" : "rgba(255,255,255,0.1)",
                    border: "1px solid rgba(255,255,255,0.2)",
                    borderRadius: 7, padding: "5px 12px", color: "white", fontSize: 11, fontWeight: 700, cursor: "pointer",
                  }}
                >{copied ? "✓ Copied!" : "📋 Copy"}</button>
              </div>
            )}
          </div>

          <div className="cod-form-group">
            <label className="cod-label">Paste ---QUESTION--- block(s)</label>
            <textarea
              className="cod-input"
              style={{ width: "100%", resize: "vertical", minHeight: 180, fontFamily: "var(--cod-mono)", fontSize: 12.5 }}
              rows={10}
              value={pasteInput}
              onChange={(e) => setPasteInput(e.target.value)}
              placeholder="Paste one or more ---QUESTION--- ... ---END--- blocks here..."
            />
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button onClick={handleParse} className="cod-button cod-button-primary cod-button-small" style={{ width: "auto" }}>Parse</button>
            {parsedQuestions.length > 0 && (
              <button onClick={handleUpload} className="cod-button cod-button-success cod-button-small" style={{ width: "auto" }}>
                🚀 Upload {parsedQuestions.length} question(s)
              </button>
            )}
          </div>

          {parseErrors.length > 0 && (
            <div className="pyd-inline-alert pyd-inline-alert--danger" style={{ marginTop: 14 }}>
              <strong>{parseErrors.length} error(s):</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {parseErrors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            </div>
          )}
          {parseWarnings.length > 0 && (
            <div className="pyd-inline-alert pyd-inline-alert--warning" style={{ marginTop: 14 }}>
              <strong>{parseWarnings.length} warning(s):</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {parseWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          {parsedQuestions.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
              {parsedQuestions.map((q, i) => {
                const files = q.solutionFiles[LANGUAGE] || [];
                return (
                  <div key={i} className="pyd-q-card">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: "var(--cod-text)" }}>{i + 1}. {q.title}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ background: "var(--cod-primary-dim)", color: "var(--cod-primary)", fontSize: 11, fontWeight: 700, padding: "2px 10px", borderRadius: 20 }}>{q.difficulty}</span>
                        <button className="cod-button cod-button-secondary cod-button-small" style={{ width: "auto", padding: "5px 12px" }} onClick={() => setPreviewIndex(i)}>👁 Preview</button>
                      </div>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {files.map((f, fi) => (
                        <span key={fi} className={`pyd-file-chip ${fi === 0 ? "pyd-file-chip--main" : "pyd-file-chip--locked"}`}>
                          {fi === 0 ? "✏️" : "🔒"} {f.filename}
                        </span>
                      ))}
                    </div>
                    <div className="cod-qb-meta">{q.testcases.length} testcase(s), {q.sampleIO.length} sample(s)</div>
                  </div>
                );
              })}
            </div>
          )}

          {error && <div className="pyd-inline-alert pyd-inline-alert--danger" style={{ marginTop: 14 }}>{error}</div>}
        </div>
      )}

      {ui === "results" && uploadResults && (
        <div className="cod-card">
          <div className="cod-result-section">
            <div className="cod-result-icon">{uploadResults.failed === 0 ? "🎉" : "⚠️"}</div>
            <h3 className="cod-result-title">Upload Complete</h3>
            <div className="cod-result-stats">
              <div className="cod-stat-card cod-stat-info"><div className="cod-stat-icon">📊</div><div className="cod-stat-content"><div className="cod-stat-value">{uploadResults.total}</div><div className="cod-stat-label">Total</div></div></div>
              <div className="cod-stat-card cod-stat-success"><div className="cod-stat-icon">✅</div><div className="cod-stat-content"><div className="cod-stat-value">{uploadResults.success}</div><div className="cod-stat-label">Uploaded</div></div></div>
              {uploadResults.failed > 0 && <div className="cod-stat-card cod-stat-error"><div className="cod-stat-icon">❌</div><div className="cod-stat-content"><div className="cod-stat-value">{uploadResults.failed}</div><div className="cod-stat-label">Failed</div></div></div>}
            </div>
            {uploadResults.ids.length > 0 && (
              <div className="cod-ids-section">
                <h4 className="cod-ids-title">✅ Created Question IDs</h4>
                <div className="cod-ids-list">
                  {uploadResults.ids.map((item, i) => (
                    <div key={i} className="cod-id-item">
                      <span className="cod-id-num">Q{item.index}</span>
                      <span className="cod-id-title">{item.title}</span>
                      <code className="cod-id-value">{item.q_id}</code>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {uploadResults.errors.length > 0 && (
              <div className="cod-errors-section">
                <h4 className="cod-errors-title">⚠️ Failed Questions</h4>
                <div className="cod-errors-list">
                  {uploadResults.errors.map((err, i) => (
                    <div key={i} className="cod-error-item">
                      <span className="cod-error-index">Q{err.index}</span>
                      <div className="cod-error-details">
                        <div className="cod-error-question">{err.title}</div>
                        <div className="cod-error-message">{err.error}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="cod-result-actions">
              <button onClick={startNewUpload} className="cod-button cod-button-primary">⚡ Upload More</button>
              <button onClick={changeQB} className="cod-button cod-button-secondary">📚 Change QB</button>
              <button onClick={newBatch} className="cod-button cod-button-secondary">⚙️ New Batch</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
