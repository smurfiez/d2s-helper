// Town card: the home portal, the town portal and Save & Exit.
//
// Save & Exit is destructive, so it takes two presses: the first arms the
// button (and disarms itself after a few seconds), the second dispatches.
// Pure DOM: presses are reported through `act`.

export type TownAction =
	| { kind: "game-api"; name: "goHome"; args?: { via?: "home" | "town" } }
	| { kind: "game-api"; name: "saveAndExit" };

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

function actionButton(text: string, run: () => void): HTMLButtonElement {
	const button = el("button", "act", text);
	button.type = "button";
	button.addEventListener("click", run);
	return button;
}

export function renderTownCard(
	act: (action: TownAction) => void,
	opts: { confirmMs?: number } = {},
): HTMLElement {
	const root = el("section", "card");
	root.dataset["kind"] = "town";
	root.append(el("h2", undefined, "Town"));
	const body = el("div", "card-body");
	root.append(body);

	const travel = el("div", "row");
	travel.append(
		actionButton("Home portal", () =>
			act({ kind: "game-api", name: "goHome", args: { via: "home" } }),
		),
		actionButton("Return to town", () =>
			act({ kind: "game-api", name: "goHome", args: { via: "town" } }),
		),
	);
	body.append(travel);

	const save = actionButton("Save & Exit", () => {
		if (!armed) {
			armed = true;
			save.textContent = "Confirm Save & Exit";
			save.setAttribute("aria-pressed", "true");
			if (timer !== undefined) clearTimeout(timer);
			timer = setTimeout(disarm, opts.confirmMs ?? 4000);
			return;
		}
		disarm();
		act({ kind: "game-api", name: "saveAndExit" });
	});
	body.append(save);

	let armed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function disarm(): void {
		armed = false;
		save.textContent = "Save & Exit";
		save.setAttribute("aria-pressed", "false");
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	}

	return root;
}
