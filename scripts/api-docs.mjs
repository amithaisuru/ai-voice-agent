#!/usr/bin/env node
// Keeps the Edge Function API docs in sync with the code.
//
//   node scripts/api-docs.mjs check   # fails if docs may be stale (run before committing)
//   node scripts/api-docs.mjs build   # after updating the docs: lint spec, regenerate
//                                     # the Postman collection, record source hashes
//
// Sources of truth, in order: supabase/functions/** (code) →
// postman/specs/voice-agent-edge-functions.yaml (contract) → generated
// Postman collection + docs/api/README.md (flows). See AGENTS.md.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS_DIR = path.join(ROOT, "supabase/functions");
const SPEC = path.join(ROOT, "postman/specs/voice-agent-edge-functions.yaml");
const HASHES = path.join(ROOT, "postman/specs/.source-hashes.json");
const GUIDE = path.join(ROOT, "docs/api/README.md");
const COLLECTION_NAME = "Voice Agent Edge Functions";
const COLLECTION_DIR = path.join(ROOT, "postman/collections", COLLECTION_NAME);
// Requests that are called before sign-in (no user access token).
const PUBLIC_REQUESTS = new Set(["Auth/Sign in with a PIN.request.yaml"]);

const command = process.argv[2];
if (command === "check") process.exit(check() ? 0 : 1);
if (command === "build") build();
else if (command !== "check") {
  console.error("Usage: node scripts/api-docs.mjs <check|build>");
  process.exit(1);
}

function check() {
  const problems = [];
  const spec = fs.readFileSync(SPEC, "utf8");
  const guide = fs.readFileSync(GUIDE, "utf8");

  // Every deployed function is documented in the spec and the guide, and nothing extra.
  const functions = functionNames();
  const paths = [...spec.matchAll(/^ {2}\/([a-z0-9-]+):\s*$/gm)].map((m) => m[1]);
  for (const fn of functions) {
    if (!paths.includes(fn)) problems.push(`Spec has no path /${fn}.`);
    if (!guide.includes(`\`${fn}\``)) problems.push(`docs/api/README.md never mentions \`${fn}\`.`);
  }
  for (const p of paths) if (!functions.includes(p)) problems.push(`Spec documents /${p}, but supabase/functions/${p} does not exist.`);

  // The agent-tool name enum matches the tools actually registered.
  const tasks = fs.readFileSync(path.join(FUNCTIONS_DIR, "_shared/tasks.ts"), "utf8");
  const toolBlock = tasks.slice(tasks.indexOf("export const TASK_TOOLS"), tasks.indexOf("// Execution"));
  const tools = [...toolBlock.matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]).sort();
  const enumMatch = spec.match(/enum: \[(add_tasks[^\]]*)\]/);
  const documented = (enumMatch?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean).sort();
  if (tools.join() !== documented.join()) {
    problems.push(`agent-tool names differ: code [${tools}] vs spec [${documented}].`);
  }

  // Code changed since the docs were last rebuilt.
  const recorded = fs.existsSync(HASHES) ? JSON.parse(fs.readFileSync(HASHES, "utf8")) : {};
  const current = sourceHashes();
  for (const [file, hash] of Object.entries(current)) {
    if (recorded[file] !== hash) problems.push(`${file} changed since the API docs were last built.`);
  }
  for (const file of Object.keys(recorded)) {
    if (!(file in current)) problems.push(`${file} was removed since the API docs were last built.`);
  }

  if (!fs.existsSync(COLLECTION_DIR)) problems.push("Postman collection is missing; run build.");

  if (problems.length === 0) {
    console.log("API docs are up to date.");
    return true;
  }
  console.error("API docs may be stale:\n" + problems.map((p) => `  - ${p}`).join("\n"));
  console.error(
    "\nReview the changed functions, update postman/specs/voice-agent-edge-functions.yaml and\n" +
      "docs/api/README.md to match, then run: node scripts/api-docs.mjs build",
  );
  return false;
}

function build() {
  run("postman", ["spec", "lint", SPEC, "--issueType=syntax", "-f", "warning", "--no-report-events"]);

  fs.rmSync(COLLECTION_DIR, { recursive: true, force: true });
  run("postman", ["spec", "generate", "collection", SPEC, "-n", COLLECTION_NAME, "--folder-strategy", "Tags", "--force"]);
  patchCollection();

  fs.writeFileSync(HASHES, JSON.stringify(sourceHashes(), null, 2) + "\n");
  console.log(`Recorded source hashes in ${path.relative(ROOT, HASHES)}.`);
  if (!check()) process.exit(1);
}

// The generator applies only the collection-level apikey. Add the user token
// to requests that need it, and capture it automatically from pin-login.
function patchCollection() {
  const definition = path.join(COLLECTION_DIR, ".resources/definition.yaml");
  let def = fs.readFileSync(definition, "utf8");
  if (!/^ {2}apiKey: ""$/m.test(def)) throw new Error("Unexpected collection definition: no apiKey variable");
  def = def.replace(/^ {2}apiKey: ""$/m, '  apiKey: ""\n  accessToken: ""');
  fs.writeFileSync(definition, def);

  for (const file of requestFiles(COLLECTION_DIR)) {
    const rel = path.relative(COLLECTION_DIR, file).split(path.sep).join("/");
    let text = fs.readFileSync(file, "utf8");
    if (PUBLIC_REQUESTS.has(rel)) {
      text = text.replace(
        /^settings:/m,
        [
          "scripts:",
          "  - type: afterResponse",
          "    language: text/javascript",
          "    code: |-",
          "      // Saves the session token for the other requests in this collection.",
          "      if (pm.response.code === 200) {",
          '        pm.collectionVariables.set("accessToken", pm.response.json().access_token);',
          "      }",
          "settings:",
        ].join("\n"),
      );
    } else {
      if (!/^headers:\n/m.test(text)) throw new Error(`Unexpected request file (no headers): ${rel}`);
      text = text.replace(/^headers:\n/m, "headers:\n  Authorization: \"Bearer {{accessToken}}\"\n");
    }
    fs.writeFileSync(file, text);
  }
  console.log("Patched collection auth (apikey on all requests, bearer token on user requests).");
}

function functionNames() {
  return fs
    .readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();
}

function sourceHashes() {
  const out = {};
  for (const file of walk(FUNCTIONS_DIR).filter((f) => /\.(ts|json)$/.test(f) && !f.endsWith("deno.lock")).sort()) {
    // Normalise line endings so Windows and CI agree.
    const content = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    out[path.relative(ROOT, file).split(path.sep).join("/")] = createHash("sha256").update(content).digest("hex");
  }
  return out;
}

function requestFiles(dir) {
  return walk(dir).filter((f) => f.endsWith(".request.yaml"));
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "node_modules" ? [] : walk(full);
    return [full];
  });
}

function run(cmd, args) {
  // On Windows the postman CLI is a .cmd shim, which needs a shell; quote args with spaces.
  const windows = process.platform === "win32";
  const finalArgs = windows ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args;
  console.log(`$ ${cmd} ${finalArgs.join(" ")}`);
  execFileSync(cmd, finalArgs, { stdio: "inherit", cwd: ROOT, shell: windows });
}
