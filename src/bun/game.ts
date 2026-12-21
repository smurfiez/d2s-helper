// Reads against the attached game handle. Every expression comes from
// expr.ts (ported verbatim from the d2 bot); this class only wraps them with
// the allowlist guard, the CDP evaluate options and the NotAttached check.

import { guard } from "../shared/actions";
import { acquireD2Game } from "./attach";
import type { CDP } from "./cdp";
import { ADVANCE_EXPR, CHARACTER_EXPR, EXIT_ARMED_EXPR, STATE_EXPR } from "./expr";

/** The `__d2game` handle is gone - the page reloaded or the run ended. */
export class NotAttached extends Error {
	constructor(message = "__d2game vanished (page reloaded?); call attach() again") {
		super(message);
		this.name = "NotAttached";
	}
}

export type GamePlayer = {
	x: number;
	y: number;
	life: number | null;
	maxLife: number | null;
	speed: number | null;
	radius: number;
	revives: number;
	cls: string | null;
	level: number;
	damageTaken: number;
	physicalExposed: number;
	meleeTaken: number;
	missileTaken: number;
	damageReduced: number;
	magicReduced: number;
	resists: Record<string, number>;
	maxResist: Record<string, number>;
	passiveLevels: Record<string, number>;
	goal: { x: number; y: number } | null;
	[key: string]: unknown;
};

/**
 * The STATE_EXPR snapshot. The expression reports far more than this (combat,
 * pickups, sectors...); the fields below are the ones the helper consumes and
 * the index signature keeps the rest reachable without retyping the world.
 */
export type GameState = {
	attached: boolean;
	cls: string | null;
	state: string | null;
	inRun: boolean;
	camp: boolean;
	world: boolean;
	online: boolean;
	clearing: boolean;
	levelUp: boolean;
	autoPick: boolean;
	level: number;
	act: number | null;
	difficulty: string | null;
	terror: boolean;
	siege: boolean;
	craft: boolean;
	craftOpen: boolean;
	craftWon: boolean;
	craftFinal: boolean;
	worldTime: number | null;
	terrorTier: number | null;
	kills: number | null;
	runGold: number | null;
	xp: number | null;
	pickups: number;
	enemies: number;
	gold: number | null;
	player: GamePlayer;
	view: { w: number; h: number; left: number; top: number };
	layer: { x: number; y: number };
	scale: number;
	backpack: {
		id: string;
		name: string;
		base: string | null;
		type: string | null;
		rarity: string | null;
	}[];
	classes: string[];
	[key: string]: unknown;
};

export type AdvanceState = {
	clearing: boolean;
	act: number | null;
	state: string | null;
	exits: { ways: string[]; portals: { index: number; x: number; y: number }[] };
	siege: boolean;
	craft: boolean;
	terror: boolean;
	portal: { x: number; y: number } | null;
};

export class Game {
	constructor(private readonly cdp: CDP) {}

	/** Reuse the live `__d2game` handle, or acquire it through a breakpoint. */
	async attach(waitMs = 15000): Promise<{ how: "reused" | "acquired" }> {
		const { how } = await acquireD2Game(this.cdp, waitMs);
		return { how };
	}

	/**
	 * Run one read expression. Returns the value by value, awaiting promises
	 * the expression returns, and raises NotAttached when the handle is gone.
	 */
	async evaluate(expression: string): Promise<any> {
		const response = await this.cdp.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		if (response?.exceptionDetails) {
			const description =
				response.exceptionDetails.exception?.description ?? response.exceptionDetails.text;
			throw new Error(`__d2game read failed: ${description}`);
		}
		const value = response?.result?.value;
		if (value && typeof value === "object" && value.attached === false) throw new NotAttached();
		return value;
	}

	async state(): Promise<GameState> {
		guard({ kind: "read", name: "state" });
		return (await this.evaluate(STATE_EXPR)) as GameState;
	}

	async advance(): Promise<AdvanceState> {
		guard({ kind: "read", name: "advance" });
		const data = await this.evaluate(ADVANCE_EXPR);
		return {
			clearing: !!data?.clearing,
			act: data?.act ?? null,
			state: data?.state ?? null,
			exits: data?.exits
				? { ways: data.exits.ways ?? [], portals: data.exits.portals ?? [] }
				: { ways: [], portals: [] },
			siege: !!data?.siege,
			craft: !!data?.craft,
			terror: !!data?.terror,
			portal: data?.portal ?? null,
		};
	}

	/** Index of the exit a press has armed, or null. */
	async exitArmed(): Promise<number | null> {
		guard({ kind: "read", name: "exitArmed" });
		const value = await this.evaluate(EXIT_ARMED_EXPR);
		return typeof value === "number" ? value : null;
	}

	/**
	 * One left-click at viewport CSS coordinates, as mousePressed then
	 * mouseReleased. This is the raw primitive: callers guard the action
	 * (pressWorld, pressPortal, clickExit) and decide where the press goes.
	 */
	async press(x: number, y: number): Promise<void> {
		const base = { x, y, button: "left", clickCount: 1, pointerType: "mouse" };
		await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base });
		await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base });
	}

	async online(): Promise<boolean> {
		return (await this.state()).online === true;
	}

	async character(): Promise<{ cls: string; name: string; level: number }> {
		guard({ kind: "read", name: "state" });
		const data = await this.evaluate(CHARACTER_EXPR);
		const hero = data?.hero ?? {};
		return {
			cls: data?.cls ?? hero.cls ?? "",
			name: data?.name ?? hero.name ?? "",
			level: data?.level ?? hero.level ?? 0,
		};
	}
}
