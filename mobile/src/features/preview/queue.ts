import { useMemo } from "react";
import type { Observation } from "../../domain/observation";
import { shortLabel } from "../../session/provider";
import { useObservations } from "../../storage/use-observations";
import { useSync } from "../../sync/provider";
import type { DataMode } from "./data-mode";
import { PREVIEW_QUEUE, type QueueRecord, type QueueState } from "./fixtures";

/**
 * Every stored record is on its way to its project: a record not yet acknowledged is "on device", and
 * "held" is the contract's word for a record waiting on the project (PRODUCT.md), which no stored
 * record is.
 */
const STATUS_TO_STATE: Record<Observation["storageStatus"], QueueState> = {
	pending: "onDevice",
	synced: "uploaded",
	"needs-attention": "attention",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const two = (value: number) => String(value).padStart(2, "0");

/**
 * When a record was captured, with its context (PRODUCT.md): "Today 11:25", or "Oct 02 · 11:32" for an
 * earlier day, so a list that spans days never reads as one day. Local time, as the observer's clock.
 */
export function capturedLabel(created: Date, now: Date = new Date()): string {
	if (Number.isNaN(created.getTime())) return "Time not recorded";
	const time = `${two(created.getHours())}:${two(created.getMinutes())}`;
	const today =
		created.getFullYear() === now.getFullYear() &&
		created.getMonth() === now.getMonth() &&
		created.getDate() === now.getDate();
	if (today) return `Today ${time}`;
	// The list keeps records without a date cutoff, so another year's record says which year.
	const year = created.getFullYear() === now.getFullYear() ? "" : ` ${created.getFullYear()}`;
	return `${MONTHS[created.getMonth()]} ${two(created.getDate())}${year} · ${time}`;
}

function fromDevice(record: Observation): QueueRecord {
	const created = new Date(record.createdAt);
	const time = `${two(created.getHours())}:${two(created.getMinutes())}`;
	const { roundType } = record.context;
	return {
		id: record.id,
		label: shortLabel(record.id),
		zone: record.context.zoneLabel,
		roundType,
		time,
		captured: capturedLabel(created),
		state: STATUS_TO_STATE[record.storageStatus],
		summary: roundType === "inventory" ? "Zone inventory" : "Behaviour mapping",
		problem: record.syncError || undefined,
		storage: record.storageStatus === "synced" ? "Uploaded" : "On this device",
		observer: record.observer,
		form: record.formVersion,
	};
}

export type QueueCounts = Record<QueueState, number>;

export type Queue = {
	records: QueueRecord[];
	counts: QueueCounts;
	/** Records that have not been acknowledged by the server. */
	unsent: number;
	loading: boolean;
	error: string | null;
	retry: () => void;
	/** Wakes the uploader (pull to refresh). Preview shows sample records and sends nothing. */
	uploadNow: () => void;
	/** Sends refused records again, unchanged (sync.retry()). Preview does nothing: its records are samples. */
	retryUploads: () => Promise<void>;
};

function countStates(records: QueueRecord[]): QueueCounts {
	const counts: QueueCounts = { onDevice: 0, uploading: 0, uploaded: 0, attention: 0, held: 0 };
	for (const record of records) counts[record.state] += 1;
	return counts;
}

/** The upload queue in the five Contour states, newest first. */
export function useQueueForMode(mode: DataMode): Queue {
	const device = useObservations();
	const sync = useSync();
	const records = useMemo(
		() => (mode === "preview" ? PREVIEW_QUEUE : device.records.map(fromDevice)),
		[mode, device.records],
	);
	const counts = countStates(records);
	return {
		records,
		counts,
		unsent: records.length - counts.uploaded,
		loading: mode === "preview" ? false : device.loading,
		error: mode === "preview" ? null : device.error,
		retry: device.retry,
		uploadNow: mode === "preview" ? () => {} : sync.wake,
		retryUploads: mode === "preview" ? async () => {} : sync.retry,
	};
}
