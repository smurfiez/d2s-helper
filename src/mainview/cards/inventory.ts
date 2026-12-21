// The Inventory card: the real 10x4 backpack grid at 28 px cells with real
// footprints, the 8x4 charms grid, the stash tabs, equipped gear, tooltips
// from the game's own item lines, and the sort / undo buttons.
//
// Integration note for the shell: index.ts is shell-owned, so this module is
// mounted from there with mountInventoryCard(mount, host). The host supplies
// the RPC-backed reads and game acts; the card itself never reaches the game.
//
// Tile moves animate with FLIP (260 ms, 8 ms stagger) and never animate under
// the stop latch or prefers-reduced-motion.

import type { InventoryItem, InventorySnapshot, SortOutcome } from "../../bun/inventory";
import {
	CHARMS_GRID,
	INVENTORY_GRID,
	PERSONAL_TAB,
	SHARED_TABS,
	STASH_GRID,
	type GridSize,
} from "../../shared/sortplan";
import { itemIconSvg } from "../icons";

/** 28 px item cells - the one grid size the helper draws. */
const CELL = 28;
const FLIP_MS = 260;
const FLIP_STAGGER_MS = 8;
const STYLE_ID = "d2s-inventory-style";

export type InventoryHost = {
	/** Read the hero's containers; null when the game is not attached. */
	read: () => Promise<InventorySnapshot | null>;
	/** Sort one container through the game act; null when the shell refused. */
	sort: (container: string) => Promise<SortOutcome | null>;
	/** Undo the last sort. */
	undo: () => Promise<SortOutcome | null>;
	/** The game's own tooltip lines for one item. */
	itemLines: (id: string) => Promise<{ name: string; lines: string[] } | null>;
	/** The game's own item art for a name/base, as a data URI. */
	sprite?: (name: string | null, base: string | null) => Promise<string | null>;
	/** The stop latch: no action and no animation while set. */
	stopped: () => boolean;
};

export type InventoryCard = {
	root: HTMLElement;
	render: (snapshot: InventorySnapshot) => void;
	refresh: () => Promise<void>;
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

function prefersReducedMotion(): boolean {
	return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function ensureStyles(): void {
	if (document.getElementById(STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = STYLE_ID;
	style.textContent = `.inv-card { position: relative; }
.inv-block { display: flex; flex-direction: column; gap: 8px; }
.inv-head { display: flex; align-items: center; gap: 8px; }
.inv-label { flex: 1; color: var(--muted); font: 600 13px var(--sans); letter-spacing: 0; text-transform: none; }
.inv-grid { position: relative; flex: none; border: 1px solid var(--line); border-radius: 8px;
    background-color: var(--bg);
    background-image: linear-gradient(to right, var(--line) 1px, transparent 1px),
        linear-gradient(to bottom, var(--line) 1px, transparent 1px);
    background-size: var(--cell) var(--cell); }
.inv-tile { position: absolute; box-sizing: border-box; overflow: hidden; padding: 2px 3px;
    border: 1px solid var(--line); border-radius: 4px; background: var(--surface); color: var(--ink);
    font: 400 9px/1.1 var(--sans); cursor: default; display: flex; align-items: flex-start; gap: 2px; }
.inv-tile:hover { border-color: var(--accent); z-index: 2; }
.inv-tile .item-icon { flex: none; width: 14px; height: 14px; }
.inv-tile .item-sprite { width: 14px; height: 14px; }
.inv-tile[data-rarity="unique"] { border-color: var(--wait); }
.inv-tile[data-rarity="unique"] .item-icon { color: var(--wait); }
.inv-tile[data-rarity="set"] { border-color: var(--ok); }
.inv-tile[data-rarity="set"] .item-icon { color: var(--ok); }
.inv-tile[data-rarity="rare"] { border-color: var(--boon); }
.inv-tile[data-rarity="rare"] .item-icon { color: var(--boon); }
.inv-tile[data-rarity="magic"] { border-color: var(--info); }
.inv-tile[data-rarity="magic"] .item-icon { color: var(--info); }
.inv-tile-name { pointer-events: none; }
.inv-tabs { display: flex; flex-wrap: wrap; gap: 4px; }
.inv-tab { min-height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: 10px;
    background: var(--surface); color: var(--muted); font: 500 12px var(--sans); cursor: pointer; }
.inv-tab[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); border-color: #cfe0d7; }
.inv-card button:disabled { opacity: 0.45; cursor: default; }
.inv-held { margin: 0; padding: 6px 10px; border: 1px solid #ead9b8; border-radius: 8px;
    background: #fdf7ea; color: var(--wait); font: 500 12px var(--sans); }
.inv-status { margin: 0; color: var(--muted); font: 400 12px var(--sans); }
.inv-actions { display: flex; gap: 8px; }
.inv-actions .act { flex: 1; }
.inv-equipped { display: flex; flex-direction: column; gap: 2px; margin: 0; }
.inv-equip-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.inv-equip-row .item-icon { flex: none; width: 14px; height: 14px; color: var(--muted); }
.inv-equip-row .item-sprite { width: 14px; height: 14px; }
.inv-slot { flex: 0 0 72px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inv-equip-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inv-tooltip { position: absolute; z-index: 10; max-width: 240px; padding: 8px 10px;
    border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink);
    font: 400 12px/1.4 var(--sans); box-shadow: var(--shadow); pointer-events: none; }
.inv-tip-name { font-weight: 600; margin-bottom: 4px; }
.inv-tip-line { color: var(--muted); }
.inv-empty { font-size: 13px; color: var(--muted); }
`;
	document.head.append(style);
}

type Rect = { left: number; top: number };

/**
 * Mount the Inventory card into ``mount``.
 *
 * The host is the shell's RPC-backed surface; every game access (read, sort,
 * undo, tooltip) goes through it, and the card disables itself while the stop
 * latch is set.
 */
export function mountInventoryCard(mount: HTMLElement, host: InventoryHost): InventoryCard {
	ensureStyles();

	const root = el("section", "card inv-card");
	root.dataset["kind"] = "inventory";
	root.append(el("h2", undefined, "Inventory"));
	const body = el("div", "card-body");
	root.append(body);

	const held = el("p", "inv-held");
	held.hidden = true;
	const status = el("p", "inv-status");
	status.hidden = true;
	body.append(held, status);

	let busy = false;
	let last: InventorySnapshot | null = null;
	let activeTab: string = PERSONAL_TAB;
	let hoverToken = 0;

	const tooltip = el("div", "inv-tooltip");
	tooltip.hidden = true;
	root.append(tooltip);

	const sortButtons: HTMLButtonElement[] = [];

	type Block = { root: HTMLElement; grid: HTMLElement; sort: HTMLButtonElement };
	const gridBlock = (label: string, gridSize: GridSize, container: () => string): Block => {
		const block = el("div", "inv-block");
		const head = el("div", "inv-head");
		head.append(el("span", "inv-label", label));
		const sort = el("button", "act", "Sort");
		sort.type = "button";
		sort.addEventListener("click", () => void runSort([container()]));
		head.append(sort);
		sortButtons.push(sort);
		const grid = el("div", "inv-grid");
		grid.style.width = `${gridSize[0] * CELL}px`;
		grid.style.height = `${gridSize[1] * CELL}px`;
		block.append(head, grid);
		return { root: block, grid, sort };
	};

	const backpack = gridBlock("Backpack", INVENTORY_GRID, () => "inventory");
	const charms = gridBlock("Charms", CHARMS_GRID, () => "charms");
	const stash = gridBlock("Stash", STASH_GRID, () => activeTab);

	const tabButtons: HTMLButtonElement[] = [];
	const tabs = el("div", "inv-tabs");
	const tabEntries: [string, string][] = [
		["Bag", PERSONAL_TAB],
		...SHARED_TABS.map((tab, index): [string, string] => [String(index + 1), tab]),
	];
	for (const [label, tab] of tabEntries) {
		const button = el("button", "inv-tab", label);
		button.type = "button";
		button.dataset["tab"] = tab;
		button.addEventListener("click", () => {
			activeTab = tab;
			if (last) render(last);
			paintTabs();
		});
		tabs.append(button);
		tabButtons.push(button);
	}
	stash.root.insertBefore(tabs, stash.grid);

	const equippedBlock = el("div", "inv-block");
	const equippedHead = el("div", "inv-head");
	equippedHead.append(el("span", "inv-label", "Equipped"));
	const equippedList = el("div", "inv-equipped");
	equippedBlock.append(equippedHead, equippedList);

	const actions = el("div", "inv-actions");
	const sortAll = el("button", "act", "Sort all");
	sortAll.type = "button";
	sortAll.addEventListener("click", () => void runSort(["inventory", "charms", PERSONAL_TAB, ...SHARED_TABS]));
	const undoButton = el("button", "act", "Undo");
	undoButton.type = "button";
	undoButton.addEventListener("click", () => void runUndo());
	actions.append(sortAll, undoButton);

	body.append(backpack.root, charms.root, stash.root, equippedBlock, actions);

	function paintTabs(): void {
		for (const button of tabButtons) {
			button.setAttribute("aria-pressed", String(button.dataset["tab"] === activeTab));
		}
	}

	function paintControls(): void {
		const disabled = busy || host.stopped() || last?.cursor != null;
		for (const button of sortButtons) button.disabled = disabled;
		sortAll.disabled = disabled;
		undoButton.disabled = busy || host.stopped();
	}

	function showStatus(text: string): void {
		status.hidden = false;
		status.textContent = text;
	}

	function showTooltip(anchor: HTMLElement, title: string, lines: string[]): void {
		tooltip.replaceChildren(el("div", "inv-tip-name", title));
		if (lines.length === 0) tooltip.append(el("div", "inv-tip-line", "No tooltip."));
		for (const line of lines) tooltip.append(el("div", "inv-tip-line", line));
		tooltip.hidden = false;
		const rect = anchor.getBoundingClientRect();
		const card = root.getBoundingClientRect();
		const width = tooltip.offsetWidth || 220;
		const left = Math.max(0, Math.min(rect.left - card.left, card.width - width));
		tooltip.style.left = `${left}px`;
		tooltip.style.top = `${rect.bottom - card.top + 4}px`;
	}

	function hideTooltip(): void {
		tooltip.hidden = true;
	}

	function bindTooltip(node: HTMLElement, item: InventoryItem): void {
		node.addEventListener("mouseenter", () => {
			const token = ++hoverToken;
			void host
				.itemLines(item.id)
				.then((data) => {
					if (token !== hoverToken) return;
					showTooltip(node, data?.name || item.name, data?.lines ?? []);
				})
				.catch(() => {});
		});
		node.addEventListener("mouseleave", () => {
			hoverToken += 1;
			hideTooltip();
		});
	}

	function tileFor(item: InventoryItem): HTMLElement | null {
		if (item.x === null || item.y === null) return null;
		const tile = el("div", "inv-tile");
		tile.dataset["id"] = item.id;
		if (item.rarity) tile.dataset["rarity"] = item.rarity;
		tile.style.left = `${item.x * CELL}px`;
		tile.style.top = `${item.y * CELL}px`;
		tile.style.width = `${item.w * CELL}px`;
		tile.style.height = `${item.h * CELL}px`;
		tile.setAttribute("aria-label", item.name);
		const icon = itemIconSvg(item.base, item.type);
		tile.append(icon);
		swapInSprite(icon, item);
		tile.append(el("span", "inv-tile-name", item.w * item.h > 1 ? item.name : item.name.slice(0, 1)));
		bindTooltip(tile, item);
		return tile;
	}

	/** Replace a drawn glyph with the game's own art once it arrives. */
	function swapInSprite(icon: SVGElement, item: InventoryItem): void {
		if (!host.sprite) return;
		void host
			.sprite(item.name, item.base)
			.then((uri) => {
				if (!uri || !icon.isConnected) return;
				const img = el("img", "item-sprite");
				img.src = uri;
				img.alt = "";
				icon.replaceWith(img);
			})
			.catch(() => {});
	}

	function fillGrid(grid: HTMLElement, items: InventoryItem[]): void {
		grid.replaceChildren();
		for (const item of items) {
			const tile = tileFor(item);
			if (tile) grid.append(tile);
		}
	}

	function paintEquipped(equipped: Record<string, InventoryItem | null>): void {
		equippedList.replaceChildren();
		const entries = Object.entries(equipped).filter(
			(entry): entry is [string, InventoryItem] => entry[1] !== null,
		);
		if (entries.length === 0) {
			equippedList.append(el("div", "inv-empty", "Nothing equipped."));
			return;
		}
		for (const [slot, item] of entries) {
			const row = el("div", "inv-equip-row");
			row.append(el("span", "inv-slot", slot));
			const icon = itemIconSvg(item.base, item.type);
			row.append(icon);
			swapInSprite(icon, item);
			const name = el("span", "inv-equip-name", item.name);
			bindTooltip(name, item);
			row.append(name);
			equippedList.append(row);
		}
	}

	function capture(): Map<string, Rect> {
		const out = new Map<string, Rect>();
		root.querySelectorAll<HTMLElement>(".inv-tile").forEach((tile) => {
			const id = tile.dataset["id"];
			if (!id) return;
			const rect = tile.getBoundingClientRect();
			out.set(id, { left: rect.left, top: rect.top });
		});
		return out;
	}

	/** Play the move from each tile's old rect to its new one, staggered in DOM order. */
	function animate(before: Map<string, Rect>): void {
		if (prefersReducedMotion() || host.stopped()) return;
		let index = 0;
		root.querySelectorAll<HTMLElement>(".inv-tile").forEach((tile) => {
			const id = tile.dataset["id"];
			const prev = id ? before.get(id) : undefined;
			if (!prev) return;
			const next = tile.getBoundingClientRect();
			const dx = prev.left - next.left;
			const dy = prev.top - next.top;
			if (dx === 0 && dy === 0) return;
			tile.animate(
				[{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
				{
					duration: FLIP_MS,
					delay: index * FLIP_STAGGER_MS,
					easing: "ease-out",
				},
			);
			index += 1;
		});
	}

	function render(snapshot: InventorySnapshot): void {
		last = snapshot;
		const before = capture();
		held.hidden = snapshot.cursor === null;
		held.textContent = snapshot.cursor
			? `Held: ${snapshot.cursor.name} - put it down before sorting.`
			: "";
		fillGrid(backpack.grid, snapshot.containers.inventory);
		fillGrid(charms.grid, snapshot.containers.charms);
		fillGrid(stash.grid, snapshot.containers.stash[activeTab] ?? []);
		paintEquipped(snapshot.equipped);
		paintTabs();
		paintControls();
		animate(before);
	}

	async function refresh(): Promise<void> {
		const snapshot = await host.read().catch(() => null);
		if (snapshot) {
			status.hidden = true;
			render(snapshot);
		} else {
			showStatus("Not attached.");
		}
	}

	async function runSort(containers: string[]): Promise<void> {
		if (busy || host.stopped() || last?.cursor != null) return;
		busy = true;
		paintControls();
		try {
			let moved = 0;
			const errors: string[] = [];
			for (const container of containers) {
				if (host.stopped()) break;
				const outcome = await host.sort(container).catch(() => null);
				if (!outcome) continue;
				moved += outcome.moved;
				if (outcome.error) errors.push(`${container}: ${outcome.error}`);
			}
			await refresh();
			if (errors.length > 0) showStatus(errors.join(" · "));
			else showStatus(moved > 0 ? `${moved} moves` : "nothing to move");
		} finally {
			busy = false;
			paintControls();
		}
	}

	async function runUndo(): Promise<void> {
		if (busy || host.stopped()) return;
		busy = true;
		paintControls();
		try {
			const outcome = await host.undo().catch(() => null);
			await refresh();
			showStatus(outcome ? (outcome.error ?? `${outcome.moved} moves undone`) : "nothing to undo");
		} finally {
			busy = false;
			paintControls();
		}
	}

	paintTabs();
	paintControls();
	mount.append(root);
	void refresh();

	return { root, render, refresh };
}
