import { BrowserWindow } from "electrobun/main";

// Compact strip by default; the shell expands it later.
const mainWindow = new BrowserWindow({
	title: "d2s-helper",
	url: "views://mainview/index.html",
	frame: {
		width: 320,
		height: 280,
		x: 80,
		y: 80,
	},
});

void mainWindow;
