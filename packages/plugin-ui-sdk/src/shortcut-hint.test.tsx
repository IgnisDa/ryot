import { describe, expect, it } from "bun:test";

import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { ShortcutHint } from "./shortcut-hint";

describe("ShortcutHint", () => {
	it("renders Command and Shift icons on macOS in one decorative keycap", () => {
		render(
			<HotkeysProvider defaultOptions={{ hotkey: { platform: "mac" } }}>
				<ShortcutHint shortcut="Mod+Shift+Space" />
			</HotkeysProvider>,
		);

		const hint = screen.getByText("Space");
		expect(hint.tagName).toBe("KBD");
		expect(hint.getAttribute("aria-hidden")).toBe("true");
		expect(
			Array.from(hint.querySelectorAll("svg"), (icon) => icon.getAttribute("data-app-icon")),
		).toEqual(["command", "arrow-big-up"]);
	});

	it("renders Ctrl on Windows", () => {
		render(
			<HotkeysProvider defaultOptions={{ hotkey: { platform: "windows" } }}>
				<ShortcutHint shortcut="Mod+Shift+Space" />
			</HotkeysProvider>,
		);

		const hint = screen.getByText("Space");
		expect(hint.contains(screen.getByText("Ctrl"))).toBe(true);
		expect(
			Array.from(hint.querySelectorAll("svg"), (icon) => icon.getAttribute("data-app-icon")),
		).toEqual(["arrow-big-up"]);
	});
});
