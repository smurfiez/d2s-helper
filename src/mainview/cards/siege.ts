// Siege cards: the stage doors, the open boon chooser, and the controls row
// (Normal / Infernal start, auto-pick, door preference order).
//
// Pure DOM: every control reports through the injected handlers; nothing here
// reads the game or decides for the player.

export type SiegeDoorFlag = "cow" | "thief";
export type SiegeBoonChoice = "pick" | "reroll" | "skip" | "banish";

export type SiegeAction =
	| { kind: "game-api"; name: "startSiege"; args: { infernal: boolean } }
	| { kind: "game-api"; name: "pickBoon"; args: { choice: SiegeBoonChoice } }
	| { kind: "input"; name: "clickExit"; args: { index: number } };

export type SiegeHandlers = {
	act: (action: SiegeAction) => void;
	toggleAuto?: (on: boolean) => void;
	setDoorPrefs?: (doors: SiegeDoorFlag[]) => void;
};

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

function card(kind: string, title: string): { root: HTMLElement; body: HTMLElement } {
	const root = el("section", "card");
	root.dataset["kind"] = kind;
	root.append(el("h2", undefined, title));
	const body = el("div", "card-body");
	root.append(body);
	return { root, body };
}

function label(flag: SiegeDoorFlag): string {
	return flag === "cow" ? "Cow door" : "Thief door";
}

/** The stage's doors as exit rows; taking one presses that exit. */
export function renderSiegeDoorCard(
	doors: { index: number; flag: SiegeDoorFlag }[],
	handlers: SiegeHandlers,
	lastDoor?: SiegeDoorFlag,
): HTMLElement {
	const { root, body } = card("siege-door", "Siege doors");
	for (const door of doors) {
		const row = el("div", "row");
		row.append(el("span", "idx", String(door.index).padStart(2, "0")));
		row.append(el("span", "name", label(door.flag)));
		const take = el("button", "act", door.flag === lastDoor ? "Again" : "Take");
		take.type = "button";
		take.addEventListener("click", () =>
			handlers.act({ kind: "input", name: "clickExit", args: { index: door.index } }),
		);
		row.append(take);
		body.append(row);
	}
	return root;
}

/** The open boon chooser: the three offers plus the spend buttons. */
export function renderSiegeBoonCard(cards: unknown[], handlers: SiegeHandlers): HTMLElement {
	const { root, body } = card("siege-boon", "Siege boon");
	cards.forEach((raw, index) => {
		const view = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
		const name =
			typeof view["title"] === "string"
				? view["title"]
				: typeof view["name"] === "string"
					? view["name"]
					: `Boon ${index + 1}`;
		const text = typeof view["text"] === "string" ? view["text"] : "";
		const entry = el("div", "entry");
		const row = el("div", "row");
		row.append(el("span", "idx", String(index).padStart(2, "0")));
		row.append(el("span", "name", name));
		entry.append(row);
		if (text) entry.append(el("p", "card-text", text));
		body.append(entry);
	});
	const buttons = el("div", "row");
	for (const [choice, text] of [
		["pick", "Pick"],
		["reroll", "Reroll"],
		["skip", "Skip"],
		["banish", "Banish"],
	] as const) {
		const button = el("button", "act", text);
		button.type = "button";
		button.addEventListener("click", () =>
			handlers.act({ kind: "game-api", name: "pickBoon", args: { choice } }),
		);
		buttons.append(button);
	}
	body.append(buttons);
	return root;
}

/** Start buttons, the auto-pick toggle and the door preference order. */
export function renderSiegeControls(
	settings: { siegeAuto: boolean; doorPrefs: SiegeDoorFlag[] },
	handlers: SiegeHandlers,
): HTMLElement {
	const { root, body } = card("siege-controls", "Siege");

	const start = el("div", "row");
	for (const [text, infernal] of [
		["Normal siege", false],
		["Infernal siege", true],
	] as const) {
		const button = el("button", "act", text);
		button.type = "button";
		button.addEventListener("click", () =>
			handlers.act({ kind: "game-api", name: "startSiege", args: { infernal } }),
		);
		start.append(button);
	}
	body.append(start);

	const auto = el("button", "act", settings.siegeAuto ? "Auto-pick on" : "Auto-pick off");
	auto.type = "button";
	auto.setAttribute("aria-pressed", String(settings.siegeAuto));
	auto.addEventListener("click", () => handlers.toggleAuto?.(!settings.siegeAuto));
	body.append(auto);

	const prefs = el("div", "row");
	for (const door of ["cow", "thief"] as const) {
		const on = settings.doorPrefs.includes(door);
		const button = el("button", "act", on ? `${label(door)} first` : label(door));
		button.type = "button";
		button.setAttribute("aria-pressed", String(on));
		button.addEventListener("click", () => {
			const next = on
				? settings.doorPrefs.filter((entry) => entry !== door)
				: [...settings.doorPrefs, door];
			handlers.setDoorPrefs?.(next.length > 0 ? next : [door]);
		});
		prefs.append(button);
	}
	body.append(prefs);
	return root;
}
