// Input presses for menus, portals and exit rows, ported from the d2 bot's
// cdp.py (press_world / press_portal / click_exit / disarm_exit). Every press
// is an Input.dispatchMouseEvent left click sent through Game.press; this app
// never dispatches key events and never sets a walk goal.
//
// The exit row takes two presses: the first arms an exit, the second on the
// same one within the window travels. So a press that armed an exit is never
// repeated blindly - it is disarmed and reported instead.

import { guard } from "../shared/actions";
import type { Game } from "./game";

export type PressResult = {
	ok: boolean;
	reason?: "wrong_exit_armed" | "not_armed" | "home_refused";
};

/** A press stays this far inside the canvas (the bot's VIEW_MARGIN). */
const VIEW_MARGIN = 30;
/** The game processes the arm press on its next tick; give it a moment. */
const ARM_WAIT_MS = 1000;
const ARM_POLL_MS = 50;
/** Delay between the arm and the confirm press (the bot's click gap). */
const CONFIRM_GAP_MS = 120;
/** How long a disarm may take to clear the armed exit. */
const DISARM_WAIT_MS = 1000;

// Calls the game's own disarmExit(), which clears the armed exit row
// (the bot's DISARM_EXIT_EXPR). Guarded as input:disarmExit.
const DISARM_EXIT_EXPR = `(() => { const g = globalThis.__d2game; if (g && g.exitArmed && g.disarmExit) g.disarmExit(); return 1; })()`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** World point to viewport CSS pixels: the layer offset plus the world point scaled. */
export function worldToCss(
	state: { scale: number; layer: { x: number; y: number } },
	x: number,
	y: number,
): { x: number; y: number } {
	return { x: state.layer.x + x * state.scale, y: state.layer.y + y * state.scale };
}

function clamp(value: number, lo: number, hi: number): number {
	return Math.min(Math.max(value, lo), hi);
}

type View = { w: number; h: number };

/** The press point for a world point, kept inside the canvas; null for a zero-size view. */
function pressPoint(view: View, point: { x: number; y: number }): { x: number; y: number } | null {
	if (!(view.w > 0) || !(view.h > 0)) return null;
	return {
		x: clamp(point.x, VIEW_MARGIN, view.w - VIEW_MARGIN),
		y: clamp(point.y, VIEW_MARGIN, view.h - VIEW_MARGIN),
	};
}

/**
 * Press toward a world point.
 *
 * The bot retries at jittered points until the hero gets a walk goal; this app
 * never sets walk goals, so one press is sent. A press swallowed by an exit
 * row arms it, and a retry would confirm travel, so the arm is disarmed and
 * reported instead.
 */
export async function pressWorld(game: Game, x: number, y: number): Promise<PressResult> {
	guard({ kind: "input", name: "pressWorld" });
	const state = await game.state();
	const point = pressPoint(state.view, worldToCss(state, x, y));
	if (!point) return { ok: false };
	await game.press(point.x, point.y);
	const armed = await game.exitArmed();
	if (armed !== null) {
		await disarmExit(game);
		return { ok: false, reason: "wrong_exit_armed" };
	}
	return { ok: true };
}

/**
 * Press a clear-screen act portal once.
 *
 * The game treats a press that lands on the portal body as travel; setting a
 * walk goal toward it does not, so this deliberately skips pressWorld's exit
 * check - a single press, no goal check, exactly like the bot.
 */
export async function pressPortal(game: Game, x: number, y: number): Promise<PressResult> {
	guard({ kind: "input", name: "pressPortal" });
	const state = await game.state();
	const point = pressPoint(state.view, worldToCss(state, x, y));
	if (!point) return { ok: false };
	await game.press(point.x, point.y);
	return { ok: true };
}

/**
 * Click a clear-screen exit twice: arm, verify the index, then confirm.
 *
 * Exit rows consume the press instead of setting a walk order, so a swallowed
 * press is exactly what arming looks like. The confirm press is only sent when
 * the armed exit is the one asked for: a press on a neighbouring exit is
 * disarmed instead, because two presses on the same exit travel. Index 0
 * (home) is only pressed when the caller passes explicitHome.
 */
export async function clickExit(
	game: Game,
	x: number,
	y: number,
	index: number,
	opts?: { explicitHome?: boolean },
): Promise<PressResult> {
	guard({ kind: "input", name: "clickExit" });
	const homeAllowed = opts?.explicitHome === true;
	// Refuse home before pressing anything: it is one confirm away from camp.
	if (index === 0 && !homeAllowed) return { ok: false, reason: "home_refused" };
	const state = await game.state();
	const point = pressPoint(state.view, worldToCss(state, x, y));
	if (!point) return { ok: false, reason: "not_armed" };

	await game.press(point.x, point.y);
	let armed = await game.exitArmed();
	const deadline = Date.now() + ARM_WAIT_MS;
	while (armed === null && Date.now() < deadline) {
		await sleep(ARM_POLL_MS);
		armed = await game.exitArmed();
	}
	if (armed === null) return { ok: false, reason: "not_armed" };

	// Never confirm a different exit than the one requested, and never home
	// without the explicit option - even when the game armed it by accident.
	if ((armed === 0 && !homeAllowed) || armed !== index) {
		await disarmExit(game);
		return { ok: false, reason: "wrong_exit_armed" };
	}

	await sleep(CONFIRM_GAP_MS);
	await game.press(point.x, point.y);
	return { ok: true };
}

/** Clear an armed exit and wait until the game reports none. */
export async function disarmExit(game: Game): Promise<void> {
	guard({ kind: "input", name: "disarmExit" });
	await game.evaluate(DISARM_EXIT_EXPR);
	const deadline = Date.now() + DISARM_WAIT_MS;
	while ((await game.exitArmed()) !== null && Date.now() < deadline) {
		await sleep(ARM_POLL_MS);
	}
}
