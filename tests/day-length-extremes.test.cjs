const assert = require("node:assert/strict");
const test = require("node:test");
const { formatDayLengthExtremeLines } = require("../lib/dayLengthExtremes.ts");

const extremes = {
  spring: { date: "2026-03-20", dayLengthSeconds: 12 * 3600 + 29 },
  longest: { date: "2026-06-21", dayLengthSeconds: 16 * 3600 + 31 },
  autumn: { date: "2026-09-22", dayLengthSeconds: 12 * 3600 },
  shortest: { date: "2026-12-21", dayLengthSeconds: 8 * 3600 },
};

test("compares each event's displayed day length with today", () => {
  assert.deepEqual(formatDayLengthExtremeLines(extremes, "2026-03-20", 720), [
    "Spring equinox (today): 12h 00m (same as today)",
    "Longest day (in 93d): 16h 01m (4h 01m more than today)",
    "Autumn equinox (in 186d): 12h 00m (same as today)",
    "Shortest day (in 276d): 8h 00m (4h 00m less than today)",
  ]);
});

test("shows unavailable comparisons when today's daylight is missing", () => {
  const lines = formatDayLengthExtremeLines(extremes, "2026-03-20", null);
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line.endsWith("(comparison unavailable)")));
});
