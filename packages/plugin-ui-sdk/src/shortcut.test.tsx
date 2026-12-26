import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { act, fireEvent, screen } from "@testing-library/react";
import { useRef, useState } from "react";

import { render } from "./i18n.test-support";
import { Modal } from "./modal";
import { returnFocusTo } from "./return-focus";
import {
	type OverlayBackAdapter,
	OverlayBackProvider,
	useBackGuard,
	useOverlayScope,
	useShortcut,
} from "./shortcut";

function Page() {
	const [open, setOpen] = useState(false);
	const [fired, setFired] = useState(0);
	useShortcut("A", () => setFired((count) => count + 1));

	return (
		<>
			<p data-testid="fired">{fired}</p>
			<button type="button" onClick={() => setOpen(true)}>
				Open
			</button>
			<Modal open={open} label={testText("Overlay")} onClose={() => setOpen(false)}>
				<button type="button">Inside</button>
			</Modal>
		</>
	);
}

const fired = () => screen.getByTestId("fired").textContent;

describe("overlay shortcuts", () => {
	it("suppresses a background shortcut while an overlay is open and restores it on close", () => {
		render(<Page />);

		fireEvent.keyDown(document, { key: "A" });

		expect(fired()).toBe("1");

		fireEvent.click(screen.getByRole("button", { name: "Open" }));
		fireEvent.keyDown(document, { key: "A" });

		expect(fired()).toBe("1");
		expect(screen.getByRole("dialog")).toBeTruthy();

		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		fireEvent.keyDown(document, { key: "A" });

		expect(fired()).toBe("2");
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

function Guard(props: { readonly onGuard: () => void }) {
	useBackGuard(true, props.onGuard);
	return null;
}

function GuardedPage(props: {
	readonly blocked: boolean;
	readonly onGuard: () => void;
	readonly adapter: OverlayBackAdapter;
}) {
	return (
		<OverlayBackProvider adapter={props.adapter}>
			<Guard onGuard={props.onGuard} />
			<Modal
				backEnabled={false}
				dismissible={false}
				open={props.blocked}
				onClose={() => undefined}
				label={testText("Saving")}
			>
				<button type="button">Wait</button>
			</Modal>
		</OverlayBackProvider>
	);
}

describe("back guard", () => {
	it("stays out of the way of a dialog Back cannot close, and covers nothing", () => {
		let guarded = 0;
		const onGuard = () => {
			guarded += 1;
		};
		const covering: boolean[] = [];
		const handlers: Array<() => boolean> = [];
		const adapter: OverlayBackAdapter = {
			register: (handler, { popover }) => {
				handlers.push(handler);
				covering.push(!popover);
				return () => {
					handlers.splice(handlers.indexOf(handler), 1);
				};
			},
		};
		const back = () => handlers.at(-1)?.() ?? false;
		const view = render(<GuardedPage blocked adapter={adapter} onGuard={onGuard} />);
		expect(covering).toEqual([false]);

		act(() => expect(back()).toBe(true));
		expect(guarded).toBe(0);
		expect(screen.getByRole("dialog", { name: "Saving" })).toBeTruthy();

		view.rerender(<GuardedPage blocked={false} adapter={adapter} onGuard={onGuard} />);
		act(() => expect(back()).toBe(true));
		expect(guarded).toBe(1);
	});
});

function Surfaces(props: { readonly open: boolean }) {
	const first = useRef<HTMLButtonElement>(null);
	const second = useRef<HTMLButtonElement>(null);
	useOverlayScope(props.open);
	return (
		<>
			<button ref={first} type="button" onClick={() => returnFocusTo(first)}>
				First
			</button>
			<button ref={second} type="button" onClick={() => returnFocusTo(second)}>
				Second
			</button>
		</>
	);
}

describe("focus return", () => {
	it("gives the frame's focus to the last trigger, unless something opened since", () => {
		const parent = Object.getOwnPropertyDescriptor(window, "parent");
		Object.defineProperty(window, "parent", { value: null, configurable: true });
		Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
		try {
			const view = render(<Surfaces open={false} />);
			const focused: Array<null | string> = [];
			const first = screen.getByRole("button", { name: "First" });
			const second = screen.getByRole("button", { name: "Second" });
			for (const button of [first, second]) {
				button.addEventListener("focus", () => focused.push(button.textContent));
			}
			fireEvent.click(first);
			fireEvent.click(second);
			fireEvent(window, new Event("focus"));
			expect(focused).toEqual(["Second"]);

			second.blur();
			fireEvent.click(first);
			view.rerender(<Surfaces open />);
			fireEvent(window, new Event("focus"));
			expect(focused).toEqual(["Second"]);
		} finally {
			Reflect.deleteProperty(document, "hasFocus");
			if (parent === undefined) {
				Reflect.deleteProperty(window, "parent");
			} else {
				Object.defineProperty(window, "parent", parent);
			}
		}
	});
});
