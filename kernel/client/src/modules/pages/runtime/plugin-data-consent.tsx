import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Card, Dialog, Row, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useState } from "react";

type ConsentPlugin = { readonly id: string; readonly name: Text; readonly icon: string };

type ConsentProps = {
	readonly error: ReactNode;
	readonly compact: boolean;
	readonly pending: boolean;
	readonly disabled: boolean;
	readonly onAllow: () => void;
	readonly plugins: readonly ConsentPlugin[];
};

const consentTitle = (plugins: readonly ConsentPlugin[]) =>
	plugins.length === 1
		? kernelMessage("client.permissions.consent.plugin", { name: plugins[0].name })
		: kernelMessage("client.permissions.consent.shared");

export function PluginDataConsent(
	props: ConsentProps & { readonly draft: boolean; readonly onDecline: undefined | (() => void) },
) {
	const t = useT();
	const { plugins } = props;
	const Heading = props.onDecline ? "h1" : "h2";
	return (
		<Card padding="lg" className="mx-auto grid w-full max-w-md gap-5 text-body text-text md:mt-12">
			<div className="grid gap-3">
				{plugins.length === 1 ? (
					<AppIcon size="2xl" name={plugins[0].icon} className="text-text-muted" />
				) : null}
				<Heading className="text-heading font-semibold text-balance wrap-anywhere">
					{t(
						props.draft
							? kernelMessage("client.permissions.consent.preview")
							: consentTitle(plugins),
					)}
				</Heading>
				{plugins.length > 1 ? <PluginNames plugins={plugins} /> : null}
			</div>
			<Abilities draft={props.draft} count={plugins.length} />
			{props.error}
			<div className="grid gap-2">
				<Button
					width="full"
					onClick={props.onAllow}
					loading={props.pending}
					disabled={props.disabled}
					data-testid="allow-plugin-data"
				>
					{t(kernelMessage("client.permissions.allow"))}
				</Button>
				{props.onDecline ? (
					<Button width="full" variant="secondary" onClick={props.onDecline}>
						{t(kernelMessage("client.permissions.consent.not-now"))}
					</Button>
				) : null}
			</div>
			{props.draft ? null : <ChangeLater />}
		</Card>
	);
}

export function HomeDataConsent(
	props: ConsentProps & {
		/** Whether the question opens by itself, as it does once for a new account. */
		readonly open: boolean;
		readonly onDecline: () => void;
	},
) {
	const t = useT();
	const formatters = useFormatters();
	const { plugins } = props;
	const [reviewing, setReviewing] = useState(props.open);
	const close = () => {
		setReviewing(false);
		props.onDecline();
	};
	return (
		<>
			<RowGroup>
				<Row
					title={t(
						kernelMessage("client.permissions.consent.needed", {
							count: plugins.length,
							names: formatters.list().format(plugins.map(({ name }) => name)),
						}),
					)}
					trailing={
						<Button
							size="sm"
							variant="secondary"
							disabled={props.disabled}
							data-testid="review-plugin-data"
							onClick={() => setReviewing(true)}
						>
							{t(kernelMessage("client.permissions.consent.review"))}
						</Button>
					}
				/>
			</RowGroup>
			{reviewing ? (
				<Dialog
					onClose={close}
					closeButton={false}
					title={t(consentTitle(plugins))}
					placement={props.compact ? "sheet" : "center"}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						<>
							<Button onClick={close} variant="secondary">
								{t(kernelMessage("client.permissions.consent.not-now"))}
							</Button>
							<Button
								onClick={props.onAllow}
								loading={props.pending}
								disabled={props.disabled}
								data-testid="allow-plugin-data"
							>
								{t(kernelMessage("client.permissions.allow"))}
							</Button>
						</>
					}
				>
					<div className="grid gap-5">
						{plugins.length > 1 ? <PluginNames plugins={plugins} /> : null}
						<Abilities count={plugins.length} />
						{props.error}
						<ChangeLater />
					</div>
				</Dialog>
			) : null}
		</>
	);
}

function ChangeLater() {
	const t = useT();
	return (
		<p className="text-label text-text-muted">
			{t(kernelMessage("client.permissions.consent.later"))}
		</p>
	);
}

function PluginNames(props: { readonly plugins: readonly ConsentPlugin[] }) {
	return (
		<ul className="flex flex-wrap gap-x-5 gap-y-2">
			{props.plugins.map((plugin) => (
				<li key={plugin.id} className="flex min-w-0 items-center gap-2 font-medium">
					<AppIcon name={plugin.icon} className="shrink-0 text-text-muted" />
					<span className="min-w-0 wrap-anywhere">{plugin.name}</span>
				</li>
			))}
		</ul>
	);
}

function Abilities(props: { readonly count: number; readonly draft?: boolean }) {
	const t = useT();
	const abilities = [
		{ icon: "user", label: kernelMessage("client.permissions.consent.account") },
		{ icon: "folder", label: kernelMessage("client.permissions.consent.records") },
		...(props.draft
			? []
			: [
					{ icon: "pencil", label: kernelMessage("client.permissions.consent.changes") },
					{ icon: "eye", label: kernelMessage("client.permissions.consent.others") },
				]),
	];
	return (
		<div className="grid gap-3 border-t border-border pt-5">
			<p className="text-label text-text-muted">
				{t(kernelMessage("client.permissions.consent.abilities", { count: props.count }))}
			</p>
			<ul className="grid gap-3">
				{abilities.map(({ icon, label }) => (
					<li key={icon} className="flex items-center gap-3">
						<AppIcon name={icon} className="shrink-0 text-text-muted" />
						<span className="min-w-0">{t(label)}</span>
					</li>
				))}
			</ul>
		</div>
	);
}
