import { useEffect, useEffectEvent, useRef } from "react";

import { useStepBack } from "#/modules/navigation/step-back";

/**
 * A settings overlay whose open state lives in the URL: opening pushes an entry, and every close
 * affordance pops the one it pushed, falling back to a replace when the overlay was entered
 * directly. `markCompleted` defers the caller's reload until the overlay has actually left.
 */
export function useSearchParamModal<Target extends readonly unknown[] = []>(input: {
	readonly isOpen: boolean;
	readonly close: () => void;
	readonly onCompleted: () => void;
	readonly open: (...target: Target) => void;
}) {
	const stepBack = useStepBack();
	const pushed = useRef(false);
	const completed = useRef(false);

	const settle = useEffectEvent(() => {
		pushed.current = false;
		if (!completed.current) {
			return;
		}
		completed.current = false;
		input.onCompleted();
	});

	useEffect(() => {
		if (input.isOpen) {
			return;
		}
		settle();
	}, [input.isOpen]);

	return {
		markCompleted: () => {
			completed.current = true;
		},
		open: (...target: Target) => {
			pushed.current = true;
			input.open(...target);
		},
		close: () => {
			if (pushed.current) {
				pushed.current = false;
				stepBack(input.close);
				return;
			}
			input.close();
		},
	};
}
