// Inventory packing and move planning, ported from bot/inventory.py in the d2
// repo: first-fit/shelf/search compaction, the pickUp/putDown planner with its
// knot and parking searches, and the undo journal. Pure functions only - no
// game access, no save writes.

export type GridSize = [number, number];
export type FootprintSize = [number, number];
export type Cell = [number, number];

// The container model: the backpack, the charms grid and the stash tabs
// (personal plus six shared). Sizes are grid cells, the same model the d2
// repo's bot/inventory.py uses.
export const INVENTORY_GRID: GridSize = [10, 4];
export const CHARMS_GRID: GridSize = [8, 4];
export const STASH_GRID: GridSize = [10, 12];
export const PERSONAL_TAB = "personal";
export const SHARED_TABS = ["shared1", "shared2", "shared3", "shared4", "shared5", "shared6"] as const;
export const CONTAINERS = ["inventory", "charms", PERSONAL_TAB, ...SHARED_TABS] as const;
export const GRIDS: Record<string, GridSize> = {
	inventory: INVENTORY_GRID,
	charms: CHARMS_GRID,
	[PERSONAL_TAB]: STASH_GRID,
	...Object.fromEntries(SHARED_TABS.map((tab) => [tab, STASH_GRID] as const)),
};

/** The part of an inventory item the planner needs: an id and its save cell. */
export type ItemAtCell = {
	id: string;
	x?: number | null;
	y?: number | null;
};

/** One step of a rearrangement, run through the game's own inventory act. */
export type MoveCommand =
	| { kind: "pickUp"; cls: string; item: string; from: { grid: string; x: number; y: number } }
	| { kind: "putDown"; cls: string; grid: string; cell: { x: number; y: number } };

export type CompactResult = { ok: boolean; placed: Record<string, [number, number]> };

export type MovePlan = { commands: MoveCommand[]; blocked: string[] };

/** Backtracking budget for the exact packing search and the knot search. */
export const SEARCH_NODES = 20000;

const key = (x: number, y: number): string => `${x},${y}`;

/** Every grid cell covered by a footprint anchored at ``at``. */
function cells(at: Cell, size: FootprintSize): Cell[] {
	const out: Cell[] = [];
	for (let dy = 0; dy < size[1]; dy++) {
		for (let dx = 0; dx < size[0]; dx++) out.push([at[0] + dx, at[1] + dy]);
	}
	return out;
}

/** Whether a footprint at ``at`` stays inside ``grid`` and misses ``occupied``. */
function free(occupied: ReadonlySet<string>, at: Cell, size: FootprintSize, grid: GridSize): boolean {
	if (at[0] < 0 || at[1] < 0) return false;
	if (at[0] + size[0] > grid[0] || at[1] + size[1] > grid[1]) return false;
	return cells(at, size).every(([x, y]) => !occupied.has(key(x, y)));
}

/** Items largest footprint first; equal sizes keep their order (area, height, width). */
export function bigFirst(ids: string[], size: (id: string) => FootprintSize): string[] {
	const area = (id: string): number => {
		const [w, h] = size(id);
		return w * h;
	};
	const height = (id: string): number => size(id)[1];
	const width = (id: string): number => size(id)[0];
	return ids.slice().sort((a, b) => area(b) - area(a) || height(b) - height(a) || width(b) - width(a));
}

/** Pack in array order at the first free footprint: rows then columns, or columns first. */
function firstFit(
	order: string[],
	grid: GridSize,
	size: (id: string) => FootprintSize,
	columns: boolean,
): { placed: Record<string, Cell>; unplaced: string[] } {
	const occupied = new Set<string>();
	const placed: Record<string, Cell> = {};
	const [across, down] = columns ? grid : [grid[1], grid[0]];
	for (let index = 0; index < order.length; index++) {
		const id = order[index]!;
		const footprint = size(id);
		let at: Cell | null = null;
		for (let outer = 0; outer < across && at === null; outer++) {
			for (let inner = 0; inner < down; inner++) {
				const cell: Cell = columns ? [outer, inner] : [inner, outer];
				if (free(occupied, cell, footprint, grid)) {
					at = cell;
					break;
				}
			}
		}
		if (at === null) return { placed, unplaced: order.slice(index) };
		placed[id] = at;
		for (const [x, y] of cells(at, footprint)) occupied.add(key(x, y));
	}
	return { placed, unplaced: [] };
}

/** Pack in array order on shelves: a band per row, each as tall as its tallest item. */
function shelfFit(
	order: string[],
	grid: GridSize,
	size: (id: string) => FootprintSize,
): { placed: Record<string, Cell>; unplaced: string[] } {
	const placed: Record<string, Cell> = {};
	const unplaced: string[] = [];
	let x = 0;
	let y = 0;
	let band = 0;
	for (const id of order) {
		const [w, h] = size(id);
		if (x + w > grid[0]) {
			y += band;
			x = 0;
			band = 0;
		}
		if (x + w > grid[0] || y + h > grid[1]) {
			unplaced.push(id);
			continue;
		}
		placed[id] = [x, y];
		x += w;
		band = Math.max(band, h);
	}
	return { placed, unplaced };
}

/** Backtracking search for any packing that fits everything, largest items first. */
function searchFit(
	order: string[],
	grid: GridSize,
	size: (id: string) => FootprintSize,
	budget = SEARCH_NODES,
): { placed: Record<string, Cell>; unplaced: string[] } {
	const ordered = bigFirst(order, size);
	const occupied = new Set<string>();
	const placed: Record<string, Cell> = {};
	let nodes = 0;

	const walk = (index: number): boolean => {
		if (index === ordered.length) return true;
		const id = ordered[index]!;
		const footprint = size(id);
		for (let x = 0; x < grid[0]; x++) {
			for (let y = 0; y < grid[1]; y++) {
				if (!free(occupied, [x, y], footprint, grid)) continue;
				nodes += 1;
				if (nodes > budget) return false;
				const added = cells([x, y], footprint).map(([cx, cy]) => key(cx, cy));
				for (const k of added) occupied.add(k);
				placed[id] = [x, y];
				if (walk(index + 1)) return true;
				delete placed[id];
				for (const k of added) occupied.delete(k);
			}
		}
		return false;
	};

	if (walk(0)) {
		const out: Record<string, Cell> = {};
		for (const id of order) out[id] = placed[id]!;
		return { placed: out, unplaced: [] };
	}
	return { placed: {}, unplaced: order.slice() };
}

/**
 * Tightly pack the ids into ``grid`` in order, all or nothing.
 *
 * Column-first first-fit, then shelf packing, then a bounded exact search.
 * When nothing fits everything nothing is placed and ``ok`` is false.
 */
export function compact(
	orderedItemIds: string[],
	grid: GridSize,
	size: (id: string) => FootprintSize,
): CompactResult {
	const first = firstFit(orderedItemIds, grid, size, true);
	if (first.unplaced.length === 0) return { ok: true, placed: first.placed };
	const shelf = shelfFit(orderedItemIds, grid, size);
	if (shelf.unplaced.length === 0) return { ok: true, placed: shelf.placed };
	const search = searchFit(orderedItemIds, grid, size);
	if (search.unplaced.length === 0) return { ok: true, placed: search.placed };
	return { ok: false, placed: {} };
}

function pair(container: string, cls: string, item: string, origin: Cell, target: Cell): MoveCommand[] {
	return [
		{ kind: "pickUp", cls, item, from: { grid: container, x: origin[0], y: origin[1] } },
		{ kind: "putDown", cls, grid: container, cell: { x: target[0], y: target[1] } },
	];
}

/** The item's grid cell as integers, or null when the save carries no valid position. */
function cellOf(item: ItemAtCell): Cell | null {
	const { x, y } = item;
	if (typeof x === "boolean" || typeof y === "boolean") return null;
	if (typeof x !== "number" || typeof y !== "number") return null;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	return [Math.trunc(x), Math.trunc(y)];
}

function sameCell(a: Cell, b: Cell): boolean {
	return a[0] === b[0] && a[1] === b[1];
}

/** Occupancy minus one item's cells, for a "would this fit if it left" check. */
function others(occupied: ReadonlyMap<string, string>, itemId: string): Set<string> {
	const out = new Set<string>();
	for (const [cell, owner] of occupied) if (owner !== itemId) out.add(cell);
	return out;
}

/**
 * Order the pickUp/putDown pairs that move every item onto its target.
 *
 * An item moves only once its whole target footprint is free; items whose
 * target is free go first. What is left is a knot: one item is parked on free
 * space, the rest follow into the cells just emptied, and the parked one lands
 * last. Items that still cannot move - or whose save entry has no valid
 * position - are reported in ``blocked``.
 */
export function planMoves(
	container: string,
	cls: string,
	items: ItemAtCell[],
	targets: Record<string, [number, number]>,
	grid: GridSize,
	size: (id: string) => FootprintSize,
): MovePlan {
	const sizes = new Map(items.map((item) => [item.id, size(item.id)]));
	const positions = new Map<string, Cell>();
	for (const item of items) {
		const at = cellOf(item);
		if (at) positions.set(item.id, at);
	}
	const occupied = new Map<string, string>();
	for (const [id, at] of positions) {
		for (const [x, y] of cells(at, sizes.get(id)!)) occupied.set(key(x, y), id);
	}
	const pending = new Map<string, Cell>();
	for (const [id, target] of Object.entries(targets)) {
		const at = positions.get(id);
		if (at && !sameCell(at, [target[0], target[1]])) pending.set(id, [target[0], target[1]]);
	}
	const lost = Object.keys(targets)
		.filter((id) => !positions.has(id))
		.sort();
	const commands: MoveCommand[] = [];

	const clear = (id: string, at: Cell): boolean => free(others(occupied, id), at, sizes.get(id)!, grid);

	const place = (id: string, at: Cell): void => {
		commands.push(...pair(container, cls, id, positions.get(id)!, at));
		for (const [x, y] of cells(positions.get(id)!, sizes.get(id)!)) {
			// Another item can own one of these cells when the save overlaps.
			if (occupied.get(key(x, y)) === id) occupied.delete(key(x, y));
		}
		for (const [x, y] of cells(at, sizes.get(id)!)) occupied.set(key(x, y), id);
		positions.set(id, at);
	};

	while (pending.size > 0) {
		let moved = true;
		while (moved) {
			moved = false;
			const order = [...pending.keys()].sort((a, b) => {
				const ta = pending.get(a)!;
				const tb = pending.get(b)!;
				return ta[1] - tb[1] || ta[0] - tb[0];
			});
			for (const id of order) {
				const target = pending.get(id);
				if (!target) continue;
				if (clear(id, target)) {
					place(id, target);
					pending.delete(id);
					moved = true;
				}
			}
		}
		if (pending.size > 0) {
			let knot = unknot(pending, positions, occupied, sizes, grid);
			if (!knot) knot = park(pending, positions, occupied, sizes, grid);
			if (!knot) break;
			for (const [id, at] of knot) {
				place(id, at);
				const target = pending.get(id);
				if (target && sameCell(target, at)) pending.delete(id);
			}
		}
	}
	const blocked = [...new Set([...pending.keys(), ...lost])].sort();
	return { commands, blocked };
}

/** One knot's settling moves: park, follow the emptied cells, then land the parked item. */
function unknot(
	pending: ReadonlyMap<string, Cell>,
	positions: ReadonlyMap<string, Cell>,
	occupied: Map<string, string>,
	sizes: ReadonlyMap<string, FootprintSize>,
	grid: GridSize,
	budget = SEARCH_NODES,
): [string, Cell][] | null {
	const sim = new Map(positions);
	let nodes = 0;

	const fits = (id: string, at: Cell): boolean => free(others(occupied, id), at, sizes.get(id)!, grid);
	const shift = (id: string, at: Cell): void => {
		for (const [x, y] of cells(sim.get(id)!, sizes.get(id)!)) {
			// Another item can own one of these cells when footprints overlap.
			if (occupied.get(key(x, y)) === id) occupied.delete(key(x, y));
		}
		for (const [x, y] of cells(at, sizes.get(id)!)) occupied.set(key(x, y), id);
		sim.set(id, at);
	};

	for (const first of [...pending.keys()].sort()) {
		const here = sim.get(first)!;
		const spots: Cell[] = [];
		for (let x = 0; x < grid[0]; x++) {
			for (let y = 0; y < grid[1]; y++) {
				if (x === here[0] && y === here[1]) continue;
				if (fits(first, [x, y])) spots.push([x, y]);
			}
		}
		for (const spot of spots) {
			const trail: string[] = [];
			const follow = (): boolean => {
				// ``first`` is parked; the knot is undone once its target is clear.
				if (fits(first, pending.get(first)!)) return true;
				for (const id of [...pending.keys()].sort()) {
					if (id === first || trail.includes(id) || !fits(id, pending.get(id)!)) continue;
					nodes += 1;
					if (nodes > budget) return false;
					const home = sim.get(id)!;
					shift(id, pending.get(id)!);
					trail.push(id);
					if (follow()) return true;
					trail.pop();
					shift(id, home);
				}
				return false;
			};
			shift(first, spot);
			const solved = follow();
			const steps: [string, Cell][] = [
				[first, spot],
				...trail.map((id): [string, Cell] => [id, pending.get(id)!]),
			];
			for (const id of [...trail].reverse()) shift(id, positions.get(id)!);
			shift(first, positions.get(first)!);
			if (solved) return [...steps, [first, pending.get(first)!]];
			if (nodes > budget) return null;
		}
	}
	return null;
}

/** Settle knots the chain search cannot: park a cycle's smallest item on free space. */
function park(
	pending: ReadonlyMap<string, Cell>,
	positions: ReadonlyMap<string, Cell>,
	occupied: Map<string, string>,
	sizes: ReadonlyMap<string, FootprintSize>,
	grid: GridSize,
	parks = 8,
): [string, Cell][] | null {
	const sim = new Map(positions);
	const log: [string, Cell, Cell][] = [];
	const targetCells = new Set<string>();
	for (const [id, target] of pending) {
		for (const [x, y] of cells(target, sizes.get(id)!)) targetCells.add(key(x, y));
	}

	const fits = (id: string, at: Cell): boolean => free(others(occupied, id), at, sizes.get(id)!, grid);
	const apply = (id: string, at: Cell): void => {
		for (const [x, y] of cells(sim.get(id)!, sizes.get(id)!)) {
			if (occupied.get(key(x, y)) === id) occupied.delete(key(x, y));
		}
		for (const [x, y] of cells(at, sizes.get(id)!)) occupied.set(key(x, y), id);
		sim.set(id, at);
	};
	const move = (id: string, at: Cell): void => {
		log.push([id, sim.get(id)!, at]);
		apply(id, at);
	};
	const settled = (): boolean => [...pending.keys()].every((id) => sameCell(sim.get(id)!, pending.get(id)!));

	const greedy = (): void => {
		for (;;) {
			let moved = false;
			for (const id of [...pending.keys()].sort()) {
				if (!sameCell(sim.get(id)!, pending.get(id)!) && fits(id, pending.get(id)!)) {
					move(id, pending.get(id)!);
					moved = true;
				}
			}
			if (!moved) return;
		}
	};

	const cycle = (): string[] | null => {
		const seen = new Set<string>();
		for (const start of [...pending.keys()].sort()) {
			if (sameCell(sim.get(start)!, pending.get(start)!)) continue;
			const path: string[] = [];
			let id: string | null = start;
			while (id !== null && !path.includes(id) && !seen.has(id)) {
				path.push(id);
				const blockers = new Set<string>();
				for (const [x, y] of cells(pending.get(id)!, sizes.get(id)!)) {
					const owner = occupied.get(key(x, y));
					if (owner !== undefined && owner !== id && pending.has(owner)) blockers.add(owner);
				}
				const sorted = [...blockers].sort();
				id = sorted.length > 0 ? sorted[0]! : null;
			}
			if (id !== null && path.includes(id)) return path.slice(path.indexOf(id));
			for (const entry of path) seen.add(entry);
		}
		return null;
	};

	greedy();
	for (let round = 0; round < parks; round++) {
		if (settled()) break;
		const knot = cycle();
		if (!knot) break;
		let parked = false;
		const order = [...knot].sort((a, b) => {
			const aa = sizes.get(a)!;
			const bb = sizes.get(b)!;
			return aa[0] * aa[1] - bb[0] * bb[1] || (a < b ? -1 : a > b ? 1 : 0);
		});
		for (const id of order) {
			const here = sim.get(id)!;
			const spots: Cell[] = [];
			for (let x = 0; x < grid[0]; x++) {
				for (let y = 0; y < grid[1]; y++) {
					if (x === here[0] && y === here[1]) continue;
					if (fits(id, [x, y])) spots.push([x, y]);
				}
			}
			// Prefer cells no target needs, then the top-left-most.
			spots.sort((p, q) => {
				const pk = targetCells.has(key(p[0], p[1])) ? 1 : 0;
				const qk = targetCells.has(key(q[0], q[1])) ? 1 : 0;
				return pk - qk || p[0] - q[0] || p[1] - q[1];
			});
			if (spots.length > 0) {
				move(id, spots[0]!);
				parked = true;
				break;
			}
		}
		if (!parked) break;
		greedy();
	}
	const solved = settled();
	const moves: [string, Cell][] | null = solved ? log.map(([id, , at]) => [id, at]) : null;
	for (const [id, origin] of [...log].reverse()) apply(id, origin);
	return moves;
}

/**
 * Undo journal for applied move commands.
 *
 * ``reverse()`` replays the journal backwards: each pickUp/putDown pair becomes
 * a pickUp where the item landed and a putDown where it started, newest pair
 * first. A trailing unpaired pickUp (the item is still held) becomes a putDown
 * back at its origin; a putDown without its pickUp cannot be undone by id and is
 * dropped.
 */
export class UndoJournal {
	private readonly applied: MoveCommand[] = [];

	push(cmd: MoveCommand): void {
		this.applied.push(cmd);
	}

	reverse(): MoveCommand[] {
		const out: MoveCommand[] = [];
		for (let index = this.applied.length - 1; index >= 0; index--) {
			const cmd = this.applied[index]!;
			if (cmd.kind === "putDown") {
				const pick = index > 0 ? this.applied[index - 1] : undefined;
				if (pick && pick.kind === "pickUp") {
					out.push({
						kind: "pickUp",
						cls: cmd.cls,
						item: pick.item,
						from: { grid: cmd.grid, x: cmd.cell.x, y: cmd.cell.y },
					});
					out.push({
						kind: "putDown",
						cls: pick.cls,
						grid: pick.from.grid,
						cell: { x: pick.from.x, y: pick.from.y },
					});
					index -= 1;
				}
				continue;
			}
			out.push({
				kind: "putDown",
				cls: cmd.cls,
				grid: cmd.from.grid,
				cell: { x: cmd.from.x, y: cmd.from.y },
			});
		}
		return out;
	}
}
