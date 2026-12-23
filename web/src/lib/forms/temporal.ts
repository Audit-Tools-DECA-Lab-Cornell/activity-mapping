/** Canonical stored values are independent of the author's display formats. */
export type DateTimeConfig = {
	readonly mode: "date" | "time" | "dateTime";
	readonly dateFormat: "iso" | "monthFirst" | "dayFirst";
	readonly timeFormat: "12h" | "24h";
	readonly timeZone: string;
};

export function isTimeZone(value: string): boolean {
	if (/^[+-]/.test(value)) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
		return true;
	} catch (error) {
		if (error instanceof RangeError) return false;
		throw error;
	}
}

function validDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
	if (year < 1 || month < 1 || month > 12 || day < 1) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	return day <= ([31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0);
}

const validTime = (value: string): boolean => /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);

export function isCanonicalTemporalValue(config: Pick<DateTimeConfig, "mode">, value: string): boolean {
	switch (config.mode) {
		case "date":
			return validDate(value);
		case "time":
			return validTime(value);
		case "dateTime":
			return (
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
				validDate(value.slice(0, 10)) &&
				validTime(value.slice(11, 19))
			);
	}
}

function zonedParts(instant: number, timeZone: string): { readonly date: string; readonly time: string } {
	const parts = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	}).formatToParts(instant);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((candidate) => candidate.type === type)?.value ?? "";
	return {
		date: `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`,
		time: `${part("hour")}:${part("minute")}:${part("second")}`,
	};
}

/** Derive from the frozen placement instant, never from the time the question appears. */
export function captureTimeValue(config: DateTimeConfig, instant: string): string | null {
	if (!isCanonicalTemporalValue({ mode: "dateTime" }, instant) || !isTimeZone(config.timeZone)) return null;
	const milliseconds = Date.parse(instant);
	const parts = zonedParts(milliseconds, config.timeZone);
	const value =
		config.mode === "dateTime"
			? new Date(milliseconds).toISOString()
			: config.mode === "date"
				? parts.date
				: parts.time;
	return isCanonicalTemporalValue(config, value) ? value : null;
}

export type LocalDateTimeResolution =
	| { readonly ok: true; readonly value: string }
	| {
			readonly ok: false;
			readonly reason: "invalid" | "nonexistent" | "ambiguous";
			readonly candidates: readonly string[];
	  };

/** Resolve a local wall clock with explicit selection at a repeated clock time. */
export function resolveLocalDateTime(
	local: string,
	timeZone: string,
	occurrence?: "earlier" | "later",
): LocalDateTimeResolution {
	if (
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(local) ||
		!isCanonicalTemporalValue({ mode: "dateTime" }, `${local}Z`) ||
		!isTimeZone(timeZone)
	)
		return { ok: false, reason: "invalid", candidates: [] };
	const wall = Date.parse(`${local}Z`);
	const offsets = new Set<number>();
	// Sample both sides of nearby transitions, including date-line changes and half-hour DST.
	for (let hours = -48; hours <= 48; hours += 6) {
		const instant = wall + hours * 3600000;
		const parts = zonedParts(instant, timeZone);
		offsets.add(Date.parse(`${parts.date}T${parts.time}Z`) - instant);
	}
	const candidates = [...offsets]
		.map((offset) => wall - offset)
		.filter((instant) => {
			const parts = zonedParts(instant, timeZone);
			return (
				`${parts.date}T${parts.time}` === local &&
				isCanonicalTemporalValue({ mode: "dateTime" }, new Date(instant).toISOString())
			);
		})
		.sort((a, b) => a - b)
		.map((instant) => new Date(instant).toISOString());
	if (candidates.length === 0) return { ok: false, reason: "nonexistent", candidates };
	if (candidates.length > 1 && occurrence === undefined) return { ok: false, reason: "ambiguous", candidates };
	const value = occurrence === "later" ? candidates.at(-1) : candidates[0];
	return value === undefined ? { ok: false, reason: "nonexistent", candidates } : { ok: true, value };
}

/** Display in the configured zone/format without changing canonical storage. */
export function formatTemporalValue(config: DateTimeConfig, value: string): string {
	if (!isCanonicalTemporalValue(config, value) || !isTimeZone(config.timeZone)) return value;
	const parts =
		config.mode === "dateTime" ? zonedParts(Date.parse(value), config.timeZone) : { date: value, time: value };
	const [year, month, day] = parts.date.split("-");
	const date =
		config.dateFormat === "monthFirst"
			? `${month}/${day}/${year}`
			: config.dateFormat === "dayFirst"
				? `${day}/${month}/${year}`
				: parts.date;
	const [hour = "0", minute = "00", second = "00"] = parts.time.split(":");
	const time =
		config.timeFormat === "12h"
			? `${Number(hour) % 12 || 12}:${minute}:${second} ${Number(hour) < 12 ? "AM" : "PM"}`
			: parts.time;
	return config.mode === "date" ? date : config.mode === "time" ? time : `${date} ${time}`;
}
