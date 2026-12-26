import { createBrowserHistory, type RouterHistory } from "@tanstack/react-router";
import { Option, Schema } from "effect";

import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { historyEntry } from "#/modules/navigation/history-entry";

type VisitStep = typeof VisitState.Type.ryotVisitStep;

const VisitState = Schema.Struct({ ryotVisitStep: Schema.Literals(["below", "page"]) });
const decodeVisitState = Schema.decodeUnknownOption(VisitState);

/**
 * The browser's history for the router, with the first page of a visit kept as two steps: the page,
 * and a copy below it. A browser reports Back only between steps of one document, so the copy is
 * what lets Back close an overlay on that page; reaching it with nothing open carries on out.
 *
 * The router never sees the copy or the mark that tells the two apart. The copy is added when
 * something opens on the page or the page is left for another, whichever comes first, because adding
 * a step later would discard the steps ahead.
 */
export function createVisitHistory(backInterceptors: BackInterceptors): RouterHistory {
	const browser = window.history;
	// The router replaces these two to follow navigation, which moving between the two steps is not.
	const pushState = browser.pushState.bind(browser);
	const replaceState = browser.replaceState.bind(browser);

	let returning = false;
	let step = stepOf(browser.state);

	const mark = (next: undefined | VisitStep) => {
		replaceState({ ...browser.state, ryotVisitStep: next }, "");
	};
	const addStepBelow = () => {
		mark("below");
		pushState({ ...browser.state, ryotVisitStep: "page" }, "");
	};
	const returnToPage = () => {
		if (!returning) {
			returning = true;
			browser.forward();
		}
	};
	const onFirstPage = () => historyEntry(history.location.state).index === 0;

	// Listens before the router does, to keep steps between the two from it.
	window.addEventListener("popstate", (event) => {
		returning = false;
		step = stepOf(event.state);
		if (step === undefined) {
			return;
		}
		if (!onFirstPage()) {
			if (step === "below") {
				event.stopImmediatePropagation();
				returnToPage();
			} else {
				mark(undefined);
			}
			return;
		}
		event.stopImmediatePropagation();
		const { href, state } = history.location;
		replaceState({ ...state, ryotVisitStep: step }, "", href);
		if (step === "page") {
			return;
		}
		if (backInterceptors.stopsStepBack()) {
			returnToPage();
		} else {
			browser.back();
		}
	});

	if (step !== undefined) {
		mark(undefined);
	}
	const history = createBrowserHistory();
	if (step !== undefined) {
		mark(step);
	}

	history.subscribe(({ action, location }) => {
		if (action.type === "PUSH") {
			// The new page reaches the browser after this, so its current step is still the page left.
			if (historyEntry(location.state).index === 1 && step !== "page") {
				addStepBelow();
			}
			step = undefined;
		} else if (step !== undefined) {
			history.flush();
			mark(step);
		}
	});
	backInterceptors.subscribe(() => {
		if (!onFirstPage() || step === "page") {
			return;
		}
		if (step === "below") {
			returnToPage();
			return;
		}
		history.flush();
		addStepBelow();
		step = "page";
	});
	return history;
}

function stepOf(state: unknown) {
	return Option.getOrUndefined(decodeVisitState(state))?.ryotVisitStep;
}
