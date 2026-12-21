// Inventory reads and the game-act sort runner, ported from the d2 repo's
// bot/inventory.py (container model, compaction, move planning, undo journal)
// and bot/cdp.py (INVENTORY_EXPR / ITEM_LINES_EXPR / ACT_EXPR, in
// expr/inventory.ts).
//
// Every game access goes through the allowlist guard: reads as read:inventory
// / read:itemLines, the sort's moves as game-api:inventoryAct - the game's own
// inventory act. This app never edits a save: there is no saveMove path here,
// and inventoryAct refuses any command kind a sort does not use.

import { guard, RefusedAction } from "../shared/actions";
import { FootprintTable, MAX_FOOTPRINT } from "../shared/footprints";
import {
	GRIDS,
	PERSONAL_TAB,
	SHARED_TABS,
	bigFirst,
	compact,
	planMoves,
	UndoJournal,
	type Cell,
	type GridSize,
	type MoveCommand,
} from "../shared/sortplan";
import { INVENTORY_EXPR, actExpr, itemLinesExpr } from "./expr/inventory";
import type { Game } from "./game";

export { GRIDS, PERSONAL_TAB, SHARED_TABS };
export {
	CHARMS_GRID,
	CONTAINERS,
	INVENTORY_GRID,
	STASH_GRID,
} from "../shared/sortplan";

export type InventoryItem = {
	id: string;
	name: string;
	base: string | null;
	type: string | null;
	rarity: string | null;
	level: number | null;
	x: number | null;
	y: number | null;
	forge: { total: number; hf: boolean; g: boolean; up: number };
	mods: string[] | null;
	stats: { stat: string; value: number; param: string | null; level: number | null }[];
	ethereal: boolean;
	defense: number | null;
	sockets: number;
	socketed: number;
	/** Footprint in item cells, from the footprint table. */
	w: number;
	h: number;
};

export type InventorySnapshot = {
	attached: true;
	cls: string | null;
	online: boolean;
	gold: number;
	cursor: InventoryItem | null;
	containers: {
		inventory: InventoryItem[];
		charms: InventoryItem[];
		stash: Record<string, InventoryItem[]>;
	};
	uniques: InventoryItem[];
	equipped: Record<string, InventoryItem | null>;
	weaponSets: Record<string, InventoryItem | null>;
	merc: { type: string | null; worn: Record<string, InventoryItem | null> };
};

type ActResult = { ok: boolean; error: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	return null;
}

function forgeOf(raw: unknown): InventoryItem["forge"] {
	const forge = asRecord(raw);
	const t = asRecord(forge["t"]);
	const total = Object.values(t).reduce<number>((sum, value) => sum + (Number(value) || 0), 0);
	return { total, hf: forge["hf"] === true, g: forge["g"] === true, up: asNumber(forge["up"]) ?? 0 };
}

function statsOf(raw: unknown): InventoryItem["stats"] {
	if (!Array.isArray(raw)) return [];
	const out: InventoryItem["stats"] = [];
	for (const entry of raw) {
		const stat = asRecord(entry);
		const name = asString(stat["stat"]);
		if (!name) continue;
		out.push({
			stat: name,
			value: asNumber(stat["value"]) ?? 0,
			param: asString(stat["param"]),
			level: asNumber(stat["level"]),
		});
	}
	return out;
}

/** One game item with its footprint resolved; null for an empty or malformed entry. */
function enrichItem(table: FootprintTable, raw: unknown): InventoryItem | null {
	const item = asRecord(raw);
	const id = asString(item["id"]);
	if (!id) return null;
	const base = asString(item["base"]);
	const name = asString(item["name"]) ?? base ?? id;
	const footprint = table.size(base ?? name);
	const mods = item["mods"];
	return {
		id,
		name,
		base,
		type: asString(item["type"]),
		rarity: asString(item["rarity"]),
		level: asNumber(item["level"]),
		x: asNumber(item["x"]),
		y: asNumber(item["y"]),
		forge: forgeOf(item["forge"]),
		mods: Array.isArray(mods) ? mods.map((mod) => String(mod)) : null,
		stats: statsOf(item["stats"]),
		ethereal: item["ethereal"] === true,
		defense: asNumber(item["defense"]),
		sockets: asNumber(item["sockets"]) ?? 0,
		socketed: asNumber(item["socketed"]) ?? 0,
		w: footprint.w,
		h: footprint.h,
	};
}

function listOf(table: FootprintTable, raw: unknown): InventoryItem[] {
	if (!Array.isArray(raw)) return [];
	const out: InventoryItem[] = [];
	for (const entry of raw) {
		const item = enrichItem(table, entry);
		if (item) out.push(item);
	}
	return out;
}

function wornOf(table: FootprintTable, raw: unknown): Record<string, InventoryItem | null> {
	const out: Record<string, InventoryItem | null> = {};
	for (const [slot, entry] of Object.entries(asRecord(raw))) {
		out[slot] = enrichItem(table, entry);
	}
	return out;
}

/**
 * The hero's containers, held item and gold, with each item's footprint.
 *
 * ``table`` resolves base names to grid sizes; the default empty table gives
 * every item the max footprint, which is safe (never too small) and exact only
 * when the caller passes the exported footprint fixture.
 */
export async function inventory(
	game: Game,
	table: FootprintTable = new FootprintTable(null),
): Promise<InventorySnapshot> {
	guard({ kind: "read", name: "inventory" });
	const data = asRecord(await game.evaluate(INVENTORY_EXPR));
	const containers = asRecord(data["containers"]);
	const stashRaw = asRecord(containers["stash"]);
	const stash: Record<string, InventoryItem[]> = {};
	for (const tab of [PERSONAL_TAB, ...SHARED_TABS]) stash[tab] = listOf(table, stashRaw[tab]);
	const merc = asRecord(data["merc"]);
	return {
		attached: true,
		cls: asString(data["cls"]),
		online: data["online"] === true,
		gold: asNumber(data["gold"]) ?? 0,
		cursor: enrichItem(table, data["cursor"]),
		containers: {
			inventory: listOf(table, containers["inventory"]),
			charms: listOf(table, containers["charms"]),
			stash,
		},
		uniques: listOf(table, data["uniques"]),
		equipped: wornOf(table, data["equipped"]),
		weaponSets: wornOf(table, data["weaponSets"]),
		merc: { type: asString(merc["type"]), worn: wornOf(table, merc["worn"]) },
	};
}

/** One item's tooltip name and text lines from the game's own renderer. */
export async function itemLines(game: Game, id: string): Promise<{ name: string; lines: string[] }> {
	guard({ kind: "read", name: "itemLines" });
	const data = asRecord(await game.evaluate(itemLinesExpr(id)));
	if (data["found"] !== true) return { name: "", lines: [] };
	const lines: string[] = [];
	for (const line of Array.isArray(data["lines"]) ? data["lines"] : []) {
		const text = typeof line === "string" ? line : asString(asRecord(line)["text"]);
		if (text) lines.push(text);
	}
	return { name: asString(data["name"]) ?? "", lines };
}

/** The item of one container; stash tabs live under ``stash``. */
export function containerItems(snapshot: InventorySnapshot, container: string): InventoryItem[] {
	if (container === "inventory" || container === "charms") return snapshot.containers[container];
	return snapshot.containers.stash[container] ?? [];
}

/** Command kinds a sort (and its undo) may send: never a save edit. */
const SAFE_ACT_KINDS: ReadonlySet<string> = new Set(["pickUp", "putDown"]);

/**
 * Run one move command through the game's own inventory act.
 *
 * The allowlist guards the action (game-api:inventoryAct); only the kinds a
 * sort produces are ever sent, so this path can never write a save.
 */
export async function inventoryAct(game: Game, command: MoveCommand): Promise<ActResult> {
	guard({ kind: "game-api", name: "inventoryAct" });
	if (!SAFE_ACT_KINDS.has(command.kind)) throw new RefusedAction(`inventoryAct:${command.kind}`);
	const data = asRecord(await game.evaluate(actExpr(command)));
	return { ok: data["ok"] === true, error: asString(data["error"]) };
}

function occupiedCells(items: InventoryItem[]): Set<string> | null {
	const out = new Set<string>();
	for (const item of items) {
		if (item.x === null || item.y === null) return null;
		for (let dy = 0; dy < item.h; dy++) {
			for (let dx = 0; dx < item.w; dx++) out.add(`${item.x + dx},${item.y + dy}`);
		}
	}
	return out;
}

/** The first free footprint, scanning rows then columns (top to bottom, left to right). */
function firstFree(occupied: ReadonlySet<string>, footprint: [number, number], grid: GridSize): Cell | null {
	for (let y = 0; y < grid[1]; y++) {
		for (let x = 0; x < grid[0]; x++) {
			if (x + footprint[0] > grid[0] || y + footprint[1] > grid[1]) continue;
			let fits = true;
			for (let dy = 0; dy < footprint[1] && fits; dy++) {
				for (let dx = 0; dx < footprint[0]; dx++) {
					if (occupied.has(`${x + dx},${y + dy}`)) {
						fits = false;
						break;
					}
				}
			}
			if (fits) return [x, y];
		}
	}
	return null;
}

/**
 * Commands reaching ``targets`` by parking knot items in a scratch container.
 *
 * Each blocked item (smallest first) is parked on a free footprint of the
 * scratch grid - the backpack for charms, the charms grid for the backpack -
 * which empties its cells and breaks its cycle; the rest then plan normally.
 * Parked items return last, onto targets the finished layout leaves free.
 * Null when no blocked item fits the scratch or has a known origin.
 */
function parkedSortCommands(
	container: string,
	cls: string,
	items: InventoryItem[],
	targets: Record<string, [number, number]>,
	grid: GridSize,
	size: (id: string) => [number, number],
	scratch: string,
	scratchCells: Set<string>,
	scratchGrid: GridSize,
): MoveCommand[] | null {
	const byId = new Map(items.map((item) => [item.id, item]));
	let remaining = items.slice();
	const remainingTargets = new Map(Object.entries(targets));
	const occupied = new Set(scratchCells);
	const prefix: MoveCommand[] = [];
	const parked: { id: string; cell: Cell; target: Cell }[] = [];

	const planFor = () =>
		planMoves(container, cls, remaining, Object.fromEntries(remainingTargets), grid, size);

	let plan = planFor();
	while (plan.blocked.length > 0) {
		let choice: { id: string; origin: Cell; cell: Cell } | null = null;
		const blocked = plan.blocked.slice().sort((a, b) => {
			const sa = size(a);
			const sb = size(b);
			return sa[0] * sa[1] - sb[0] * sb[1] || (a < b ? -1 : a > b ? 1 : 0);
		});
		for (const id of blocked) {
			const item = byId.get(id);
			if (!item || item.x === null || item.y === null || !remainingTargets.has(id)) continue;
			const cell = firstFree(occupied, size(id), scratchGrid);
			if (cell) {
				choice = { id, origin: [item.x, item.y], cell };
				break;
			}
		}
		if (!choice) return null;
		prefix.push({
			kind: "pickUp",
			cls,
			item: choice.id,
			from: { grid: container, x: choice.origin[0], y: choice.origin[1] },
		});
		prefix.push({
			kind: "putDown",
			cls,
			grid: scratch,
			cell: { x: choice.cell[0], y: choice.cell[1] },
		});
		const footprint = size(choice.id);
		for (let dy = 0; dy < footprint[1]; dy++) {
			for (let dx = 0; dx < footprint[0]; dx++) {
				occupied.add(`${choice.cell[0] + dx},${choice.cell[1] + dy}`);
			}
		}
		parked.push({ id: choice.id, cell: choice.cell, target: remainingTargets.get(choice.id)! });
		remainingTargets.delete(choice.id);
		remaining = remaining.filter((item) => item.id !== choice.id);
		plan = planFor();
	}

	const commands = [...prefix, ...plan.commands];
	for (const entry of parked) {
		commands.push({
			kind: "pickUp",
			cls,
			item: entry.id,
			from: { grid: scratch, x: entry.cell[0], y: entry.cell[1] },
		});
		commands.push({
			kind: "putDown",
			cls,
			grid: container,
			cell: { x: entry.target[0], y: entry.target[1] },
		});
	}
	return commands;
}

export type SortOptions = {
	/** The stop latch: checked before every dispatched command. */
	shouldStop: () => boolean;
	/** Footprint table for item sizes; the empty default gives every item 2x4. */
	footprints?: FootprintTable;
};

export type SortOutcome = {
	/** Commands the game applied (each is half of one item move). */
	moved: number;
	error?: string;
	/** The commands that undo what was applied, in replay order. */
	undo: MoveCommand[];
};

/**
 * Compact one container and replay the moves that get every item there.
 *
 * Snapshot, refuse while an item is held, plan (big-first compaction, then the
 * planner; a knot is parked in the sibling grid when needed), and run each
 * command through the game's own act. Stops cleanly on the stop latch or a
 * game refusal and returns what was done plus its undo.
 */
export async function sortContainer(game: Game, container: string, opts: SortOptions): Promise<SortOutcome> {
	const grid = GRIDS[container];
	if (!grid) return { moved: 0, error: "unknown_container", undo: [] };
	const table = opts.footprints ?? new FootprintTable(null);
	const snapshot = await inventory(game, table);
	if (snapshot.cursor) return { moved: 0, error: "held", undo: [] };
	const items = containerItems(snapshot, container);
	const byId = new Map(items.map((item) => [item.id, item]));
	const size = (id: string): [number, number] => {
		const item = byId.get(id);
		return item ? [item.w, item.h] : [MAX_FOOTPRINT[0], MAX_FOOTPRINT[1]];
	};
	const packed = compact(bigFirst(items.map((item) => item.id), size), grid, size);
	if (!packed.ok) return { moved: 0, error: "blocked", undo: [] };

	const cls = snapshot.cls ?? "";
	const plan = planMoves(container, cls, items, packed.placed, grid, size);
	let commands: MoveCommand[] | null = plan.blocked.length === 0 ? plan.commands : null;
	if (commands === null && (container === "inventory" || container === "charms")) {
		const scratch = container === "inventory" ? "charms" : "inventory";
		const scratchCells = occupiedCells(containerItems(snapshot, scratch));
		if (scratchCells) {
			commands = parkedSortCommands(
				container,
				cls,
				items,
				packed.placed,
				grid,
				size,
				scratch,
				scratchCells,
				GRIDS[scratch]!,
			);
		}
	}
	if (commands === null) {
		return {
			moved: 0,
			error: plan.blocked.length > 0 ? `blocked: ${plan.blocked.join(", ")}` : "blocked",
			undo: [],
		};
	}

	const journal = new UndoJournal();
	let moved = 0;
	let error: string | undefined;
	for (const command of commands) {
		if (opts.shouldStop()) {
			error = "stopped";
			break;
		}
		const result = await inventoryAct(game, command);
		if (!result.ok) {
			error = result.error ?? "refused";
			break;
		}
		journal.push(command);
		moved += 1;
	}
	return { moved, ...(error ? { error } : {}), undo: journal.reverse() };
}
