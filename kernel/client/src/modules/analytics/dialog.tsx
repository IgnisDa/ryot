import { usageCountries } from "@ryot-io/contract/modules/account/contract";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { KERNEL_NAMESPACE, stampNamespace } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, Field, FieldMessage, Select } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import { useState } from "react";

import { usePluginCatalog } from "#/modules/plugins/catalog/provider";

import { PrivacyLink } from "./privacy-link";
import type { Usage, UsageStatus } from "./usage";

/** Saves an answer to the question, telling whether it is being saved or could not be. */
export const useUsageChoice = (usage: Usage, status: UsageStatus) => {
	const [state, setState] = useState<"idle" | "failed" | "saving">("idle");
	const choose = (allowed: boolean, country: null | string, onSaved: () => void) => {
		setState("saving");
		void Effect.runPromise(
			usage.choose({ allowed, country, destination: status.destination }).pipe(
				Effect.match({
					onFailure: () => setState("failed"),
					onSuccess: () => {
						setState("idle");
						onSaved();
					},
				}),
			),
		);
	};
	return { choose, failed: state === "failed", saving: state === "saving" };
};

/** What Ryot and the open plugins let someone track, in their own words. */
const useCountedKinds = (kinds: UsageStatus["kinds"]) => {
	const t = useT();
	const { list } = useFormatters();
	const { catalog } = usePluginCatalog();
	return list().format(
		[{ pluginId: KERNEL_NAMESPACE, packageId: KERNEL_NAMESPACE }, ...catalog].flatMap(
			({ pluginId, packageId }) =>
				kinds.flatMap((kind) =>
					kind.packageId === packageId ? [t(stampNamespace(pluginId, kind.name))] : [],
				),
		),
	);
};

export function UsageDialog({
	usage,
	status,
	onClose,
}: {
	readonly usage: Usage;
	readonly status: UsageStatus;
	readonly onClose: () => void;
}) {
	const t = useT();
	const kinds = useCountedKinds(status.kinds);
	const [country, setCountry] = useState(status.country ?? "");
	const { failed, saving, choose } = useUsageChoice(usage, status);
	const { compareText, displayNames } = useFormatters();
	const names = displayNames({ type: "region" });
	const decline = () => choose(false, null, onClose);
	return (
		<Dialog
			closeLabel={t(kernelMessage("common.action.close"))}
			// Closing the question answers it, so that nobody is asked twice.
			onClose={status.allowed === null && !failed ? decline : onClose}
			title={t(
				status.allowed ? kernelMessage("client.usage.label") : kernelMessage("client.usage.title"),
			)}
			footer={
				<>
					{status.allowed !== false && (
						<Button onClick={decline} disabled={saving} variant="secondary">
							{status.allowed
								? t(kernelMessage("client.usage.withdraw"))
								: t(kernelMessage("client.usage.decline"))}
						</Button>
					)}
					{(!status.allowed || country !== (status.country ?? "")) && (
						<Button disabled={saving} onClick={() => choose(true, country || null, onClose)}>
							{status.allowed
								? t(kernelMessage("common.action.save"))
								: t(kernelMessage("client.usage.allow"))}
						</Button>
					)}
				</>
			}
		>
			<div className="flex flex-col items-start gap-3">
				<p className="wrap-anywhere text-body">
					{t(kernelMessage("client.usage.recipient", { recipient: status.recipient }))}
				</p>
				<ul className="list-disc space-y-1 ps-5 text-body text-text-muted">
					<li>{t(kernelMessage("client.usage.activity"))}</li>
					<li>
						{t(kernelMessage("client.usage.items"))}
						{kinds === "" ? null : <span className="block text-label">{kinds}</span>}
					</li>
					<li>{t(kernelMessage("client.usage.features"))}</li>
				</ul>
				<p className="text-body">{t(kernelMessage("client.usage.private"))}</p>
				<p className="text-label text-text-muted">{t(kernelMessage("client.usage.warning"))}</p>
				<PrivacyLink />
				<div className="w-full">
					<Field label={t(kernelMessage("client.usage.country"))}>
						{(control) => (
							<Select
								id={control.id}
								value={country}
								onChange={setCountry}
								label={t(kernelMessage("client.usage.country"))}
								choices={[
									{ value: "", label: t(kernelMessage("common.value.none")) },
									...usageCountries
										.map((value) => ({
											value,
											label: formatDisplayText(t, names.of(value) ?? value),
										}))
										.sort((a, b) => compareText(a.label, b.label)),
								]}
							/>
						)}
					</Field>
				</div>
				{failed && <FieldMessage>{t(kernelMessage("client.usage.failed"))}</FieldMessage>}
			</div>
		</Dialog>
	);
}
