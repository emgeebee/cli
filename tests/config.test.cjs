const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function runWithConfig(config) {
  const home = mkdtempSync(path.join(os.tmpdir(), "phone-cli-config-"));
  const configPath = path.join(home, ".phone_cli.json");
  try {
    writeFileSync(configPath, config);
    return spawnSync(process.execPath, [path.join(__dirname, "..", "dist", "money.js")], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PHONE_CLI_WRAPPED: "1" },
      timeout: 10000,
    });
  } finally {
    unlinkSync(configPath);
    rmdirSync(home);
  }
}

test("config accepts comments and trailing commas", () => {
  const result = runWithConfig(`{
    // A URL containing comment markers and a comma is still a string.
    "defaultLocation": "https://example.test/a,/*b*/",
    "money": { "budget": 1000, "extras": [1, 2,], },
  }`);
  assert.equal(result.status, 0, result.stderr);
  const match = result.stdout.match(/Day (\d+): (\d+)/);
  assert.ok(match, result.stdout);
  assert.equal(Number(match[2]), Math.max(0, 1000 - 24 * Number(match[1])));
});

test("commas inside strings are not stripped", () => {
  const result = runWithConfig('{"money": {"budget": "1000,"},}');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid money\.budget/);
});

test("special object keys retain JSON.parse semantics", () => {
  const result = runWithConfig('{"money": {"__proto__": {"budget": 1,},},}');
  assert.equal(result.status, 0, result.stderr);
  const match = result.stdout.match(/Day (\d+): (\d+)/);
  assert.ok(match, result.stdout);
  assert.equal(Number(match[2]), Math.max(0, 744 - 24 * Number(match[1])));
});

test("malformed config reports its path and location instead of using partial data", () => {
  const result = runWithConfig('{\n  "money": { "budget": 1000,, }\n}');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Failed to read config at .*\.phone_cli\.json/);
  assert.match(result.stderr, /Invalid JSON: .* at line 2, column \d+/);
});

test("config must still have an object at the top level", () => {
  const result = runWithConfig("[1, 2,]");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Top-level JSON must be an object/);
});
