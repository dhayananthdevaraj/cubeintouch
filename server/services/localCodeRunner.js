// server/services/localCodeRunner.js
//
// Runs submitted code directly as a child process — no Docker, no Judge0,
// no sandbox/cgroup dependency at all. This is intentionally NOT isolated
// (no resource/network/filesystem lockdown) — only appropriate for code
// that's already semi-trusted (an author's own reference solution being
// validated before publishing a question), never for arbitrary anonymous
// submissions. See codCompileService.js's own doc comment for the full
// reasoning behind this trade-off.
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TIME_LIMIT_MS      = 5000;   // execution budget — a submission's own program run
const COMPILE_TIME_LIMIT_MS = 20_000; // compile budget — real judges give this far more slack than execution; C#'s MSBuild-based build in particular runs ~4-5s even warm, so 5s was too tight
const OUTPUT_LIMIT_BYTES = 100_000; // truncate runaway stdout/stderr rather than buffering forever
const EXE_EXT             = process.platform === "win32" ? ".exe" : "";

// python3 isn't on PATH on Windows dev machines (it's just "python" there);
// both are "python3" on virtually every Linux hosting environment.
const PYTHON_BIN = process.platform === "win32" ? "python" : "python3";

// Windows dev convenience ONLY (no-op everywhere else, including Render):
// freshly winget-installed tools land on PATH immediately for brand-new
// processes, but a terminal/IDE window opened before the install keeps its
// own stale PATH snapshot for its *entire* lifetime — "restart the dev
// server" isn't enough if the IDE process itself was never fully quit and
// reopened, which is easy to get wrong (a window "reload" doesn't do it).
// Rather than depend on that, probe the known winget install locations
// directly and patch THIS process's own PATH if something's missing, so
// compiler lookups work regardless of what the parent process inherited.
if (process.platform === "win32") {
  const winGetPackages = path.join(os.homedir(), "AppData", "Local", "Microsoft", "WinGet", "Packages");
  const candidateDirs = [];

  // JDK's own folder name is version-specific (e.g. jdk-17.0.21.103-hotspot)
  // — found dynamically so a future JDK update doesn't silently break this.
  const jdkRoot = "C:\\Program Files\\Microsoft";
  if (fs.existsSync(jdkRoot)) {
    for (const entry of fs.readdirSync(jdkRoot)) {
      if (entry.toLowerCase().startsWith("jdk-")) candidateDirs.push(path.join(jdkRoot, entry, "bin"));
    }
  }

  candidateDirs.push("C:\\Program Files\\dotnet");
  candidateDirs.push(path.join(winGetPackages, "BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe", "mingw64", "bin"));

  for (const dir of candidateDirs) {
    if (fs.existsSync(dir) && !process.env.PATH.includes(dir)) {
      process.env.PATH = `${dir};${process.env.PATH}`;
    }
  }
}

// Render (and any other Linux host) deployment convenience: Render's native
// Node service has no apt-get/root access, so Java/.NET aren't preinstalled
// there. scripts/install-runtimes.js (an npm postinstall hook) downloads
// portable JDK/.NET tarballs into server/.runtimes/ during the build —
// patch THIS process's PATH to find them, same reasoning as the Windows
// block above. No-op if install-runtimes.js hasn't run or found nothing.
if (process.platform === "linux") {
  const runtimesDir = path.join(__dirname, "..", ".runtimes");
  const candidateDirs = [];

  // Temurin's tarball extracts into a version-named folder (e.g.
  // jdk-17.0.21.1+2) — found dynamically so a JDK update doesn't break this.
  const jdkRoot = path.join(runtimesDir, "jdk");
  if (fs.existsSync(jdkRoot)) {
    for (const entry of fs.readdirSync(jdkRoot)) {
      if (entry.toLowerCase().startsWith("jdk-")) candidateDirs.push(path.join(jdkRoot, entry, "bin"));
    }
  }

  candidateDirs.push(path.join(runtimesDir, "dotnet"));

  for (const dir of candidateDirs) {
    if (fs.existsSync(dir) && !process.env.PATH.includes(dir)) {
      process.env.PATH = `${dir}:${process.env.PATH}`;
    }
  }
}

/** Spawn one process, feed it stdin, collect stdout/stderr, enforce a hard wall-clock timeout. */
function runProcess(cmd, args, cwd, stdin, timeoutMs = TIME_LIMIT_MS) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd });
    } catch (err) {
      resolve({ stdout: "", stderr: err.message, timedOut: false, exitCode: -1 });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);

    child.stdout.on("data", (d) => { if (stdout.length < OUTPUT_LIMIT_BYTES) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < OUTPUT_LIMIT_BYTES) stderr += d; });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr || err.message, timedOut: false, exitCode: -1 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, exitCode: code });
    });

    child.stdin.on("error", () => { /* process may have already exited (e.g. timeout) — ignore EPIPE */ });
    child.stdin.write(stdin || "");
    child.stdin.end();
  });
}

/** javac requires the file name to match the public class exactly — pulled straight from the source rather than assumed, falling back to "Main" when there's no public class. */
function extractJavaClassName(source) {
  const match = source.match(/public\s+(?:final\s+|abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
  return match ? match[1] : "Main";
}

/** Interpreted languages have no compile step — `run` just re-invokes the interpreter fresh each testcase. */
function interpretedLanguage(bin, filename) {
  return async (tmpDir, source) => {
    const file = path.join(tmpDir, filename);
    fs.writeFileSync(file, source);
    return { ok: true, run: (stdin) => runProcess(bin, [file], tmpDir, stdin) };
  };
}

async function prepareJava(tmpDir, source) {
  const className = extractJavaClassName(source);
  const file = path.join(tmpDir, `${className}.java`);
  fs.writeFileSync(file, source);

  const compileResult = await runProcess("javac", [file], tmpDir, "", COMPILE_TIME_LIMIT_MS);
  if (compileResult.timedOut || compileResult.exitCode !== 0) {
    return { ok: false, stderr: compileResult.stderr || compileResult.stdout || "Compilation failed" };
  }
  return { ok: true, run: (stdin) => runProcess("java", ["-cp", tmpDir, className], tmpDir, stdin) };
}

/** Shared C/C++ compile — same flow, just a different compiler/extension/flag set. */
function compiledCFamilyLanguage(compiler, ext, extraFlags) {
  return async (tmpDir, source) => {
    const srcFile = path.join(tmpDir, `program.${ext}`);
    const exeFile = path.join(tmpDir, `program${EXE_EXT}`);
    fs.writeFileSync(srcFile, source);

    const compileResult = await runProcess(compiler, [srcFile, ...extraFlags, "-o", exeFile], tmpDir, "", COMPILE_TIME_LIMIT_MS);
    if (compileResult.timedOut || compileResult.exitCode !== 0) {
      return { ok: false, stderr: compileResult.stderr || compileResult.stdout || "Compilation failed" };
    }
    return { ok: true, run: (stdin) => runProcess(exeFile, [], tmpDir, stdin) };
  };
}

// C# uses `dotnet build` against a minimal console project rather than raw
// `csc` — csc needs the .NET reference-assembly pack's exact path, which
// varies by SDK version/OS and isn't worth hand-resolving when the `dotnet`
// CLI already does it reliably. A cold `dotnet build` pays a one-time ~20s
// NuGet restore; to avoid paying that on every submission, a single
// restored "template" project is built ONCE (first C# submission any
// server process handles) and reused — each submission copies that
// (small, ~400KB) already-restored project into its own tmp dir and
// rebuilds with --no-restore, which only has to recompile the one changed
// file (confirmed ~4-5s even so, hence the longer COMPILE_TIME_LIMIT_MS).
const CSHARP_PROJECT_NAME = "template";
let csharpTemplateDir = null; // lazily created; reused for the lifetime of this process

async function ensureCSharpTemplate() {
  if (csharpTemplateDir && fs.existsSync(csharpTemplateDir)) return csharpTemplateDir;

  const dir = path.join(os.tmpdir(), "codrun-csharp-template");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(path.join(dir, `${CSHARP_PROJECT_NAME}.csproj`), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>disable</ImplicitUsings>
    <Nullable>disable</Nullable>
    <InvariantGlobalization>true</InvariantGlobalization>
  </PropertyGroup>
</Project>
`);
  fs.writeFileSync(path.join(dir, "Program.cs"), "class Program { static void Main() {} }\n");

  const warmup = await runProcess("dotnet", ["build", "-v", "quiet"], dir, "", 60_000);
  if (warmup.timedOut || warmup.exitCode !== 0) {
    throw new Error(`Failed to warm up the C# project template: ${warmup.stderr || warmup.stdout}`);
  }

  csharpTemplateDir = dir;
  return dir;
}

async function prepareCSharp(tmpDir, source) {
  const templateDir = await ensureCSharpTemplate();
  fs.cpSync(templateDir, tmpDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "Program.cs"), source);

  const compileResult = await runProcess("dotnet", ["build", "--no-restore", "-v", "quiet"], tmpDir, "", COMPILE_TIME_LIMIT_MS);
  if (compileResult.timedOut || compileResult.exitCode !== 0) {
    return { ok: false, stderr: compileResult.stderr || compileResult.stdout || "Compilation failed" };
  }

  const dllPath = path.join(tmpDir, "bin", "Debug", "net8.0", `${CSHARP_PROJECT_NAME}.dll`);
  return { ok: true, run: (stdin) => runProcess("dotnet", [dllPath], tmpDir, stdin) };
}

// Each entry: `prepare(tmpDir, source)` does any one-time compile step for
// ONE submission and returns either { ok: true, run(stdin) } (reusable
// across every testcase for that submission, so a compiled language is
// built exactly once, not once per testcase) or { ok: false, stderr } on a
// compile failure.
const LANGUAGES = {
  Python:     interpretedLanguage(PYTHON_BIN, "script.py"),
  Python3:    interpretedLanguage(PYTHON_BIN, "script.py"),
  JavaScript: interpretedLanguage("node", "script.js"),
  Java:       prepareJava,
  "C":        compiledCFamilyLanguage("gcc", "c", ["-O2", "-lm"]),
  "C++":      compiledCFamilyLanguage("g++", "cpp", ["-O2", "-std=c++17"]),
  "C#":       prepareCSharp,
};

export const LOCALLY_SUPPORTED_LANGUAGES = Object.keys(LANGUAGES);

/**
 * Prepares ONE submission — writes its source and compiles it once if the
 * language needs that — and returns a handle usable across every testcase
 * for that submission, so a compiled language is built exactly once rather
 * than once per testcase.
 *
 * Returns { ok: true, run(stdin), cleanup() } on success (call `run` once
 * per testcase, then `cleanup` after the LAST one), or
 * { ok: false, stderr, cleanup() } if compilation itself failed (no `run`
 * — every testcase for this submission should be reported as a single
 * Compilation Error without attempting to execute anything).
 */
export async function prepareSubmission(language, source) {
  const prepare = LANGUAGES[language];
  if (!prepare) {
    throw new Error(`No local runner for "${language}" yet — supported: ${LOCALLY_SUPPORTED_LANGUAGES.join(", ")}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codrun-"));
  const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort */ } };

  try {
    const result = await prepare(tmpDir, source);
    return { ...result, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}
