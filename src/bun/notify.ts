import { Utils } from "electrobun/main";

/**
 * Native desktop notification, used when a craft or chooser card needs the
 * player and the window is hidden. Never throws: a missing notification
 * service must not take the shell down.
 */
export function notify(title: string, body: string): void {
	try {
		Utils.showNotification({ title, body });
	} catch (error) {
		console.warn("notification failed:", error);
	}
}
