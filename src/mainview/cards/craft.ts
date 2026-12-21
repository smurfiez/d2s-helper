// The Craft card: the target queue on the left, the seed forecast and the
// seven-wave runway on the right.
//
// This module owns its DOM and its styles (injected once), so the shell only
// mounts `root` and wires the bridge to its RPC layer. It never talks to the
// game itself: every read and action goes through the host, and the stop
// latch is checked on every dispatch.
//
// Visual rules: 28 px rows, zero border radius, colors from the token table,
// sentence-case labels. A diverged forecast stops the spine with a red lamp
// and disables every pick - no spend.

import type {
	CraftActionResult,
	CraftActionStep,
	CraftQueueEntryView,
	CraftView,
} from "../../bun/craft";
import { seedFingerprint } from "../../shared/craftplan";

export type CraftCardHost = {
	/** The live craft view; null when the game is not attached. */
	view: () => Promise<CraftView | null>;
	/** The saved target queue. */
	queue: () => CraftQueueEntryView[];
	/** Persist the queue after an add, remove or reorder. */
	saveQueue: (queue: CraftQueueEntryView[]) => Promise<void>;
	/** One craft action (pick, reroll, raise, leave). */
	act: (step: CraftActionStep) => Promise<CraftActionResult>;
	/** Start a craft run from camp. */
	start: () => Promise<CraftActionResult>;
	/** Collect a won craft. */
	collect: () => Promise<{ ok: boolean; error: string | null; item: string | null }>;
	/** Candidate keep lines for a class/base. */
	suggestions: (cls: string, base: string | null) => Promise<string[]>;
	/** The class's craftable bases. */
	bases: (cls: string) => string[];
	/** The stop latch: no action and no animation while set. */
	stopped: () => boolean;
};

export type CraftCard = {
	root: HTMLElement;
	refresh: () => Promise<void>;
	open: () => void;
	close: () => void;
};

const STYLE_ID = "d2s-craft-style";
const MAX_KEEP = 6;
const RAISE_CONFIRM_MS = 3000;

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

function button(cls: string, text: string, label?: string): HTMLButtonElement {
	const node = el("button", cls, text);
	node.type = "button";
	if (label) node.setAttribute("aria-label", label);
	return node;
}

function ensureStyles(): void {
	if (document.getElementById(STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = STYLE_ID;
	style.textContent = `.craft-card { display: flex; flex-direction: column; min-height: 0; border: 1px solid var(--line);
  border-radius: 12px; background: var(--surface); color: var(--ink); overflow: hidden;
  font-family: var(--sans), system-ui, sans-serif; font-size: 14px; }
.craft-head { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 10px 14px;
  border-bottom: 1px solid var(--line); }
.craft-head h2 { margin: 0; font: 600 16px var(--sans), system-ui, sans-serif; letter-spacing: 0; text-transform: none; }
.craft-head-note { margin-left: auto; color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.craft-zones { display: grid; grid-template-columns: minmax(220px, 0.85fr) minmax(0, 1.15fr); min-height: 0; }
.craft-queue { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid var(--line); }
.craft-zone-label { display: flex; align-items: center; min-height: 36px; padding: 0 12px;
  border-bottom: 1px solid var(--line); color: var(--muted); font: 600 12px var(--sans), system-ui, sans-serif;
  letter-spacing: 0; text-transform: none; }
.craft-rows { display: flex; flex-direction: column; overflow-y: auto; }
.craft-rows::-webkit-scrollbar { width: 8px; }
.craft-rows::-webkit-scrollbar-thumb { background: var(--line); border-radius: 4px; }
.craft-row { position: relative; border-bottom: 1px solid var(--line); }
.craft-row-main { display: flex; flex-direction: column; gap: 3px; width: 100%; padding: 8px 12px;
  padding-right: 78px; border: 0; background: transparent; color: var(--ink); text-align: left;
  cursor: pointer; font-family: var(--sans), system-ui, sans-serif; }
.craft-row:hover { background: var(--surface-2); }
.craft-row.is-live, .craft-row.is-live:hover { background: var(--accent-soft); color: var(--accent); }
.craft-row.is-live .craft-row-main { color: var(--accent); }
.craft-row-top { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.craft-row-cls { flex: 0 0 auto; color: var(--muted); font: 500 11px var(--sans), system-ui, sans-serif;
  text-transform: none; }
.craft-row.is-live .craft-row-cls { color: var(--accent); }
.craft-row-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font: 600 13px var(--sans), system-ui, sans-serif; }
.craft-row-base { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.craft-row.is-live .craft-row-base { color: var(--accent); }
.craft-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.craft-chip { padding: 1px 5px; border: 1px solid var(--line); border-radius: 6px; color: var(--muted);
  font: 400 11px var(--sans), system-ui, sans-serif; }
.craft-row.is-live .craft-chip { border-color: #cfe0d7; color: var(--accent); }
.craft-row-tools { position: absolute; top: 6px; right: 6px; display: none; gap: 4px; }
.craft-row:hover .craft-row-tools, .craft-row:focus-within .craft-row-tools { display: flex; }
.craft-icon { display: grid; place-items: center; width: 32px; height: 32px; padding: 0;
  border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--muted);
  font: 500 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.craft-icon:hover { border-color: var(--accent); color: var(--accent); }
.craft-row.is-live .craft-icon { background: var(--surface); color: var(--accent); border-color: #cfe0d7; }
.craft-add { min-height: 36px; border: 0; border-top: 1px solid var(--line); background: var(--surface);
  color: var(--accent); font: 600 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.craft-add:hover { background: var(--accent-soft); }
.craft-form { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
  border-top: 1px solid var(--line); background: var(--bg); }
.craft-field { display: flex; flex-direction: column; gap: 4px; }
.craft-field span { color: var(--muted); font: 600 12px var(--sans), system-ui, sans-serif; text-transform: none; }
.craft-field input, .craft-field select { min-height: 32px; padding: 0 8px; border: 1px solid var(--line);
  border-radius: 10px; background: var(--surface); color: var(--ink);
  font: 400 13px var(--sans), system-ui, sans-serif; }
.craft-field input:focus, .craft-field select:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.craft-suggest { display: flex; flex-wrap: wrap; gap: 4px; max-height: 80px; overflow-y: auto; }
.craft-suggest button { min-height: 28px; padding: 0 8px; border: 1px solid var(--line);
  border-radius: 8px; background: var(--surface); color: var(--muted);
  font: 400 11px var(--sans), system-ui, sans-serif; cursor: pointer; }
.craft-suggest button:hover { color: var(--accent); border-color: var(--accent); }
.craft-form-actions { display: flex; gap: 8px; }
.craft-form-actions .craft-cell { flex: 1; }
.craft-runway { display: flex; flex-direction: column; min-width: 0; }
.craft-seed { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; padding: 8px 12px;
  border-bottom: 1px solid var(--line); color: var(--muted);
  font: 400 12px var(--sans), system-ui, sans-serif; }
.craft-seed b { color: var(--ink); font-weight: 600; font-family: var(--mono), monospace; }
.craft-planline { display: flex; align-items: baseline; gap: 6px; padding: 6px 12px;
  border-bottom: 1px solid var(--line); color: var(--muted);
  font: 400 12px var(--sans), system-ui, sans-serif; }
.craft-planline .is-optimal { color: var(--accent); font-weight: 600; }
.craft-planline .is-exhausted { color: var(--muted); }
.craft-spine { display: flex; flex-direction: column; gap: 4px; padding: 8px 12px; overflow-y: auto; }
.craft-spine::-webkit-scrollbar { width: 8px; }
.craft-spine::-webkit-scrollbar-thumb { background: var(--line); border-radius: 4px; }
.craft-station { position: relative; padding: 4px 0 4px 22px; color: var(--ink); }
.craft-station::before { content: ""; position: absolute; left: 6px; top: 0; bottom: 0;
  width: 1px; background: var(--line); }
.craft-station:first-child::before { top: 10px; }
.craft-station:last-child::before { bottom: calc(100% - 10px); }
.craft-station-head { display: flex; align-items: center; gap: 6px; min-height: 24px; padding: 0;
  border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer;
  font-family: var(--sans), system-ui, sans-serif; font-size: 13px; }
.craft-station-head:disabled { cursor: default; }
.craft-dot { position: absolute; left: 1px; top: 8px; z-index: 1; width: 10px; height: 10px;
  border: 1px solid var(--muted); border-radius: 50%; background: var(--surface); }
.craft-station.is-reached .craft-dot { border-color: var(--accent); background: var(--accent); }
.craft-station.is-predicted .craft-dot { border-color: var(--accent); background: var(--surface); }
.craft-station.is-live .craft-dot { border-color: var(--wait); background: var(--wait); }
.craft-station.is-diverged .craft-dot { border-color: var(--danger); background: var(--danger); }
.craft-station.is-diverged { color: var(--danger); }
.craft-station-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding-bottom: 4px; }
.craft-wave { flex: 0 0 auto; color: var(--muted); font: 500 11px var(--mono), monospace; }
.craft-station.is-live .craft-wave { color: var(--wait); }
.craft-tiles { display: flex; flex-wrap: wrap; gap: 4px; }
.craft-tile { max-width: 100%; padding: 1px 6px; border: 1px solid var(--line); border-radius: 6px;
  color: var(--muted); font: 400 11px/16px var(--sans), system-ui, sans-serif; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.craft-tile.is-pick { border-color: var(--accent); background: var(--accent); color: var(--accent-ink); }
.craft-tile.is-kept { border-bottom: 2px solid var(--ok); }
.craft-cardlist { display: flex; flex-direction: column; gap: 4px; margin: 4px 0; }
.craft-offer { display: flex; align-items: baseline; gap: 6px; width: 100%; min-height: 32px;
  padding: 2px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface);
  color: var(--ink); text-align: left; font: 400 12px var(--sans), system-ui, sans-serif; cursor: pointer; }
.craft-offer:hover:not(:disabled) { border-color: var(--accent); }
.craft-offer.is-pick { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.craft-offer:disabled { cursor: default; opacity: 0.7; }
.craft-offer-line { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; }
.craft-kept { text-decoration: underline; text-decoration-color: var(--ok); text-underline-offset: 2px; }
.craft-kept-mark { color: var(--ok); font-size: 10px; }
.craft-offer.is-pick .craft-kept-mark { color: var(--accent-ink); }
.craft-score { flex: 0 0 auto; color: var(--muted); font: 400 11px var(--mono), monospace; }
.craft-offer.is-pick .craft-score { color: var(--accent-ink); }
.craft-diverged { margin: 4px 0; color: var(--danger); font: 500 12px var(--sans), system-ui, sans-serif; }
.craft-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 8px 12px;
  border-top: 1px solid var(--line); }
.craft-cell { min-height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: 10px;
  background: var(--surface); color: var(--ink); font: 500 12px var(--sans), system-ui, sans-serif;
  cursor: pointer; }
.craft-cell:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.craft-cell.is-inverted { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.craft-cell.is-wide { grid-column: 1 / -1; }
.craft-cell.is-stop { border-color: var(--danger); color: var(--danger); }
.craft-cell:disabled { opacity: 0.4; cursor: default; }
.craft-ash { grid-column: 1 / -1; min-height: 32px; border: 0; border-radius: 10px;
  background: transparent; color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif;
  cursor: pointer; }
.craft-ash:hover { color: var(--ink); }
.craft-empty { padding: 16px 12px; color: var(--muted); font: 400 13px var(--sans), system-ui, sans-serif; }
.craft-live { margin: 0; padding: 4px 12px; color: var(--muted); font: 400 12px var(--sans), system-ui, sans-serif; }
.craft-live .ok { color: var(--ok); }
.craft-live .bad { color: var(--danger); }
body.stopped .craft-card button { pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  .craft-station.is-live .craft-station-body { animation: craft-expand 140ms ease-out; }
  .craft-station:not(.is-notreached) .craft-dot { animation: craft-lamp 100ms linear; }
}
@keyframes craft-expand { from { max-height: 0; opacity: 0; } to { max-height: 240px; opacity: 1; } }
@keyframes craft-lamp { from { background: var(--surface); } }
`;
	document.head.append(style);
}

type StationStatus = "reached" | "live" | "predicted" | "not reached" | "diverged";

const STATUS_WORD: Record<StationStatus, string> = {
	reached: "reached",
	live: "live",
	predicted: "predicted",
	"not reached": "not reached",
	diverged: "diverged",
};

function planLabel(label: string): string {
	return label.replace(/_/g, " ");
}

/**
 * Mount the Craft card into ``mount``.
 *
 * The host is the shell's RPC-backed surface; every game access (read, act,
 * start, collect) goes through it, and the card disables itself while the
 * stop latch is set.
 */
export function mountCraftCard(mount: HTMLElement, host: CraftCardHost): CraftCard {
	ensureStyles();

	const root = el("section", "craft-card");
	const head = el("div", "craft-head");
	const title = el("h2", undefined, "Craft");
	const headNote = el("span", "craft-head-note");
	head.append(title, headNote);

	const zones = el("div", "craft-zones");
	const queueZone = el("div", "craft-queue");
	const runwayZone = el("div", "craft-runway");
	const announce = el("p", "craft-live");
	announce.setAttribute("aria-live", "polite");
	zones.append(queueZone, runwayZone);
	root.append(head, zones, announce);
	mount.replaceChildren(root);

	let queue: CraftQueueEntryView[] = host.queue();
	let view: CraftView | null = null;
	let selectedId: string | null = queue[0]?.id ?? null;
	let formOpen = false;
	let formCls = queue[0]?.cls ?? "amazon";
	let formBase: string | null = queue[0]?.base ?? null;
	let formName = "";
	let formSearch = "";
	let formKeep: string[] = [];
	let suggestions: string[] = [];
	let raiseConfirmUntil: number | null = null;
	let confirmTimer: ReturnType<typeof setTimeout> | undefined;
	let busy = false;

	const latch = (): boolean => host.stopped();

	const say = (message: string): void => {
		announce.textContent = message;
	};

	const saveQueue = async (next: CraftQueueEntryView[]): Promise<void> => {
		queue = next;
		if (!queue.some((entry) => entry.id === selectedId)) selectedId = queue[0]?.id ?? null;
		try {
			await host.saveQueue(queue);
		} catch (error) {
			say(String(error));
		}
		await refresh();
	};

	const dispatch = async (step: CraftActionStep): Promise<void> => {
		if (latch() || busy) return;
		busy = true;
		try {
			const result = await host.act(step);
			if (!result.ok) say(result.error ?? "refused");
			raiseConfirmUntil = null;
		} finally {
			busy = false;
			await refresh();
		}
	};

	const dispatchStart = async (): Promise<void> => {
		if (latch() || busy) return;
		busy = true;
		try {
			const result = await host.start();
			if (!result.ok) say(result.error ?? "refused");
		} finally {
			busy = false;
			await refresh();
		}
	};

	const dispatchCollect = async (): Promise<void> => {
		if (latch() || busy) return;
		busy = true;
		try {
			const result = await host.collect();
			say(result.ok ? `collected ${result.item ?? "the craft"}` : (result.error ?? "refused"));
		} finally {
			busy = false;
			await refresh();
		}
	};

	const loadSuggestions = async (): Promise<void> => {
		suggestions = await host.suggestions(formCls, formBase);
	};

	// -- queue ---------------------------------------------------------------

	const renderQueue = (): void => {
		queueZone.replaceChildren();
		const label = el("div", "craft-zone-label", "Queue");
		queueZone.append(label);
		const rows = el("div", "craft-rows");
		const live = view?.entry ?? null;
		if (queue.length === 0) {
			rows.append(el("p", "craft-empty", "No targets saved."));
		}
		queue.forEach((entry, index) => {
			const row = el("div", `craft-row${entry.id === live?.id ? " is-live" : ""}`);
			const main = el("button", "craft-row-main");
			main.type = "button";
			main.setAttribute(
				"aria-label",
				`${entry.cls} ${entry.name}, ${entry.base ?? "any base"}`,
			);
			main.addEventListener("click", () => {
				selectedId = entry.id;
				paint();
			});
			const top = el("div", "craft-row-top");
			top.append(
				el("span", "craft-row-cls", entry.cls),
				el("span", "craft-row-name", entry.name),
			);
			const base = el("span", "craft-row-base", entry.base ?? "any base");
			const chips = el("div", "craft-chips");
			for (const keep of entry.keep) chips.append(el("span", "craft-chip", keep));
			main.append(top, base, chips);
			const tools = el("div", "craft-row-tools");
			const up = button("craft-icon", "↑", `move ${entry.cls} target up`);
			up.disabled = index === 0;
			up.addEventListener("click", (event) => {
				event.stopPropagation();
				const next = [...queue];
				[next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
				void saveQueue(next);
			});
			const down = button("craft-icon", "↓", `move ${entry.cls} target down`);
			down.disabled = index === queue.length - 1;
			down.addEventListener("click", (event) => {
				event.stopPropagation();
				const next = [...queue];
				[next[index + 1], next[index]] = [next[index]!, next[index + 1]!];
				void saveQueue(next);
			});
			const remove = button("craft-icon", "×", `remove ${entry.cls} target`);
			remove.addEventListener("click", (event) => {
				event.stopPropagation();
				void saveQueue(queue.filter((item) => item.id !== entry.id));
			});
			tools.append(up, down, remove);
			row.append(main, tools);
			rows.append(row);
		});
		queueZone.append(rows);

		if (!formOpen) {
			const add = button("craft-add", "+ add target");
			add.addEventListener("click", () => {
				formOpen = true;
				formName = "";
				formSearch = "";
				formKeep = [];
				void loadSuggestions().then(paint);
				paint();
			});
			queueZone.append(add);
			return;
		}

		const form = el("div", "craft-form");
		const clsField = el("label", "craft-field");
		clsField.append(el("span", undefined, "class"));
		const clsSelect = el("select");
		for (const cls of ["amazon", "sorceress", "necromancer", "paladin", "barbarian", "druid", "assassin", "warlock"]) {
			const option = el("option", undefined, cls);
			option.value = cls;
			option.selected = cls === formCls;
			clsSelect.append(option);
		}
		clsSelect.addEventListener("change", () => {
			formCls = clsSelect.value;
			formBase = null;
			formKeep = [];
			void loadSuggestions().then(paint);
			paint();
		});
		clsField.append(clsSelect);

		const baseField = el("label", "craft-field");
		baseField.append(el("span", undefined, "base"));
		const baseSelect = el("select");
		const any = el("option", undefined, "any base");
		any.value = "";
		any.selected = formBase === null;
		baseSelect.append(any);
		for (const base of host.bases(formCls)) {
			const option = el("option", undefined, base);
			option.value = base;
			option.selected = base === formBase;
			baseSelect.append(option);
		}
		baseSelect.addEventListener("change", () => {
			formBase = baseSelect.value || null;
			void loadSuggestions().then(paint);
			paint();
		});
		baseField.append(baseSelect);

		const nameField = el("label", "craft-field");
		nameField.append(el("span", undefined, "target name"));
		const nameInput = el("input");
		nameInput.value = formName;
		nameInput.placeholder = "Javazon · Titan's Revenge";
		nameInput.addEventListener("input", () => {
			formName = nameInput.value;
		});
		nameField.append(nameInput);

		const searchField = el("label", "craft-field");
		searchField.append(el("span", undefined, "keep line"));
		const searchInput = el("input");
		searchInput.value = formSearch;
		searchInput.placeholder = "search lines";
		searchInput.addEventListener("input", () => {
			formSearch = searchInput.value;
			paint();
			const again = root.querySelector<HTMLInputElement>(".craft-field input[placeholder='search lines']");
			again?.focus();
		});
		searchField.append(searchInput);

		const suggest = el("div", "craft-suggest");
		const needle = formSearch.trim().toLowerCase();
		for (const line of suggestions) {
			if (needle && !line.toLowerCase().includes(needle)) continue;
			if (formKeep.includes(line)) continue;
			const chip = button("craft-suggest", line);
			chip.addEventListener("click", () => {
				if (formKeep.length >= MAX_KEEP) return;
				formKeep.push(line);
				paint();
			});
			suggest.append(chip);
		}
		if (suggest.childElementCount === 0) {
			suggest.append(el("span", "craft-chip", suggestions.length ? "no match" : "no lines"));
		}

		const kept = el("div", "craft-chips");
		for (const keep of formKeep) {
			const chip = button("craft-chip", `${keep} ×`);
			chip.addEventListener("click", () => {
				formKeep = formKeep.filter((item) => item !== keep);
				paint();
			});
			kept.append(chip);
		}

		const formActions = el("div", "craft-form-actions");
		const save = button("craft-cell", "Save target");
		save.addEventListener("click", () => {
			const entry: CraftQueueEntryView = {
				id: crypto.randomUUID(),
				cls: formCls,
				name: formName.trim() || `${formCls} craft`,
				base: formBase,
				keep: [...formKeep],
			};
			formOpen = false;
			void saveQueue([...queue, entry]);
		});
		const cancel = button("craft-cell", "Cancel");
		cancel.addEventListener("click", () => {
			formOpen = false;
			paint();
		});
		formActions.append(save, cancel);
		form.append(clsField, baseField, nameField, searchField, suggest, kept, formActions);
		queueZone.append(form);
	};

	// -- runway --------------------------------------------------------------

	const renderRunway = (): void => {
		runwayZone.replaceChildren();
		runwayZone.append(el("div", "craft-zone-label", "Runway"));
		if (!view || !view.attached) {
			runwayZone.append(el("p", "craft-empty", "Not attached to the game."));
			return;
		}
		if (view.seed === null || !view.active) {
			runwayZone.append(el("p", "craft-empty", "No craft open"));
			const start = button("craft-cell is-wide", "Start");
			start.disabled = latch() || !view.entry;
			start.title = view.entry ? `Start ${view.entry.cls} craft` : "Add a target first";
			start.addEventListener("click", () => void dispatchStart());
			runwayZone.append(start);
			return;
		}

		const seedLine = el("div", "craft-seed");
		const seedText = el("b", "mono", seedFingerprint(view.seed));
		seedText.title = String(view.seed);
		seedLine.append(
			seedText,
			el("span", undefined, `· MF ${view.magicFind ?? 0}`),
			el("span", undefined, `· edition ${view.edition}`),
		);
		runwayZone.append(seedLine);

		if (!view.open) {
			runwayZone.append(
				el("p", "craft-empty", view.won ? "Craft finished" : "Between waves"),
			);
			const actions = el("div", "craft-actions");
			if (view.won) {
				const collect = button("craft-cell is-inverted is-wide", "Collect");
				collect.disabled = latch();
				collect.addEventListener("click", () => void dispatchCollect());
				actions.append(collect);
			}
			runwayZone.append(actions);
			return;
		}

		const plan = view.plan;
		const planLine = el("div", "craft-planline");
		if (plan) {
			const label = el(
				"span",
				plan.label === "PROVEN_OPTIMAL" ? "is-optimal" : plan.label === "BUDGET_EXHAUSTED" ? "is-exhausted" : "is-exhausted",
				planLabel(plan.label),
			);
			planLine.append(el("span", undefined, "plan"), label, el("span", undefined, `· score ${plan.score}`));
		} else {
			planLine.append(el("span", undefined, "plan -"));
		}
		runwayZone.append(planLine);

		const spine = el("div", "craft-spine");
		const liveWave = view.wave;
		const divergedAt = view.diverged ? view.divergedAt : null;
		const planByWave = new Map((plan?.waves ?? []).map((entry) => [entry.wave, entry]));
		for (let wave = 1; wave <= 7; wave++) {
			let status: StationStatus;
			if (divergedAt !== null && wave === divergedAt) status = "diverged";
			else if (divergedAt !== null && wave > divergedAt) status = "not reached";
			else if (wave < liveWave) status = "reached";
			else if (wave === liveWave && view.open) status = "live";
			else if (planByWave.has(wave)) status = "predicted";
			else status = "not reached";

			const station = el(
				"div",
				`craft-station is-${status === "not reached" ? "notreached" : status}`,
			);
			const headBtn = button("craft-station-head", "");
			headBtn.setAttribute("aria-label", `wave ${wave}, ${STATUS_WORD[status]}`);
			headBtn.disabled = status === "not reached" || status === "diverged";
			headBtn.append(el("span", "craft-dot"), el("span", "craft-wave", `W${wave}`));
			const body = el("div", "craft-station-body");

			const planWave = planByWave.get(wave);
			if (status === "reached" || status === "predicted") {
				const tiles = el("div", "craft-tiles");
				for (let i = 0; i < (planWave?.offer.length ?? 0); i++) {
					const card = planWave!.offer[i]!;
					tiles.append(
						el("span", `craft-tile${i === planWave!.pick ? " is-pick" : ""}`, card.line),
					);
				}
				if (tiles.childElementCount > 0) body.append(tiles);
				if (status === "reached" && planWave?.pick !== null && planWave) {
					const picked = el("div", "craft-tiles");
					picked.append(el("span", "craft-tile is-pick", planWave.lines[0] ?? planWave.line));
					body.append(picked);
				}
			} else if (status === "live") {
				const list = el("div", "craft-cardlist");
				const recommended = planWave?.pick ?? null;
				for (const card of view.cards) {
					const offer = button("craft-offer", "");
					if (card.index === recommended) offer.classList.add("is-pick");
					offer.disabled = latch() || view.diverged;
					const line = el("span", "craft-offer-line");
					card.lines.forEach((text, i) => {
						const kept = card.matches.find((match) =>
							text.toLowerCase().includes(match.keep.toLowerCase()),
						);
						const span = el("span", kept ? "craft-kept" : undefined, i === 0 ? text : ` · ${text}`);
						if (kept) {
							span.append(el("span", "craft-kept-mark", " ◆"));
							span.title = `kept: ${kept.keep} (${kept.value})`;
						}
						line.append(span);
					});
					offer.append(line);
					if (card.score > 0) offer.append(el("span", "craft-score", String(card.score)));
					offer.addEventListener("click", () => void dispatch({ kind: "pick", card: card.index }));
					list.append(offer);
				}
				if (view.cards.length === 0) list.append(el("span", "craft-chip", "no offer"));
				body.append(list);
			}
			if (status === "diverged") {
				body.append(el("div", "craft-diverged", "live offer diverged - stopped untouched"));
			}
			station.append(headBtn, body);
			spine.append(station);
		}
		runwayZone.append(spine);

		// Live status line under the spine.
		const liveLine = el("p", "craft-live");
		if (view.diverged) {
			liveLine.append(el("span", "bad", `live wave ${view.wave} · diverged`));
		} else {
			liveLine.append(el("span", "ok", `live wave ${view.wave} · predicted ✓`));
			if (view.reroll > 0) liveLine.append(el("span", undefined, ` · reroll ×${view.reroll}`));
		}
		runwayZone.append(liveLine);

		// Actions.
		const actions = el("div", "craft-actions");
		const planWave = planByWave.get(view.wave);
		const recommended = planWave?.pick !== null && planWave ? view.cards[planWave.pick] : null;
		const blocked = latch() || view.diverged;

		const pick = button(
			"craft-cell is-inverted is-wide",
			recommended ? `Pick ${recommended.lines[0] ?? recommended.line}` : "Pick",
		);
		pick.disabled = blocked || !recommended;
		pick.addEventListener("click", () => {
			if (recommended) void dispatch({ kind: "pick", card: recommended.index });
		});

		const reroll = button("craft-cell", "Reroll");
		reroll.disabled = blocked;
		reroll.addEventListener("click", () => void dispatch({ kind: "reroll" }));

		const raiseCount = planWave?.raise ?? 0;
		const confirming = raiseConfirmUntil !== null && Date.now() < raiseConfirmUntil;
		const raise = button(
			"craft-cell",
			confirming ? `Confirm raise (${raiseCount})` : `Raise (${raiseCount})`,
		);
		raise.disabled = blocked || raiseCount === 0 || !recommended;
		raise.addEventListener("click", () => {
			if (!recommended) return;
			if (!confirming) {
				raiseConfirmUntil = Date.now() + RAISE_CONFIRM_MS;
				say(`Raise spends ${raiseCount} essence${raiseCount === 1 ? "" : "s"} - press again to confirm`);
				if (confirmTimer) clearTimeout(confirmTimer);
				confirmTimer = setTimeout(() => {
					raiseConfirmUntil = null;
					paint();
				}, RAISE_CONFIRM_MS);
				paint();
				return;
			}
			raiseConfirmUntil = null;
			void dispatch({ kind: "raise", card: recommended.index });
		});

		const leave = button("craft-cell", "Leave");
		leave.disabled = blocked;
		leave.addEventListener("click", () => void dispatch({ kind: "leave" }));

		actions.append(pick, reroll, raise, leave);

		if (view.won) {
			const collect = button("craft-cell is-inverted is-wide", "Collect");
			collect.disabled = latch();
			collect.addEventListener("click", () => void dispatchCollect());
			actions.append(collect);
		}

		if (view.picks.length === 0 && view.open) {
			const abandon = button("craft-ash", "Abandon seed");
			abandon.title = "Leaving before the first pick is free - start again with the same seed";
			abandon.disabled = blocked;
			abandon.addEventListener("click", () => void dispatch({ kind: "leave" }));
			actions.append(abandon);
		}
		runwayZone.append(actions);
	};

	// -- paint ---------------------------------------------------------------

	const paint = (): void => {
		headNote.textContent = view?.cls ?? "";
		renderQueue();
		renderRunway();
	};

	const refresh = async (): Promise<void> => {
		queue = host.queue();
		view = await host.view().catch(() => null);
		if (view && view.entry) selectedId = view.entry.id;
		paint();
	};

	let poll: ReturnType<typeof setInterval> | undefined;
	const startPoll = (): void => {
		if (poll !== undefined) return;
		poll = setInterval(() => {
			if (latch() || formOpen) return;
			void refresh();
		}, 2000);
	};
	const stopPoll = (): void => {
		if (poll === undefined) return;
		clearInterval(poll);
		poll = undefined;
	};

	return {
		root,
		refresh,
		open: () => {
			void loadSuggestions().then(paint);
			startPoll();
			void refresh();
		},
		close: () => {
			stopPoll();
			clearTimeout(confirmTimer);
		},
	};
}
