import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export function PrivacyLink() {
	const t = useT();
	return (
		<a
			target="_blank"
			rel="noreferrer"
			href="https://ryot.io/privacy"
			className="touch-target relative text-center text-label text-accent-text hover:underline"
		>
			{t(kernelMessage("client.usage.policy"))}
		</a>
	);
}
