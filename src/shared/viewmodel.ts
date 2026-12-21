import type { AuditEntry } from "../bun/audit";
import type { Settings } from "../bun/settings";

// The view model shared by the bun process and the mainview. Everything here
// is pure: the shell renders a Snapshot, it never reaches into the game.

export type QueueCard =
	| { kind: "levelup"; cards: { index: number; name: string; text: string }[] }
	| { kind: "siege-door"; doors: { index: number; flag: "cow" | "thief" }[] }
	| { kind: "siege-boon"; cards: unknown[] }
	| { kind: "craft-offer"; cards: unknown[] }
	| { kind: "tier-cleared"; portals: { index: number; way: string }[] };

export type Snapshot = {
	attached: boolean;
	/** The game's CDP port answers, whether or not the helper is attached. */
	gameRunning: boolean;
	gameBuild: string | null;
	stampMismatch: boolean;
	act: number | null;
	tier: number | null;
	siege: boolean;
	craft: boolean;
	queue: QueueCard[];
	log: AuditEntry[];
	stopped: boolean;
	/** The last update check, or null before one ran. */
	update: { available: boolean; version?: string } | null;
	/** The packaged app version, or null before it resolves / in dev. */
	appVersion: string | null;
	/** The last attach error once attaching keeps failing, else null. */
	attachError: string | null;
	settings: Settings;
};

const ROMAN: ReadonlyArray<readonly [number, string]> = [
	[1000, "M"],
	[900, "CM"],
	[500, "D"],
	[400, "CD"],
	[100, "C"],
	[90, "XC"],
	[50, "L"],
	[40, "XL"],
	[10, "X"],
	[9, "IX"],
	[5, "V"],
	[4, "IV"],
	[1, "I"],
];

/** Act number as a roman numeral; "?" when unknown. */
export function roman(n: number | null): string {
	if (n === null || !Number.isInteger(n) || n <= 0) return "?";
	if (n >= 4000) return String(n);
	let left = n;
	let out = "";
	for (const [value, glyph] of ROMAN) {
		while (left >= value) {
			out += glyph;
			left -= value;
		}
	}
	return out;
}

/** Status rail text: "III·7", plus the siege / craft screens when open. */
export function formatState(
	r: Pick<Snapshot, "attached" | "act" | "tier" | "siege" | "craft">,
): string {
	if (!r.attached) return "not attached";
	const parts = [`${roman(r.act)}·${r.tier ?? "?"}`];
	if (r.siege) parts.push("siege");
	if (r.craft) parts.push("craft");
	return parts.join(" · ");
}

const QUEUE_RANK: Record<QueueCard["kind"], number> = {
	levelup: 0,
	"siege-door": 1,
	"siege-boon": 1,
	"craft-offer": 2,
	"tier-cleared": 3,
};

/** Cards that need the player first: levelup > siege > craft > tier cleared. */
export function queueOrder(cards: QueueCard[]): QueueCard[] {
	return cards
		.map((card, index) => ({ card, index }))
		.sort(
			(a, b) =>
				QUEUE_RANK[a.card.kind] - QUEUE_RANK[b.card.kind] || a.index - b.index,
		)
		.map((entry) => entry.card);
}

/** Escape (not held) while the window is focused latches the watcher. */
export function stopKeydown(e: KeyboardEvent): boolean {
	return e.key === "Escape" && !e.repeat;
}

/**
 * Whether the watcher may press anything this tick. The game page's
 * visibility is read once per tick; hiding it disarms, showing it re-arms,
 * and the stop latch always wins.
 */
export function armWhile(visible: boolean, stopped = false): boolean {
	return visible && !stopped;
}

export type WindowMode = "compact" | "expanded";

/** The window size for each mode: expanded is the pre-maximize fallback. */
export function windowSizeFor(mode: WindowMode): { width: number; height: number } {
	return mode === "compact" ? { width: 380, height: 560 } : { width: 1100, height: 760 };
}
