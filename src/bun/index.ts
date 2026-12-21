import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import Electrobun, {
	BrowserView,
	BrowserWindow,
	GlobalShortcut,
	PATHS,
	Tray,
	Utils,
} from "electrobun/main";

import { guard } from "../shared/actions";
import { keepSuggestions, type CraftData } from "../shared/craftplan";
import { FootprintTable } from "../shared/footprints";
import type {
	ActionRequest,
	ActionResult,
	ShellRPC,
	StopRequest,
	ToggleRequest,
} from "../shared/rpc";
import type { MoveCommand } from "../shared/sortplan";
import { windowSizeFor, type QueueCard, type Snapshot } from "../shared/viewmodel";
import { AuditLog } from "./audit";
import { CDP, CDPError } from "./cdp";
import { loadFixtures, type Fixtures } from "./fixtures";
import {
	craftAct,
	craftBases,
	craftCollect,
	craftStart,
	craftView,
	setCraftData,
} from "./craft";
import { forge, forgeItems, forgeState, forgeTarget, type ForgeAct } from "./forge";
import { Game, NotAttached } from "./game";
import {
	inventory,
	inventoryAct,
	itemLines,
	sortContainer,
	type InventorySnapshot,
	type SortOutcome,
} from "./inventory";
import { clickExit, pressPortal } from "./input";
import { Launcher } from "./launch";
import { pickLevelUp } from "./levelup";
import { notify } from "./notify";
import { SettingsStore } from "./settings";
import { pickBoon, startSiege } from "./siege";
import { gameDataDir, SpriteTable } from "./sprites";
import { beginGameAction, goHome, returnToTown, saveAndExit } from "./town";
import { checkForUpdate, installQuitVeto, localVersion, setQuitWatcher } from "./update";
import { Watcher } from "./watcher";

// Escape is the in-window stop key (see stopKeydown in the view model); this
// accelerator covers the window when it is not focused.
const STOP_ACCELERATOR = "CommandOrControl+Shift+Escape";

const settings = new SettingsStore(Utils.paths.userData);
const audit = new AuditLog();

// Fixtures ship next to the app code and are also in the repo during dev.
function fixturesDir(): string {
	const candidates = [
		join(PATHS.RESOURCES_FOLDER, "app", "fixtures"),
		join(import.meta.dir, "..", "..", "fixtures"),
	];
	return candidates.find((dir) => existsSync(join(dir, "build-stamp.json"))) ?? candidates[0]!;
}

let fixtures: Fixtures | null = null;
try {
	fixtures = loadFixtures(fixturesDir());
} catch (error) {
	console.warn("fixtures unavailable:", error);
}
const footprints = new FootprintTable(fixtures?.footprints ?? null);
setCraftData((fixtures?.craftdata as CraftData | undefined) ?? null);

// The user's own install supplies item art at runtime; nothing ships here.
const sprites = new SpriteTable(
	gameDataDir(
		process.platform,
		homedir(),
		process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"),
	),
);

// Shell state. The attached game and watcher feed these fields; without a
// game the shell renders the detached state.
const state = {
	attached: false,
	gameRunning: false,
	gameBuild: null as string | null,
	stampMismatch: false,
	act: null as number | null,
	tier: null as number | null,
	siege: false,
	craft: false,
	queue: [] as QueueCard[],
	stopped: false,
	update: null as Snapshot["update"],
	appVersion: null as Snapshot["appVersion"],
	attachError: null as Snapshot["attachError"],
};

let game: Game | null = null;
let connection: CDP | null = null;
let unsubscribeClose: (() => void) | null = null;
let watcher: Watcher | null = null;
let lastUndo: MoveCommand[] = [];
let attaching: Promise<void> | null = null;

function snapshot(): Snapshot {
	return {
		...state,
		log: [...audit.entries()],
		settings: settings.get(),
	};
}

function pushSnapshot(): void {
	try {
		rpc.send.snapshot(snapshot());
	} catch {
		// The view is going away (quit); the snapshot is not needed.
	}
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function ok(result?: unknown): ActionResult {
	return { ok: true, result };
}

function fail(error: string): ActionResult {
	return { ok: false, error };
}

function needGame(): Game {
	if (!game) throw new Error("not attached to the game");
	return game;
}

// -- game link --------------------------------------------------------------

async function attach(): Promise<void> {
	if (game) {
		await game.attach();
		pushSnapshot();
		return;
	}
	const link = await CDP.connect(settings.get().cdpPort);
	let attached: Game;
	try {
		attached = new Game(link);
		await attached.attach();
	} catch (error) {
		link.close();
		throw error;
	}
	connection = link;
	unsubscribeClose = link.onClose(() => gameLost("game connection closed"));
	game = attached;
	const linked = new Watcher({
		game: attached,
		settings,
		audit,
		notify,
		onLevelUp: (cards) => {
			state.queue = [
				...state.queue.filter((card) => card.kind !== "levelup"),
				...(cards.length > 0 ? [{ kind: "levelup" as const, cards }] : []),
			];
			pushSnapshot();
			if (cards.length > 0 && settings.get().toggles.levelUpNotify) {
				notify("Level up", cards.map((card) => card.name).join(" · "));
			}
		},
	});
	watcher = linked;
	setQuitWatcher(linked);
	if (state.stopped) linked.stop("stopped");
	else linked.start();
	state.attached = true;
	state.gameRunning = true;
	pushSnapshot();
	startStateSync();
}

/** The CDP link died (game quit, restarted or the page reloaded). */
function gameLost(reason: string): void {
	if (!game && !connection) return;
	unsubscribeClose?.();
	unsubscribeClose = null;
	connection = null;
	watcher?.stop(reason);
	watcher = null;
	setQuitWatcher(null);
	game = null;
	state.attached = false;
	state.queue = [];
	state.act = null;
	state.tier = null;
	state.siege = false;
	state.craft = false;
	pushSnapshot();
}

/** A read failed because the CDP link is gone, not because the game refused. */
function isLost(error: unknown): boolean {
	if (error instanceof CDPError || error instanceof NotAttached) return true;
	return error instanceof Error && /CDP connection closed/.test(error.message);
}

/** One attach at a time: two clicks must not create two watchers. */
function attachOnce(): Promise<void> {
	if (!attaching) {
		attaching = attach().finally(() => {
			attaching = null;
		});
	}
	return attaching;
}

/** Keep the rail's act / tier / siege / craft badges current. */
let stateTimer: ReturnType<typeof setInterval> | undefined;

function startStateSync(): void {
	if (stateTimer !== undefined) return;
	stateTimer = setInterval(() => {
		if (!game || state.stopped) return;
		void game
			.state()
			.then((data) => {
				const next = {
					act: data.act,
					tier: data.terrorTier,
					siege: data.siege,
					craft: data.craft,
				};
				if (
					next.act !== state.act ||
					next.tier !== state.tier ||
					next.siege !== state.siege ||
					next.craft !== state.craft
				) {
					Object.assign(state, next);
					pushSnapshot();
				}
			})
			.catch((error: unknown) => {
				if (isLost(error)) gameLost("game detached");
			});
	}, 2000);
}

// -- actions ----------------------------------------------------------------

function arg<T>(action: ActionRequest, key: string): T {
	const args = action.args as Record<string, unknown> | undefined;
	if (!args || !(key in args)) throw new Error(`${action.name}: missing ${key}`);
	return args[key] as T;
}

async function dispatch(action: ActionRequest): Promise<ActionResult> {
	switch (`${action.kind}:${action.name}`) {
		case "read:state":
			return ok(await needGame().state());
		case "read:advance":
			return ok(await needGame().advance());
		case "read:exitArmed":
			return ok(await needGame().exitArmed());
		case "read:forgeItems":
			return ok(await forgeItems(needGame()));
		case "read:forgeState":
			return ok(await forgeState(needGame(), arg<string>(action, "id")));
		case "read:inventory":
			return ok(await inventory(needGame(), footprints));
		case "read:itemLines":
			return ok(await itemLines(needGame(), arg<string>(action, "id")));

		case "game-api:forge": {
			const linked = needGame();
			const id = arg<string>(action, "id");
			const keep = (action.args as { keep?: string[] } | undefined)?.keep;
			if (Array.isArray(keep)) {
				return ok(
					await forgeTarget(linked, id, keep, {
						maxSteps: 100,
						shouldStop: () => state.stopped,
					}),
				);
			}
			const act = arg<ForgeAct>(action, "act");
			return ok(await forge(linked, id, act, { shouldStop: () => state.stopped }));
		}
		case "game-api:pickLevelUp":
			return ok(await pickLevelUp(needGame(), arg<number>(action, "index")));
		case "game-api:pickBoon":
			return ok(await pickBoon(needGame(), arg<"pick" | "reroll" | "skip" | "banish">(action, "choice")));
		case "game-api:startSiege":
			return ok(
				await startSiege(needGame(), (action.args as { infernal?: boolean } | undefined)?.infernal === true),
			);
		case "game-api:goHome": {
			const via = (action.args as { via?: string } | undefined)?.via;
			if (via === "town") await returnToTown(needGame());
			else await goHome(needGame());
			return ok();
		}
		case "game-api:saveAndExit":
			await saveAndExit(needGame());
			return ok();
		case "game-api:inventoryAct":
			return fail("inventoryAct runs through the sort runner");
		case "input:clickExit": {
			const linked = needGame();
			const index = arg<number>(action, "index");
			const advance = await linked.advance();
			const portal = advance.exits.portals.find((entry) => entry.index === index);
			if (!portal) return fail(`no exit ${index} on this screen`);
			const explicitHome =
				(action.args as { explicitHome?: boolean } | undefined)?.explicitHome === true;
			return ok(await clickExit(linked, portal.x, portal.y, index, { explicitHome }));
		}
		case "input:pressPortal": {
			const linked = needGame();
			const index = arg<number>(action, "index");
			const advance = await linked.advance();
			const portal = advance.exits.portals.find((entry) => entry.index === index);
			if (!portal) return fail(`no portal ${index} on this screen`);
			return ok(await pressPortal(linked, portal.x, portal.y));
		}
		case "game-api:startCraft":
			return ok(await craftStart(needGame()));
		case "game-api:craftCollect":
			return ok(await craftCollect(needGame()));
		case "game-api:pickCraft":
			return ok(await craftAct(needGame(), { kind: "pick", card: arg<number>(action, "card") }));
		case "game-api:pressCraftReroll":
			return ok(await craftAct(needGame(), { kind: "reroll" }));
		case "game-api:pressCraftRaise":
			return ok(await craftAct(needGame(), { kind: "raise", card: arg<number>(action, "card") }));
		case "game-api:pressCraftLeave":
			return ok(await craftAct(needGame(), { kind: "leave" }));
		default:
			return fail(`no handler for ${action.kind}:${action.name}`);
	}
}

async function runAction(action: ActionRequest): Promise<ActionResult> {
	if (state.stopped) return fail("stop latch is set");
	try {
		guard(action);
	} catch (error) {
		audit.record({ at: Date.now(), action: `${action.kind}:${action.name}`, result: "refused" });
		pushSnapshot();
		return fail(message(error));
	}

	// Save & Exit owns its own in-flight gate; every other game action holds
	// the shared one so a pause never lands mid-press.
	const isSaveExit = action.kind === "game-api" && action.name === "saveAndExit";
	const release = isSaveExit ? null : beginGameAction();
	let result: ActionResult;
	try {
		result = await dispatch(action);
	} catch (error) {
		if (isLost(error)) gameLost("game detached");
		result = fail(message(error));
	} finally {
		release?.();
	}
	audit.record({
		at: Date.now(),
		action: `${action.kind}:${action.name}`,
		result: result.ok ? "ok" : result.error,
	});
	if (action.kind !== "read") pushSnapshot();
	return result;
}

// -- inventory --------------------------------------------------------------

async function readInventory(): Promise<InventorySnapshot | null> {
	return game ? inventory(game, footprints) : null;
}

async function sortInventory(container: string): Promise<SortOutcome | null> {
	if (!game || state.stopped) return null;
	const release = beginGameAction();
	try {
		const outcome = await sortContainer(game, container, {
			shouldStop: () => state.stopped,
			footprints,
		});
		lastUndo = outcome.undo;
		pushSnapshot();
		return outcome;
	} finally {
		release();
	}
}

async function undoInventory(): Promise<SortOutcome | null> {
	if (!game || state.stopped) return null;
	const commands = lastUndo;
	lastUndo = [];
	const release = beginGameAction();
	try {
		let moved = 0;
		let error: string | undefined;
		for (const command of commands) {
			if (state.stopped) {
				error = "stopped";
				break;
			}
			const result = await inventoryAct(game, command);
			if (!result.ok) {
				error = result.error ?? "refused";
				break;
			}
			moved += 1;
		}
		pushSnapshot();
		return { moved, ...(error ? { error } : {}), undo: [] };
	} finally {
		release();
	}
}

// -- settings and latch -----------------------------------------------------

function setToggle({ toggle, value }: ToggleRequest): ActionResult {
	if (toggle === "alwaysOnTop") {
		settings.update({ alwaysOnTop: value });
		mainWindow.setAlwaysOnTop(value);
	} else {
		settings.update({ toggles: { ...settings.get().toggles, [toggle]: value } });
	}
	pushSnapshot();
	return ok();
}

function setStopped({ stopped }: StopRequest): ActionResult {
	state.stopped = stopped;
	if (watcher) {
		if (stopped) watcher.stop("stopped");
		else watcher.start();
	}
	paintTray();
	pushSnapshot();
	return ok();
}

// -- launch ----------------------------------------------------------------

const launcher = new Launcher({
	settings,
	spawn: (argv, env) => {
		const child = Bun.spawn(argv, { env, stdio: ["ignore", "ignore", "ignore"] });
		return { pid: child.pid };
	},
	kill: async (pattern) => {
		const quiet = { stdout: "ignore", stderr: "ignore" } as const;
		if (process.platform === "win32") Bun.spawnSync(["taskkill", "/IM", pattern, "/F"], quiet);
		else Bun.spawnSync(["pkill", "-f", pattern], quiet);
	},
	portOpen: (port) => probePort(port),
});

async function probePort(port = settings.get().cdpPort): Promise<boolean> {
	try {
		const res = await fetch(`http://127.0.0.1:${port}/json`, {
			signal: AbortSignal.timeout(1500),
		});
		if (!res.ok) return false;
		await res.json().catch(() => null);
		return true;
	} catch {
		return false;
	}
}

/** Which launch stage failed, in the error the view shows. */
function launchStage(result: { stage: string; error?: string }): ActionResult {
	return fail(`${result.stage}: ${result.error ?? "launch failed"}`);
}

async function launchGame(): Promise<ActionResult> {
	// A running game only needs the attach loop, never a second spawn.
	if (await probePort()) return ok();
	const launched = await launcher.hardLaunch();
	return launched.ok ? ok() : launchStage(launched);
}

async function relaunchGame(): Promise<ActionResult> {
	try {
		await launcher.quitGame();
	} catch (error) {
		return fail(`kill: ${message(error)}`);
	}
	const launched = await launcher.hardLaunch();
	return launched.ok ? ok() : launchStage(launched);
}

async function quitGame(): Promise<ActionResult> {
	try {
		await launcher.quitGame();
		return ok();
	} catch (error) {
		return fail(`kill: ${message(error)}`);
	}
}

/** While detached, probe the CDP port and attach when the game answers. */
function watchForGame(): void {
	let probing = false;
	let failures = 0;
	const pass = (): void => {
		if (probing) return;
		probing = true;
		void (async () => {
			try {
				if (game) {
					if (!state.gameRunning) {
						state.gameRunning = true;
						pushSnapshot();
					}
					return;
				}
				const open = await probePort();
				if (open !== state.gameRunning) {
					state.gameRunning = open;
					if (!open) {
						// No game: clear the attach dead-end display.
						failures = 0;
						state.attachError = null;
					}
					pushSnapshot();
				}
				if (!open || attaching) return;
				try {
					await attachOnce();
					failures = 0;
					if (state.attachError) {
						state.attachError = null;
						pushSnapshot();
					}
				} catch (error) {
					// Keep retrying every 2 s, but after three misses surface the
					// error and a Relaunch path instead of a dead pill.
					failures += 1;
					if (failures >= 3) {
						state.attachError = message(error);
						pushSnapshot();
					}
				}
			} finally {
				probing = false;
			}
		})();
	};
	setInterval(pass, 2000);
	pass();
}

// -- RPC --------------------------------------------------------------------

const rpc = BrowserView.defineRPC<ShellRPC>({
	handlers: {
		requests: {
			getSnapshot: () => snapshot(),
			runAction: (action) => runAction(action),
			setToggle: (request) => setToggle(request),
			setAdvancePolicy: ({ policy }) => {
				settings.update({ advancePolicy: policy });
				pushSnapshot();
				return ok();
			},
			setStopped: (request) => setStopped(request),
			setSiegePrefs: ({ doors }) => {
				const valid = doors.filter(
					(door): door is "cow" | "thief" => door === "cow" || door === "thief",
				);
				if (valid.length !== doors.length || valid.length === 0) {
					return fail("doors must be a non-empty list of cow or thief");
				}
				settings.update({ siegePrefs: { doors: valid } });
				pushSnapshot();
				return ok();
			},
			setWindowMode: ({ mode }) => {
				if (mode === "compact") {
					mainWindow.unmaximize();
					const size = windowSizeFor("compact");
					mainWindow.setSize(size.width, size.height);
				} else {
					mainWindow.maximize();
				}
				return ok();
			},
			checkUpdates: () => runUpdateCheck(),
			launchGame: () => launchGame(),
			relaunchGame: () => relaunchGame(),
			quitGame: () => quitGame(),
			inventoryRead: () => readInventory(),
			inventorySort: ({ container }) => sortInventory(container),
			inventoryUndo: () => undoInventory(),
			itemLines: ({ id }) => (game ? itemLines(game, id) : null),
			itemSprite: ({ name, base }) => ({
				uri: sprites.spriteFor(name ?? null, base ?? null),
			}),
			craftRead: () => (game ? craftView(game, settings.get().craftQueue) : null),
			craftAct: ({ step }) =>
				game ? craftAct(game, step) : { ok: false, error: "not attached to the game" },
			craftQueueSet: ({ queue }) => {
				settings.update({ craftQueue: queue });
				pushSnapshot();
				return ok();
			},
			craftStart: () => (game ? craftStart(game) : { ok: false, error: "not attached to the game" }),
			craftCollect: () =>
				game
					? craftCollect(game)
					: { ok: false, error: "not attached to the game", item: null },
			craftSuggestions: ({ cls, base }) =>
				fixtures ? keepSuggestions(fixtures.craftdata as CraftData, cls, base) : [],
			craftBases: ({ cls }) => craftBases(cls),
		},
		messages: {},
	},
});

const mainWindow = new BrowserWindow({
	title: "d2s-helper",
	url: "views://mainview/index.html",
	frame: {
		width: 1100,
		height: 760,
	},
	rpc,
});

// The pin is a per-session convenience: every launch starts unpinned.
settings.update({ alwaysOnTop: false });
mainWindow.setAlwaysOnTop(false);
// A normal maximized window (not immersive fullscreen) so the game stays
// reachable beside it.
mainWindow.maximize();

// -- tray -------------------------------------------------------------------

const tray = new Tray({ title: "d2-lite", image: "views://assets/tray.png" });
let version: string | null = null;

function paintTray(): void {
	tray.setMenu([
		{ type: "normal", label: `d2-lite ${version ?? "dev"}`, action: "version", enabled: false },
		{ type: "divider" },
		{ type: "normal", label: "Show", action: "show" },
		{ type: "normal", label: "Hide", action: "hide" },
		{
			type: "normal",
			label: state.stopped ? "Resume" : "Stop",
			action: state.stopped ? "resume" : "stop",
		},
		{ type: "normal", label: "Check for updates", action: "update" },
		{ type: "divider" },
		{ type: "normal", label: "Quit", action: "quit" },
	]);
}

async function runUpdateCheck(): Promise<Snapshot["update"]> {
	state.update = await checkForUpdate();
	pushSnapshot();
	return state.update;
}

tray.on("tray-clicked", (event) => {
	const action = (event as { data?: { action?: string } }).data?.action;
	switch (action) {
		case "show":
			mainWindow.show();
			mainWindow.focus();
			break;
		case "hide":
			mainWindow.hide();
			break;
		case "stop":
			setStopped({ stopped: true });
			break;
		case "resume":
			setStopped({ stopped: false });
			break;
		case "update":
			void runUpdateCheck();
			break;
		case "quit":
			Utils.quit();
			break;
	}
});

paintTray();

void localVersion().then((value) => {
	version = value;
	state.appVersion = value;
	paintTray();
	pushSnapshot();
});

installQuitVeto(Electrobun.events);

try {
	if (!GlobalShortcut.register(STOP_ACCELERATOR, () => setStopped({ stopped: true }))) {
		console.warn(`stop hotkey ${STOP_ACCELERATOR} is already taken`);
	}
} catch (error) {
	console.warn("global stop hotkey unavailable:", error);
}

watchForGame();
