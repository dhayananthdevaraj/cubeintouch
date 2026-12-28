// // server/services/codCompileService.js

// const JUDGE0_BASE = "https://ce.judge0.com";

// const LANGUAGE_IDS = {
//   "C": 50,
//   "C#": 51,
//   "C++": 54,
//   "Java": 62,
//   "JavaScript": 63,
//   "Python": 71,
//   "Python3": 71
// };

// async function submitToJudge0(sourceCode, languageId, stdin) {

//   const submit = await fetch(`${JUDGE0_BASE}/submissions?base64_encoded=false&wait=false`, {
//     method: "POST",
//     headers: {
//       "Content-Type": "application/json"
//     },
//     body: JSON.stringify({
//       source_code: sourceCode,
//       language_id: languageId,
//       stdin: stdin || "",
//       cpu_time_limit: 5,
//       memory_limit: 262144
//     })
//   });

//   const { token } = await submit.json();

//   if (!token) throw new Error("Judge0 submission failed");

//   // Poll result
//   for (let i = 0; i < 15; i++) {

//     await sleep(1000);

//     const res = await fetch(
//       `${JUDGE0_BASE}/submissions/${token}?base64_encoded=false`
//     );

//     const result = await res.json();

//     if (result.status && result.status.id > 2) {
//       return result;
//     }
//   }

//   throw new Error("Execution timeout");
// }

// function normalizeOutput(str) {
//   if (!str) return "";
//   return str
//     .replace(/\r\n/g, "\n")
//     .replace(/\r/g, "\n")
//     .trim()
//     .split("\n")
//     .map(l => l.trimEnd())
//     .join("\n");
// }

// function getStatus(id, passed) {
//   if (passed) return "Accepted";

//   const map = {
//     4: "Wrong Answer",
//     5: "Time Limit Exceeded",
//     6: "Compilation Error",
//     7: "Runtime Error",
//     8: "Runtime Error",
//     9: "Runtime Error",
//     10: "Runtime Error",
//     11: "Runtime Error",
//     12: "Runtime Error"
//   };

//   return map[id] || "Wrong Answer";
// }

// export async function runTestCases({ solution, language, testcases }) {

//   const languageId = LANGUAGE_IDS[language] || LANGUAGE_IDS["Java"];
//   const results = [];

//   for (let i = 0; i < testcases.length; i++) {

//     const tc = testcases[i];

//     console.log(`⚙️  Running TC ${i + 1}/${testcases.length}`);

//     try {

//       const r = await submitToJudge0(solution, languageId, tc.input);

//       const actual = normalizeOutput(r.stdout || "");
//       const expected = normalizeOutput(tc.output);

//       const passed = actual === expected;

//       results.push({
//         tcIndex: i,
//         input: tc.input,
//         expected,
//         actual,
//         passed,
//         status: getStatus(r.status?.id, passed),
//         error: r.stderr || r.compile_output || null,
//         time: r.time ? `${r.time}s` : "—",
//         memory: r.memory ? `${r.memory}KB` : "—",
//         score: passed ? (tc.score || 0) : 0
//       });

//     } catch (err) {

//       results.push({
//         tcIndex: i,
//         input: tc.input,
//         expected: normalizeOutput(tc.output),
//         actual: "",
//         passed: false,
//         status: "Error",
//         error: err.message,
//         time: "—",
//         memory: "—",
//         score: 0
//       });

//     }

//     if (i < testcases.length - 1) {
//       await sleep(400);
//     }
//   }

//   return results;
// }

// function sleep(ms) {
//   return new Promise(r => setTimeout(r, ms));
// }

// server/services/codCompileService.js
//
// Runs testcases by executing code directly as a child process (see
// localCodeRunner.js) — no Docker, no Judge0, no cgroup/sandbox dependency.
// Switched from Judge0 (ce.judge0.com's free public demo, unauthenticated
// and unreliable) after confirming self-hosting an isolated judge (Judge0,
// then Piston) on Windows/Docker Desktop keeps hitting cgroup v1/v2
// incompatibilities, and that a real public-facing VM isn't available
// (no budget, no existing server, no card to verify a free-tier cloud one).
//
// This trade-off only makes sense because of WHAT this runs: an author's
// own reference solution, being checked before a question is published —
// not arbitrary anonymous submissions. There is deliberately NO sandboxing
// here (no resource/network/filesystem lockdown); this must never be
// pointed at untrusted, publicly-submitted code.
import { prepareSubmission, LOCALLY_SUPPORTED_LANGUAGES } from "./localCodeRunner.js";

function normalizeOutput(str) {
  if (!str) return "";
  return str
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim()
    .split("\n")
    .map(l => l.trimEnd())
    .join("\n");
}

function getStatus(timedOut, exitCode, passed) {
  if (passed) return "Accepted";
  if (timedOut) return "Time Limit Exceeded";
  if (exitCode !== 0) return "Runtime Error";
  return "Wrong Answer";
}

export async function runTestCases({ solution, language, testcases }) {
  if (!LOCALLY_SUPPORTED_LANGUAGES.includes(language)) {
    return testcases.map((tc, i) => ({
      tcIndex:  i,
      input:    tc.input,
      expected: normalizeOutput(tc.output),
      actual:   "",
      passed:   false,
      status:   "Error",
      error:    `"${language}" isn't supported yet — supported: ${LOCALLY_SUPPORTED_LANGUAGES.join(", ")}`,
      time:     "—",
      memory:   "—",
      score:    0,
    }));
  }

  // Compiled languages (Java/C/C++) build ONCE here, then every testcase
  // below reuses that same binary — not a fresh compile per testcase.
  let submission;
  try {
    submission = await prepareSubmission(language, solution);
  } catch (err) {
    return testcases.map((tc, i) => ({
      tcIndex:  i,
      input:    tc.input,
      expected: normalizeOutput(tc.output),
      actual:   "",
      passed:   false,
      status:   "Error",
      error:    err.message,
      time:     "—",
      memory:   "—",
      score:    0,
    }));
  }

  if (!submission.ok) {
    submission.cleanup();
    return testcases.map((tc, i) => ({
      tcIndex:  i,
      input:    tc.input,
      expected: normalizeOutput(tc.output),
      actual:   "",
      passed:   false,
      status:   "Compilation Error",
      error:    submission.stderr,
      time:     "—",
      memory:   "—",
      score:    0,
    }));
  }

  const results = [];
  try {
    for (let i = 0; i < testcases.length; i++) {
      const tc = testcases[i];

      console.log(`⚙️  Running TC ${i + 1}/${testcases.length}`);

      try {
        const startedAt = Date.now();
        const r = await submission.run(tc.input);
        const elapsedMs = Date.now() - startedAt;

        const actual   = normalizeOutput(r.stdout || "");
        const expected = normalizeOutput(tc.output);
        const passed   = actual === expected;

        results.push({
          tcIndex:  i,
          input:    tc.input,
          expected,
          actual,
          passed,
          status:   getStatus(r.timedOut, r.exitCode, passed),
          error:    r.stderr || null,
          time:     `${(elapsedMs / 1000).toFixed(2)}s`,
          memory:   "—", // not measured without external sandboxing — see localCodeRunner.js
          score:    passed ? (tc.score || 0) : 0,
        });
      } catch (err) {
        results.push({
          tcIndex:  i,
          input:    tc.input,
          expected: normalizeOutput(tc.output),
          actual:   "",
          passed:   false,
          status:   "Error",
          error:    err.message,
          time:     "—",
          memory:   "—",
          score:    0,
        });
      }
    }
  } finally {
    submission.cleanup();
  }

  return results;
}