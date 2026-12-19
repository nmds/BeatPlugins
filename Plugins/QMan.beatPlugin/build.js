const fs = require("fs");
const fsp = fs.promises;
const path = require("path");

function expandHome(p) {
  if (!p) return p;
  return p.replace(/^~|\$\{HOME\}/, process.env.HOME || "");
}

const pkg = (() => {
  try {
    return require(path.join(__dirname, "package.json")) || {};
  } catch (e) {
    return {};
  }
})();

const defaultBeatPluginsDir = path.join(
  process.env.HOME || "~",
  "Library/Containers/fi.KAPITAN.Beat/Data/Library/Application Support/Beat/Plugins"
);

const configured = pkg.config && pkg.config.beatPluginsDir;
const destBase = expandHome(
  process.env.BEAT_PLUGINS_DIR || configured || defaultBeatPluginsDir
);
const destDir = path.join(destBase, path.basename(__dirname));

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch (e) {
    return false;
  }
}

async function rimraf(dir) {
  if (!(await exists(dir))) return;
  await fsp.rm(dir, { recursive: true, force: true });
}

async function copyRecursive(src, dest) {
  const stat = await fsp.stat(src);
  if (stat.isDirectory()) {
    await fsp.mkdir(dest, { recursive: true });
    const entries = await fsp.readdir(src);
    const ignored = new Set([
      "node_modules",
      ".git",
      "build.js",
      ".gitignore",
      "package.json",
    ]);
    for (const entry of entries) {
      if (ignored.has(entry)) continue;
      await copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else if (stat.isFile()) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(src, dest);
  }
}

async function build() {
  const src = __dirname;
  try {
    // Accept either plugin.js or QMan.js as the source entry
    const possibleEntryFiles = ["plugin.js", "QMan.js", "QMan,js"];
    let entryFile = null;
    for (const f of possibleEntryFiles) {
      const p = path.join(src, f);
      if (await exists(p)) {
        entryFile = p;
        break;
      }
    }

    if (!entryFile) {
      console.error(
        "Build failed: no entry file found (expected plugin.js or QMan.js) in",
        src
      );
      process.exitCode = 2;
      return;
    }

    console.log("Building QMan plugin...");
    await fsp.mkdir(destBase, { recursive: true });
    await rimraf(destDir);
    await copyRecursive(src, destDir);

    // Ensure Beat's expected top-level .beatPlugin file exists inside the plugin folder
    const beatPluginFilename = "QMan.beatPlugin";
    const destBeatPluginPath = path.join(destDir, beatPluginFilename);
    try {
      const entryContents = await fsp.readFile(entryFile, "utf8");
      await fsp.writeFile(destBeatPluginPath, entryContents, "utf8");
      console.log("Wrote entry file as:", destBeatPluginPath);
    } catch (e) {
      console.warn("Could not write top-level", beatPluginFilename, e);
    }

    console.log("Copied plugin to:", destDir);
    console.log("Done. In Beat: Tools → Reload Plugins to pick up changes.");
  } catch (err) {
    console.error("Build error:", err);
    process.exitCode = 1;
  }
}

function debounce(fn, wait = 150) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

async function watch() {
  let chokidar;
  try {
    chokidar = require("chokidar");
  } catch (e) {
    chokidar = null;
  }

  console.log("Starting watch mode. Destination:", destDir);

  const doBuild = debounce(() => {
    build();
  }, 150);

  if (chokidar) {
    const watcher = chokidar.watch(__dirname, {
      // ignore common metadata and build files
      ignored:
        /(^|[\/\\])(\.git|\.gitignore|DS_Store)|node_modules|package-lock.json|build\.js|package\.json/,
      persistent: true,
      ignoreInitial: true,
    });
    watcher.on("all", (evt, p) => {
      console.log(evt, p);
      doBuild();
    });
    // initial build
    await build();
    console.log("Watching for changes...");
  } else {
    // fallback to fs.watch
    console.warn(
      "chokidar not installed — falling back to basic fs.watch. For robust watching run: npm i --save-dev chokidar"
    );
    await build();
    const watcher = fs.watch(
      __dirname,
      { recursive: true },
      (evt, filename) => {
        if (!filename) return;
        if (
          filename.includes("node_modules") ||
          filename.startsWith(".git") ||
          filename === "build.js" ||
          filename === "package.json" ||
          filename === ".gitignore"
        )
          return;
        console.log("change", filename);
        doBuild();
      }
    );
    process.on("SIGINT", () => {
      watcher.close();
      process.exit();
    });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--watch") || args.includes("watch")) {
    await watch();
    return;
  }
  if (args.includes("--install") || args.includes("install")) {
    await build();
    return;
  }
  await build();
}

if (require.main === module) main();
