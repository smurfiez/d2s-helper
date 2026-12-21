// Level-up card: the three offered choices, each pressable.
//
// Pure DOM: the card renders what it is given and reports presses through
// `act`; it never reads the game. It is one of the field lane's cards, mounted
// by the shell's queue renderer.

export type LevelUpCardView = { index: number; name: string; text: string };

export type LevelUpAction = {
	kind: "game-api";
	name: "pickLevelUp";
	args: { index: number };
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

export function renderLevelUpCard(
	cards: LevelUpCardView[],
	act: (action: LevelUpAction) => void,
): HTMLElement {
	const { root, body } = card("levelup", "Level up");
	for (const choice of cards) {
		const entry = el("div", "entry");
		const row = el("div", "row");
		row.append(el("span", "idx", String(choice.index).padStart(2, "0")));
		row.append(el("span", "name", choice.name));
		const pick = el("button", "act", "Pick");
		pick.type = "button";
		pick.addEventListener("click", () =>
			act({ kind: "game-api", name: "pickLevelUp", args: { index: choice.index } }),
		);
		row.append(pick);
		entry.append(row);
		if (choice.text) entry.append(el("p", "card-text", choice.text));
		body.append(entry);
	}
	return root;
}
