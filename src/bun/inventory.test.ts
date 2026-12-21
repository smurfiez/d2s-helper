import { expect, test } from "bun:test";

import { ALLOWED_ACTIONS, RefusedAction } from "../shared/actions";
import { FootprintTable } from "../shared/footprints";
import type { MoveCommand } from "../shared/sortplan";
import type { Game } from "./game";
import { inventory, inventoryAct, itemLines, sortContainer } from "./inventory";

const table = new FootprintTable({ bases: { Cap: [1, 1], Sword: [1, 2], Shield: [2, 2] } });

function snapshot(overrides: Record<string, unknown> = {}): any {
	return {
		attached: true,
		cls: "amazon",
		online: false,
		gold: 1234,
		cursor: null,
		containers: { inventory: [], charms: [], stash: {} },
		uniques: [],
		equipped: {},
		weaponSets: {},
		merc: { type: null, worn: {} },
		...overrides,
	};
}

/** The command the act expression embeds, recovered from the sent source. */
function commandOf(expression: string): MoveCommand | null {
	const match = /const command = (\{.*\});/.exec(expression);
	return match ? (JSON.parse(match[1]!) as MoveCommand) : null;
}

type Sent = { expression: string; command: MoveCommand | null };

function fakeGame(options: {
	snapshot?: any;
	act?: (command: MoveCommand) => any;
	lines?: any;
} = {}): { game: Game; sent: Sent[] } {
	const sent: Sent[] = [];
	const game = {
		async evaluate(expression: string) {
			const command = commandOf(expression);
			sent.push({ expression, command });
			if (command) {
				return options.act
					? options.act(command)
					: { attached: true, ok: true, error: null };
			}
			if (expression.includes("d2bot:inventory")) return options.snapshot ?? snapshot();
			if (expression.includes("d2bot:item-lines")) {
				return (
					options.lines ?? {
						attached: true,
						found: true,
						name: "Cap",
						lines: [{ text: "Defense: 3" }],
					}
				);
			}
			return { attached: true };
		},
	} as unknown as Game;
	return { game, sent };
}

/** Two 1x1 items: b has to move, a is already where compaction puts it. */
function twoItems(): any {
	return snapshot({
		containers: {
			inventory: [
				{ id: "a", name: "Cap", base: "Cap", x: 0, y: 0 },
				{ id: "b", name: "Cap", base: "Cap", x: 2, y: 0 },
			],
			charms: [],
			stash: {},
		},
	});
}

test("inventory reads containers, cursor, gold and footprints", async () => {
	const { game, sent } = fakeGame({
		snapshot: snapshot({
			gold: 99,
			containers: {
				inventory: [{ id: "a", base: "Sword", x: 1, y: 0 }],
				charms: [],
				stash: { shared1: [{ id: "s", base: "Shield", x: 0, y: 0 }] },
			},
		}),
	});
	const snap = await inventory(game, table);
	expect(snap.gold).toBe(99);
	expect(snap.cls).toBe("amazon");
	expect(snap.containers.inventory[0]).toMatchObject({ id: "a", w: 1, h: 2 });
	expect(snap.containers.stash["shared1"]?.[0]).toMatchObject({ id: "s", w: 2, h: 2 });
	expect(sent[0]?.expression).toContain("d2bot:inventory");
});

test("sort refuses while an item is held", async () => {
	const { game, sent } = fakeGame({
		snapshot: snapshot({ cursor: { id: "held", name: "Cap", base: "Cap", x: null, y: null } }),
	});
	const out = await sortContainer(game, "inventory", { shouldStop: () => false, footprints: table });
	expect(out).toEqual({ moved: 0, error: "held", undo: [] });
	expect(sent.some((entry) => entry.command !== null)).toBe(false);
});

test("sort refuses an unknown container without touching the game", async () => {
	const { game, sent } = fakeGame();
	const out = await sortContainer(game, "bank", { shouldStop: () => false });
	expect(out).toEqual({ moved: 0, error: "unknown_container", undo: [] });
	expect(sent).toHaveLength(0);
});

test("every sort move goes through the game act, never a save edit", async () => {
	const { game, sent } = fakeGame({ snapshot: twoItems() });
	const out = await sortContainer(game, "inventory", { shouldStop: () => false, footprints: table });
	expect(out.error).toBeUndefined();
	expect(out.moved).toBeGreaterThan(0);
	expect(out.undo).toHaveLength(out.moved);
	const acted = sent.filter((entry) => entry.command !== null);
	expect(acted).toHaveLength(out.moved);
	for (const entry of acted) {
		expect(entry.expression).toContain("g.act(command)");
		expect(entry.expression).not.toContain("saveMove");
	}
	expect(acted.map((entry) => entry.command!.kind).sort()).toEqual(["pickUp", "putDown"]);
	// The real allowlist is in force: a save edit is never a legal action.
	expect(ALLOWED_ACTIONS.has("game-api:saveMove")).toBe(false);
});

test("inventoryAct refuses a save edit even though the action name is allowed", async () => {
	const { game, sent } = fakeGame();
	await expect(
		inventoryAct(game, { kind: "saveMove" } as unknown as MoveCommand),
	).rejects.toThrow(RefusedAction);
	expect(sent).toHaveLength(0);
});

test("sort stops cleanly on the stop latch and returns its undo", async () => {
	let calls = 0;
	const { game } = fakeGame({ snapshot: twoItems() });
	const out = await sortContainer(game, "inventory", {
		shouldStop: () => calls++ > 0,
		footprints: table,
	});
	expect(out.moved).toBe(1);
	expect(out.error).toBe("stopped");
	// The applied pickUp is undone by putting the held item back.
	expect(out.undo).toEqual([
		{ kind: "putDown", cls: "amazon", grid: "inventory", cell: { x: 2, y: 0 } },
	]);
});

test("undo puts every item back where it started", async () => {
	const original = new Map<string, [number, number]>([
		["a", [0, 0]],
		["b", [2, 0]],
	]);
	const positions = new Map(original);
	const items = [...original].map(([id, [x, y]]) => ({ id, name: "Cap", base: "Cap", x, y }));
	let held: string | null = null;
	const { game } = fakeGame({
		snapshot: snapshot({ containers: { inventory: items, charms: [], stash: {} } }),
		act: (command) => {
			if (command.kind === "pickUp") {
				if (held !== null) return { attached: true, ok: false, error: "held" };
				held = command.item;
			} else {
				if (held === null) return { attached: true, ok: false, error: "empty" };
				positions.set(held, [command.cell.x, command.cell.y]);
				held = null;
			}
			return { attached: true, ok: true, error: null };
		},
	});
	const out = await sortContainer(game, "inventory", { shouldStop: () => false, footprints: table });
	expect(out.error).toBeUndefined();
	expect([...positions.values()]).not.toEqual([...original.values()]);
	for (const command of out.undo) await inventoryAct(game, command);
	expect(held).toBeNull();
	expect(positions).toEqual(original);
});

test("a game refusal ends the sort with what was done", async () => {
	const { game } = fakeGame({
		snapshot: twoItems(),
		act: () => ({ attached: true, ok: false, error: "occupied" }),
	});
	const out = await sortContainer(game, "inventory", { shouldStop: () => false, footprints: table });
	expect(out).toEqual({ moved: 0, error: "occupied", undo: [] });
});

test("itemLines maps the renderer's lines to text", async () => {
	const { game } = fakeGame({
		lines: {
			attached: true,
			found: true,
			name: "Cap",
			lines: [{ text: "Defense: 3" }, "Plain", { implicit: true }],
		},
	});
	await expect(itemLines(game, "a")).resolves.toEqual({ name: "Cap", lines: ["Defense: 3", "Plain"] });
});
