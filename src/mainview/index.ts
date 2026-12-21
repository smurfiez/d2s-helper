import { Electroview } from "electrobun/view";
import type {
	ActionRequest,
	ActionResult,
	AdvancePolicy,
	ShellRPC,
	Toggle,
	ToggleRequest,
} from "../shared/rpc";
import {
	armWhile,
	queueOrder,
	roman,
	stopKeydown,
	type QueueCard,
	type Snapshot,
	type WindowMode,
} from "../shared/viewmodel";
import { CRAFT_BASES_BY_CLASS } from "../shared/craftplan";
import { mountCraftCard } from "./cards/craft";
import { createForgeCard } from "./cards/forge";
import { mountInventoryCard } from "./cards/inventory";
import { renderLevelUpCard } from "./cards/levelup";
import { renderSiegeBoonCard, renderSiegeControls, renderSiegeDoorCard } from "./cards/siege";

const byId = <T extends HTMLElement>(id: string): T => {
	const node = document.getElementById(id);
	if (!node) throw new Error(`missing #${id}`);
	return node as T;
};

const pill = byId<HTMLSpanElement>("pill");
const pillText = byId<HTMLSpanElement>("pill-text");
const launchBtn = byId<HTMLButtonElement>("launch");
const relaunchBtn = byId<HTMLButtonElement>("relaunch");
const saveExitBtn = byId<HTMLButtonElement>("save-exit");
const updateChip = byId<HTMLSpanElement>("update");
const updateText = byId<HTMLSpanElement>("update-text");
const pinBtn = byId<HTMLButtonElement>("pin");
const compactBtn = byId<HTMLButtonElement>("compact");
const queueEl = byId<HTMLElement>("queue");
const nav = byId<HTMLElement>("nav");
const stopBtn = byId<HTMLButtonElement>("stop");
const buildStamp = byId<HTMLElement>("build-stamp");
const appVersion = byId<HTMLElement>("app-version");
const updateStatus = byId<HTMLElement>("update-status");
const checkUpdatesBtn = byId<HTMLButtonElement>("check-updates");
const quitGameBtn = byId<HTMLButtonElement>("quit-game");
const forgeMount = byId<HTMLElement>("forge-mount");
const craftMount = byId<HTMLElement>("craft-mount");
const siegeMount = byId<HTMLElement>("siege-mount");
const bagMount = byId<HTMLElement>("bag-mount");

const TOGGLE_LABEL: Record<Toggle, string> = {
	advance: "Advance tiers",
	siegeAuto: "Siege auto-pick",
	craftQueue: "Craft queue",
	levelUpNotify: "Level-up notify",
};

const pages = document.querySelectorAll<HTMLElement>(".page");
const navButtons = nav.querySelectorAll<HTMLButtonElement>("button[data-page]");

let current: Snapshot | null = null;
let stopped = false;
let activePage = "now";
let windowMode: WindowMode = "expanded";
let siegeKey = "";
let flashMessage: string | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;

const rpc = Electroview.defineRPC<ShellRPC>({
	handlers: {
		requests: {},
		messages: {
			snapshot: (snapshot) => render(snapshot),
		},
	},
});
new Electroview({ rpc });

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	cls?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text !== undefined) node.textContent = text;
	return node;
}

function unwrap<T>(result: ActionResult): T {
	if (!result.ok) throw new Error(result.error);
	return result.result as T;
}

function render(snapshot: Snapshot): void {
	current = snapshot;
	stopped = snapshot.stopped;
	document.body.classList.toggle("stopped", stopped);
	stopBtn.setAttribute("aria-pressed", String(stopped));
	stopBtn.title = stopped ? "Release the stop latch" : "Latch the watcher";
	pinBtn.setAttribute("aria-pressed", String(snapshot.settings.alwaysOnTop));

	const attachFailed = !snapshot.attached && snapshot.attachError !== null;
	pill.classList.toggle("is-live", snapshot.attached && !stopped);
	pill.classList.toggle("is-stopped", stopped);
	pill.classList.toggle("is-error", attachFailed || flashMessage !== null);
	pill.title = attachFailed ? (snapshot.attachError ?? "") : "";
	pillText.textContent =
		flashMessage ??
		(stopped
			? "Stopped"
			: snapshot.attached
				? `Connected · ${roman(snapshot.act)}·${snapshot.tier ?? "?"}`
				: attachFailed
					? "Attach failed"
					: "Not connected");
	// Launch only when nothing answers on the CDP port. Relaunch when attached,
	// or when a running game keeps refusing to attach (the way out).
	launchBtn.hidden = snapshot.attached || snapshot.gameRunning;
	relaunchBtn.hidden = !snapshot.attached && !attachFailed;
	// Save & Exit only means something while attached.
	saveExitBtn.disabled = !snapshot.attached;
	if (!snapshot.attached) disarmSaveExit();

	document.querySelectorAll<HTMLButtonElement>("button[data-policy]").forEach((button) => {
		button.setAttribute(
			"aria-pressed",
			String(button.dataset["policy"] === snapshot.settings.advancePolicy),
		);
	});
	document.querySelectorAll<HTMLButtonElement>("button[data-toggle]").forEach((button) => {
		const toggle = button.dataset["toggle"] as Toggle;
		const on = snapshot.settings.toggles[toggle];
		button.setAttribute("aria-pressed", String(on));
		button.textContent = `${TOGGLE_LABEL[toggle]} · ${on ? "on" : "off"}`;
	});
	const doors = snapshot.settings.siegePrefs.doors;
	document.querySelectorAll<HTMLInputElement>("input[data-door]").forEach((box) => {
		const door = box.dataset["door"] as "cow" | "thief";
		box.checked = doors.includes(door);
		// The last selected door cannot be unchecked.
		box.disabled = doors.length === 1 && doors[0] === door;
	});

	if (snapshot.update?.available) {
		updateChip.hidden = false;
		updateText.textContent = snapshot.update.version
			? `Update ${snapshot.update.version}`
			: "Update available";
		updateChip.title = "An update is available";
	} else {
		updateChip.hidden = true;
	}
	updateStatus.textContent = snapshot.update
		? snapshot.update.available
			? `Update ${snapshot.update.version ?? ""} available`.trim()
			: "Up to date"
		: "Not checked yet.";

	buildStamp.textContent = snapshot.stampMismatch
		? `${snapshot.gameBuild ?? "fixtures"} · stamp mismatch`
		: (snapshot.gameBuild ?? "fixtures -");
	appVersion.textContent = `d2-lite ${snapshot.appVersion ?? "dev"}`;

	renderQueue(snapshot.queue);
	renderLog(snapshot.log);
	if (activePage === "siege") renderSiege(snapshot);
}

function flash(text: string): void {
	flashMessage = text;
	pillText.textContent = text;
	pill.classList.add("is-error");
	if (flashTimer) clearTimeout(flashTimer);
	flashTimer = setTimeout(() => {
		flashMessage = null;
		pill.classList.remove("is-error");
		if (current) render(current);
	}, 2500);
}

// -- queue ------------------------------------------------------------------

function entry(
	index: number | null,
	name: string,
	text: string,
	action?: { label: string; run: () => void },
): HTMLElement {
	const wrap = el("div", "entry");
	const line = el("div", "row");
	if (index !== null) line.append(el("span", "idx", String(index).padStart(2, "0")));
	line.append(el("span", "name", name));
	if (action) {
		const button = el("button", "act", action.label);
		button.type = "button";
		button.addEventListener("click", action.run);
		line.append(button);
	}
	wrap.append(line);
	if (text) wrap.append(el("p", "card-text", text));
	return wrap;
}

function summary(value: unknown): { name: string; text: string } {
	if (typeof value === "string") return { name: value, text: "" };
	if (value && typeof value === "object") {
		const rec = value as Record<string, unknown>;
		const pick = (keys: string[]) =>
			keys.map((key) => rec[key]).find((v): v is string => typeof v === "string");
		return {
			name: pick(["name", "title", "label"]) ?? "card",
			text: pick(["text", "desc", "description"]) ?? "",
		};
	}
	return { name: String(value), text: "" };
}

function card(kind: string, title: string): { root: HTMLElement; body: HTMLElement } {
	const root = el("section", "card");
	root.dataset["kind"] = kind;
	root.append(el("h2", undefined, title));
	const body = el("div", "card-body");
	root.append(body);
	return { root, body };
}

function renderCard(data: QueueCard): HTMLElement {
	switch (data.kind) {
		case "levelup":
			return renderLevelUpCard(data.cards, (action) => void act(action));
		case "siege-door":
			return renderSiegeDoorCard(data.doors, { act: (action) => void act(action) });
		case "siege-boon":
			return renderSiegeBoonCard(data.cards, { act: (action) => void act(action) });
		case "craft-offer": {
			const { root, body } = card("craft-offer", "Craft offer");
			for (const offer of data.cards) {
				const { name, text } = summary(offer);
				body.append(entry(null, name, text));
			}
			body.append(
				entry(null, "Plan the next pick", "", {
					label: "Craft",
					run: () => showPage("craft"),
				}),
			);
			return root;
		}
		case "tier-cleared": {
			const { root, body } = card("tier-cleared", "Tier cleared");
			for (const portal of data.portals) {
				body.append(
					entry(portal.index, portal.way, "", {
						label: "Enter",
						run: () => {
							void act({
								kind: "input",
								name: "pressPortal",
								args: { index: portal.index },
							});
						},
					}),
				);
			}
			return root;
		}
	}
}

function renderQueue(cards: QueueCard[]): void {
	queueEl.replaceChildren();
	const ordered = queueOrder(cards);
	if (ordered.length === 0) {
		queueEl.append(el("p", "empty", "Nothing needs you."));
		return;
	}
	for (const data of ordered) queueEl.append(renderCard(data));
}

function renderLog(log: Snapshot["log"]): void {
	if (log.length === 0) return;
	const list = el("ol", "log");
	for (const record of log.slice(-6)) {
		const line = el(
			"li",
			undefined,
			`${new Date(record.at).toLocaleTimeString()} ${record.action}`,
		);
		line.title = typeof record.result === "string" ? record.result : JSON.stringify(record.result);
		list.append(line);
	}
	queueEl.append(list);
}

// -- cards (hosts unchanged) --------------------------------------------------

const forgeCard = createForgeCard({
	items: async () =>
		unwrap(await rpc.request.runAction({ kind: "read", name: "forgeItems" })),
	state: async (id) =>
		unwrap(
			await rpc.request.runAction({ kind: "read", name: "forgeState", args: { id } }),
		),
	act: async (id, act) =>
		unwrap(
			await rpc.request.runAction({ kind: "game-api", name: "forge", args: { id, act } }),
		),
	target: async (id, keep) =>
		unwrap(
			await rpc.request.runAction({ kind: "game-api", name: "forge", args: { id, keep } }),
		),
	stopped: () => stopped,
	attached: () => current?.attached ?? false,
	sprite: async (name, base) =>
		rpc.request
			.itemSprite({ name, base })
			.then((answer) => answer.uri)
			.catch(() => null),
});

const inventoryCard = mountInventoryCard(bagMount, {
	read: async () => rpc.request.inventoryRead().catch(() => null),
	sort: async (container) => rpc.request.inventorySort({ container }).catch(() => null),
	undo: async () => rpc.request.inventoryUndo().catch(() => null),
	itemLines: async (id) => rpc.request.itemLines({ id }).catch(() => null),
	sprite: async (name, base) =>
		rpc.request
			.itemSprite({ name, base })
			.then((answer) => answer.uri)
			.catch(() => null),
	stopped: () => stopped,
});

const craftCard = mountCraftCard(craftMount, {
	view: async () => rpc.request.craftRead().catch(() => null),
	queue: () => current?.settings.craftQueue ?? [],
	saveQueue: async (queue) => {
		const result = await rpc.request.craftQueueSet({ queue });
		if (!result.ok) throw new Error(result.error);
	},
	act: async (step) =>
		rpc.request.craftAct({ step }).catch((error: unknown) => ({ ok: false as const, error: String(error) })),
	start: async () =>
		rpc.request.craftStart().catch((error: unknown) => ({ ok: false as const, error: String(error) })),
	collect: async () =>
		rpc.request
			.craftCollect()
			.catch((error: unknown) => ({ ok: false as const, error: String(error), item: null })),
	suggestions: async (cls, base) =>
		rpc.request.craftSuggestions({ cls, base }).catch(() => []),
	bases: (cls) => CRAFT_BASES_BY_CLASS[cls] ?? [],
	stopped: () => stopped,
});

forgeMount.append(forgeCard.root);

function renderSiege(snapshot: Snapshot): void {
	const key = `${snapshot.settings.toggles.siegeAuto}|${snapshot.settings.siegePrefs.doors.join(",")}`;
	if (key === siegeKey && siegeMount.childElementCount > 0) return;
	siegeKey = key;
	siegeMount.replaceChildren(
		renderSiegeControls(
			{
				siegeAuto: snapshot.settings.toggles.siegeAuto,
				doorPrefs: snapshot.settings.siegePrefs.doors,
			},
			{
				act: (action) => void act(action),
				toggleAuto: (on) => void setToggle("siegeAuto", on),
				setDoorPrefs: (doors) => void setSiegePrefs(doors),
			},
		),
	);
}

// -- pages ------------------------------------------------------------------

function showPage(name: string): void {
	activePage = name;
	pages.forEach((page) => {
		page.hidden = page.dataset["page"] !== name;
	});
	navButtons.forEach((button) => {
		button.setAttribute("aria-pressed", String(button.dataset["page"] === name));
	});
	if (name === "forge") forgeCard.open();
	if (name === "craft") craftCard.open();
	else craftCard.close();
	if (name === "bag") void inventoryCard.refresh();
	if (name === "siege" && current) renderSiege(current);
}

navButtons.forEach((button) => {
	button.addEventListener("click", () => showPage(button.dataset["page"] ?? "now"));
});

// -- dispatch ---------------------------------------------------------------

async function act(action: ActionRequest): Promise<void> {
	if (stopped) return;
	const result: ActionResult = await rpc.request
		.runAction(action)
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	if (!result.ok) flash(result.error);
}

async function setStopped(value: boolean): Promise<void> {
	stopped = value;
	document.body.classList.toggle("stopped", value);
	stopBtn.setAttribute("aria-pressed", String(value));
	const result: ActionResult = await rpc.request
		.setStopped({ stopped: value })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	if (!result.ok) flash(result.error);
}

async function setToggle(
	toggle: ToggleRequest["toggle"],
	value: boolean,
): Promise<void> {
	const result: ActionResult = await rpc.request
		.setToggle({ toggle, value })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	if (!result.ok) flash(result.error);
}

async function setAdvancePolicy(policy: AdvancePolicy): Promise<void> {
	const result: ActionResult = await rpc.request
		.setAdvancePolicy({ policy })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	if (!result.ok) flash(result.error);
}

async function setSiegePrefs(doors: ("cow" | "thief")[]): Promise<void> {
	const result: ActionResult = await rpc.request
		.setSiegePrefs({ doors })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	if (!result.ok) flash(result.error);
}

// -- controls ---------------------------------------------------------------

function paintWindowMode(): void {
	const compact = windowMode === "compact";
	document.body.classList.toggle("compact", compact);
	compactBtn.setAttribute("aria-pressed", String(compact));
	compactBtn.title = compact ? "Expand window" : "Compact window";
	compactBtn.setAttribute("aria-label", compact ? "Expand window" : "Compact window");
	compactBtn
		.querySelector("use")
		?.setAttribute("href", compact ? "#icon-expand" : "#icon-compact");
}

compactBtn.addEventListener("click", () => {
	windowMode = windowMode === "compact" ? "expanded" : "compact";
	paintWindowMode();
	void rpc.request.setWindowMode({ mode: windowMode }).catch(() => {});
});

pinBtn.addEventListener("click", () => {
	void setToggle("alwaysOnTop", !(current?.settings.alwaysOnTop ?? false));
});

launchBtn.addEventListener("click", async () => {
	launchBtn.disabled = true;
	launchBtn.textContent = "Launching…";
	const result: ActionResult = await rpc.request
		.launchGame(undefined, { maxRequestTime: 60_000 })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	launchBtn.disabled = false;
	launchBtn.textContent = "Launch game";
	if (!result.ok) flash(result.error);
	await refresh();
});

relaunchBtn.addEventListener("click", async () => {
	relaunchBtn.disabled = true;
	relaunchBtn.textContent = "Relaunching…";
	const result: ActionResult = await rpc.request
		.relaunchGame(undefined, { maxRequestTime: 60_000 })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	relaunchBtn.disabled = false;
	relaunchBtn.textContent = "Relaunch";
	if (!result.ok) flash(result.error);
	await refresh();
});

quitGameBtn.addEventListener("click", async () => {
	quitGameBtn.disabled = true;
	const result: ActionResult = await rpc.request
		.quitGame(undefined, { maxRequestTime: 60_000 })
		.catch((error: unknown) => ({ ok: false as const, error: String(error) }));
	quitGameBtn.disabled = false;
	if (!result.ok) flash(result.error);
	await refresh();
});

stopBtn.addEventListener("click", () => {
	void setStopped(!stopped);
});

// Save & Exit is destructive: the first press arms it for four seconds, the
// second one dispatches.
let saveArmed = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function disarmSaveExit(): void {
	saveArmed = false;
	saveExitBtn.textContent = "Save & Exit";
	saveExitBtn.setAttribute("aria-pressed", "false");
	if (saveTimer) {
		clearTimeout(saveTimer);
		saveTimer = undefined;
	}
}

saveExitBtn.addEventListener("click", () => {
	if (!saveArmed) {
		saveArmed = true;
		saveExitBtn.textContent = "Confirm save & exit";
		saveExitBtn.setAttribute("aria-pressed", "true");
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(disarmSaveExit, 4000);
		return;
	}
	disarmSaveExit();
	void act({ kind: "game-api", name: "saveAndExit" });
});

checkUpdatesBtn.addEventListener("click", async () => {
	checkUpdatesBtn.disabled = true;
	updateStatus.textContent = "Checking…";
	const result = await rpc.request.checkUpdates().catch(() => null);
	checkUpdatesBtn.disabled = false;
	updateStatus.textContent = result
		? result.available
			? `Update ${result.version ?? ""} available`.trim()
			: "Up to date"
		: "Check failed";
});

// Escape while focused latches instantly; the global shortcut (registered in
// bun) covers the window losing focus.
window.addEventListener("keydown", (event) => {
	if (!stopKeydown(event)) return;
	event.preventDefault();
	void setStopped(true);
});

document.querySelectorAll<HTMLButtonElement>("button[data-policy]").forEach((button) => {
	button.addEventListener("click", () => {
		void setAdvancePolicy(button.dataset["policy"] as AdvancePolicy);
	});
});

document.querySelectorAll<HTMLButtonElement>("button[data-toggle]").forEach((button) => {
	button.addEventListener("click", () => {
		const toggle = button.dataset["toggle"] as Toggle;
		void setToggle(toggle, !(current?.settings.toggles[toggle] ?? false));
	});
});

const doorBoxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-door]"));
doorBoxes.forEach((box) => {
	box.addEventListener("change", () => {
		const doors = doorBoxes
			.filter((input) => input.checked)
			.map((input) => input.dataset["door"] as "cow" | "thief");
		// Never leave the watcher with no door to chase.
		if (doors.length === 0) {
			box.checked = true;
			return;
		}
		void setSiegePrefs(doors);
	});
});

// -- snapshot polling -------------------------------------------------------

async function refresh(): Promise<void> {
	const snapshot = await rpc.request.getSnapshot().catch(() => null);
	if (snapshot) render(snapshot);
}

// Read the page once per tick: hidden disarms, visible re-arms, the latch wins.
setInterval(() => {
	if (armWhile(document.visibilityState === "visible", stopped)) void refresh();
}, 1000);

document.addEventListener("visibilitychange", () => {
	if (armWhile(document.visibilityState === "visible", stopped)) void refresh();
});

paintWindowMode();
showPage("now");
void refresh();
