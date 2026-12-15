const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");
const { version } = require("../package.json");

const dist = path.join(__dirname, "..", "dist");
const env = { ...process.env, HOME: path.join(__dirname, "nonexistent-home") };
delete env.PHONE_CLI_WRAPPED;

function run(entry, args = [], input) {
  return spawnSync(process.execPath, [path.join(dist, `${entry}.js`), ...args], {
    encoding: "utf8",
    env,
    input,
    timeout: 10000,
  });
}

function assertLogs(stderr) {
  const lines = stderr.trim().split("\n");
  assert.equal(lines[0], `phone_cli v${version}`);
  assert.match(lines.at(-1), new RegExp(`^phone_cli v${version.replaceAll(".", "\\.")} \\| \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$`));
  assert.equal(lines.filter((line) => line.startsWith(`phone_cli v${version}`)).length, 2);
}

test("direct and launcher invocations log once without changing stdout", () => {
  const direct = run("money");
  const launched = run("phone_cli", ["money"]);
  assert.equal(direct.status, 0);
  assert.equal(launched.status, 0);
  assert.equal(launched.stdout, direct.stdout);
  assertLogs(direct.stderr);
  assertLogs(launched.stderr);
});

test("no arguments and help show usage without prompting in non-interactive use", () => {
  for (const args of [[], ["--help"], ["-h"]]) {
    const result = run("phone_cli", args);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /phone_cli commands:/);
    assert.doesNotMatch(result.stdout, /Run which script\?/);
    assertLogs(result.stderr);
  }
});

const hasScript = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;

test("interactive launchers suggest commands as the user types", { skip: !hasScript }, async () => {
  for (const [entry, query] of [["phone_cli", "mon"], ["i", "MONTHLY"]]) {
    const command = [process.execPath, path.join(dist, `${entry}.js`)]
      .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
    const child = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], {
      env: { ...env, TERM: "xterm", NO_COLOR: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const steps = [
      ["Run which script?", query],
      ["money", "\r"],
      ["Extra arguments", "\r"],
    ];
    let output = "";
    let pending = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), 10000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      pending += chunk;
      while (steps.length && pending.includes(steps[0][0])) {
        const [expected, response] = steps.shift();
        pending = pending.slice(pending.indexOf(expected) + expected.length);
        child.stdin.write(response);
      }
    });
    const [code, signal] = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
    }).finally(() => clearTimeout(timeout));
    assert.equal(signal, null, output);
    assert.equal(code, 0, output);
    assert.equal(steps.length, 0, output);
    assert.doesNotMatch(output, /Use arrow keys/);
  }
});

test("JSON output remains parseable and failures retain their status", () => {
  const result = run("r", ["search", "--stdin"], "");
  assert.notEqual(result.status, 0);
  assert.equal(JSON.parse(result.stdout).error.code, "INVALID_INPUT");
  assertLogs(result.stderr);
});

test("unknown commands fail without prompting in non-interactive use", () => {
  for (const [entry, args] of [
    ["phone_cli", ["mony"]],
    ["cmd", ["unknown"]],
    ["fuel", ["nerr"]],
    ["r", ["serch"]],
  ]) {
    const result = run(entry, args);
    assert.notEqual(result.status, 0, entry);
    assert.match(result.stderr, /unknown command/i);
    assert.doesNotMatch(result.stderr, /Did you mean\.\.\./);
    assertLogs(result.stderr);
  }
});

test("termination writes the footer and preserves the signal", async () => {
  const child = spawn(process.execPath, [
    "-e",
    `require(${JSON.stringify(path.join(dist, "money.js"))}); setInterval(() => {}, 1000)`,
  ], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  let signalled = false;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (!signalled && stderr.includes("\n")) {
      signalled = true;
      child.kill("SIGTERM");
    }
  });
  const [code, signal] = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
  });
  assert.equal(code, null);
  assert.equal(signal, "SIGTERM");
  assertLogs(stderr);
});
