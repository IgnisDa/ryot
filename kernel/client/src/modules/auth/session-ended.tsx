import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Notice } from "@ryot-io/plugin-ui-sdk";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

const STORAGE_KEY = "ryot-session-ended";

/** Has the sign-in page this tab goes to next say why it is there. */
export const markSessionEnded = () => {
	try {
		window.sessionStorage.setItem(STORAGE_KEY, "true");
	} catch {
		// Without storage the sign-in page just gives no reason.
	}
};

export const clearSessionEnded = () => {
	try {
		window.sessionStorage.removeItem(STORAGE_KEY);
	} catch {
		// Nothing was kept.
	}
};

const readSessionEnded = () => {
	try {
		return window.sessionStorage.getItem(STORAGE_KEY) !== null;
	} catch {
		return false;
	}
};

export function SessionEndedNotice() {
	const t = useT();
	const [ended] = useState(readSessionEnded);
	return ended ? (
		<Notice tone="info">{t(kernelMessage("client.auth.session-ended.notice"))}</Notice>
	) : null;
}

/** Stays above the screen someone was on, so what they typed is still there after they sign in. */
export function SessionEndedBar() {
	const t = useT();
	const router = useRouter();
	return (
		<aside
			role="alert"
			className="flex animate-appear-late flex-wrap items-center justify-between gap-3 border-b border-border bg-warning-soft px-4 py-2 text-body text-warning"
		>
			<p>{t(kernelMessage("client.auth.session-ended.bar"))}</p>
			<Button
				size="sm"
				variant="secondary"
				onClick={() => {
					markSessionEnded();
					void router.navigate({ to: "/auth", search: { redirect: router.state.location.href } });
				}}
			>
				{t(kernelMessage("common.action.sign-in"))}
			</Button>
		</aside>
	);
}
