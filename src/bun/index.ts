import { BrowserView, BrowserWindow, GlobalShortcut, Tray, Utils } from "electrobun/main";
import { guard } from "../shared/actions";
import type {
	ActionRequest,
	ActionResult,
	ShellRPC,
	StopRequest,
	ToggleRequest,
} from "../shared/rpc";
import type { QueueCard, Snapshot } from "../shared/viewmodel";
import { AuditLog } from "./audit";
import { notify } from "./notify";
import { SettingsStore } from "./settings";

// Escape is the in-window stop key (see stopKeydown in the view model); this
// accelerator covers the window when it is not focused.
const STOP_ACCELERATOR = "CommandOrControl+Shift+Escape";

const settings = new SettingsStore(Utils.paths.userData);
const audit = new AuditLog();

// Shell state. The watcher integration feeds these fields as the game is
// read; until then the shell renders the detached state.
const state = {
	attached: false,
	gameBuild: null as string | null,
	stampMismatch: false,
	act: null as number | null,
	tier: null as number | null,
	siege: false,
	craft: false,
	queue: [] as QueueCard[],
	stopped: false,
};

let lastQueueLength = 0;

function snapshot(): Snapshot {
	return {
		...state,
		log: [...audit.entries()],
		settings: settings.get(),
	};
}

function pushSnapshot(): void {
	const snap = snapshot();
	if (snap.queue.length > lastQueueLength && !mainWindow.isVisible()) {
		notify("d2-lite", "Something needs you in D2 Survivors.");
	}
	lastQueueLength = snap.queue.length;
	rpc.send.snapshot(snap);
}

async function runAction(action: ActionRequest): Promise<ActionResult> {
	if (state.stopped) return { ok: false, error: "stop latch is set" };
	try {
		guard(action);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		audit.record({ at: Date.now(), action: `${action.kind}:${action.name}`, result: "refused" });
		pushSnapshot();
		return { ok: false, error: message };
	}
	// The game driver lands with the watcher integration. The shell never
	// pretends an action happened before it is wired.
	audit.record({
		at: Date.now(),
		action: `${action.kind}:${action.name}`,
		result: "no game link",
	});
	pushSnapshot();
	return { ok: false, error: "game link is not available" };
}

function setToggle({ toggle, value }: ToggleRequest): ActionResult {
	if (toggle === "alwaysOnTop") {
		settings.update({ alwaysOnTop: value });
		mainWindow.setAlwaysOnTop(value);
	} else {
		settings.update({ toggles: { ...settings.get().toggles, [toggle]: value } });
	}
	pushSnapshot();
	return { ok: true };
}

function setStopped({ stopped }: StopRequest): ActionResult {
	state.stopped = stopped;
	pushSnapshot();
	return { ok: true };
}

const rpc = BrowserView.defineRPC<ShellRPC>({
	handlers: {
		requests: {
			getSnapshot: () => snapshot(),
			runAction: (action) => runAction(action),
			setToggle: (request) => setToggle(request),
			setAdvancePolicy: ({ policy }) => {
				settings.update({ advancePolicy: policy });
				pushSnapshot();
				return { ok: true };
			},
			setStopped: (request) => setStopped(request),
		},
		messages: {},
	},
});

const mainWindow = new BrowserWindow({
	title: "d2s-helper",
	url: "views://mainview/index.html",
	frame: {
		width: 320,
		height: 300,
		x: 80,
		y: 80,
	},
	rpc,
});

mainWindow.setAlwaysOnTop(settings.get().alwaysOnTop);

// Tray: the out-of-window path to show, hide, stop and quit.

const tray = new Tray({ title: "d2-lite", image: "views://assets/tray.png" });

function paintTray(): void {
	tray.setMenu([
		{ type: "normal", label: "Show", action: "show" },
		{ type: "normal", label: "Hide", action: "hide" },
		{
			type: "normal",
			label: state.stopped ? "Resume" : "Stop",
			action: state.stopped ? "resume" : "stop",
		},
		{ type: "divider" },
		{ type: "normal", label: "Quit", action: "quit" },
	]);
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
			paintTray();
			break;
		case "resume":
			setStopped({ stopped: false });
			paintTray();
			break;
		case "quit":
			Utils.quit();
			break;
	}
});

paintTray();

try {
	if (!GlobalShortcut.register(STOP_ACCELERATOR, () => setStopped({ stopped: true }))) {
		console.warn(`stop hotkey ${STOP_ACCELERATOR} is already taken`);
	}
} catch (error) {
	console.warn("global stop hotkey unavailable:", error);
}
