// The Forge card: a shelf of forgeable items and a bench for the selected one.
//
// This module owns its DOM and its styles (injected once), so the shell only
// has to mount `root` and wire the bridge to its RPC layer. It never talks to
// the game itself: every read and action goes through the bridge, and the
// stop latch is checked on every dispatch.
//
// Layout follows the 28 px cell grid: square segmented filters, inverted
// selection, zero border radius, colors only from the token table.

import type { ForgeAct, ForgeItem, ForgePlace, ForgeResult, ForgeTargetResult } from "../../bun/forge";
import { estimateForge, suggestLines, type ForgeState } from "../../shared/forgeadvisor";
import { itemIconSvg } from "../icons";

export type ForgeCardBridge = {
	/** The shelf: every forgeable item in the save. */
	items: () => Promise<ForgeItem[]>;
	/** One item's anvil view. */
	state: (id: string) => Promise<ForgeState>;
	/** One guarded forge act. */
	act: (id: string, act: ForgeAct) => Promise<ForgeResult>;
	/** Temper toward the keep list (the Target button). */
	target?: (id: string, keep: string[]) => Promise<ForgeTargetResult>;
	/** The stop latch: while true nothing dispatches and nothing animates. */
	stopped: () => boolean;
	/** Whether the game handle is attached; omitted means always attached. */
	attached?: () => boolean;
	/** Re-attach (the Attach button in the not-attached state). */
	attach?: () => Promise<void> | void;
	/** Optional BiS scores per line key (or line text) for the keep suggestion. */
	bis?: Record<string, number>;
	/** The game's own item art for a name/base, as a data URI. */
	sprite?: (name: string | null, base: string | null) => Promise<string | null>;
};

export type ForgeCard = {
	root: HTMLElement;
	/** Reload the shelf and the selected item. */
	refresh: () => Promise<void>;
	/** Select one item by id. */
	select: (id: string) => Promise<void>;
	open: () => void;
	close: () => void;
};

type Filter = "all" | "worn" | "swap" | "merc" | "bag";

const FILTERS: { id: Filter; label: string; place?: ForgePlace }[] = [
	{ id: "all", label: "all" },
	{ id: "worn", label: "worn", place: "equipped" },
	{ id: "swap", label: "swap", place: "weapon-swap" },
	{ id: "merc", label: "merc", place: "merc" },
	{ id: "bag", label: "bag", place: "inventory" },
];

const PLACE_LABEL: Record<ForgePlace, string> = {
	inventory: "bag",
	equipped: "worn",
	"weapon-swap": "swap",
	merc: "merc",
};

const ESSENCE_CODES: Record<string, string> = {
	"Burning Essence of Terror": "BET",
	"Charged Essence of Hatred": "CEH",
	"Festering Essence of Destruction": "FED",
	"Larzuk's Essence": "LAR",
};

const RARITIES = new Set(["unique", "rare", "set", "magic", "common"]);

/** Short mono code for an essence chip: known stacks, else its first word. */
export function essenceCode(base: string): string {
	if (ESSENCE_CODES[base]) return ESSENCE_CODES[base];
	const first = base.replace(/['’]s\b.*$/, "").split(/\s+/)[0] ?? base;
	return first.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 5);
}

/** One-word place tag for the shelf. */
export function placeTag(place: ForgePlace): string {
	return PLACE_LABEL[place] ?? "bag";
}

function rarityOf(rarity: string | null): string {
	const key = (rarity ?? "").toLowerCase();
	return RARITIES.has(key) ? key : "common";
}

const STYLES = `.forge-card { display: flex; flex-direction: column; min-height: 0; border: 1px solid var(--line);
  border-radius: 12px; background: var(--surface); color: var(--ink); overflow: hidden;
  font-family: var(--sans), system-ui, sans-serif; font-size: 14px; }
.forge-head { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 10px 14px;
  border-bottom: 1px solid var(--line); }
.forge-head h2 { margin: 0; font: 600 16px var(--sans), system-ui, sans-serif; letter-spacing: 0; text-transform: none; }
.forge-head-note { margin-left: auto; color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.forge-grid { display: grid; grid-template-columns: minmax(180px, 240px) minmax(0, 1fr); min-height: 0; }
.forge-shelf { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid var(--line); }
.forge-filter { display: flex; gap: 6px; padding: 8px; border-bottom: 1px solid var(--line); }
.forge-filter button { flex: 1 1 0; min-height: 32px; padding: 0 6px; border: 1px solid var(--line);
  border-radius: 10px; background: var(--surface); color: var(--muted);
  font: 500 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.forge-filter button:last-child { border-right: 1px solid var(--line); }
.forge-filter button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent);
  border-color: #cfe0d7; font-weight: 600; }
.forge-items { max-height: 360px; overflow-y: auto; }
.forge-items::-webkit-scrollbar { width: 8px; }
.forge-items::-webkit-scrollbar-thumb { background: var(--line); border-radius: 4px; }
.forge-item { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px;
  padding: 4px 10px 4px 0; border: 0; border-bottom: 1px solid var(--line);
  background: transparent; color: var(--ink); text-align: left; cursor: pointer; font: inherit; }
.forge-item:hover { background: var(--surface-2); }
.forge-item.is-selected { background: var(--accent-soft); color: var(--accent); }
.forge-icon { display: grid; place-items: center; flex: 0 0 var(--cell); width: var(--cell);
  height: var(--cell); border-right: 1px solid var(--line); color: var(--muted); }
.forge-icon .item-icon { width: 16px; height: 16px; }
.forge-icon .item-sprite { width: 16px; height: 16px; }
.forge-icon.rarity-unique { color: var(--boon); }
.forge-icon.rarity-rare { color: var(--wait); }
.forge-icon.rarity-set { color: var(--ok); }
.forge-icon.rarity-magic { color: var(--info); }
.forge-item-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font: 400 13px var(--sans), system-ui, sans-serif; }
.forge-meter { display: flex; gap: 2px; flex: 0 0 auto; }
.forge-meter i { display: block; width: 4px; height: 10px; border-radius: 2px;
  background: var(--surface-2); border: 1px solid var(--line); }
.forge-meter i.is-on { background: var(--accent); border-color: var(--accent); }
.forge-item.is-selected .forge-meter i { border-color: #cfe0d7; }
.forge-item.is-selected .forge-meter i.is-on { background: var(--accent); border-color: var(--accent); }
.forge-place { flex: 0 0 auto; color: var(--muted); font: 400 11px var(--sans), system-ui, sans-serif; }
.forge-item.is-selected .forge-place { color: var(--accent); }
.forge-bench { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 14px;
  transition: opacity 120ms linear; }
.forge-bench.is-fading { opacity: 0; }
.forge-bench-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.forge-bench-head .forge-icon { border-right: 0; }
.forge-bench-title { min-width: 0; }
.forge-bench-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: 600 15px var(--sans), system-ui, sans-serif; }
.forge-bench-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.forge-cap { display: flex; align-items: center; gap: 2px; height: 12px; }
.forge-cap-cell { flex: 1 1 0; max-width: 10px; height: 10px; border-radius: 2px;
  background: var(--surface-2); border: 1px solid var(--line); }
.forge-cap-cell.is-on { background: var(--accent); border-color: var(--accent); }
.forge-cap-anvil { margin-left: 4px; color: var(--muted); font: 400 11px var(--sans), system-ui, sans-serif; }
.forge-cap-anvil.is-on { color: var(--accent); }
.forge-essences { display: flex; flex-wrap: wrap; gap: 4px; font: 400 11px var(--sans), system-ui, sans-serif; }
.forge-chip { padding: 2px 6px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--surface); color: var(--muted); }
.forge-chip.is-burning { color: var(--danger); border-color: #e7c9c4; }
.forge-lines { display: flex; flex-direction: column; }
.forge-line { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto auto; align-items: center;
  gap: 8px; min-height: 40px; border-bottom: 1px solid var(--line); }
.forge-keep { width: 18px; height: 18px; padding: 0; border: 1px solid var(--line); border-radius: 4px;
  background: var(--surface); cursor: pointer; }
.forge-keep.is-on { background: var(--accent); border-color: var(--accent); }
.forge-line-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: 400 13px var(--sans), system-ui, sans-serif; }
.forge-pips { display: flex; gap: 2px; }
.forge-pip { display: block; width: 5px; height: 12px; border-radius: 2px;
  background: var(--surface-2); border: 1px solid var(--line); }
.forge-pip.is-on { background: var(--accent); border-color: var(--accent); }
.forge-pip.is-cap { border-color: var(--muted); }
.forge-pip.is-new { animation: forge-flash 120ms steps(1) 1; }
@keyframes forge-flash { 0% { background: var(--wait); border-color: var(--wait); }
  100% { background: var(--accent); border-color: var(--accent); } }
.forge-stepper { display: flex; align-items: center; gap: 2px; }
.forge-step { min-width: 32px; height: 32px; padding: 0; border: 1px solid var(--line);
  border-radius: 10px; background: var(--surface); color: var(--ink);
  font: 500 14px var(--sans), system-ui, sans-serif; cursor: pointer; }
.forge-step:disabled { color: var(--muted); opacity: 0.4; cursor: default; }
.forge-target-n { min-width: 22px; text-align: center; font: 500 12px var(--mono), monospace; }
.forge-estimate { color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.forge-target { width: 100%; min-height: 36px; border: 1px solid var(--accent); border-radius: 10px;
  background: var(--accent); color: var(--accent-ink);
  font: 600 13px var(--sans), system-ui, sans-serif; cursor: pointer; }
.forge-target:disabled { border-color: var(--line); background: var(--surface-2);
  color: var(--muted); cursor: default; }
.forge-acts { display: flex; gap: 8px; }
.forge-acts button { position: relative; flex: 1 1 0; min-height: 32px; padding: 0 8px;
  border: 1px solid var(--line); border-radius: 10px; background: var(--surface);
  color: var(--ink); font: 600 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.forge-acts button:last-child { border-right: 1px solid var(--line); }
.forge-acts button:disabled { color: var(--muted); opacity: 0.45; border-color: var(--line);
  cursor: default; }
.forge-acts.destructive button.is-enabled { color: var(--danger); border-color: var(--danger); }
.forge-acts button.is-armed { color: var(--danger); border-color: var(--danger); }
.forge-acts button.is-armed::after { content: ""; position: absolute; left: 0; bottom: 0;
  height: 2px; border-radius: 0 0 10px 10px; background: var(--danger);
  animation: forge-drain 3s linear forwards; }
@keyframes forge-drain { from { width: 100%; } to { width: 0; } }
.forge-sep { height: 1px; background: var(--line); }
.forge-status { display: flex; align-items: center; gap: 6px; min-height: 20px;
  color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.forge-lamp { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
.forge-lamp.ok { background: var(--ok); }
.forge-lamp.wait { background: var(--wait); }
.forge-lamp.stop { background: var(--danger); }
.forge-progress { height: 2px; border-radius: 1px; overflow: hidden; }
.forge-progress.is-on { background: var(--line); }
.forge-progress.is-on::after { content: ""; display: block; width: 30%; height: 2px;
  background: var(--accent); animation: forge-run 1.1s linear infinite; }
@keyframes forge-run { from { transform: translateX(-100%); } to { transform: translateX(400%); } }
.forge-note { margin: 0; color: var(--muted); font: 400 13px var(--sans), system-ui, sans-serif; }
.forge-attach { min-height: 32px; padding: 0 14px; border: 1px solid var(--accent);
  border-radius: 10px; background: var(--accent); color: var(--accent-ink);
  font: 600 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.forge-card button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.forge-card.is-stopped .forge-progress.is-on::after { animation: none; }
@media (max-width: 520px) {
  .forge-grid { grid-template-columns: 1fr; }
  .forge-shelf { border-right: 0; border-bottom: 1px solid var(--line); }
}
`;

let stylesInjected = false;

function injectStyles(): void {
	if (stylesInjected) return;
	if (document.getElementById("forge-card-style")) {
		stylesInjected = true;
		return;
	}
	const style = document.createElement("style");
	style.id = "forge-card-style";
	style.textContent = STYLES;
	document.head.append(style);
	stylesInjected = true;
}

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

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Build the Forge card. The root is hidden until `open()`; the shell mounts
 * it somewhere stable and calls `refresh()` on its snapshot tick.
 */
export function createForgeCard(bridge: ForgeCardBridge): ForgeCard {
	injectStyles();

	let items: ForgeItem[] = [];
	let filter: Filter = "all";
	let selected: string | null = null;
	let view: ForgeState | null = null;
	let attached = bridge.attached?.() ?? true;
	let pending = false;
	let status = "";
	let armed: ForgeAct | null = null;
	let armTimer: ReturnType<typeof setTimeout> | undefined;
	let flash: { key: string; index: number } | null = null;
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	const keep = new Map<string, Set<string>>();
	const targets = new Map<string, Map<string, number>>();

	const root = el("section", "forge-card");
	root.hidden = true;
	const head = el("header", "forge-head");
	head.append(el("h2", undefined, "Forge"));
	const headNote = el("span", "forge-head-note");
	head.append(headNote);
	const grid = el("div", "forge-grid");
	const shelf = el("div", "forge-shelf");
	const filterRow = el("nav", "forge-filter");
	filterRow.setAttribute("aria-label", "Forge place");
	const itemList = el("div", "forge-items");
	itemList.setAttribute("role", "listbox");
	itemList.setAttribute("aria-label", "Forgeable items");
	shelf.append(filterRow, itemList);
	const bench = el("div", "forge-bench");
	bench.setAttribute("aria-live", "polite");
	grid.append(shelf, bench);
	root.append(head, grid);

	const stopped = (): boolean => bridge.stopped();
	const keepOf = (id: string): Set<string> => {
		let set = keep.get(id);
		if (!set) {
			set = new Set();
			keep.set(id, set);
		}
		return set;
	};
	const targetsOf = (id: string): Map<string, number> => {
		let map = targets.get(id);
		if (!map) {
			map = new Map();
			targets.set(id, map);
		}
		return map;
	};
	/** Keep lines plus any line with a positive temper target. */
	const effectiveKeep = (id: string): string[] => {
		const set = new Set(keepOf(id));
		for (const [key, n] of targetsOf(id)) if (n > 0) set.add(key);
		return [...set];
	};
	const selectedItem = (): ForgeItem | null =>
		selected ? (items.find((item) => item.id === selected) ?? null) : null;

	function disarm(): void {
		armed = null;
		if (armTimer) {
			clearTimeout(armTimer);
			armTimer = undefined;
		}
	}

	function arm(act: ForgeAct): void {
		armed = act;
		if (armTimer) clearTimeout(armTimer);
		armTimer = setTimeout(() => {
			armed = null;
			armTimer = undefined;
			paint();
		}, 3000);
		paint();
	}

	function setStatus(text: string): void {
		status = text;
	}

	async function readState(): Promise<void> {
		const id = selected;
		if (!id) {
			view = null;
			return;
		}
		try {
			const next = await bridge.state(id);
			if (!next.found) {
				view = null;
				selected = null;
				setStatus("item vanished");
				return;
			}
			view = next;
			if (!keep.has(id)) {
				keep.set(id, new Set(suggestLines(next, bridge.bis ?? {})));
			}
		} catch (error) {
			view = null;
			setStatus(message(error));
		}
	}

	async function refresh(): Promise<void> {
		attached = bridge.attached?.() ?? true;
		if (!attached) {
			items = [];
			view = null;
			paint();
			return;
		}
		try {
			items = await bridge.items();
		} catch (error) {
			items = [];
			setStatus(message(error));
		}
		if (selected && !items.some((item) => item.id === selected)) selected = null;
		if (!selected && items.length > 0) selected = items[0]?.id ?? null;
		await readState();
		paint();
	}

	async function select(id: string): Promise<void> {
		if (selected === id) return;
		selected = id;
		disarm();
		if (!stopped()) {
			bench.classList.add("is-fading");
			await wait(120);
		}
		await readState();
		paint();
		bench.classList.remove("is-fading");
	}

	function flashPip(key: string, index: number): void {
		if (stopped() || index < 0) return;
		if (flashTimer) clearTimeout(flashTimer);
		flash = { key, index };
		paint();
		flashTimer = setTimeout(() => {
			flash = null;
			paint();
		}, 120);
	}

	async function runAct(act: ForgeAct): Promise<void> {
		if (!selected || pending || stopped()) return;
		const id = selected;
		pending = true;
		setStatus(`${act}…`);
		paint();
		try {
			const result = await bridge.act(id, act);
			if (result.ok) {
				setStatus(result.outcome ?? "took");
				if (result.outcome === "took" && typeof result.line === "string") {
					const line = view?.lines.find((entry) => entry.key === result.line);
					flashPip(result.line, line ? line.tempers : -1);
				}
			} else {
				setStatus(result.error ?? "refused");
			}
		} catch (error) {
			setStatus(message(error));
		}
		pending = false;
		await readState();
		paint();
	}

	async function runTarget(): Promise<void> {
		if (!selected || pending || stopped() || !bridge.target) return;
		const id = selected;
		const keeps = effectiveKeep(id);
		if (keeps.length === 0) return;
		pending = true;
		setStatus("targeting…");
		paint();
		try {
			const result = await bridge.target(id, keeps);
			setStatus(result.lastOutcome ?? `targeted ${result.steps}`);
		} catch (error) {
			setStatus(message(error));
		}
		pending = false;
		await readState();
		paint();
	}

	type IconItem = { name: string; base: string | null; type: string | null; rarity: string | null };

	/**
	 * The 28 px item cell: the drawn category glyph at once, replaced by the
	 * game's own art when the (non-blocking) sprite request answers.
	 */
	function iconFor(item: IconItem | null): HTMLElement {
		const cell = el("span", `forge-icon rarity-${rarityOf(item?.rarity ?? null)}`);
		cell.setAttribute("aria-hidden", "true");
		cell.append(itemIconSvg(item?.base ?? null, item?.type ?? null));
		if (item && bridge.sprite) {
			void bridge
				.sprite(item.name, item.base)
				.then((uri) => {
					if (!uri) return;
					const img = el("img", "item-sprite");
					img.src = uri;
					img.alt = "";
					cell.replaceChildren(img);
				})
				.catch(() => {});
		}
		return cell;
	}

	function paintFilter(): void {
		filterRow.replaceChildren();
		for (const entry of FILTERS) {
			const button = el("button", undefined, entry.label);
			button.type = "button";
			button.setAttribute("aria-pressed", String(filter === entry.id));
			button.addEventListener("click", () => {
				filter = entry.id;
				paint();
			});
			filterRow.append(button);
		}
	}

	function visibleItems(): ForgeItem[] {
		const place = FILTERS.find((entry) => entry.id === filter)?.place;
		return place ? items.filter((item) => item.place === place) : items;
	}

	function paintShelf(): void {
		itemList.replaceChildren();
		const visible = visibleItems();
		if (!attached) {
			itemList.append(el("p", "forge-note", "Not attached."));
			return;
		}
		if (items.length === 0) {
			itemList.append(el("p", "forge-note", "No forgeable items in the save."));
			return;
		}
		if (visible.length === 0) {
			itemList.append(el("p", "forge-note", "No forgeable items in this place."));
			return;
		}
		for (const item of visible) {
			const row = el("button", "forge-item");
			row.type = "button";
			row.dataset["forgeId"] = item.id;
			row.dataset["forgeFocus"] = `item:${item.id}`;
			row.setAttribute("aria-pressed", String(item.id === selected));
			if (item.id === selected) row.classList.add("is-selected");
			row.append(iconFor(item));
			const name = el("span", "forge-item-name", item.name);
			name.title = item.name;
			row.append(name);
			const meter = el("span", "forge-meter");
			meter.setAttribute("aria-hidden", "true");
			const cap = item.id === selected && view ? view.cap : 0;
			const fill = cap > 0 ? Math.round((item.total / cap) * 4) : Math.min(item.total, 4);
			for (let i = 0; i < 4; i++) {
				const pip = el("i");
				if (i < Math.max(0, Math.min(4, fill))) pip.className = "is-on";
				meter.append(pip);
			}
			row.append(meter);
			row.append(el("span", "forge-place", placeTag(item.place)));
			row.addEventListener("click", () => {
				void select(item.id);
			});
			itemList.append(row);
		}
	}

	function capTrack(state: ForgeState): HTMLElement {
		const track = el("div", "forge-cap");
		track.setAttribute("role", "img");
		track.setAttribute("aria-label", `tempers ${state.tempers} of ${state.cap}`);
		const cells = Math.max(state.cap, 0);
		for (let i = 0; i < cells; i++) {
			const cell = el("span", "forge-cap-cell");
			if (i < state.tempers) cell.classList.add("is-on");
			track.append(cell);
		}
		const anvil = el("span", "forge-cap-anvil", "⚒");
		anvil.title = "Hellforge";
		if (state.hellforged) anvil.classList.add("is-on");
		track.append(anvil);
		return track;
	}

	function essenceRow(state: ForgeState): HTMLElement {
		const row = el("div", "forge-essences");
		for (const entry of state.essences) {
			const chip = el("span", "forge-chip", `${essenceCode(entry.base)} ${entry.count}`);
			chip.title = entry.base;
			if (entry.base.toLowerCase().includes("burning")) chip.classList.add("is-burning");
			row.append(chip);
		}
		return row;
	}

	function lineRow(state: ForgeState, index: number, line: ForgeState["lines"][number]): HTMLElement {
		const id = selected ?? "";
		const row = el("div", "forge-line");
		const kept = keepOf(id).has(line.key);
		const keepBtn = el("button", `forge-keep${kept ? " is-on" : ""}`);
		keepBtn.type = "button";
		keepBtn.dataset["forgeFocus"] = `keep:${line.key}`;
		keepBtn.setAttribute("aria-pressed", String(kept));
		keepBtn.setAttribute("aria-label", `Keep line ${index + 1}`);
		keepBtn.disabled = stopped() || pending;
		keepBtn.addEventListener("click", () => {
			const set = keepOf(id);
			if (set.has(line.key)) set.delete(line.key);
			else set.add(line.key);
			paint();
		});
		row.append(keepBtn);

		const text = el("span", "forge-line-text", line.value);
		text.title = line.value;
		row.append(text);

		const pips = el("span", "forge-pips");
		const cap = Math.max(state.cap, 1);
		for (let i = 0; i < cap; i++) {
			const pip = el("span", "forge-pip");
			if (i < line.tempers) pip.classList.add("is-on");
			if (i === cap - 1 && line.tempers < cap) pip.classList.add("is-cap");
			if (flash && flash.key === line.key && i === flash.index) pip.classList.add("is-new");
			pip.setAttribute("role", "img");
			pip.setAttribute("aria-label", `line ${index + 1}, temper ${i + 1} of ${cap}`);
			pips.append(pip);
		}
		row.append(pips);

		const stepper = el("span", "forge-stepper");
		const target = targetsOf(id).get(line.key) ?? 0;
		const step = (delta: number) => {
			const map = targetsOf(id);
			const next = Math.max(0, Math.min(state.cap, target + delta));
			if (next === 0) map.delete(line.key);
			else if (next >= line.tempers) map.set(line.key, next);
			paint();
		};
		const minus = el("button", "forge-step", "−");
		minus.type = "button";
		minus.dataset["forgeFocus"] = `step:${line.key}:-1`;
		minus.setAttribute("aria-label", "Decrease target");
		minus.disabled = stopped() || pending;
		minus.addEventListener("click", () => step(-1));
		const countEl = el("span", "forge-target-n", String(target));
		const plus = el("button", "forge-step", "+");
		plus.type = "button";
		plus.dataset["forgeFocus"] = `step:${line.key}:1`;
		plus.setAttribute("aria-label", "Increase target");
		plus.disabled = stopped() || pending;
		plus.addEventListener("click", () => step(1));
		stepper.append(minus, countEl, plus);
		row.append(stepper);
		return row;
	}

	function actionButton(
		act: ForgeAct,
		label: string,
		enabled: boolean,
		cost: number,
	): HTMLButtonElement {
		const confirmLabel = act === "hellforge" ? "Confirm Hellforge" : "Confirm clean";
		const button = el("button", undefined, armed === act ? confirmLabel : label);
		button.type = "button";
		button.dataset["forgeAct"] = act;
		button.dataset["forgeFocus"] = `act:${act}`;
		button.disabled = !enabled || pending || stopped();
		if (armed === act) button.classList.add("is-armed");
		if (enabled && !button.disabled) button.classList.add("is-enabled");
		button.title = cost > 0 ? `${cost} essence` : label;
		button.addEventListener("click", () => {
			if (stopped() || pending) return;
			if ((act === "clean" || act === "hellforge") && armed !== act) {
				arm(act);
				return;
			}
			disarm();
			void runAct(act);
		});
		return button;
	}

	function paintBench(): void {
		bench.replaceChildren();
		root.classList.toggle("is-stopped", stopped());
		headNote.textContent = pending ? "working" : attached ? "" : "detached";

		if (!attached) {
			bench.append(el("p", "forge-note", "Not attached to the game."));
			if (bridge.attach) {
				const attach = el("button", "forge-attach", "Attach");
				attach.type = "button";
				attach.addEventListener("click", () => {
					void Promise.resolve(bridge.attach?.()).then(() => refresh());
				});
				bench.append(attach);
			}
			return;
		}
		if (!view || !selected) {
			bench.append(
				el(
					"p",
					"forge-note",
					items.length === 0 ? "No forgeable items in the save." : "Select an item.",
				),
			);
			return;
		}
		const state = view;
		const item = selectedItem();
		const header = el("div", "forge-bench-head");
		header.append(iconFor(item ?? state.item ?? null));
		const title = el("div", "forge-bench-title");
		title.append(el("div", "forge-bench-name", item?.name ?? state.item?.name ?? ""));
		const sub = [
			item?.base ?? state.item?.base ?? "",
			item?.rarity ?? state.item?.rarity ?? "",
			item ? placeTag(item.place) : "",
		].filter(Boolean);
		title.append(el("div", "forge-bench-sub", sub.join(" · ")));
		header.append(title);
		bench.append(header);

		bench.append(capTrack(state));
		bench.append(essenceRow(state));

		const lines = el("div", "forge-lines");
		state.lines.forEach((line, index) => lines.append(lineRow(state, index, line)));
		bench.append(lines);

		const keeps = effectiveKeep(selected);
		const estimate = estimateForge(state, keeps);
		const estimateText: string[] = [];
		if (estimate.temperAttempts > 0) estimateText.push(`≈ ${estimate.temperAttempts} temper`);
		if (estimate.hellforgeReady) estimateText.push("Hellforge at cap");
		else if (state.cap > state.tempers) estimateText.push(`${state.cap - state.tempers} to cap`);
		else estimateText.push("at cap");
		bench.append(el("div", "forge-estimate", estimateText.join(" · ")));

		const target = el(
			"button",
			"forge-target",
			pending ? "Targeting…" : `Target (${keeps.length})`,
		);
		target.type = "button";
		target.disabled =
			!bridge.target || keeps.length === 0 || pending || stopped() || !state.actions.temper.open;
		target.addEventListener("click", () => {
			void runTarget();
		});
		bench.append(target);

		const acts = el("div", "forge-acts");
		acts.append(
			actionButton("temper", "Temper", state.actions.temper.open, state.actions.temper.cost),
			actionButton("undo", "Undo", state.actions.undo.open, state.actions.undo.cost),
			actionButton("upgrade", "Upgrade", state.actions.upgrade.open, state.actions.upgrade.cost),
		);
		bench.append(acts);
		bench.append(el("div", "forge-sep"));
		const destructive = el("div", "forge-acts destructive");
		destructive.append(
			actionButton("clean", "Clean", state.actions.clean.open, state.actions.clean.cost),
			actionButton(
				"hellforge",
				"Hellforge",
				state.actions.hellforge.open,
				state.actions.hellforge.cost,
			),
		);
		bench.append(destructive);

		const statusRow = el("div", "forge-status");
		const lampClass = pending
			? "wait"
			: /^(took|god|upgraded|undone|cleaned)$/.test(status)
				? "ok"
				: status && status !== "targeting…"
					? "stop"
					: "";
		statusRow.append(el("span", `forge-lamp ${lampClass}`.trim()));
		statusRow.append(el("span", undefined, status || "idle"));
		bench.append(statusRow);

		const progress = el("div", `forge-progress${pending ? " is-on" : ""}`);
		progress.setAttribute("aria-hidden", "true");
		bench.append(progress);
	}

	function paint(): void {
		const active = document.activeElement as HTMLElement | null;
		const focusKey =
			active && root.contains(active) ? (active.dataset["forgeFocus"] ?? null) : null;
		paintFilter();
		paintShelf();
		paintBench();
		if (focusKey) {
			const again = root.querySelector<HTMLElement>(
				`[data-forge-focus="${CSS.escape(focusKey)}"]`,
			);
			again?.focus({ preventScroll: true });
		}
	}

	return {
		root,
		refresh,
		select,
		open() {
			root.hidden = false;
			void refresh();
		},
		close() {
			root.hidden = true;
		},
	};
}
