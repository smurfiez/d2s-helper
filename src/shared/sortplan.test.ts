import { expect, test } from "bun:test";
import { join } from "node:path";

import { loadFixtures } from "../bun/fixtures";
import { FootprintTable } from "./footprints";
import { UndoJournal, compact, planMoves, type MoveCommand } from "./sortplan";

// The sort vectors are exported from the d2 repo (tools/export_lite_fixtures.py)
// and checked in under fixtures/. They are the only source of game math here.
const f = loadFixtures(join(import.meta.dir, "../../fixtures"));

test("planMoves matches the exported sort vectors", () => {
	expect(f.sortVectors.cases.length).toBeGreaterThan(0);
	for (const v of f.sortVectors.cases) {
		const size = (id: string): [number, number] => v.sizes[id] as [number, number];
		const plan = planMoves(v.container, v.cls, v.items, v.targets, v.grid, size);
		expect(plan).toEqual({
			commands: v.expected.commands as MoveCommand[],
			blocked: v.expected.blocked,
		});
	}
});

test("compact packs in order and is all or nothing", () => {
	const size = (id: string): [number, number] => (id === "wide" ? [2, 1] : [1, 1]);
	const packed = compact(["a", "b", "wide"], [4, 2], size);
	expect(packed.ok).toBe(true);
	expect(packed.placed).toEqual({ a: [0, 0], b: [0, 1], wide: [1, 0] });

	const full = compact(["a", "b", "c", "d", "e"], [2, 2], () => [1, 1]);
	expect(full.ok).toBe(false);
	expect(full.placed).toEqual({});
});

test("compact falls back to the exact search when first-fit strands the grid", () => {
	// 1x1, 1x3, 2x1 in a 3x3: column-first first-fit and shelf packing both
	// strand the 2x1, the search finds the arrangement that fits all three.
	const size = (id: string): [number, number] => (id === "b" ? [1, 3] : id === "c" ? [2, 1] : [1, 1]);
	const packed = compact(["a", "b", "c"], [3, 3], size);
	expect(packed.ok).toBe(true);
	expect(Object.keys(packed.placed)).toHaveLength(3);
});

test("undo replays the journal backwards", () => {
	expect(new UndoJournal().reverse()).toEqual([]);

	const journal = new UndoJournal();
	const pickUp: MoveCommand = {
		kind: "pickUp",
		cls: "amazon",
		item: "a",
		from: { grid: "inventory", x: 3, y: 1 },
	};
	const putDown: MoveCommand = {
		kind: "putDown",
		cls: "amazon",
		grid: "inventory",
		cell: { x: 0, y: 0 },
	};
	journal.push(pickUp);
	journal.push(putDown);
	expect(journal.reverse()).toEqual([
		{ kind: "pickUp", cls: "amazon", item: "a", from: { grid: "inventory", x: 0, y: 0 } },
		{ kind: "putDown", cls: "amazon", grid: "inventory", cell: { x: 3, y: 1 } },
	]);

	// Two moves: the newest pair is undone first.
	const two = new UndoJournal();
	two.push(pickUp);
	two.push(putDown);
	two.push({ kind: "pickUp", cls: "amazon", item: "b", from: { grid: "charms", x: 1, y: 2 } });
	two.push({ kind: "putDown", cls: "amazon", grid: "charms", cell: { x: 4, y: 0 } });
	expect(two.reverse()).toEqual([
		{ kind: "pickUp", cls: "amazon", item: "b", from: { grid: "charms", x: 4, y: 0 } },
		{ kind: "putDown", cls: "amazon", grid: "charms", cell: { x: 1, y: 2 } },
		{ kind: "pickUp", cls: "amazon", item: "a", from: { grid: "inventory", x: 0, y: 0 } },
		{ kind: "putDown", cls: "amazon", grid: "inventory", cell: { x: 3, y: 1 } },
	]);
});

test("an unpaired pickUp is undone by putting the held item back", () => {
	const journal = new UndoJournal();
	journal.push({ kind: "pickUp", cls: "amazon", item: "a", from: { grid: "inventory", x: 2, y: 3 } });
	expect(journal.reverse()).toEqual([
		{ kind: "putDown", cls: "amazon", grid: "inventory", cell: { x: 2, y: 3 } },
	]);
});

test("footprints come from the fixture and from raw items.json entries", () => {
	const table = new FootprintTable(f.footprints);
	expect(table.size("Cap")).toEqual({ w: 2, h: 2 });
	expect(table.size("Amulet")).toEqual({ w: 1, h: 1 });
	expect(table.size("Not A Real Base")).toEqual({ w: 2, h: 4 });
	expect(table.unknown.has("Not A Real Base")).toBe(true);

	const raw = new FootprintTable({
		bases: { Ring: { inv: [{ width: 28, height: 28 }] }, Sword: { inv: [{ width: 28, height: 84 }] } },
	});
	expect(raw.size("Ring")).toEqual({ w: 1, h: 1 });
	expect(raw.size("Sword")).toEqual({ w: 1, h: 3 });
});
