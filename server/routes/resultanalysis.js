

// routes/resultanalysis.js
import express from "express";
import { analyzeStudentResult } from "../services/resultAnalysisService.js";

const router = express.Router();

/**
 * POST /analyze-result
 * Analyze student's GitHub code against question requirements
 *
 * Request Body:
 * {
 *   repoKey:         string  - GitHub repo name (unique per student) — "project"-type questions (LTI)
 *   inlineCode:      string  - the student's full submitted source, when there is no repo at all —
 *                              "programming"-type questions (Hexaware). Exactly one of repoKey/inlineCode
 *                              is expected; inlineCode skips the GitHub lookup entirely.
 *   questionHtml:    string  - Question description HTML from Examly
 *   studentName:     string  - Student name
 *   failedTestcases: array   - List of failed testcase names
 * }
 *
 * Response:
 * {
 *   success:       boolean
 *   studentName:   string
 *   repoKey:       string|null
 *   filesAnalyzed: array  - file paths fetched from GitHub (or the single inline submission)
 *   analysis:      array  - exactly 4 strings, each starts with "Student code has"
 * }
 */
router.post("/analyze-result", async (req, res) => {
  try {
    const { repoKey, inlineCode, questionHtml, studentName, failedTestcases, techStack } = req.body;

    if (!repoKey && !inlineCode) {
      return res.status(400).json({ success: false, error: "repoKey or inlineCode is required" });
    }
    if (!questionHtml) {
      return res.status(400).json({ success: false, error: "questionHtml is required" });
    }

    console.log(`\n📊 Result Analysis: ${studentName || "Unknown"} — ${repoKey ? `repo: ${repoKey}` : "inline code"} — stack: ${techStack || "puppeteer"}`);

    const result = await analyzeStudentResult({
      repoKey,
      inlineCode,
      questionHtml,
      studentName,
      failedTestcases: failedTestcases || [],
      techStack: techStack || "puppeteer",
    });

    console.log(`✅ Analysis Complete: ${studentName || "Unknown"}`);
    res.json(result);

  } catch (err) {
    console.error("❌ Result Analysis Error:", err.message);
    res.status(500).json({
      success: false,
      error: "Analysis failed",
      detail: err.message,
      suggestion: req.body?.repoKey ? "Check GITHUB_TOKEN in .env and verify repoKey is correct" : "Verify inlineCode was submitted correctly",
    });
  }
});

export default router;