#!/usr/bin/env node
/**
 * lint-source.cjs — zero-dependency source linter for the Under Da Umbrella website.
 *
 * Runs entirely against `git ls-files` output so it works from a clean clone
 * (node_modules, dist/, and other ignored paths are never linted).
 *
 * Checks:
 *   1. `node --check` syntax for every tracked .js/.cjs/.mjs file.
 *   2. JSON.parse for every tracked .json file.
 *   3. Brace-balance sanity for every tracked .css file.
 *   4. Python syntax compile for every tracked .py file (via `python`, fallback `python3`).
 *   5. netlify.toml sanity parse (sections, key = value shape, balanced quotes).
 *   6. HTML entry points (index.html, pages/*.html): no BOM, no mixed line endings.
 *   7. package.json script references resolve to tracked files on disk.
 *
 * Exit code 0 when everything passes, 1 otherwise. Prints a JSON report.
 */
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const report = {
  nodeSyntax: { checked: 0, failures: [] },
  json: { checked: 0, failures: [] },
  css: { checked: 0, failures: [] },
  python: { checked: 0, failures: [], skipped: false },
  netlifyToml: { checked: 0, failures: [] },
  htmlEntryPoints: { checked: 0, failures: [], notes: [] },
  scriptReferences: { checked: 0, failures: [] },
};

function trackedFiles() {
  const output = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function rel(file) {
  return path.relative(root, file).replace(/\\/g, "/");
}

// --- 1. JavaScript syntax via `node --check` --------------------------------
function lintJavaScript(files) {
  for (const relative of files) {
    const absolute = path.join(root, relative);
    const result = spawnSync(process.execPath, ["--check", absolute], { encoding: "utf8" });
    report.nodeSyntax.checked += 1;
    if (result.status !== 0) {
      report.nodeSyntax.failures.push({
        file: relative,
        error: (result.stderr || result.stdout || "node --check failed").trim().split(/\r?\n/).slice(0, 6).join(" | "),
      });
    }
  }
}

// --- 2. JSON parse -----------------------------------------------------------
function lintJson(files) {
  for (const relative of files) {
    report.json.checked += 1;
    try {
      JSON.parse(fs.readFileSync(path.join(root, relative), "utf8"));
    } catch (error) {
      report.json.failures.push({ file: relative, error: error.message });
    }
  }
}

// --- 3. CSS brace balance (comment/string aware) -----------------------------
function cssBraceError(text) {
  let depth = 0;
  let i = 0;
  let state = "code"; // code | comment | single | double
  while (i < text.length) {
    const char = text[i];
    const next = text[i + 1];
    if (state === "code") {
      if (char === "/" && next === "*") { state = "comment"; i += 2; continue; }
      if (char === "'") { state = "single"; i += 1; continue; }
      if (char === '"') { state = "double"; i += 1; continue; }
      if (char === "{") depth += 1;
      if (char === "}") {
        depth -= 1;
        if (depth < 0) return "unbalanced closing brace";
      }
    } else if (state === "comment") {
      if (char === "*" && next === "/") { state = "code"; i += 2; continue; }
    } else {
      if (char === "\\") { i += 2; continue; }
      if (state === "single" && char === "'") state = "code";
      if (state === "double" && char === '"') state = "code";
    }
    i += 1;
  }
  if (state === "comment") return "unterminated comment";
  if (state !== "code") return "unterminated string";
  if (depth !== 0) return `unbalanced braces (depth ${depth})`;
  return null;
}

function lintCss(files) {
  for (const relative of files) {
    report.css.checked += 1;
    const error = cssBraceError(fs.readFileSync(path.join(root, relative), "utf8"));
    if (error) report.css.failures.push({ file: relative, error });
  }
}

// --- 4. Python syntax (compile builtin; no bytecode written) -----------------
function lintPython(files) {
  if (!files.length) return;
  const snippet = [
    "import sys, pathlib",
    "bad = 0",
    "for p in sys.argv[1:]:",
    "    try:",
    "        compile(pathlib.Path(p).read_bytes(), p, 'exec')",
    "    except SyntaxError as exc:",
    "        bad = 1",
    "        print(f'{p}: {exc}')",
    "sys.exit(bad)",
  ].join("\n");
  const absolutes = files.map((relative) => path.join(root, relative));
  const interpreters = ["python", "python3"];
  let ran = false;
  let lastError = null;
  for (const interpreter of interpreters) {
    const result = spawnSync(interpreter, ["-c", snippet, ...absolutes], { encoding: "utf8" });
    if (result.error) { lastError = result.error; continue; }
    ran = true;
    report.python.checked = files.length;
    if (result.status !== 0) {
      for (const line of (result.stdout || "").split(/\r?\n/).filter(Boolean)) {
        const [file, ...rest] = line.split(": ");
        report.python.failures.push({ file: rel(file), error: rest.join(": ") || "SyntaxError" });
      }
      if (!report.python.failures.length) {
        report.python.failures.push({ file: files.join(", "), error: (result.stderr || "python compile failed").trim() });
      }
    }
    break;
  }
  if (!ran) {
    report.python.skipped = true;
    report.python.failures.push({ file: files.join(", "), error: `no python interpreter available (${lastError?.message || "not found"})` });
  }
}

// --- 5. netlify.toml sanity ---------------------------------------------------
function lintNetlifyToml() {
  const relative = "netlify.toml";
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) {
    report.netlifyToml.failures.push({ file: relative, error: "netlify.toml is missing" });
    return;
  }
  report.netlifyToml.checked = 1;
  const text = fs.readFileSync(absolute, "utf8");
  const keys = new Set();
  let sawBuildSection = false;
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) return;
    const fail = (error) => report.netlifyToml.failures.push({ file: relative, error: `line ${lineNumber}: ${error}` });
    const section = line.match(/^\[\[?[\w.\-"]+\]?\]$/);
    if (line.startsWith("[")) {
      if (!section) return fail(`malformed section header: ${line}`);
      if (line === "[build]") sawBuildSection = true;
      return;
    }
    const pair = line.match(/^([A-Za-z_][\w.-]*)\s*=\s*(.+)$/);
    if (!pair) return fail(`expected "key = value": ${line}`);
    const value = pair[2].trim();
    keys.add(pair[1]);
    const quotes = (value.match(/"/g) || []).length;
    if (quotes % 2 !== 0) return fail(`unbalanced double quotes: ${value}`);
    const singles = (value.match(/'/g) || []).length;
    if (singles % 2 !== 0) return fail(`unbalanced single quotes: ${value}`);
    if (/^[[](?![\]])/.test(value) && !/[\]]$/.test(value)) return fail(`unbalanced array brackets: ${value}`);
  });
  if (!sawBuildSection) report.netlifyToml.failures.push({ file: relative, error: "missing [build] section" });
  for (const requiredKey of ["command", "publish"]) {
    if (!keys.has(requiredKey)) report.netlifyToml.failures.push({ file: relative, error: `missing build key "${requiredKey}"` });
  }
}

// --- 6. HTML entry points: BOM / mixed line endings ---------------------------
function lintHtmlEntries(files) {
  const entries = files.filter((relative) => relative === "index.html" || /^pages\/.+\.html$/i.test(relative));
  for (const relative of entries) {
    report.htmlEntryPoints.checked += 1;
    const buffer = fs.readFileSync(path.join(root, relative));
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      report.htmlEntryPoints.failures.push({ file: relative, error: "UTF-8 BOM present" });
    }
    const text = buffer.toString("utf8");
    const crlf = (text.match(/\r\n/g) || []).length;
    const loneLf = (text.match(/(?<!\r)\n/g) || []).length;
    if (crlf > 0 && loneLf > 0) {
      report.htmlEntryPoints.failures.push({ file: relative, error: `mixed line endings (${crlf} CRLF, ${loneLf} lone LF)` });
    } else {
      report.htmlEntryPoints.notes.push(`${relative}: ${crlf ? "CRLF" : "LF"}`);
    }
  }
}

// --- 7. package.json script references resolve --------------------------------
function lintScriptReferences() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const referencePattern = /(?:node|python|python3)\s+((?:scripts|server)\/[^\s"']+\.(?:cjs|mjs|js|py))/g;
  for (const [name, command] of Object.entries(pkg.scripts || {})) {
    for (const match of command.matchAll(referencePattern)) {
      report.scriptReferences.checked += 1;
      if (!fs.existsSync(path.join(root, match[1]))) {
        report.scriptReferences.failures.push({ file: "package.json", error: `script "${name}" references missing file ${match[1]}` });
      }
    }
  }
}

function main() {
  const files = trackedFiles();
  lintJavaScript(files.filter((file) => /\.(?:js|cjs|mjs)$/i.test(file)));
  lintJson(files.filter((file) => /\.json$/i.test(file)));
  lintCss(files.filter((file) => /\.css$/i.test(file)));
  lintPython(files.filter((file) => /\.py$/i.test(file)));
  lintNetlifyToml();
  lintHtmlEntries(files);
  lintScriptReferences();

  const sections = Object.entries(report).filter(([, value]) => value.failures.length > 0);
  const status = sections.length ? "fail" : "pass";
  console.log(JSON.stringify({ status, ...report }, null, 2));
  process.exit(status === "pass" ? 0 : 1);
}

main();
