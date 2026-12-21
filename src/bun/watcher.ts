// The watcher: one pass reads the game and takes at most one menu action.
// Advance presses a cleared tier's exit row; siege keeps the game's auto-pick
// pinned, takes a door when auto is on, and surfaces level-up choosers.
//
// Every game read and press goes through the existing guarded primitives
// (Game.advance, clickExit), never through raw CDP. The stop latch wins over
// everything: a latched watcher dispatches nothing, not even a read.

import type { AuditLog } from "./audit";
import { craftAct, craftRead, craftStep, liveEntry } from "./craft";
import type { Game } from "./game";
import { clickExit } from "./input";
import { LevelUpNotifier, levelUpCards, type LevelUpCard } from "./levelup";
import { chooseSiegeDoor, reassertAutoPick, siegeDoors, type SiegeDoorFlag } from "./siege";
import type { AdvancePolicy, SettingsStore, Toggle } from "./settings";
import { beginGameAction } from "./town";

/**
 * After a press the game needs a moment to travel; pressing again too soon
 * double-clicks the exit row instead of advancing. 4.5s covers the transition.
 */
export const EXIT_GUARD_MS = 4500;

/** Default period between watcher passes. */
const DEFAULT_INTERVAL_MS = 1000;

/**
 * Which exit to press for a policy: "next" takes the next tier, "repeat"
 * replays the cleared one, "town" returns home. Home (index 0) is allowed for
 * "town" only, so the watcher never travels home by accident. A missing way
 * is null.
 */
export function portalIndexFor(ways: string[], policy: AdvancePolicy): number | null {
	const wanted = policy === "repeat" ? "replay" : policy === "town" ? "home" : "next";
	const index = ways.indexOf(wanted);
	if (index < 0) return null;
	if (policy === "town") return index;
	return index > 0 ? index : null;
}

export class Watcher {
	private readonly game: Game;
	private readonly settings: SettingsStore;
	private readonly audit: AuditLog;
	private readonly now: () => number;
	private readonly onLevelUp?: (cards: LevelUpCard[]) => void;
	private readonly notify: (title: string, body: string) => void;

	/** When the last press was sent; the exit guard counts from here. */
	private lastPressAt: number;
	/** The stop latch. Set by stop(), cleared by start(). */
	private latched = false;
	private reason: string | null = null;
	private timer: ReturnType<typeof setInterval> | undefined;
	/** A pass is in flight; the interval must not start a second one. */
	private busy = false;
	/** Level-up choosers already surfaced, and the last siege door taken. */
	private readonly notifier = new LevelUpNotifier();
	private levelUpSeen = false;
	private lastDoor: SiegeDoorFlag | undefined;
	/** The last wave the craft forecast diverged at, so it is logged once. */
	private lastCraftDiverged: string | null = null;
	/** A finished craft is announced once. */
	private craftWonSeen = false;

	constructor(deps: {
		game: Game;
		settings: SettingsStore;
		audit: AuditLog;
		now?: () => number;
		onLevelUp?: (cards: LevelUpCard[]) => void;
		notify?: (title: string, body: string) => void;
	}) {
		this.game = deps.game;
		this.settings = deps.settings;
		this.audit = deps.audit;
		this.now = deps.now ?? Date.now;
		this.onLevelUp = deps.onLevelUp;
		this.notify = deps.notify ?? (() => {});
		// A fresh watcher waits out one guard window before its first press,
		// so attaching mid-transition never presses into a moving screen.
		this.lastPressAt = this.now();
	}

	/** Release the latch and begin ticking. */
	start(intervalMs = DEFAULT_INTERVAL_MS): void {
		this.latched = false;
		this.reason = null;
		if (this.timer !== undefined) return;
		this.timer = setInterval(() => {
			void this.tick().catch((error: unknown) => {
				this.audit.record({ at: this.now(), action: "watch:tick", result: String(error) });
			});
		}, intervalMs);
	}

	/** Latch the watcher: no game action is dispatched until start(). */
	stop(reason?: string): void {
		this.latched = true;
		this.reason = reason ?? null;
		if (this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	get stopped(): boolean {
		return this.latched;
	}

	/** A pass is running; the quit veto refuses a quit while it is. */
	get inFlight(): boolean {
		return this.busy;
	}

	/** Why the watcher latched, if the caller gave a reason. */
	get stopReason(): string | null {
		return this.reason;
	}

	setToggle(t: Toggle, on: boolean): void {
		const current = this.settings.get();
		this.settings.update({ toggles: { ...current.toggles, [t]: on } });
	}

	/** One pass. The only entry point tests call. */
	async tick(): Promise<void> {
		if (this.latched || this.busy) return;
		this.busy = true;
		// One game action at a time: Save & Exit refuses while this holds.
		const release = beginGameAction();
		try {
			const settings = this.settings.get();

			const gameState = await this.game.state();
			if (this.latched) return;
			// The game flips auto-pick off on the first chooser of a run; pin it.
			await reassertAutoPick(
				this.game,
				settings.toggles.siegeAuto,
				gameState.autoPick === true,
			);
			if (this.latched) return;

			// Surface level-up choosers; never pick for the player.
			const cards = await levelUpCards(this.game);
			if (this.latched) return;
			if (this.notifier.observe(cards, (offered) => this.onLevelUp?.(offered))) {
				this.levelUpSeen = true;
			} else if (cards.length === 0 && this.levelUpSeen) {
				this.levelUpSeen = false;
				this.onLevelUp?.([]);
			}

			// Craft queue: only with a live chooser and a saved target for the
			// class. A diverged forecast is recorded and left untouched.
			if (settings.toggles.craftQueue && gameState.craftWon && !this.craftWonSeen) {
				this.craftWonSeen = true;
				try {
					const read = await craftRead(this.game);
					this.notify("Craft finished", read?.itemName ?? "the craft");
				} catch {
					this.notify("Craft finished", "the craft");
				}
			}
			if (!gameState.craftWon) this.craftWonSeen = false;
			if (settings.toggles.craftQueue && gameState.craftOpen) {
				const entry = liveEntry(settings.craftQueue, gameState.player.cls);
				if (entry) {
					const step = await craftStep(this.game, {
						keep: entry.keep,
						base: entry.base,
						shouldStop: () => this.latched,
					});
					if (this.latched) return;
					if (step.kind === "diverged") {
						const key = `${entry.id}:${step.wave}`;
						if (this.lastCraftDiverged !== key) {
							this.lastCraftDiverged = key;
							this.audit.record({
								at: this.now(),
								action: "craft:diverged",
								result: `wave ${step.wave}: stopped untouched`,
							});
						}
					} else if (step.kind === "pick") {
						this.lastCraftDiverged = null;
						const result = await craftAct(this.game, { kind: "pick", card: step.card });
						this.audit.record({
							at: this.now(),
							action: "game-api:pickCraft",
							result: result.ok ? "ok" : (result.error ?? "refused"),
						});
						if (result.ok) return;
					}
				}
			}

			if (!settings.toggles.advance) return;
			if (this.now() - this.lastPressAt < EXIT_GUARD_MS) return;

			const advance = await this.game.advance();
			if (this.latched) return;

			if (advance.siege && settings.toggles.siegeAuto) {
				const doors = await siegeDoors(this.game);
				const index = chooseSiegeDoor(
					doors,
					settings.siegePrefs.doors,
					this.lastDoor,
				);
				const portal =
					index === null
						? undefined
						: advance.exits.portals.find((entry) => entry.index === index);
				if (index !== null && portal) {
					this.lastDoor = doors.find((entry) => entry.index === index)?.flag;
					this.lastPressAt = this.now();
					const result = await clickExit(this.game, portal.x, portal.y, index);
					this.audit.record({ at: this.now(), action: "input:clickExit", result });
					return;
				}
			}

			if (!advance.clearing) return;

			const index = portalIndexFor(advance.exits.ways, settings.advancePolicy);
			if (index === null) return;
			const portal = advance.exits.portals.find((entry) => entry.index === index);
			if (!portal) return;

			this.lastPressAt = this.now();
			const result = await clickExit(this.game, portal.x, portal.y, index, {
				explicitHome: settings.advancePolicy === "town" && index === 0,
			});
			this.audit.record({ at: this.now(), action: "input:clickExit", result });
		} finally {
			release();
			this.busy = false;
		}
	}
}
