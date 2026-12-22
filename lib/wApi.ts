import stripAnsi from "strip-ansi";
import stringWidth from "string-width";

import {
  formatNextRainChanceDetailLines,
  hourlyReportsFromWeather,
  ukTodayYmd,
  ukTomorrowYmd,
} from "./bbcWeather";
import {
  formatDayLengthExtremeLines,
  getDayLengthExtremesForLocation,
} from "./dayLengthExtremes";
import {
  fetchSunshineDurationForecast,
  formatSunshineOutlookLines,
} from "./sunshineForecast";
import { isNarrowStatusTerminal } from "./terminal";
import { formatTemperatureText } from "./temperatureColours";

type DailyReport = {
  localDate?: string;
  weatherTypeText?: string;
  maxTempC?: number | null;
  minTempC?: number | null;
  precipitationProbabilityInPercent?: number | null;
  windSpeedMph?: number | null;
  windDirectionAbbreviation?: string | null;
  enhancedWeatherDescription?: string;
  pollenIndex?: number | null;
  pollenIndexText?: string | null;
  sunrise?: string | null;
  sunset?: string | null;
};

type DailyForecast = {
  summary?: { report?: DailyReport };
  detailed?: { reports?: HourlyReport[] };
};

type HourlyReport = {
  localDate?: string;
  timeslot?: string;
  weatherTypeText?: string;
  enhancedWeatherDescription?: string;
  temperatureC?: number | null;
  precipitationProbabilityInPercent?: number | null;
  windSpeedMph?: number | null;
  windDirectionAbbreviation?: string | null;
};

export type WeatherResponse = {
  location?: { name?: string; id?: string };
  forecasts?: DailyForecast[];
  lastUpdated?: string;
};

type CycleCalcsMoonResponse = {
  data?: {
    phase?: {
      name?: string;
      emoji?: string;
    };
    next_phases?: Array<{
      name?: string;
      instant?: string;
      days_until?: number;
    }>;
  };
};

/** Free, no-key moon phase API (https://www.cyclecalcs.com/api.html). */
const MOON_API_URL = "https://www.cyclecalcs.com/v2/moon";
const ANSI_RESET = "\x1b[0m";
const ANSI_GREEN = "\x1b[32m";
const ANSI_YELLOW = "\x1b[33m";
const ANSI_ORANGE = "\x1b[38;5;208m";
const ANSI_RED = "\x1b[31m";
const UK_TZ = "Europe/London";

const HEAVY_RAIN_WORDING =
  /\b(heavy rain|heavy showers?|heavy downpour|torrential)\b/;
const LIGHT_RAIN_WORDING = /\b(light rain showers?|light showers?|light rain|drizzle)\b/;

type MoonNextPhase = {
  name: string;
  instant: string;
  daysUntil: number;
};

type MoonPhaseInfo = {
  emoji: string;
  name: string;
  nextPhases: MoonNextPhase[];
};

/** Shared cache so sync daily panels can reuse phases fetched by the full weather build. */
const moonPhaseCache = new Map<string, MoonPhaseInfo>();
const moonPhaseInflight = new Map<string, Promise<MoonPhaseInfo | null>>();

function visibleLength(value: string): number {
  return stringWidth(stripAnsi(value));
}

function emojiTerminalDisplayWidth(value: string): number {
  // Strip the VS16 emoji selector so widths match text-presentation rendering.
  return visibleLength(stripAnsi(value).replace(/\uFE0F/g, ""));
}

function isYmdDate(localDate?: string): localDate is string {
  return Boolean(localDate && /^\d{4}-\d{2}-\d{2}$/.test(localDate));
}

function formatMoonLabel(info: MoonPhaseInfo | null, style: "full" | "emoji" = "full"): string {
  if (!info) return "-";
  if (style === "emoji") return info.emoji || info.name || "-";
  if (info.emoji && info.name) return `${info.emoji} ${info.name}`;
  return info.emoji || info.name || "-";
}

function sentenceCaseLabel(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

function formatUkDayMonth(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-GB", {
    timeZone: UK_TZ,
    day: "numeric",
    month: "short",
  });
}

function parseMoonNextPhases(
  raw: CycleCalcsMoonResponse["data"],
): MoonNextPhase[] {
  if (!Array.isArray(raw?.next_phases)) return [];
  const phases: MoonNextPhase[] = [];
  for (const entry of raw.next_phases) {
    const name = entry?.name ? String(entry.name).trim() : "";
    const instant = entry?.instant ? String(entry.instant).trim() : "";
    const daysUntil = Number(entry?.days_until);
    if (!name || !instant || !Number.isFinite(daysUntil) || daysUntil < 0) continue;
    phases.push({ name, instant, daysUntil });
  }
  return phases;
}

function formatMoonNextPhaseLines(info: MoonPhaseInfo | null): string[] {
  if (!info?.nextPhases.length) return [];
  return info.nextPhases.map((phase) => {
    const days = Math.round(phase.daysUntil);
    const offset = days === 0 ? "today" : `in ${days}d`;
    const label = sentenceCaseLabel(`Next ${phase.name}`);
    return `${label} (${offset}): ${formatUkDayMonth(phase.instant)}`;
  });
}

async function fetchMoonPhaseInfo(localDate?: string): Promise<MoonPhaseInfo | null> {
  if (!isYmdDate(localDate)) return null;

  const cached = moonPhaseCache.get(localDate);
  if (cached) return cached;

  const existing = moonPhaseInflight.get(localDate);
  if (existing) return existing;

  const request = (async (): Promise<MoonPhaseInfo | null> => {
    try {
      const response = await fetch(`${MOON_API_URL}?date=${encodeURIComponent(localDate)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return null;

      const payload = (await response.json()) as CycleCalcsMoonResponse;
      const name = payload.data?.phase?.name ? String(payload.data.phase.name).trim() : "";
      const emoji = payload.data?.phase?.emoji ? String(payload.data.phase.emoji).trim() : "";
      if (!name && !emoji) return null;
      const info: MoonPhaseInfo = {
        emoji,
        name,
        nextPhases: parseMoonNextPhases(payload.data),
      };
      moonPhaseCache.set(localDate, info);
      return info;
    } catch {
      return null;
    } finally {
      moonPhaseInflight.delete(localDate);
    }
  })();

  moonPhaseInflight.set(localDate, request);
  return request;
}

async function fetchMoonPhasesByDate(
  localDates: Array<string | undefined>,
): Promise<Map<string, MoonPhaseInfo>> {
  const unique = [...new Set(localDates.filter(isYmdDate))];
  await Promise.all(unique.map((date) => fetchMoonPhaseInfo(date)));
  const map = new Map<string, MoonPhaseInfo>();
  for (const date of unique) {
    const info = moonPhaseCache.get(date);
    if (info) map.set(date, info);
  }
  return map;
}

function moonPhasesFromCache(localDates: Array<string | undefined>): Map<string, MoonPhaseInfo> {
  const map = new Map<string, MoonPhaseInfo>();
  for (const date of localDates) {
    if (!isYmdDate(date)) continue;
    const info = moonPhaseCache.get(date);
    if (info) map.set(date, info);
  }
  return map;
}

type WeatherDisplay = { icon: string; description: string };

function formatWeatherDisplay(weatherTypeText?: string, enhancedWeatherDescription?: string): WeatherDisplay {
  const description = (weatherTypeText || enhancedWeatherDescription || "Unknown").trim() || "Unknown";
  const lower = description.toLowerCase();

  // Icons use text-presentation symbols (no VS16 emoji selector) so widths are deterministic.
  if (/\b(snow|sleet|hail|blizzard|ice pellets|freezing rain|wintry|wintry showers)\b/.test(lower)) {
    return { icon: "❄", description };
  }
  if (HEAVY_RAIN_WORDING.test(lower)) {
    return { icon: "⛈⛈", description };
  }
  if (
    LIGHT_RAIN_WORDING.test(lower) ||
    /\b(thundery|thunderstorm|thunder|lightning)\b/.test(lower)
  ) {
    return { icon: "⛈", description };
  }
  if (
    /\b(light cloud|thin cloud|partly cloudy|partly sunny|sunny intervals|medium cloud|bright intervals)\b/.test(
      lower,
    )
  ) {
    return { icon: "⛅", description };
  }
  if (/\bsunny\b/.test(lower) && !/\bnot\s+sunny\b/.test(lower)) {
    return { icon: "☀", description };
  }
  if (/\b(overcast|heavy cloud|thick cloud|grey cloud|gray cloud|cloudy)\b/.test(lower)) {
    return { icon: "☁", description };
  }
  if (/\bclear\s+sky\b/.test(lower)) {
    return { icon: "☾", description };
  }
  return { icon: "", description };
}

function shouldUseColor(): boolean {
  return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

function colorize(value: string, color: string): string {
  if (!shouldUseColor()) return value;
  return `${color}${value}${ANSI_RESET}`;
}

function formatMaxTemp(value?: number | null): string {
  return formatTemperatureText(value, { scale: "max" });
}

function formatMinTemp(value?: number | null): string {
  return formatTemperatureText(value, { scale: "min" });
}

function formatRain(value?: number | null): string {
  if (value == null) return "?%";
  const text = `${value}%`;
  const colored =
    value > 80
      ? colorize(text, ANSI_RED)
      : value >= 50
        ? colorize(text, ANSI_ORANGE)
        : value >= 25
          ? colorize(text, ANSI_YELLOW)
          : colorize(text, ANSI_GREEN);
  return colored;
}

function formatWindSpeed(value?: number | null): string {
  if (value == null) return "?mph";
  const text = `${value}mph`;
  if (value > 40) return colorize(text, ANSI_RED);
  if (value >= 20) return colorize(text, ANSI_ORANGE);
  if (value >= 10) return colorize(text, ANSI_YELLOW);
  return colorize(text, ANSI_GREEN);
}

function formatDisplayDate(localDate?: string): string {
  if (!localDate) return "unknown-date";
  const d = new Date(`${localDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return localDate;
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short" });
  const day = d.toLocaleDateString("en-GB", { day: "2-digit" });
  const month = d.toLocaleDateString("en-GB", { month: "2-digit" });
  return `${weekday} ${day}/${month}`;
}

function formatDayCells(
  report: DailyReport,
  moonByDate: Map<string, MoonPhaseInfo> = new Map(),
): string[] {
  const date = formatDisplayDate(report.localDate);
  const wx = formatWeatherDisplay(report.weatherTypeText, report.enhancedWeatherDescription);
  const hi = formatMaxTemp(report.maxTempC);
  const lo = formatMinTemp(report.minTempC);
  const rain = formatRain(report.precipitationProbabilityInPercent);
  const windSpeed = formatWindSpeed(report.windSpeedMph);
  const windDir = report.windDirectionAbbreviation || "?";
  const moon = formatMoonLabel(
    report.localDate ? moonByDate.get(report.localDate) ?? null : null,
    "emoji",
  );
  return [date, wx.icon, wx.description, lo, hi, rain, `${windSpeed} ${windDir}`, moon];
}

function formatHourlyTemp(value?: number | null): string {
  if (value == null) return "?";
  return formatMaxTemp(value);
}

function formatHourlyCells(report: HourlyReport, withDate = false): string[] {
  const time = report.timeslot || "??:??";
  const wx = formatWeatherDisplay(report.weatherTypeText, report.enhancedWeatherDescription);
  const temp = formatHourlyTemp(report.temperatureC);
  const rain = formatRain(report.precipitationProbabilityInPercent);
  const windSpeed = formatWindSpeed(report.windSpeedMph);
  const windDir = report.windDirectionAbbreviation || "?";
  const cells = [time, wx.icon, wx.description, temp, rain, `${windSpeed} ${windDir}`];
  if (!withDate) return cells;
  return [formatDisplayDate(report.localDate), ...cells];
}

function parseClockMinutes(value?: string | null): number | null {
  if (!value) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hh = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function formatDayLength(sunrise?: string | null, sunset?: string | null): string {
  const start = parseClockMinutes(sunrise);
  const end = parseClockMinutes(sunset);
  if (start == null || end == null || end < start) {
    return "-";
  }
  const total = end - start;
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return `${hours}h ${String(mins).padStart(2, "0")}m`;
}

function dayLengthMinutes(sunrise?: string | null, sunset?: string | null): number | null {
  const start = parseClockMinutes(sunrise);
  const end = parseClockMinutes(sunset);
  if (start == null || end == null || end < start) return null;
  return end - start;
}

export function formatDaylightChange(
  todayReport?: DailyReport,
  targetReport?: DailyReport,
): string {
  const todayMinutes = dayLengthMinutes(todayReport?.sunrise, todayReport?.sunset);
  const targetMinutes = dayLengthMinutes(targetReport?.sunrise, targetReport?.sunset);
  if (todayMinutes == null || targetMinutes == null) return "unknown";

  const diff = targetMinutes - todayMinutes;
  if (diff === 0) return "no change";
  return diff > 0 ? `${diff}m more` : `${Math.abs(diff)}m fewer`;
}

function addDaysToYmd(localDate: string, days: number): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!parts) return "";
  const date = new Date(Date.UTC(
    Number.parseInt(parts[1], 10),
    Number.parseInt(parts[2], 10) - 1,
    Number.parseInt(parts[3], 10) + days,
  ));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function formatPollen(report?: DailyReport): string {
  if (!report) return "-";
  const index = report.pollenIndex;
  const text = report.pollenIndexText ? String(report.pollenIndexText).trim() : "";
  if (index == null && !text) return "-";
  if (index == null) return text;
  if (!text) return String(index);
  return `${index} (${text})`;
}

type ColWidthFns = Partial<Record<number, (value: string) => number>>;

const FORECAST_WEATHER_DESCRIPTION_COL = 2;
const COMBINED_HOURLY_WEATHER_DESCRIPTION_COL = 3;

function withoutForecastWeatherColumn<T extends string | number>(
  values: T[],
  weatherCol = FORECAST_WEATHER_DESCRIPTION_COL,
): T[] {
  return values.filter((_, i) => i !== weatherCol);
}

function forecastColWidthFnsForTable(
  colWidthFns: ColWidthFns | undefined,
  weatherCol: number,
  narrow?: boolean,
): ColWidthFns | undefined {
  if (!narrow || !colWidthFns) return colWidthFns;
  const adjusted: ColWidthFns = {};
  for (const [key, fn] of Object.entries(colWidthFns)) {
    const idx = Number(key);
    if (idx < weatherCol) {
      adjusted[idx] = fn;
    } else if (idx > weatherCol) {
      adjusted[idx - 1] = fn;
    }
  }
  return adjusted;
}

function forecastTableForTerminal(
  headers: string[],
  rows: string[][],
  widths: number[],
  colWidthFns?: ColWidthFns,
  narrow = isNarrowStatusTerminal(),
  weatherCol = FORECAST_WEATHER_DESCRIPTION_COL,
): string[] {
  if (narrow) {
    headers = withoutForecastWeatherColumn(headers, weatherCol);
    rows = rows.map((row) => withoutForecastWeatherColumn(row, weatherCol));
    widths = withoutForecastWeatherColumn(widths, weatherCol);
    colWidthFns = forecastColWidthFnsForTable(colWidthFns, weatherCol, true);
  }
  return makeAsciiTable(headers, rows, widths, colWidthFns);
}

function cellWidthForTable(colIdx: number, value: string, colWidthFns?: ColWidthFns): number {
  const fn = colWidthFns?.[colIdx];
  if (fn) return fn(value);
  return visibleLength(value);
}

function makeAsciiTable(
  headers: string[],
  rows: string[][],
  forcedWidths?: number[],
  colWidthFns?: ColWidthFns,
): string[] {
  const padCell = (value: string, colIdx: number, width: number): string => {
    const vw = cellWidthForTable(colIdx, value, colWidthFns);
    const padCount = width - vw;
    return padCount > 0 ? `${value}${" ".repeat(padCount)}` : value;
  };

  const widths = headers.map((header, colIdx) => {
    let max = Math.max(cellWidthForTable(colIdx, header, colWidthFns), forcedWidths?.[colIdx] || 0);
    for (const row of rows) {
      const cell = row[colIdx] || "";
      const len = cellWidthForTable(colIdx, cell, colWidthFns);
      if (len > max) max = len;
    }
    return max;
  });

  const border = `+${widths.map((w) => "-".repeat(w + 2)).join("+")}+`;
  const renderRow = (cells: string[]): string =>
    `| ${cells.map((cell, i) => padCell(cell || "", i, widths[i])).join(" | ")} |`;

  const lines = [border, renderRow(headers), border];
  for (const row of rows) {
    lines.push(renderRow(row));
  }
  lines.push(border);
  return lines;
}

export function maxVisibleLineWidth(lines: string[]): number {
  return lines.reduce((max, line) => Math.max(max, visibleLength(line)), 0);
}

function formatWeatherUpdatedLabel(lastUpdated: string): string {
  if (!lastUpdated || lastUpdated === "unknown") return "unknown";
  const d = new Date(lastUpdated);
  if (Number.isNaN(d.getTime())) return lastUpdated;
  const time = d.toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const date = d.toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${time}, ${date}`;
}

export async function buildFullWeatherLines(
  data: WeatherResponse,
  requestedPostcode: string,
): Promise<string[]> {
  const location = data.location?.name || data.location?.id || requestedPostcode.toUpperCase();
  const lastUpdated = data.lastUpdated || "unknown";
  const reports = (data.forecasts || [])
    .map((f) => f.summary?.report)
    .filter((r): r is DailyReport => Boolean(r));

  const lines: string[] = [
    `=== Weather (${location}, updated ${formatWeatherUpdatedLabel(lastUpdated)}) ===`,
    "",
  ];

  if (reports.length === 0) {
    lines.push("No daily forecast data available.");
    return lines;
  }

  const forecastColWidthFns: ColWidthFns = {
    1: emojiTerminalDisplayWidth,
    7: emojiTerminalDisplayWidth,
  };
  const todayExtrasColWidthFns: ColWidthFns = { 4: emojiTerminalDisplayWidth };

  const moonByDate = await fetchMoonPhasesByDate(reports.map((report) => report.localDate));
  const dayHeaders = ["Date", "Ic", "Weather", "Min", "Max", "Rain", "Wind", "Moon"];
  const dayRows = reports.map((report) => formatDayCells(report, moonByDate));

  const hourlyReports = (data.forecasts || [])
    .flatMap((f) => f.detailed?.reports || [])
    .filter((r): r is HourlyReport => Boolean(r && r.localDate && r.timeslot));

  const todayDate = reports[0]?.localDate || "";
  const tomorrowDate = reports[1]?.localDate || "";
  const nearTermDates = [todayDate, tomorrowDate].filter(Boolean);
  const combinedHourlyRows = hourlyReports
    .filter((r) => r.localDate && nearTermDates.includes(r.localDate))
    .sort((a, b) => {
      const dateCmp = (a.localDate || "").localeCompare(b.localDate || "");
      if (dateCmp !== 0) return dateCmp;
      return (a.timeslot || "").localeCompare(b.timeslot || "");
    })
    .map((report) => formatHourlyCells(report, true));

  const minTempColWidth = Math.max(
    visibleLength("Min"),
    ...dayRows.map((r) => visibleLength(r[3] || "")),
  );
  const maxTempColWidth = Math.max(
    visibleLength("Max"),
    ...dayRows.map((r) => visibleLength(r[4] || "")),
  );
  const tempWidth = Math.max(
    visibleLength("Temp"),
    minTempColWidth,
    maxTempColWidth,
    ...combinedHourlyRows.map((r) => visibleLength(r[4] || "")),
  );
  const sharedWidths = {
    date: Math.max(
      visibleLength("Date"),
      ...dayRows.map((r) => visibleLength(r[0] || "")),
      ...combinedHourlyRows.map((r) => visibleLength(r[0] || "")),
    ),
    time: Math.max(
      visibleLength("Time"),
      ...combinedHourlyRows.map((r) => visibleLength(r[1] || "")),
    ),
    icon: Math.max(
      emojiTerminalDisplayWidth("Ic"),
      ...dayRows.map((r) => emojiTerminalDisplayWidth(r[1] || "")),
      ...combinedHourlyRows.map((r) => emojiTerminalDisplayWidth(r[2] || "")),
    ),
    weather: Math.max(
      visibleLength("Weather"),
      ...dayRows.map((r) => visibleLength(r[2] || "")),
      ...combinedHourlyRows.map((r) => visibleLength(r[3] || "")),
    ),
    rain: Math.max(
      visibleLength("Rain"),
      ...dayRows.map((r) => visibleLength(r[5] || "")),
      ...combinedHourlyRows.map((r) => visibleLength(r[5] || "")),
    ),
    wind: Math.max(
      visibleLength("Wind"),
      ...dayRows.map((r) => visibleLength(r[6] || "")),
      ...combinedHourlyRows.map((r) => visibleLength(r[6] || "")),
    ),
    moon: Math.max(
      emojiTerminalDisplayWidth("Moon"),
      ...dayRows.map((r) => emojiTerminalDisplayWidth(r[7] || "")),
    ),
  };

  // Combined hourly table uses Date as col 0; weather-icon width helper stays on icon col.
  const hourlyColWidthFns: ColWidthFns = {
    2: emojiTerminalDisplayWidth,
  };

  if (combinedHourlyRows.length > 0) {
    const todayLabel = todayDate ? formatDisplayDate(todayDate) : "today";
    const tomorrowLabel = tomorrowDate ? formatDisplayDate(tomorrowDate) : "tomorrow";
    lines.push(`Hourly forecast (${todayLabel} + ${tomorrowLabel})`);
    lines.push(
      ...forecastTableForTerminal(
        ["Date", "Time", "Ic", "Weather", "Temp", "Rain", "Wind"],
        combinedHourlyRows,
        [
          sharedWidths.date,
          sharedWidths.time,
          sharedWidths.icon,
          sharedWidths.weather,
          tempWidth,
          sharedWidths.rain,
          sharedWidths.wind,
        ],
        hourlyColWidthFns,
        isNarrowStatusTerminal(),
        COMBINED_HOURLY_WEATHER_DESCRIPTION_COL,
      ),
    );
    lines.push("");
  }

  if (todayDate) {
    const todayReport = reports.find((r) => r.localDate === todayDate) || reports[0];
    const extrasRows = [[
      formatPollen(todayReport),
      todayReport?.sunrise || "-",
      todayReport?.sunset || "-",
      formatDayLength(todayReport?.sunrise, todayReport?.sunset),
      formatMoonLabel(moonByDate.get(todayDate) ?? null, "full"),
    ]];
    lines.push(`Today extras (${formatDisplayDate(todayDate)})`);
    lines.push(
      ...makeAsciiTable(
        ["Pollen", "Sunrise", "Sunset", "Day length", "Moon"],
        extrasRows,
        undefined,
        todayExtrasColWidthFns,
      ),
    );
    const tomorrowReport = reports.find(
      (report) => report.localDate === addDaysToYmd(todayDate, 1),
    );
    const weekReport = reports.find(
      (report) => report.localDate === addDaysToYmd(todayDate, 7),
    );
    lines.push(
      `Daylight change: tomorrow ${formatDaylightChange(todayReport, tomorrowReport)}`
      + ` // in 7 days ${formatDaylightChange(todayReport, weekReport)}`,
    );
    lines.push("");

    const dayLengthExtremes = await getDayLengthExtremesForLocation(
      requestedPostcode,
      todayDate,
    );
    const seasonLines = dayLengthExtremes
      ? formatDayLengthExtremeLines(
          dayLengthExtremes,
          todayDate,
          dayLengthMinutes(todayReport?.sunrise, todayReport?.sunset),
        )
      : [];
    if (seasonLines.length > 0) {
      lines.push("Solstices and equinoxes", "", ...seasonLines, "");
    }

    const moonLines = formatMoonNextPhaseLines(moonByDate.get(todayDate) ?? null);
    if (moonLines.length > 0) {
      lines.push("Moon phases", "", ...moonLines, "");
    }
  }

  lines.push("Daily forecast");
  const dayWidths = [
    sharedWidths.date,
    sharedWidths.icon,
    sharedWidths.weather,
    tempWidth,
    tempWidth,
    sharedWidths.rain,
    sharedWidths.wind,
    sharedWidths.moon,
  ];
  lines.push(...forecastTableForTerminal(dayHeaders, dayRows, dayWidths, forecastColWidthFns));

  const outlookToday = todayDate || ukTodayYmd();
  const outlookTomorrow = tomorrowDate || ukTomorrowYmd();
  const rainChanceLines = formatNextRainChanceDetailLines(
    hourlyReportsFromWeather(data),
    new Date(),
    outlookToday,
    outlookTomorrow,
  );
  const sunshineDays = await fetchSunshineDurationForecast(requestedPostcode, 2);
  const sunshineLines = formatSunshineOutlookLines(
    sunshineDays,
    outlookToday,
    outlookTomorrow,
  );
  if (rainChanceLines.length > 0 || sunshineLines.length > 0) {
    lines.push("", "Near-term outlook", "");
    if (rainChanceLines.length > 0) lines.push(...rainChanceLines);
    if (sunshineLines.length > 0) lines.push(...sunshineLines);
  }

  return lines;
}

function dailyForecastTableLines(data: WeatherResponse): string[] {
  const reports = (data.forecasts || [])
    .map((f) => f.summary?.report)
    .filter((r): r is DailyReport => Boolean(r));
  if (reports.length === 0) return ["No daily forecast data available."];

  // Prefer cache filled by buildFullWeatherLines; kick off a background fetch if empty.
  const dates = reports.map((report) => report.localDate);
  let moonByDate = moonPhasesFromCache(dates);
  if (moonByDate.size === 0) {
    void fetchMoonPhasesByDate(dates);
  }

  const forecastColWidthFns: ColWidthFns = {
    1: emojiTerminalDisplayWidth,
    7: emojiTerminalDisplayWidth,
  };
  const dayHeaders = ["Date", "Ic", "Weather", "Min", "Max", "Rain", "Wind", "Moon"];
  const dayRows = reports.map((report) => formatDayCells(report, moonByDate));
  const minTempColWidth = Math.max(
    visibleLength("Min"),
    ...dayRows.map((r) => visibleLength(r[3] || "")),
  );
  const maxTempColWidth = Math.max(
    visibleLength("Max"),
    ...dayRows.map((r) => visibleLength(r[4] || "")),
  );
  const tempWidth = Math.max(minTempColWidth, maxTempColWidth);
  const sharedWidths = {
    dateOrTime: Math.max(
      visibleLength("Date"),
      ...dayRows.map((r) => visibleLength(r[0] || "")),
    ),
    icon: Math.max(
      emojiTerminalDisplayWidth("Ic"),
      ...dayRows.map((r) => emojiTerminalDisplayWidth(r[1] || "")),
    ),
    weather: Math.max(
      visibleLength("Weather"),
      ...dayRows.map((r) => visibleLength(r[2] || "")),
    ),
    rain: Math.max(
      visibleLength("Rain"),
      ...dayRows.map((r) => visibleLength(r[5] || "")),
    ),
    wind: Math.max(
      visibleLength("Wind"),
      ...dayRows.map((r) => visibleLength(r[6] || "")),
    ),
    moon: Math.max(
      emojiTerminalDisplayWidth("Moon"),
      ...dayRows.map((r) => emojiTerminalDisplayWidth(r[7] || "")),
    ),
  };
  const dayWidths = [
    sharedWidths.dateOrTime,
    sharedWidths.icon,
    sharedWidths.weather,
    tempWidth,
    tempWidth,
    sharedWidths.rain,
    sharedWidths.wind,
    sharedWidths.moon,
  ];
  return forecastTableForTerminal(dayHeaders, dayRows, dayWidths, forecastColWidthFns);
}

export function buildDailyForecastLines(
  data: WeatherResponse,
  requestedPostcode: string,
  maxContentLines?: number,
): string[] {
  const location = data.location?.name || data.location?.id || requestedPostcode.toUpperCase();
  const lastUpdated = data.lastUpdated || "unknown";
  const lines = [
    `=== Weather (${location}, updated ${formatWeatherUpdatedLabel(lastUpdated)}) ===`,
    "",
    "Daily forecast",
    ...dailyForecastTableLines(data),
  ];
  if (maxContentLines == null || lines.length <= maxContentLines) return lines;
  return lines.slice(0, maxContentLines);
}

export function buildHourlyForecastFromNowLines(
  data: WeatherResponse,
  requestedPostcode: string,
  now: Date = new Date(),
  maxContentLines?: number,
): string[] {
  const location = data.location?.name || data.location?.id || requestedPostcode.toUpperCase();
  const lastUpdated = data.lastUpdated || "unknown";
  const reports = (data.forecasts || [])
    .map((f) => f.summary?.report)
    .filter((r): r is DailyReport => Boolean(r));
  const todayDate = reports[0]?.localDate || "";
  const hourlyReports = (data.forecasts || [])
    .flatMap((f) => f.detailed?.reports || [])
    .filter((r): r is HourlyReport => Boolean(r && r.localDate && r.timeslot));

  const nowMinutes = now.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Europe/London",
  });
  const nowClock = parseClockMinutes(nowMinutes) ?? 0;

  const todayRows = hourlyReports
    .filter((r) => r.localDate === todayDate)
    .sort((a, b) => (a.timeslot || "").localeCompare(b.timeslot || ""))
    .filter((r) => {
      const slot = parseClockMinutes(r.timeslot);
      return slot == null || slot >= nowClock;
    })
    .map((report) => formatHourlyCells(report));

  const lines = [
    `=== Weather (${location}, updated ${formatWeatherUpdatedLabel(lastUpdated)}) ===`,
    "",
    `Hourly forecast for ${formatDisplayDate(todayDate || "unknown-date")}`,
  ];

  if (todayRows.length === 0) {
    lines.push("No hourly forecast data available.");
    return lines;
  }

  const forecastColWidthFns: ColWidthFns = { 1: emojiTerminalDisplayWidth };
  const hourlyHeaders = ["Time", "Ic", "Weather", "Temp", "Rain", "Wind"];
  const tempWidth = Math.max(
    visibleLength("Temp"),
    ...todayRows.map((r) => visibleLength(r[3] || "")),
  );
  const sharedWidths = {
    dateOrTime: Math.max(
      visibleLength("Time"),
      ...todayRows.map((r) => visibleLength(r[0] || "")),
    ),
    icon: Math.max(
      emojiTerminalDisplayWidth("Ic"),
      ...todayRows.map((r) => emojiTerminalDisplayWidth(r[1] || "")),
    ),
    weather: Math.max(
      visibleLength("Weather"),
      ...todayRows.map((r) => visibleLength(r[2] || "")),
    ),
    rain: Math.max(
      visibleLength("Rain"),
      ...todayRows.map((r) => visibleLength(r[4] || "")),
    ),
    wind: Math.max(
      visibleLength("Wind"),
      ...todayRows.map((r) => visibleLength(r[5] || "")),
    ),
  };
  const hourlyWidths = [
    sharedWidths.dateOrTime,
    sharedWidths.icon,
    sharedWidths.weather,
    tempWidth,
    sharedWidths.rain,
    sharedWidths.wind,
  ];
  const table = forecastTableForTerminal(hourlyHeaders, todayRows, hourlyWidths, forecastColWidthFns);
  const overhead = lines.length + 1;
  const maxTableLines =
    maxContentLines == null ? table.length : Math.max(3, maxContentLines - overhead);
  lines.push(...table.slice(0, maxTableLines));
  return lines;
}

export function withWeatherPanelCountdown(
  lines: string[],
  countdown?: { seconds: number; next: "solar"; paused?: boolean },
): string[] {
  if (!countdown || lines.length === 0) return lines;
  const suffix = countdown.paused
    ? "Solar paused, n"
    : `Solar in ${countdown.seconds}, n`;
  const title = lines[0].replace(/ ===$/, `, ${suffix}) ===`);
  return [title, ...lines.slice(1)];
}
