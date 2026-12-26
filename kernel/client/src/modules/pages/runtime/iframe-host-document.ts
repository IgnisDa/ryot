import type { ClientCompositionDocument } from "@ryot-io/contract/modules/pages/schemas";
import {
	CLIENT_BRIDGE_BOOTSTRAP,
	PluginBridgeBootstrapProof,
} from "@ryot-io/plugin-client-contract";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect, Result, Schema } from "effect";
import { type RefObject, useEffectEvent, useLayoutEffect, useState } from "react";

import type { ServerOrigin } from "#/api/origin";
import { renderClientDocument } from "#/modules/pages/documents/srcdoc";

/** Past this a slow connection is likelier than anything else, so the wait is explained but goes on. */
const SLOW_START_MS = 15_000;
const decodeBootstrapProof = Schema.decodeUnknownResult(PluginBridgeBootstrapProof);

/** Loads the frame's document once, then connects the port that proves it came from that document. */
export function useFrameDocument(input: {
	readonly onFailure: () => void;
	readonly serverUrl: ServerOrigin;
	readonly compositionHash: string;
	readonly connect: (port: MessagePort) => void;
	readonly frame: RefObject<null | HTMLIFrameElement>;
	readonly load: () => Effect.Effect<ClientCompositionDocument, Error>;
}) {
	const { frame } = input;
	const [slow, setSlow] = useState(false);
	const [srcDoc, setSrcDoc] = useState<string>();
	const start = useEffectEvent(() => input);
	const connect = useEffectEvent(input.connect);
	const failHandshake = useEffectEvent(input.onFailure);

	useLayoutEffect(() => {
		const controller = new AbortController();
		const nonce = createUuid();
		const offered = new Set<MessagePort>();
		const { load, serverUrl, compositionHash } = start();
		const stop = () => {
			controller.abort();
			window.clearTimeout(timeout);
			window.removeEventListener("message", onOffer);
			for (const port of offered) {
				port.close();
			}
			offered.clear();
		};
		const fail = () => {
			stop();
			failHandshake();
		};
		const onOffer = (event: MessageEvent<unknown>) => {
			const source = frame.current?.contentWindow;
			if (!source || event.source !== source || event.data !== CLIENT_BRIDGE_BOOTSTRAP) {
				return;
			}
			if (event.origin !== "null" || event.ports.length !== 1) {
				for (const extra of event.ports) {
					extra.close();
				}
				return;
			}
			const [port] = event.ports;
			const discard = () => {
				port.removeEventListener("message", onProof);
				port.removeEventListener("messageerror", discard);
				offered.delete(port);
				port.close();
			};
			const onProof = ({ data }: MessageEvent<unknown>) => {
				const proof = decodeBootstrapProof(data);
				if (
					frame.current?.contentWindow !== source ||
					Result.isFailure(proof) ||
					proof.success.nonce !== nonce ||
					proof.success.composition.hash !== compositionHash
				) {
					discard();
					return;
				}
				offered.delete(port);
				stop();
				connect(port);
			};
			offered.add(port);
			const once = { once: true, signal: controller.signal };
			port.addEventListener("messageerror", discard, once);
			port.addEventListener("message", onProof, once);
			port.start();
		};
		const timeout = window.setTimeout(() => setSlow(true), SLOW_START_MS);
		window.addEventListener("message", onOffer);
		Effect.runFork(
			load().pipe(
				Effect.match({
					onFailure: fail,
					onSuccess: (document) => setSrcDoc(renderClientDocument(document, serverUrl, nonce)),
				}),
			),
			{ signal: controller.signal },
		);
		return stop;
	}, [frame]);

	return { slow, srcDoc };
}
