// Town and camp: driving the online-camp menu, taking the home portal and
// leaving a run through Save & Exit. Every game call is guarded by the
// allowlist and every press is a menu press; nothing here moves the hero.
//
// Save & Exit is the pause menu's own sequence (bot/cdp.py CRAFT_SAVE_EXIT_EXPR):
// pause() opens the menu, the first saveAndExit() asks EXIT ANYWAY and the
// second confirms into leaveRun(). It is refused while another action is in
// flight, and a failed leave resumes the paused run.

import { guard, type GameAction } from "../shared/actions";
import {
	CAMP_HERO_EXPR,
	CAMP_MODE_EXPR,
	CAMP_STATE_EXPR,
	FRONTEND_EXPR,
	type SaveExitStep,
	saveExitStepExpr,
} from "./expr/town";
import type { Game } from "./game";
import { clickExit } from "./input";

// -- in-flight gate ---------------------------------------------------------

let actionsInFlight = 0;

/**
 * Mark one game action as in flight. The watcher wraps every dispatch in
 * this; the returned release is idempotent. Save & Exit refuses while any
 * action holds the gate, because pausing mid-press would swallow it.
 */
export function beginGameAction(): () => void {
	actionsInFlight += 1;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		actionsInFlight -= 1;
	};
}

export function gameActionInFlight(): boolean {
	return actionsInFlight > 0;
}

// -- home / town ------------------------------------------------------------

/**
 * Press the home portal on the clear screen (exit index 0, explicit home).
 * A no-op when already in camp; throws when the screen has no home row.
 */
export async function goHome(game: Game): Promise<void> {
	guard({ kind: "game-api", name: "goHome" });
	const state = await game.state();
	if (state.camp) return;
	const advance = await game.advance();
	const index = advance.exits.ways.indexOf("home");
	const portal = advance.exits.portals.find((entry) => entry.index === index);
	if (!advance.clearing || index < 0 || !portal) throw new Error("no home exit on this screen");
	const result = await clickExit(game, portal.x, portal.y, index, { explicitHome: true });
	if (!result.ok) throw new Error(`home exit press failed: ${result.reason ?? "unknown"}`);
}

/**
 * Take the town portal (exit index 0) back from a clear screen, even when the
 * row is not labelled "home". Same explicit-home gate as goHome.
 */
export async function returnToTown(game: Game): Promise<void> {
	guard({ kind: "game-api", name: "goHome" });
	const state = await game.state();
	if (state.camp) return;
	const advance = await game.advance();
	const portal = advance.exits.portals.find((entry) => entry.index === 0);
	if (!advance.clearing || !portal) throw new Error("no town portal on this screen");
	const result = await clickExit(game, portal.x, portal.y, 0, { explicitHome: true });
	if (!result.ok) throw new Error(`town portal press failed: ${result.reason ?? "unknown"}`);
}

// -- save & exit ------------------------------------------------------------

const TOWN_STATES = new Set(["select", "menu", "camp", "town"]);

export type SaveAndExitOptions = {
	/** Injected in tests; production uses the real allowlist guard. */
	guard?: (action: GameAction) => void;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	waitMs?: number;
	pollMs?: number;
};

/**
 * Leave the run through the pause menu's Save & Exit. Refused while another
 * action is in flight; the two presses are the menu's ask and its confirm.
 * On a failed leave the paused run is resumed before the error is raised.
 */
export async function saveAndExit(game: Game, opts: SaveAndExitOptions = {}): Promise<void> {
	if (actionsInFlight > 0) throw new Error("saveAndExit refused: an action is in flight");
	// TODO(core): allow "game-api:saveAndExit" in src/shared/actions.ts. Until
	// then the real guard refuses this action (the in-flight check above still
	// runs first); tests inject an allow-all guard to exercise the sequence.
	const check = opts.guard ?? guard;
	check({ kind: "game-api", name: "saveAndExit" });
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const waitMs = opts.waitMs ?? 8000;
	const pollMs = opts.pollMs ?? 150;

	const release = beginGameAction();
	try {
		const step = (name: SaveExitStep) => game.evaluate(saveExitStepExpr(name));

		const paused = await step("pause");
		if (!paused || paused.attached === false) throw new Error("saveAndExit: not attached");
		if (paused.error) throw new Error(`saveAndExit: pause failed: ${paused.error}`);
		if (paused.state !== "paused") {
			throw new Error(`saveAndExit: pause refused (${paused.state ?? "unknown"})`);
		}
		if (paused.training) {
			await step("resume");
			throw new Error("saveAndExit: training runs cannot be left");
		}

		const asked = await step("saveExit");
		if (!asked || asked.attached === false) throw new Error("saveAndExit: not attached");
		if (asked.error) throw new Error(`saveAndExit: ${asked.error}`);
		// The first press only asks (EXIT ANYWAY); the second one confirms.
		if (asked.state === "paused") {
			const confirmed = await step("saveExit");
			if (!confirmed || confirmed.attached === false) {
				throw new Error("saveAndExit: not attached");
			}
			if (confirmed.error) throw new Error(`saveAndExit: ${confirmed.error}`);
		}

		const deadline = now() + waitMs;
		while (true) {
			const state = await game.state();
			if (TOWN_STATES.has(state.state ?? "")) return;
			if (now() >= deadline) break;
			await sleep(pollMs);
		}
		const last = await game.state();
		if (last.state === "paused") await step("resume");
		throw new Error("saveAndExit: leaving the run timed out");
	} finally {
		release();
	}
}

// -- online camp menu -------------------------------------------------------

export const CAMP_STEPS = ["menu", "online", "hero", "camp"] as const;
export type CampStep = (typeof CAMP_STEPS)[number];

export type CampResult = {
	ok: boolean;
	reason?: string;
	pressed: string[];
	have?: string[];
};

export type DriveOptions = {
	settleMs?: number;
	waitMs?: number;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
};

export const SIGN_IN_RX = /sign\s*in|log\s*in|login|create account/i;
/** Labels that start or change a run must never be pressed by camp driving. */
const CAMP_DENY = "offline|new run|start\\b|replay|terror|siege|retire|delete|reset|quit|exit";

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The menu label to press for one camp step, or null when the screen has
 * none. Ported from the bot's choose_camp_target: the wanted label wins, and
 * run-starting labels, the opposite mode and offline are always denied.
 */
export function chooseCampTarget(
	labels: string[],
	step: CampStep,
	opts: { mode?: string; hero?: string | null } = {},
): string | null {
	const at = CAMP_STEPS.indexOf(step);
	if (at === -1) throw new Error(`unknown camp step ${String(step)}`);
	const mode = opts.mode ?? "softcore";
	const hero = opts.hero ?? null;
	const prefer: Record<CampStep, string[]> = {
		menu: ["online"],
		online: [escape(mode)],
		hero: [...(hero ? [escape(hero)] : []), "enter camp", "campfire"],
		camp: ["enter camp", "campfire"],
	};
	const other = mode.toLowerCase() === "softcore" ? "hardcore" : "softcore";
	const deny = new RegExp(`${CAMP_DENY}|${other}`, "i");
	for (const pattern of prefer[step]) {
		const rx = new RegExp(pattern, "i");
		for (const label of labels) {
			if (rx.test(label) && !deny.test(label)) return label;
		}
	}
	return null;
}

/**
 * Press through the game's own camp menu (menu -> online -> hero -> camp).
 *
 * The pre-game splash needs a key press, which this app never sends, so this
 * drives only the frontend menu that exists once the game is attached. It
 * stops on the first screen it cannot place and reports its labels instead of
 * guessing, and it never presses a run-starting label.
 */
export async function driveToCamp(game: Game, opts: DriveOptions = {}): Promise<CampResult> {
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const now = opts.now ?? Date.now;
	const settleMs = opts.settleMs ?? 700;
	const waitMs = opts.waitMs ?? 15000;
	const deadline = now() + waitMs;

	const rawHero = await game.evaluate(CAMP_HERO_EXPR).catch(() => null);
	const hero = typeof rawHero === "string" ? rawHero : null;
	const rawMode = await game.evaluate(CAMP_MODE_EXPR).catch(() => null);
	const mode = typeof rawMode === "string" && rawMode ? rawMode : "softcore";

	const pressed: string[] = [];
	let stepIndex = 0;
	let closed = 0;
	let last: string | null = null;
	let have: string[] = [];

	while (now() < deadline) {
		const state = await game.evaluate(CAMP_STATE_EXPR);
		if (!state || state.attached === false) {
			return { ok: false, reason: "not_attached", pressed, have };
		}
		const front = await game.evaluate(FRONTEND_EXPR);
		const open = !!(front && front.open);
		if ((state.state === "camp" || state.camp) && !open) return { ok: true, pressed, have };
		if (state.state === "playing" || state.state === "levelUp") {
			return { ok: false, reason: "run_active", pressed, have };
		}
		if (!open) {
			// A fresh launch sits on loading for a while, and the menu closes a
			// beat before the camp is laid: wait both out, but not forever.
			if (pressed.length === 0 || closed < 5) {
				if (pressed.length > 0) closed += 1;
				await sleep(Math.max(settleMs, 100));
				continue;
			}
			return { ok: false, reason: "frontend_closed", pressed, have };
		}
		const targets: any[] = (front.targets ?? []).filter((entry: any) => !entry.disabled);
		have = targets.map((entry: any) => String(entry.label));
		if (have.length === 0) {
			// frontend-open can precede the buttons being laid out.
			await sleep(Math.max(settleMs, 100));
			continue;
		}
		if (have.some((label) => SIGN_IN_RX.test(label)) && stepIndex >= 1) {
			return { ok: false, reason: "online_session_expired", pressed, have };
		}
		if (stepIndex >= CAMP_STEPS.length) {
			return { ok: false, reason: "stuck", pressed, have };
		}
		const target = chooseCampTarget(have, CAMP_STEPS[stepIndex]!, { mode, hero });
		if (target === null) return { ok: false, reason: "unknown_screen", pressed, have };
		const key = `${have.join("|")}::${target}`;
		if (last === key) return { ok: false, reason: "stuck", pressed, have };
		last = key;
		const entry = targets.find((candidate: any) => candidate.label === target)!;
		const scale = front.map?.scale ?? 1;
		const offX = front.map?.offX ?? 0;
		const offY = front.map?.offY ?? 0;
		// A camp menu press is a single press with no walk goal, like a portal.
		guard({ kind: "input", name: "pressPortal" });
		await game.press(
			(entry.x + entry.width / 2) * scale + offX,
			(entry.y + entry.height / 2) * scale + offY,
		);
		pressed.push(target);
		stepIndex += 1;
		await sleep(settleMs);
	}
	return { ok: false, reason: "timeout", pressed, have };
}
