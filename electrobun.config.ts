import type { ElectrobunConfig } from "electrobun";

export default {
	app: {
		name: "d2s-helper",
		identifier: "dev.smurf.d2s-helper",
		version: "0.1.0",
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/index.ts",
		},
		views: {
			mainview: {
				entrypoint: "src/mainview/index.ts",
			},
		},
		copy: {
			"src/mainview/index.html": "views/mainview/index.html",
			"src/mainview/index.css": "views/mainview/index.css",
			"src/mainview/fonts/IBMPlexSansCondensed-Regular.woff2":
				"views/mainview/fonts/IBMPlexSansCondensed-Regular.woff2",
			"src/mainview/fonts/IBMPlexSansCondensed-SemiBold.woff2":
				"views/mainview/fonts/IBMPlexSansCondensed-SemiBold.woff2",
			"src/mainview/fonts/IBMPlexMono-Regular.woff2":
				"views/mainview/fonts/IBMPlexMono-Regular.woff2",
			"src/mainview/fonts/IBMPlexMono-Medium.woff2":
				"views/mainview/fonts/IBMPlexMono-Medium.woff2",
			"src/mainview/fonts/OFL.txt": "views/mainview/fonts/OFL.txt",
			"src/mainview/fonts/Almendra-Regular.woff2":
				"views/mainview/fonts/Almendra-Regular.woff2",
			"src/mainview/fonts/Almendra-Bold.woff2":
				"views/mainview/fonts/Almendra-Bold.woff2",
			"src/mainview/fonts/OFL-Almendra.txt": "views/mainview/fonts/OFL-Almendra.txt",
			"src/mainview/assets/tray.png": "views/assets/tray.png",
			"fixtures/*.json": "fixtures",
		},
		mac: {
			bundleCEF: false,
			icons: "assets/icon.iconset",
		},
		linux: {
			bundleCEF: false,
		},
		win: {
			bundleCEF: false,
			icon: "assets/icon.ico",
		},
	},
	release: {
		baseUrl: "https://github.com/smurfiez/d2s-helper/releases/latest/download",
	},
} satisfies ElectrobunConfig;
