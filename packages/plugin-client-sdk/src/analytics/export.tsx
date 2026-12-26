import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, entitlementActionLabel, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Effect, Schema } from "effect";
import { useEffect, useRef, useState } from "react";

import { renderWholeScreen } from "../bridge/capture";
import { usePluginScreenSurface } from "../navigation/routing";
import { useEntitlement } from "../queries/account";
import { useRyot, useRyotSchedule } from "../queries/provider";

class ScreenImageError extends Schema.TaggedError<
	ScreenImageError,
	{ readonly brand: unique symbol }
>()("ScreenImageError", {}) {}

/** Takes a picture of the whole screen it is on, which the host shows and saves. */
export function SaveScreenImage(props: { readonly title: Text }) {
	const t = useT();
	const client = useRyot();
	const schedule = useRyotSchedule();
	const pro = useEntitlement("pro");
	const { scrollRootRef } = usePluginScreenSurface();
	const [state, setState] = useState<"idle" | "failed" | "saving">("idle");
	const cancel = useRef<undefined | (() => void)>(undefined);
	useEffect(() => () => cancel.current?.(), []);
	const save = () => {
		const screen = scrollRootRef.current;
		if (screen === null) {
			return;
		}
		setState("saving");
		cancel.current = schedule.run(
			Effect.gen(function* () {
				const source = yield* renderWholeScreen(screen);
				const result = yield* client.device({
					source,
					action: "export-file",
					fileName: `${props.title}.png`,
				});
				return result.status === "done" || result.status === "denied"
					? undefined
					: yield* new ScreenImageError();
			}).pipe(
				Effect.match({ onSuccess: () => setState("idle"), onFailure: () => setState("failed") }),
			),
			() => undefined,
		);
	};
	const label = t(kernelMessage("common.action.save-image"));
	return (
		<div data-capture-omit className="contents">
			<Button
				size="sm"
				onClick={save}
				variant="secondary"
				disabled={!pro.granted}
				loading={state === "saving"}
			>
				{entitlementActionLabel(t, label, "pro", pro.granted)}
			</Button>
			{state === "failed" ? (
				<StatusMessage tone="error" className="basis-full">
					{t(kernelMessage("sdk.screen-image.failed"))}
				</StatusMessage>
			) : null}
		</div>
	);
}
