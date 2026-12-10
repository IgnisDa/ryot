import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { useLayoutEffect, useRef, useState } from "react";

import { Button } from "../../index";
import { FieldMessage } from "../../text-field";
import type { SchemaOAuthConnect, SchemaOAuthConnectOutcome } from "./connect";

type SchemaOAuthState =
	| { readonly status: "idle" }
	| { readonly status: "connecting" }
	| { readonly message: Text; readonly status: "failed" };

class OAuthConnectRejected extends Schema.TaggedError<
	OAuthConnectRejected,
	{ readonly brand: unique symbol }
>()("OAuthConnectRejected", { cause: Schema.Unknown }) {}

export function SchemaOAuthField(props: {
	readonly label: Text;
	readonly field: string;
	readonly provider: string;
	readonly value: string | undefined;
	readonly connect: SchemaOAuthConnect;
	readonly disabledReason?: Text | undefined;
	readonly onChange: (connectionId: string) => void;
}) {
	const t = useT();
	const attempt = useRef(0);
	const controller = useRef<undefined | AbortController>(undefined);
	const [state, setState] = useState<SchemaOAuthState>({ status: "idle" });

	const abortAttempt = () => {
		attempt.current = attempt.current + 1;
		controller.current?.abort();
		controller.current = undefined;
	};

	useLayoutEffect(
		() => () => {
			attempt.current = attempt.current + 1;
			controller.current?.abort();
		},
		[],
	);

	const settle = (token: number, outcome: SchemaOAuthConnectOutcome) => {
		if (token !== attempt.current) {
			return;
		}
		controller.current = undefined;
		if (outcome.kind === "failed") {
			setState({ status: "failed", message: outcome.message });
			return;
		}
		setState({ status: "idle" });
		if (outcome.kind === "connected") {
			props.onChange(outcome.connectionId);
		}
	};

	const start = () => {
		if (props.disabledReason !== undefined) {
			return;
		}
		abortAttempt();
		const token = attempt.current;
		const next = new AbortController();
		controller.current = next;
		const pending = props.connect({
			field: props.field,
			signal: next.signal,
			provider: props.provider,
		});
		setState({ status: "connecting" });
		void Effect.runPromise(
			Effect.tryPromise({
				try: () => pending,
				catch: (cause) => new OAuthConnectRejected({ cause }),
			}).pipe(
				Effect.orElseSucceed((): SchemaOAuthConnectOutcome => ({
					kind: "failed",
					message: t(kernelMessage("ui.oauth-field.connect-failed")),
				})),
				Effect.map((outcome) => settle(token, outcome)),
			),
		);
	};

	const cancel = () => {
		abortAttempt();
		setState({ status: "idle" });
	};

	const isConnected = props.value !== undefined && props.value !== "";

	return (
		<div className="flex flex-col gap-1.5">
			{state.status === "connecting" ? (
				<div className="flex flex-row items-center gap-2">
					<span
						role="status"
						aria-busy="true"
						aria-label={t(kernelMessage("ui.oauth-field.connecting", { label: props.label }))}
						className="h-4 w-4 shrink-0 rounded-pill border-2 border-border-strong border-t-accent"
					/>
					<span className="min-w-0 flex-1 text-body text-text-muted">
						{t(kernelMessage("ui.oauth-field.waiting"))}
					</span>
					<Button type="button" onClick={cancel} variant="secondary">
						{t(kernelMessage("common.action.cancel"))}
					</Button>
				</div>
			) : (
				<div className="flex flex-row items-center gap-2">
					{isConnected ? (
						<span className="min-w-0 flex-1 text-body font-medium text-text">
							{t(kernelMessage("ui.oauth-field.connected"))}
						</span>
					) : null}
					<Button
						type="button"
						onClick={start}
						className="self-start"
						disabled={props.disabledReason !== undefined}
						variant={isConnected ? "secondary" : "primary"}
						aria-label={t(
							kernelMessage("ui.oauth-field.connect-field", {
								label: props.label,
								state: isConnected ? "connected" : "disconnected",
							}),
						)}
					>
						{t(kernelMessage(isConnected ? "ui.oauth-field.reconnect" : "ui.oauth-field.connect"))}
					</Button>
				</div>
			)}
			{props.disabledReason === undefined ? null : (
				<span className="text-label text-text-subtle">{props.disabledReason}</span>
			)}
			{state.status === "failed" ? <FieldMessage>{state.message}</FieldMessage> : null}
		</div>
	);
}
