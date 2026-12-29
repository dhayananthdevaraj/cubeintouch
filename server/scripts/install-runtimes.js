// server/scripts/install-runtimes.js
//
// Runs as an npm `postinstall` hook so Render's default build step
// (`npm install`) picks it up with zero dashboard configuration. Render's
// native Node service has no apt-get/root access, so Java and .NET aren't
// available there out of the box — this downloads portable, no-install-
// needed tarballs (a JDK and a .NET SDK) straight into this package, which
// localCodeRunner.js then finds and adds to PATH at runtime.
//
// No-op anywhere that isn't Linux (i.e. every local dev machine): local
// devs install these themselves (see the Windows PATH-patch block in
// localCodeRunner.js), and there's no reason to pull ~400MB onto a laptop
// that doesn't need it. Never throws — a failed/slow download here must
// not block `npm install` (and therefore the whole deploy) from finishing;
// worst case, Java/C# submissions fail at request time with a clear error,
// exactly as they did before this existed.
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIMES_DIR = path.join(__dirname, "..", ".runtimes");

// Adoptium's "latest" endpoint always resolves to the current GA build for
// the given feature version — unlike a pinned URL, this doesn't go stale.
const JDK_URL = "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse";
const JDK_DIR = path.join(RUNTIMES_DIR, "jdk");

// .NET has no equivalent "latest" alias for direct tarball downloads, so
// this is a pinned version — confirmed reachable at the time this was
// written; bump it by hand if it ever 404s.
const DOTNET_URL = "https://builds.dotnet.microsoft.com/dotnet/Sdk/8.0.428/dotnet-sdk-8.0.428-linux-x64.tar.gz";
const DOTNET_DIR = path.join(RUNTIMES_DIR, "dotnet");

function jdkAlreadyInstalled() {
  if (!fs.existsSync(JDK_DIR)) return false;
  return fs.readdirSync(JDK_DIR).some((entry) =>
    fs.existsSync(path.join(JDK_DIR, entry, "bin", "javac"))
  );
}

function dotnetAlreadyInstalled() {
  return fs.existsSync(path.join(DOTNET_DIR, "dotnet"));
}

async function downloadAndExtract(url, destDir, label) {
  fs.mkdirSync(destDir, { recursive: true });
  const tarballPath = path.join(destDir, "download.tar.gz");

  console.log(`[install-runtimes] Downloading ${label} from ${url} ...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${label} download failed: HTTP ${res.status}`);
  fs.writeFileSync(tarballPath, Buffer.from(await res.arrayBuffer()));

  console.log(`[install-runtimes] Extracting ${label} ...`);
  execSync(`tar -xzf "${tarballPath}" -C "${destDir}"`, { stdio: "inherit" });
  fs.rmSync(tarballPath, { force: true });
  console.log(`[install-runtimes] ${label} ready.`);
}

async function main() {
  if (process.platform !== "linux") {
    console.log("[install-runtimes] Not Linux — skipping (local dev installs its own compilers).");
    return;
  }

  if (jdkAlreadyInstalled()) {
    console.log("[install-runtimes] JDK already present — skipping.");
  } else {
    await downloadAndExtract(JDK_URL, JDK_DIR, "JDK 17");
  }

  if (dotnetAlreadyInstalled()) {
    console.log("[install-runtimes] .NET SDK already present — skipping.");
  } else {
    await downloadAndExtract(DOTNET_URL, DOTNET_DIR, ".NET 8 SDK");
  }
}

main().catch((err) => {
  console.warn(`[install-runtimes] Skipping due to error (Java/C# will be unavailable until this succeeds): ${err.message}`);
});
