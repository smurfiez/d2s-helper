// Item footprints in grid cells, ported from bot/inventory.py's FootprintTable
// in the d2 repo. Sizes come from the game's items.json - or from the
// footprints fixture the d2 repo exports for this app - and are the only source
// of item math here: nothing is re-derived, and a base the table does not know
// falls back to the largest footprint (2x4) so a layout never assumes less
// space than an item may take.

/** The largest footprint in the game: an unknown base is assumed this big. */
export const MAX_FOOTPRINT: readonly [number, number] = [2, 4];

/** The game's item-cell size in pixels (items.json measures inventory art in these). */
export const DEFAULT_CELL = 28;

type Pair = readonly [number, number];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A [width, height] pair of positive integers, already in cells. */
function cellPair(value: unknown): Pair | null {
	if (!Array.isArray(value) || value.length < 2) return null;
	const w = Number(value[0]);
	const h = Number(value[1]);
	if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
	return [Math.round(w), Math.round(h)];
}

/** An items.json entry's footprint: inv[0] measured in pixels over the cell size. */
function invPair(entry: unknown, cell: number): Pair | null {
	if (!isRecord(entry)) return null;
	const inv = entry["inv"];
	if (!Array.isArray(inv) || inv.length === 0 || !isRecord(inv[0])) return null;
	const width = Number(inv[0]["width"]);
	const height = Number(inv[0]["height"]);
	if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
	return [Math.max(1, Math.round(width / cell)), Math.max(1, Math.round(height / cell))];
}

/**
 * Footprints by name, built from items.json (pixel sizes under ``inv``) or from
 * the exported footprints fixture (``{cell, bases: {name: [w, h]}}``). Both
 * shapes are accepted so the app can read the checked-in fixture while tests
 * and tools can feed the raw items.json.
 */
export class FootprintTable {
	private readonly sizes = new Map<string, Pair>();

	/** Bases that resolved to nothing; they took the max footprint. */
	readonly unknown = new Set<string>();

	constructor(items: unknown) {
		const data = isRecord(items) ? items : {};
		const rawCell = Number(data["cell"]);
		const cell = Number.isFinite(rawCell) && rawCell > 0 ? rawCell : DEFAULT_CELL;
		for (const section of ["bases", "uniques", "sets", "quest", "pickups"]) {
			const entries = data[section];
			if (!isRecord(entries)) continue;
			for (const [name, entry] of Object.entries(entries)) {
				const size = cellPair(entry) ?? invPair(entry, cell);
				if (size) this.sizes.set(name, size);
			}
		}
	}

	/** The footprint for a base (or unique/set) name; 2x4 when unknown. */
	size(base: string): { w: number; h: number } {
		const hit = this.sizes.get(base);
		if (hit) return { w: hit[0], h: hit[1] };
		if (base) this.unknown.add(base);
		return { w: MAX_FOOTPRINT[0], h: MAX_FOOTPRINT[1] };
	}
}
