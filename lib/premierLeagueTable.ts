const STANDINGS_URL = "https://site.web.api.espn.com/apis/v2/sports/soccer/eng.1/standings";

type StandingsEntry = {
  team?: { displayName?: unknown };
  stats?: Array<{ name?: string; value?: unknown }>;
};

export async function fetchPremierLeagueTable(): Promise<string[][]> {
  const response = await fetch(STANDINGS_URL);
  if (!response.ok) {
    throw new Error(`Premier League table request failed (${response.status})`);
  }

  const payload = (await response.json()) as {
    children?: Array<{ standings?: { entries?: StandingsEntry[] } }>;
  };
  const groups = Array.isArray(payload?.children)
    ? payload.children.filter((group) => Array.isArray(group?.standings?.entries) && group.standings.entries.length)
    : [];
  if (groups.length !== 1) {
    throw new Error("Premier League table response has an unexpected format.");
  }

  const rows = groups[0].standings.entries.map((entry) => {
    const team = entry.team?.displayName;
    if (typeof team !== "string" || !team.trim() || !Array.isArray(entry.stats)) {
      throw new Error("Premier League table response has an invalid team entry.");
    }
    const stat = (...names: string[]): number => {
      const value = entry.stats.find((item) => names.includes(item.name))?.value;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Premier League table response is missing ${names[0]} for ${team}.`);
      }
      return value;
    };
    return [
      stat("rank"),
      team,
      stat("gamesPlayed"),
      stat("wins"),
      stat("ties", "draws"),
      stat("losses"),
      stat("pointDifferential", "goalDifference"),
      stat("points"),
    ];
  });
  rows.sort((a, b) => Number(a[0]) - Number(b[0]));
  return rows.map((row) => row.map(String));
}
