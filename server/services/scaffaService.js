// server/services/scaffaService.js
import fs from "fs-extra";
import path from "path";
import archiver from "archiver";
import os from "os";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ── Template dirs ─────────────────────────────────────────────────────────────
const templateDir   = path.join(__dirname, "../template");
const reactDir      = path.join(templateDir, "react");
const reactAppDir   = path.join(templateDir, "reactapp");
const angularAppDir = path.join(templateDir, "angularapp");
const karmaDir      = path.join(templateDir, "karma");
const springAppDir  = path.join(templateDir, "springapp");
const junitDir      = path.join(templateDir, "junit");

// The one file a SpringBoot scaffold's test content actually replaces — same
// path Examly's own grading runtime expects (com.examly.springapp package).
const SPRING_TEST_RELATIVE_PATH = path.join("test", "java", "com", "examly", "springapp", "SpringappApplicationTests.java");

// springapp/ ships with a local `target/` (Maven build output) from whoever set
// the template up — never copy that into a generated scaffold, it's build
// artifacts, not source, same reasoning as excluding node_modules elsewhere.
function skipMavenTarget(src) {
  const rel = path.relative(springAppDir, src);
  return rel !== "target" && !rel.startsWith(`target${path.sep}`);
}

// ── GitHub config ─────────────────────────────────────────────────────────────
// Workspace repos can live under either org — resolve per-repo and cache the result.
const GITHUB_ORGS = [
  process.env.GITHUB_ORG   || "iamneo-production",
  process.env.GITHUB_ORG_2 || "iamneo-production-2",
];
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

const ghHeaders = {
  Authorization: `Bearer ${GITHUB_TOKEN}`,
  Accept:        "application/vnd.github.v3+json",
  "User-Agent":  "Scaffa-SupportHub",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

// The middle label used to always be the literal "premiumproject" — confirmed
// changed to a per-instance region id instead (e.g. "us-central1-2"), so this
// now accepts any label there as long as the domain is still .examly.io. Only
// the captured hash actually matters — it IS the GitHub repo name (see
// resolveOrgForRepo/listGitHubFolder below), the rest of the URL is never
// otherwise used.
/** Extract repo key from examly.io workspace URL */
function extractRepoKey(githubUrl) {
  const match = githubUrl.match(/https?:\/\/\d{4}-([\w-]+)\.[\w-]+\.examly\.io/);
  if (!match) throw new Error("Invalid examly.io URL format");
  return match[1];
}

// repoKey → org that actually holds it, so we don't re-probe both orgs on every file/folder call
const repoOrgCache = new Map();

/** Find which configured org actually holds this repo (falls back to the first org if neither responds) */
async function resolveOrgForRepo(repoKey) {
  if (repoOrgCache.has(repoKey)) return repoOrgCache.get(repoKey);

  for (const org of GITHUB_ORGS) {
    const res = await fetch(`https://api.github.com/repos/${org}/${repoKey}`, { headers: ghHeaders });
    if (res.ok) {
      repoOrgCache.set(repoKey, org);
      return org;
    }
  }

  console.warn(`⚠️  Repo "${repoKey}" not found under any of: ${GITHUB_ORGS.join(", ")}`);
  repoOrgCache.set(repoKey, GITHUB_ORGS[0]);
  return GITHUB_ORGS[0];
}

/** GitHub API — list folder contents */
async function listGitHubFolder(repoKey, folderPath = "") {
  const org = await resolveOrgForRepo(repoKey);
  const url = `https://api.github.com/repos/${org}/${repoKey}/contents/${folderPath}`;
  const res = await fetch(url, { headers: ghHeaders });
  if (!res.ok) {
    console.warn(`⚠️  GitHub API ${res.status} for ${folderPath}`);
    return [];
  }
  const json = await res.json();
  return Array.isArray(json) ? json : [];
}

/** GitHub API — fetch single file content as utf-8 string */
async function fetchGitHubFile(repoKey, filePath) {
  const org = await resolveOrgForRepo(repoKey);
  const url = `https://api.github.com/repos/${org}/${repoKey}/contents/${filePath}`;
  const res = await fetch(url, { headers: ghHeaders });
  if (!res.ok) return null;
  const json = await res.json();
  return json.content ? Buffer.from(json.content, "base64").toString("utf-8") : null;
}

/** Recursively collect files matching extensions under a folder */
async function collectSpecFiles(repoKey, folderPath, extensions = [".spec.ts"]) {
  const items     = await listGitHubFolder(repoKey, folderPath);
  const specFiles = [];

  for (const item of items) {
    if (item.type === "file") {
      const matches = extensions.some((ext) => item.name.endsWith(ext));
      if (matches) {
        const content = await fetchGitHubFile(repoKey, item.path);
        if (content) specFiles.push({ name: item.path, content });
      }
    } else if (item.type === "dir") {
      const nested = await collectSpecFiles(repoKey, item.path, extensions);
      specFiles.push(...nested);
    }
  }

  return specFiles;
}

/** Recursively collect ALL files (every extension) under a folder */
async function collectAllFiles(repoKey, folderPath) {
  const items = await listGitHubFolder(repoKey, folderPath);
  const files = [];

  for (const item of items) {
    if (item.type === "file") {
      const content = await fetchGitHubFile(repoKey, item.path);
      if (content !== null) {
        files.push({ name: item.path, content });
      }
    } else if (item.type === "dir") {
      const nested = await collectAllFiles(repoKey, item.path);
      files.push(...nested);
    }
  }

  return files;
}

function extractTestNames(content) {
  const regex = /(?:fit|it)\s*\(\s*['"`](.*?)['"`]\s*,/g;
  const names = [];
  let match;
  while ((match = regex.exec(content)) !== null) names.push(match[1]);
  return names;
}

/** Build karma.sh script */
function buildKarmaScript(files, testNamesMap) {
  let script = [
    "#!/bin/bash",
    `export NVM_DIR="/usr/local/nvm"`,
    `[ -s "$NVM_DIR/nvm.sh" ] && \\. "$NVM_DIR/nvm.sh"`,
    "nvm use 20",
    "export CHROME_BIN=/usr/bin/chromium",
    "",
    `if [ ! -d "/home/coder/project/workspace/angularapp" ]; then`,
    `    cp -r /home/coder/project/workspace/karma/angularapp /home/coder/project/workspace/;`,
    `fi`,
    "",
    `if [ -d "/home/coder/project/workspace/angularapp" ]; then`,
    `    echo "project folder present"`,
    `    cp /home/coder/project/workspace/karma/karma.conf.js /home/coder/project/workspace/angularapp/karma.conf.js;`,
  ].join("\n");

  for (const file of files) {
    const base      = file.originalname.replace(".spec.ts", "");
    const testNames = testNamesMap[file.originalname] || [];
    const failLines = testNames.map((n) => `        echo "${n} FAILED";`).join("\n");

    if (file.originalname.endsWith(".model.spec.ts")) {
      const model = base.replace(".model", "");
      script += `
    if [ -e "/home/coder/project/workspace/angularapp/src/app/models/${model}.model.ts" ]; then
        cp /home/coder/project/workspace/karma/${file.originalname} /home/coder/project/workspace/angularapp/src/app/models/${model}.model.spec.ts;
    else
${failLines}
    fi
`;
    }

    if (file.originalname.endsWith(".service.spec.ts")) {
      const svc = base.replace(".service", "");
      script += `
    if [ -e "/home/coder/project/workspace/angularapp/src/app/services/${svc}.service.ts" ]; then
        cp /home/coder/project/workspace/karma/${file.originalname} /home/coder/project/workspace/angularapp/src/app/services/${svc}.service.spec.ts;
    else
${failLines}
    fi
`;
    }

    if (file.originalname.endsWith(".component.spec.ts")) {
      const comp = base.replace(".component", "");
      script += `
    if [ -d "/home/coder/project/workspace/angularapp/src/app/components/${comp}" ]; then
        cp /home/coder/project/workspace/karma/${file.originalname} /home/coder/project/workspace/angularapp/src/app/components/${comp}/${file.originalname};
    else
${failLines}
    fi
`;
    }
  }

  script += `
    if [ -d "/home/coder/project/workspace/angularapp/node_modules" ]; then
        cd /home/coder/project/workspace/angularapp/
        npm test;
    else
        cd /home/coder/project/workspace/angularapp/
        yes | npm install
        npm test
    fi
else
`;

  for (const file of files) {
    const testNames = testNamesMap[file.originalname] || [];
    testNames.forEach((n) => { script += `    echo "${n} FAILED";\n`; });
  }

  script += `fi\n`;
  return script;
}

// ── Exported service functions ────────────────────────────────────────────────

/**
 * List direct subfolders of a given path in the repo
 */
export async function fetchFolders(githubUrl, folderPath = "") {
  const repoKey = extractRepoKey(githubUrl);
  const items   = await listGitHubFolder(repoKey, folderPath);
  return items.filter((i) => i.type === "dir").map((i) => i.name);
}

/**
 * Recursively find and return test files under folderName
 */
export async function fetchSpecFiles(githubUrl, folderName, type = "angular") {
  const repoKey = extractRepoKey(githubUrl);

  const EXTENSIONS = {
    angular:    [".spec.ts"],
    react:      [".test.js", ".test.ts", ".test.jsx", ".test.tsx", ".spec.js", ".spec.ts"],
    springboot: [".java"],
  };

  const extensions = EXTENSIONS[type] || EXTENSIONS.angular;
  console.log(`  🔍 fetchSpecFiles [${type}] — extensions: ${extensions.join(", ")}`);

  return collectSpecFiles(repoKey, folderName, extensions);
}

/**
 * Generate React scaffold ZIP
 */
export async function generateReactZip(testCase, zipFileName) {
  const tempDir         = await fs.mkdtemp(path.join(os.tmpdir(), "scaffa-react-"));
  const tempReactDir    = path.join(tempDir, "react");
  const tempReactAppDir = path.join(tempDir, "reactapp");

  await fs.copy(reactDir,    tempReactDir);
  await fs.copy(reactAppDir, tempReactAppDir);

  const testsDir = path.join(tempReactDir, "tests");
  const srcDir   = path.join(tempReactAppDir, "src");
  await fs.ensureDir(testsDir);
  await fs.ensureDir(srcDir);

  await fs.writeFile(path.join(testsDir, "App.test.js"), testCase, "utf8");

  const componentRegex = /import\s+(\w+)\s+from\s+['"`]\.\.\/components\/([\w\/]+)['"`]/g;
  for (const match of [...testCase.matchAll(componentRegex)]) {
    const componentPath = path.join(srcDir, `components/${match[2]}.jsx`);
    await fs.outputFile(componentPath, `// ${match[1]} component stub\n`, "utf8");
    console.log(`  ✅ Component stub: ${match[2]}.jsx`);
  }

  const zipPath = path.join(tempDir, `${zipFileName}.zip`);
  await buildZip(zipPath, [
    { dir: tempReactDir,    name: `${zipFileName}/react` },
    { dir: tempReactAppDir, name: `${zipFileName}/reactapp` },
  ]);

  console.log(`✅ React ZIP ready: ${zipFileName}.zip`);
  return { zipPath, tempDir };
}

/**
 * Generate Angular scaffold ZIP with karma.sh
 */
export async function generateAngularZip(files, zipFileName) {
  const tempDir           = await fs.mkdtemp(path.join(os.tmpdir(), "scaffa-angular-"));
  const tempAngularAppDir = path.join(tempDir, "angularapp");
  const tempKarmaDir      = path.join(tempDir, "karma");

  await fs.copy(angularAppDir, tempAngularAppDir);
  await fs.copy(karmaDir,      tempKarmaDir);

  const testNamesMap = {};
  for (const file of files) {
    await fs.writeFile(path.join(tempKarmaDir, file.originalname), file.buffer);
    testNamesMap[file.originalname] = extractTestNames(file.buffer.toString());
    console.log(`  ✅ Spec file: ${file.originalname} (${testNamesMap[file.originalname].length} tests)`);
  }

  const karmaScript = buildKarmaScript(files, testNamesMap);
  await fs.writeFile(path.join(tempKarmaDir, "karma.sh"), karmaScript, "utf8");
  console.log(`  ✅ karma.sh generated`);

  const zipPath = path.join(tempDir, `${zipFileName}.zip`);
  await buildZip(zipPath, [
    { dir: tempAngularAppDir, name: `${zipFileName}/angularapp` },
    { dir: tempKarmaDir,      name: `${zipFileName}/karma` },
  ]);

  console.log(`✅ Angular ZIP ready: ${zipFileName}.zip`);
  return { zipPath, tempDir };
}

/**
 * Generate SpringBoot scaffold ZIP — copies the springapp/junit templates as-is
 * and overwrites the one test file (SpringappApplicationTests.java) with the
 * content the user picked from their workspace (or pasted/uploaded locally).
 */
export async function generateSpringBootZip(testCase, zipFileName) {
  const tempDir       = await fs.mkdtemp(path.join(os.tmpdir(), "scaffa-springboot-"));
  const tempSpringDir = path.join(tempDir, "springapp");
  const tempJunitDir  = path.join(tempDir, "junit");

  await fs.copy(springAppDir, tempSpringDir, { filter: skipMavenTarget });
  await fs.copy(junitDir,     tempJunitDir);

  const targetTestFile = path.join(tempJunitDir, SPRING_TEST_RELATIVE_PATH);
  await fs.ensureDir(path.dirname(targetTestFile));
  await fs.writeFile(targetTestFile, testCase, "utf8");

  const zipPath = path.join(tempDir, `${zipFileName}.zip`);
  await buildZip(zipPath, [
    { dir: tempSpringDir, name: `${zipFileName}/springapp` },
    { dir: tempJunitDir,  name: `${zipFileName}/junit` },
  ]);

  console.log(`✅ SpringBoot ZIP ready: ${zipFileName}.zip`);
  return { zipPath, tempDir };
}

/**
 * Generate a COMBINED Angular + SpringBoot scaffold ZIP — same Angular/karma
 * handling as generateAngularZip, plus the same single-file SpringBoot swap as
 * generateSpringBootZip, all four folders packed into one zip.
 */
export async function generateAngularSpringBootZip(specFiles, javaTestCase, zipFileName) {
  const tempDir           = await fs.mkdtemp(path.join(os.tmpdir(), "scaffa-angular-springboot-"));
  const tempAngularAppDir = path.join(tempDir, "angularapp");
  const tempKarmaDir      = path.join(tempDir, "karma");
  const tempSpringDir     = path.join(tempDir, "springapp");
  const tempJunitDir      = path.join(tempDir, "junit");

  await fs.copy(angularAppDir, tempAngularAppDir);
  await fs.copy(karmaDir,      tempKarmaDir);
  await fs.copy(springAppDir,  tempSpringDir, { filter: skipMavenTarget });
  await fs.copy(junitDir,      tempJunitDir);

  const testNamesMap = {};
  for (const file of specFiles) {
    await fs.writeFile(path.join(tempKarmaDir, file.originalname), file.buffer);
    testNamesMap[file.originalname] = extractTestNames(file.buffer.toString());
    console.log(`  ✅ Spec file: ${file.originalname} (${testNamesMap[file.originalname].length} tests)`);
  }
  const karmaScript = buildKarmaScript(specFiles, testNamesMap);
  await fs.writeFile(path.join(tempKarmaDir, "karma.sh"), karmaScript, "utf8");

  const targetTestFile = path.join(tempJunitDir, SPRING_TEST_RELATIVE_PATH);
  await fs.ensureDir(path.dirname(targetTestFile));
  await fs.writeFile(targetTestFile, javaTestCase, "utf8");

  const zipPath = path.join(tempDir, `${zipFileName}.zip`);
  await buildZip(zipPath, [
    { dir: tempAngularAppDir, name: `${zipFileName}/angularapp` },
    { dir: tempKarmaDir,      name: `${zipFileName}/karma` },
    { dir: tempSpringDir,     name: `${zipFileName}/springapp` },
    { dir: tempJunitDir,      name: `${zipFileName}/junit` },
  ]);

  console.log(`✅ Angular+SpringBoot ZIP ready: ${zipFileName}.zip`);
  return { zipPath, tempDir };
}

/**
 * Download an entire folder (ALL file types) as a ZIP
 */
export async function downloadFolderAsZip(githubUrl, folderPath, zipFileName) {
  const repoKey = extractRepoKey(githubUrl);

  console.log(`  📦 Collecting all files from: ${folderPath}`);
  const files = await collectAllFiles(repoKey, folderPath);

  if (!files.length) throw new Error("No files found in the specified folder");

  console.log(`  📄 Found ${files.length} files — building ZIP...`);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "scaffa-folder-"));
  const zipPath = path.join(tempDir, `${zipFileName}.zip`);

  await new Promise((resolve, reject) => {
    const output  = fs.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 6 } });

    output.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(output);

    for (const file of files) {
      // Strip the leading folderPath so ZIP root = selected folder
      const entryPath = file.name.startsWith(folderPath)
        ? file.name.slice(folderPath.length).replace(/^\//, "")
        : file.name;

      archive.append(Buffer.from(file.content, "utf-8"), { name: entryPath });
    }

    archive.finalize();
  });

  console.log(`✅ Folder ZIP ready: ${zipFileName}.zip (${files.length} files)`);
  return { zipPath, tempDir };
}

// ── ZIP builder helper ────────────────────────────────────────────────────────

function buildZip(zipPath, dirs) {
  return new Promise((resolve, reject) => {
    const output  = fs.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", () => resolve(zipPath));
    archive.on("error", reject);

    archive.pipe(output);
    dirs.forEach(({ dir, name }) => archive.directory(dir, name));
    archive.finalize();
  });
}