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
	style.textContent = `
/* The Inventory card, skinned as a Diablo II panel: etched stone, aged gold,
   square cells, rarity glints. Scoped to .inv-* so the rest of the Deck keeps
   its Linen look. */
@font-face { font-family: "Almendra"; font-style: normal; font-weight: 400;
    src: url("fonts/Almendra-Regular.woff2") format("woff2"); font-display: swap; }
@font-face { font-family: "Almendra"; font-style: normal; font-weight: 700;
    src: url("fonts/Almendra-Bold.woff2") format("woff2"); font-display: swap; }

.inv-card {
    --d2-gold: #c9a86a;
    --d2-gold-hi: #e6cd93;
    --d2-gold-dim: #6b5430;
    --d2-bone: #d8cbb0;
    --d2-ash: #9b8b6d;
    --d2-line: rgba(201, 168, 106, 0.22);
    --d2-display: "Almendra", "Optima", "Palatino Linotype", Palatino, Georgia, serif;
    position: relative;
    border: 1px solid #4d3c22;
    outline: 1px solid rgba(201, 168, 106, 0.14);
    outline-offset: -4px;
    background-color: #0d0a06;
    background-image:
        url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.85 0 0 0 0 0.72 0 0 0 0 0.45 0 0 0 0.055 0'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)'/%3E%3C/svg%3E"),
        radial-gradient(120% 90% at 50% -20%, #2b2214 0%, #161109 45%, #0b0805 100%);
    background-blend-mode: soft-light, normal;
    color: var(--d2-bone);
    box-shadow:
        inset 0 1px 0 rgba(230, 205, 147, 0.18),
        inset 0 0 0 1px #000,
        inset 0 0 48px rgba(0, 0, 0, 0.75),
        0 14px 32px rgba(0, 0, 0, 0.45);
}
#bag-mount .inv-card { border-radius: 0; }

.inv-titlebar { display: flex; align-items: center; gap: 10px;
    padding: 12px 16px 10px; border-bottom: 1px solid var(--d2-line); }
.inv-card .inv-titlebar h2 { flex: none; margin: 0; padding: 0; border: 0;
    color: var(--d2-gold); font: 700 17px/1.1 var(--d2-display);
    letter-spacing: 0.12em; text-transform: uppercase;
    text-shadow: 0 1px 0 #000, 0 0 14px rgba(201, 168, 106, 0.25); }
.inv-gold { margin-left: auto; display: inline-flex; align-items: center; gap: 6px;
    color: var(--d2-gold); font: 700 11px var(--d2-display);
    letter-spacing: 0.1em; text-transform: uppercase; text-shadow: 0 1px 0 #000; }
.inv-coin { width: 10px; height: 10px; border-radius: 50%;
    background: radial-gradient(circle at 35% 30%, #ffe9a8, #c9a86a 45%, #7a5c26 80%);
    box-shadow: 0 0 6px rgba(201, 168, 106, 0.5), inset 0 -1px 1px #5a3f14; }

.inv-card .card-body { gap: 16px; padding: 14px 16px 16px; }
.inv-row { display: flex; flex-wrap: wrap; gap: 16px 20px; align-items: flex-start; }
.inv-block { display: flex; flex-direction: column; gap: 6px; }
.inv-fit { width: max-content; }
.inv-side { flex: 1 1 340px; min-width: 260px; display: flex; flex-direction: column; gap: 12px; }

.inv-card .inv-head { display: flex; align-items: center; gap: 10px; }
.inv-card .inv-label { flex: 1; display: flex; align-items: center; gap: 8px;
    color: var(--d2-gold); font: 700 12px var(--d2-display);
    letter-spacing: 0.14em; text-transform: uppercase; text-shadow: 0 1px 0 #000; }
.inv-card .inv-label::after { content: ""; flex: 1; height: 1px;
    background: linear-gradient(to right, var(--d2-line), transparent); }

.inv-grid {
    position: relative;
    flex: none;
    border: 1px solid #45361f;
    border-radius: 0;
    background-color: #0a0805;
    background-image:
        linear-gradient(to right, rgba(201, 168, 106, 0.10) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(201, 168, 106, 0.10) 1px, transparent 1px),
        radial-gradient(100% 80% at 50% 0%, rgba(201, 168, 106, 0.07), transparent 70%);
    background-size: var(--cell) var(--cell), var(--cell) var(--cell), 100% 100%;
    box-shadow: inset 0 0 0 1px #000, inset 0 4px 18px rgba(0, 0, 0, 0.85);
}
.inv-grid::before {
    content: "";
    position: absolute;
    inset: -4px;
    pointer-events: none;
    background:
        radial-gradient(circle at 3px 3px, #a98a4d 0 1.5px, #4d3a1c 2px, transparent 2.5px),
        radial-gradient(circle at calc(100% - 3px) 3px, #a98a4d 0 1.5px, #4d3a1c 2px, transparent 2.5px),
        radial-gradient(circle at 3px calc(100% - 3px), #a98a4d 0 1.5px, #4d3a1c 2px, transparent 2.5px),
        radial-gradient(circle at calc(100% - 3px) calc(100% - 3px), #a98a4d 0 1.5px, #4d3a1c 2px, transparent 2.5px);
}

.inv-tile {
    position: absolute;
    box-sizing: border-box;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    border: 1px solid rgba(201, 168, 106, 0.25);
    border-radius: 0;
    background: linear-gradient(160deg, rgba(60, 48, 28, 0.55), rgba(22, 17, 10, 0.9) 55%);
    color: var(--d2-bone);
    font: 400 10px/1 var(--d2-display);
    cursor: default;
    box-shadow: inset 0 1px 0 rgba(255, 230, 170, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.6);
}
.inv-tile:hover { z-index: 2; border-color: var(--d2-gold);
    box-shadow: inset 0 0 12px rgba(201, 168, 106, 0.25), 0 0 8px rgba(201, 168, 106, 0.25); }
.inv-tile .item-icon,
.inv-tile .item-sprite { width: 100%; height: 100%; object-fit: contain; }

.inv-tile[data-rarity="unique"] { border-color: rgba(199, 179, 119, 0.6);
    background: linear-gradient(160deg, rgba(199, 179, 119, 0.20), rgba(22, 17, 10, 0.92) 60%); }
.inv-tile[data-rarity="set"] { border-color: rgba(74, 190, 74, 0.55);
    background: linear-gradient(160deg, rgba(74, 190, 74, 0.16), rgba(22, 17, 10, 0.92) 60%); }
.inv-tile[data-rarity="rare"] { border-color: rgba(230, 220, 100, 0.55);
    background: linear-gradient(160deg, rgba(230, 220, 100, 0.14), rgba(22, 17, 10, 0.92) 60%); }
.inv-tile[data-rarity="magic"] { border-color: rgba(139, 139, 255, 0.5);
    background: linear-gradient(160deg, rgba(80, 80, 190, 0.20), rgba(22, 17, 10, 0.92) 60%); }
.inv-tile[data-rarity="unique"] .item-icon { color: #c7b377; }
.inv-tile[data-rarity="set"] .item-icon { color: #4abe4a; }
.inv-tile[data-rarity="rare"] .item-icon { color: #e6dc64; }
.inv-tile[data-rarity="magic"] .item-icon { color: #8b8bff; }

.inv-tile-name {
    position: absolute;
    left: 2px;
    right: 2px;
    bottom: 1px;
    padding: 2px 3px 1px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: linear-gradient(transparent, rgba(6, 4, 2, 0.92) 40%);
    color: var(--d2-bone);
    font: 400 10px/1.15 var(--d2-display);
    text-shadow: 0 1px 0 #000;
    pointer-events: none;
}

.inv-tabs { display: flex; flex-wrap: wrap; gap: 3px; }
.inv-card .inv-tab {
    min-height: 26px;
    padding: 0 12px;
    border: 1px solid #4d3c22;
    border-radius: 0;
    background: linear-gradient(#221a10, #120d07);
    color: var(--d2-ash);
    font: 700 10px var(--d2-display);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    text-shadow: 0 1px 0 #000;
    box-shadow: inset 0 1px 0 rgba(255, 230, 170, 0.08);
}
.inv-card .inv-tab:hover { color: var(--d2-gold-hi); border-color: var(--d2-gold-dim); }
.inv-card .inv-tab[aria-pressed="true"] {
    border-color: #e0c184;
    background: linear-gradient(#d8b877, #a57f3f);
    color: #17110a;
    text-shadow: 0 -1px 0 rgba(255, 255, 255, 0.25);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 0 10px rgba(201, 168, 106, 0.25);
}

.inv-card .act {
    min-height: 26px;
    padding: 0 12px;
    border: 1px solid #5d4a29;
    border-radius: 0;
    background: linear-gradient(#2a2114, #14100a);
    color: var(--d2-gold);
    font: 700 10px var(--d2-display);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    text-shadow: 0 1px 0 #000;
    box-shadow: inset 0 1px 0 rgba(255, 230, 170, 0.15), 0 1px 2px rgba(0, 0, 0, 0.6);
}
.inv-card .act:hover:not(:disabled) {
    border-color: var(--d2-gold-hi);
    background: linear-gradient(#d8b877, #a57f3f);
    color: #17110a;
    text-shadow: 0 -1px 0 rgba(255, 255, 255, 0.3);
}
.inv-card button:disabled { opacity: 0.4; cursor: default; }
.inv-card button:focus-visible { outline: 1px solid var(--d2-gold-hi); outline-offset: 2px; }

.inv-held { margin: 0; padding: 7px 10px; border: 1px solid #7e1610; border-radius: 0;
    background: linear-gradient(#3a0d09, #1d0604); color: #e6b3a6;
    font: 700 11px var(--d2-display); letter-spacing: 0.06em; text-transform: uppercase;
    box-shadow: inset 0 1px 0 rgba(255, 120, 90, 0.2); }
.inv-status { margin: 0; color: var(--d2-ash); font: 400 12px var(--sans); }

.inv-actions { display: flex; gap: 6px; }
.inv-actions .act { flex: 1; min-height: 32px; font-size: 11px; }

.inv-equipped { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 4px; margin: 0; }
.inv-equip-row { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 5px 8px;
    border: 1px solid #2e2414; background: linear-gradient(#191309, #0f0b06);
    box-shadow: inset 0 1px 0 rgba(201, 168, 106, 0.07); }
.inv-equip-row .item-icon { flex: none; width: 16px; height: 16px; color: #8c7a55; }
.inv-equip-row .item-sprite { width: 16px; height: 16px; }
.inv-card .inv-slot { flex: 0 0 62px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: #8c7a55; font: 700 9px var(--d2-display); letter-spacing: 0.12em; text-transform: uppercase; }
.inv-equip-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 12px; color: var(--d2-bone); }

.inv-tooltip { position: absolute; z-index: 10; max-width: 300px; padding: 8px 10px;
    border: 1px solid var(--d2-gold-dim); border-radius: 0; background: rgba(7, 5, 3, 0.97);
    color: var(--d2-bone); font: 400 12px/1.5 var(--sans);
    box-shadow: 0 0 0 1px #000, 0 10px 24px rgba(0, 0, 0, 0.75), inset 0 0 26px rgba(201, 168, 106, 0.06);
    pointer-events: none; }
.inv-tip-name { margin-bottom: 5px; color: #e8e0cc;
    font: 700 14px/1.2 var(--d2-display); letter-spacing: 0.03em; text-shadow: 0 1px 0 #000; }
.inv-tooltip[data-rarity="unique"] .inv-tip-name { color: #c7b377; }
.inv-tooltip[data-rarity="set"] .inv-tip-name { color: #4abe4a; }
.inv-tooltip[data-rarity="rare"] .inv-tip-name { color: #e6dc64; }
.inv-tooltip[data-rarity="magic"] .inv-tip-name { color: #8b8bff; }
.inv-tooltip[data-rarity="rune"] .inv-tip-name,
.inv-tooltip[data-rarity="runeword"] .inv-tip-name { color: #ffa800; }
.inv-tip-line { color: #b9ac90; }

.inv-empty { color: var(--d2-ash); font: italic 12px var(--d2-display); }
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
	const titlebar = el("div", "inv-titlebar");
	titlebar.append(el("h2", undefined, "Inventory"));
	const goldText = document.createTextNode("");
	const gold = el("span", "inv-gold");
	gold.title = "Gold carried";
	gold.append(el("span", "inv-coin"), goldText);
	titlebar.append(gold);
	root.append(titlebar);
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
		const block = el("div", "inv-block inv-fit");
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

	const grids = el("div", "inv-row");
	grids.append(backpack.root, charms.root);
	const side = el("div", "inv-side");
	side.append(equippedBlock, actions);
	const lower = el("div", "inv-row");
	lower.append(stash.root, side);
	body.append(grids, lower);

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
					tooltip.dataset["rarity"] = item.rarity ?? "";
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
		if (item.w >= 2) tile.append(el("span", "inv-tile-name", item.name));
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
		goldText.textContent = snapshot.gold.toLocaleString();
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
