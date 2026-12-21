// Level-up chooser: read the three offered cards and press one. The chooser
// is DOM, and it drops clicks for 1200 ms after every render (the bundle's
// click guard), so a pick waits the guard out and presses again 1.4 s later
// when the offer did not move. This never picks on its own: the watcher only
// surfaces cards, a person or an explicit pick decides.

import { guard } from "../shared/actions";
import { CHOOSER_EXPR } from "./expr/levelup";
import type { Game } from "./game";

export type LevelUpCard = { index: number; name: string; text: string };
export type PickResult = { ok: boolean; reason?: string };

export type PickOptions = {
	/** Clock and sleep are injected for tests; both default to the real ones. */
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	guardMs?: number;
	retryGapMs?: number;
	maxPresses?: number;
};

/** The game's click guard after each chooser render (bundle `j_ = 1200`). */
export const PICK_GUARD_MS = 1200;
/** The bot's PICK_RETRY_GAP: wait this long before repeating a press. */
export const PICK_RETRY_GAP = 1400;
/** First press plus one retry; a second retry rarely lands and costs the chooser. */
export const PICK_MAX_PRESSES = 2;

/** First time each offer was seen, keyed by its cards; capped, never leaking. */
const offerSeen = new Map<string, number>();
const SEEN_LIMIT = 64;

/** Test hook: forget which offers have been seen. */
export function resetLevelUpGuard(): void {
	offerSeen.clear();
}

const defaultSleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

function offerKey(found: any, cards: any[]): string {
	const base = cards.map((card) => `${card.index}:${card.title ?? card.name ?? ""}`).join("|");
	const stamp = typeof found?.opened_at === "number" ? String(found.opened_at) : "?";
	return `${base}@${stamp}`;
}

/** The visible level-up cards; empty when no chooser is open. */
export async function levelUpCards(game: Game): Promise<LevelUpCard[]> {
	guard({ kind: "read", name: "levelUpCards" });
	const found = await game.evaluate(CHOOSER_EXPR);
	if (!found || !found.open) return [];
	const cards: any[] = Array.isArray(found.cards) ? found.cards : [];
	return cards.map((card) => ({
		index: card.index,
		name: String(card.title ?? card.name ?? ""),
		text: String(card.text ?? ""),
	}));
}

/**
 * Press card `index`. Returns {ok:false, reason:"guard"} without pressing when
 * the chooser is younger than the click guard, and retries the press once
 * after the retry gap when the offer did not change.
 */
export async function pickLevelUp(
	game: Game,
	index: number,
	opts: PickOptions = {},
): Promise<PickResult> {
	guard({ kind: "game-api", name: "pickLevelUp" });
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? defaultSleep;
	const guardMs = opts.guardMs ?? PICK_GUARD_MS;
	const retryGap = opts.retryGapMs ?? PICK_RETRY_GAP;
	const maxPresses = opts.maxPresses ?? PICK_MAX_PRESSES;

	let presses = 0;
	let pressedKey: string | null = null;
	while (true) {
		const found = await game.evaluate(CHOOSER_EXPR);
		const open = !!(found && found.open);
		const cards: any[] = open && Array.isArray(found.cards) ? found.cards : [];
		if (presses > 0 && (!open || cards.length === 0)) return { ok: true };
		if (!open || cards.length === 0) return { ok: false, reason: "no_chooser" };
		const key = offerKey(found, cards);
		if (presses > 0 && key !== pressedKey) return { ok: true }; // a queued chooser landed
		if (presses >= maxPresses) return { ok: false, reason: "press_not_accepted" };

		// The page's guard clock starts at render, before the cards are readable.
		const pageAge = typeof found.guard_age_ms === "number" ? found.guard_age_ms : null;
		if (pageAge !== null) {
			if (pageAge < guardMs) return { ok: false, reason: "guard" };
		} else {
			const seen = offerSeen.get(key);
			if (seen === undefined) {
				if (offerSeen.size >= SEEN_LIMIT) offerSeen.clear();
				offerSeen.set(key, now());
				return { ok: false, reason: "guard" };
			}
			if (now() - seen < guardMs) return { ok: false, reason: "guard" };
		}

		const card = cards[index] ?? cards[0];
		await game.press(card.x, card.y);
		presses += 1;
		pressedKey = key;
		await sleep(retryGap);
	}
}

/**
 * Notifies once per pending chooser: the same offer across ticks is one
 * notification, and a resolved chooser (empty cards) re-arms the next one.
 */
export class LevelUpNotifier {
	private pending: string | null = null;

	/** Returns whether a notification was fired. */
	observe(cards: LevelUpCard[], notify: (cards: LevelUpCard[]) => void): boolean {
		if (cards.length === 0) {
			this.pending = null;
			return false;
		}
		const key = cards.map((card) => `${card.index}:${card.name}:${card.text}`).join("|");
		if (key === this.pending) return false;
		this.pending = key;
		notify(cards);
		return true;
	}
}
