import { Electroview } from "electrobun/view";
import type {
	ActionRequest,
	ActionResult,
	AdvancePolicy,
	ShellRPC,
	ToggleRequest,
} from "../shared/rpc";
import {
	armWhile,
	formatState,
	queueOrder,
	stopKeydown,
	type QueueCard,
	type Snapshot,
} from "../shared/viewmodel";

const byId = <T extends HTMLElement>(id: string): T => {
	const node = document.getElementById(id);
	if (!node) throw new Error(`missing #${id}`);
	return node as T;
};

const lamp = byId<HTMLSpanElement>("lamp");
const stateText = byId<HTMLSpanElement>("state");
const buildText = byId<HTMLSpanElement>("build");
const queueEl = byId<HTMLElement>("queue");
const dock = byId<HTMLElement>("dock");
const stopBtn = byId<HTMLButtonElement>("stop");
const pinBtn = byId<HTMLButtonElement>("pin");
const compactBtn = byId<HTMLButtonElement>("compact");
const gates = byId<HTMLElement>("gates");

const COMPACT_KEY = "d2s.compact";

let current: Snapshot | null = null;
let stopped = false;
let compact = localStorage.getItem(COMPACT_KEY) !== "0";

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

function lampClass(snapshot: Snapshot): string {
	if (snapshot.stopped) return "stop";
	if (!snapshot.attached) return "off";
	if (snapshot.queue.length > 0) return "wait";
	if (snapshot.siege) return "portal";
	if (snapshot.craft) return "boon";
	return "ok";
}

function render(snapshot: Snapshot): void {
	current = snapshot;
	stopped = snapshot.stopped;
	document.body.classList.toggle("stopped", stopped);
	stopBtn.setAttribute("aria-pressed", String(stopped));
	stopBtn.title = stopped ? "Release the stop latch" : "Latch the watcher";
	pinBtn.setAttribute("aria-pressed", String(snapshot.settings.alwaysOnTop));
	for (const button of gates.querySelectorAll<HTMLButtonElement>("button[data-policy]")) {
		button.setAttribute(
			"aria-pressed",
			String(button.dataset["policy"] === snapshot.settings.advancePolicy),
		);
	}
	stateText.textContent = formatState(snapshot);
	buildText.textContent = snapshot.stampMismatch
		? `${snapshot.gameBuild ?? "fixtures"} · stamp mismatch`
		: (snapshot.gameBuild ?? "fixtures -");
	lamp.className = `lamp ${lampClass(snapshot)}`;
	renderQueue(snapshot.queue);
	renderLog(snapshot.log);
}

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
		case "levelup": {
			const { root, body } = card("levelup", "Level up");
			for (const pick of data.cards) {
				body.append(
					entry(pick.index, pick.name, pick.text, {
						label: "Pick",
						run: () => {
							void act({
								kind: "game-api",
								name: "pickLevelUp",
								args: { index: pick.index },
							});
						},
					}),
				);
			}
			return root;
		}
		case "siege-door": {
			const { root, body } = card("siege-door", "Siege door");
			for (const door of data.doors) {
				body.append(
					entry(door.index, door.flag === "cow" ? "Cow door" : "Thief door", ""),
				);
			}
			return root;
		}
		case "siege-boon": {
			const { root, body } = card("siege-boon", "Siege boon");
			for (const boonCard of data.cards) {
				const { name, text } = summary(boonCard);
				body.append(entry(null, name, text));
			}
			return root;
		}
		case "craft-offer": {
			const { root, body } = card("craft-offer", "Craft offer");
			for (const offer of data.cards) {
				const { name, text } = summary(offer);
				body.append(entry(null, name, text));
			}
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

let flashTimer: ReturnType<typeof setTimeout> | undefined;

function flash(message: string): void {
	stateText.textContent = message;
	if (flashTimer) clearTimeout(flashTimer);
	flashTimer = setTimeout(() => {
		if (current) stateText.textContent = formatState(current);
	}, 2500);
}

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

function paintCompact(): void {
	document.body.classList.toggle("compact", compact);
	compactBtn.textContent = compact ? "expand" : "compact";
	compactBtn.setAttribute("aria-pressed", String(compact));
}

compactBtn.addEventListener("click", () => {
	compact = !compact;
	localStorage.setItem(COMPACT_KEY, compact ? "1" : "0");
	paintCompact();
});

pinBtn.addEventListener("click", () => {
	void setToggle("alwaysOnTop", !(current?.settings.alwaysOnTop ?? false));
});

stopBtn.addEventListener("click", () => {
	void setStopped(!stopped);
});

// Escape while focused latches instantly; the global shortcut (registered in
// bun) covers the window losing focus.
window.addEventListener("keydown", (event) => {
	if (!stopKeydown(event)) return;
	event.preventDefault();
	void setStopped(true);
});

gates.querySelectorAll<HTMLButtonElement>("button[data-policy]").forEach((button) => {
	button.addEventListener("click", () => {
		void setAdvancePolicy(button.dataset["policy"] as AdvancePolicy);
	});
});

dock
	.querySelectorAll<HTMLButtonElement>("button[data-kind][data-name]")
	.forEach((button) => {
		button.addEventListener("click", () => {
			void act({
				kind: button.dataset["kind"] as ActionRequest["kind"],
				name: button.dataset["name"] ?? "",
			});
		});
	});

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

paintCompact();
void refresh();
