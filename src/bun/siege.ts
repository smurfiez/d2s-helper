// Siege actions: start a Normal or Infernal run, keep the game's own
// auto-pick on, choose a door and answer a boon offer. Every game call goes
// through the allowlist guard and the existing Game primitives; nothing here
// moves the hero.

import { guard } from "../shared/actions";
import { CHOOSER_EXPR } from "./expr/levelup";
import { SIEGE_DOORS_EXPR, autoPickExpr, siegeStartExpr } from "./expr/siege";
import type { Game } from "./game";

export type SiegeDoor = { index: number; flag: "cow" | "thief" };
export type SiegeDoorFlag = SiegeDoor["flag"];
export type BoonChoice = "pick" | "reroll" | "skip" | "banish";

export type SiegeResult = { ok: boolean; error?: string };

/** Start a Siege run from camp through the game's own startAt. */
export async function startSiege(game: Game, infernal: boolean): Promise<SiegeResult> {
	guard({ kind: "game-api", name: "startSiege" });
	const data = await game.evaluate(siegeStartExpr(infernal));
	if (!data) return { ok: false, error: "no_reply" };
	if (data.ok === true) return { ok: true };
	return { ok: false, error: typeof data.error === "string" ? data.error : "no_transition" };
}

/** Let the game pick boons itself (true), or keep the chooser open (false). */
export async function enableAutoPick(game: Game, allow: boolean): Promise<void> {
	guard({ kind: "game-api", name: "enableAutoPick" });
	await game.evaluate(autoPickExpr(allow));
}

/**
 * Reassert the auto-pick flag when the game reports a different value.
 * offerBoons() flips it off on the first chooser of every run, so the
 * watcher keeps the wanted value pinned each pass. Returns whether a write
 * was sent.
 */
export async function reassertAutoPick(
	game: Game,
	allow: boolean,
	reported: boolean,
): Promise<boolean> {
	if (reported === allow) return false;
	await enableAutoPick(game, allow);
	return true;
}

/**
 * The Siege door to take, as an exit index (0 is the way out).
 *
 * prefs ranks the flags to chase (the operator's picks); a door whose flag is
 * not in prefs is never taken, so an empty preference list picks nothing.
 * lastDoor rotates the order: after a cow door the next preference is thief.
 */
export function chooseSiegeDoor(
	doors: SiegeDoor[],
	prefs: SiegeDoorFlag[],
	lastDoor?: SiegeDoorFlag,
): number | null {
	if (doors.length === 0 || prefs.length === 0) return null;
	const order = [...prefs];
	if (lastDoor !== undefined) {
		const at = order.indexOf(lastDoor);
		if (at !== -1) order.push(...order.splice(0, at + 1));
	}
	for (const wanted of order) {
		const door = doors.find((entry) => entry.flag === wanted);
		if (door) return door.index;
	}
	return null;
}

/** The current Siege stage doors, in exit-index order. */
export async function siegeDoors(game: Game): Promise<SiegeDoor[]> {
	guard({ kind: "read", name: "siegeDoors" });
	const data = await game.evaluate(SIEGE_DOORS_EXPR);
	const rows: any[] = Array.isArray(data?.doors) ? data.doors : [];
	const out: SiegeDoor[] = [];
	for (const row of rows) {
		if (!row || typeof row.index !== "number") continue;
		if (row.cow) out.push({ index: row.index, flag: "cow" });
		if (row.thief) out.push({ index: row.index, flag: "thief" });
	}
	return out;
}

/**
 * Answer the open boon chooser: take the offer, or spend a reroll / skip /
 * banish. "pick" takes the first card; "banish" presses the banish button and
 * then the first card (the game banishes the card you click next).
 */
export async function pickBoon(game: Game, choice: BoonChoice): Promise<{ ok: boolean }> {
	guard({ kind: "game-api", name: "pickBoon" });
	const found = await game.evaluate(CHOOSER_EXPR);
	if (!found || !found.open) return { ok: false };
	const cards: any[] = Array.isArray(found.cards) ? found.cards : [];
	const card = cards[0];
	const button = choice === "pick" ? card : found[choice];
	if (!button || button.disabled || button.count === 0) return { ok: false };
	if (choice === "banish") {
		// The banish button enters the mode; pressing it again would leave it.
		if (!found.banishing) await game.press(button.x, button.y);
		if (card) await game.press(card.x, card.y);
		return { ok: true };
	}
	await game.press(button.x, button.y);
	return { ok: true };
}
