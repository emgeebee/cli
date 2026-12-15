const assert = require("node:assert/strict");
const test = require("node:test");
const { fetchPremierLeagueTable } = require("../lib/premierLeagueTable.ts");

function entry(name, rank, overrides = {}) {
  const stats = {
    rank, gamesPlayed: 10, wins: 5, ties: 3, losses: 2,
    pointDifferential: -1, points: 18, ...overrides,
  };
  return {
    team: { displayName: name },
    stats: Object.entries(stats).map(([name, value]) => ({ name, value })),
  };
}

test("standings use named stats, sort by rank, and need no API key", async (t) => {
  const entries = [entry("Aston Villa", 2), entry("Arsenal", 1, { pointDifferential: 10 })];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://site.web.api.espn.com/apis/v2/sports/soccer/eng.1/standings");
    assert.equal(options, undefined);
    return { ok: true, json: async () => ({ children: [{ standings: { entries } }] }) };
  });
  assert.deepEqual(await fetchPremierLeagueTable(), [
    ["1", "Arsenal", "10", "5", "3", "2", "10", "18"],
    ["2", "Aston Villa", "10", "5", "3", "2", "-1", "18"],
  ]);
});

test("reports upstream failures and missing statistics", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 500 }));
  await assert.rejects(fetchPremierLeagueTable(), /request failed \(500\)/);
  fetchMock.mock.mockImplementation(async () => ({
    ok: true,
    json: async () => ({ children: [{ standings: { entries: [entry("Villa", 1, { points: undefined })] } }] }),
  }));
  await assert.rejects(fetchPremierLeagueTable(), /missing points for Villa/);
});

test("accepts alternate draw and goal difference names", async (t) => {
  const team = entry("Villa", 1);
  team.stats = team.stats.map((stat) => ({
    ...stat,
    name: stat.name === "ties" ? "draws" :
      stat.name === "pointDifferential" ? "goalDifference" : stat.name,
  }));
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true, json: async () => ({ children: [{ standings: { entries: [team] } }] }),
  }));
  assert.deepEqual((await fetchPremierLeagueTable())[0], ["1", "Villa", "10", "5", "3", "2", "-1", "18"]);
});

test("rejects empty or ambiguous standings", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => ({
    ok: true, json: async () => ({ children: [] }),
  }));
  await assert.rejects(fetchPremierLeagueTable(), /unexpected format/);
  fetchMock.mock.mockImplementation(async () => ({
    ok: true,
    json: async () => ({ children: [
      { standings: { entries: [entry("Villa", 1)] } },
      { standings: { entries: [entry("Arsenal", 1)] } },
    ] }),
  }));
  await assert.rejects(fetchPremierLeagueTable(), /unexpected format/);
});
