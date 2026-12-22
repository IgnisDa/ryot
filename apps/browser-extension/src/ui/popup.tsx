import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import { browserSiteOf } from "@ryot-io/contract/modules/browser-sources/sites";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import {
	Button,
	EmptyState,
	Row,
	RowGroup,
	StatusMessage,
	SwitchRow,
} from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import { useState } from "react";
import { browser } from "wxt/browser";

import type { PageStatus } from "../engine/controls";
import { control, type ExtensionView } from "./control";
import { extensionMessage } from "./messages";
import { blockedMessage, Logo, Problems, useIntegrationTitle } from "./shared";

const openSetup = () => {
	void browser.tabs.create({ url: browser.runtime.getURL("/setup.html") });
	window.close();
};

const waiting = {
	paused: extensionMessage("page.paused"),
	excluded: extensionMessage("page.excluded"),
	recognizing: extensionMessage("page.recognizing"),
	"not-allowed": extensionMessage("page.not-allowed"),
	unrecognized: extensionMessage("page.unrecognized"),
};

const usePageStatusText = () => {
	const t = useT();
	return (integration: BrowserIntegration, { label, state }: PageStatus) => {
		const { kind } = integration.observe;
		if (integration.blocked !== null) {
			return t(blockedMessage(integration.blocked));
		}
		if (label !== null) {
			return t(extensionMessage("page.observing-label", { label: formatDisplayText(t, label) }));
		}
		if (state === "observing") {
			return t(extensionMessage("page.observing", { kind }));
		}
		if (state === "idle" || state === "blocked") {
			return t(extensionMessage("page.idle", { kind }));
		}
		return t(waiting[state]);
	};
};

const IntegrationRow = (props: {
	readonly page: PageStatus;
	readonly site: null | string;
	readonly integration: BrowserIntegration;
	readonly onSaved: (failed: boolean) => void;
}) => {
	const { page, site, integration } = props;
	const t = useT();
	const title = useIntegrationTitle();
	const statusText = usePageStatusText();
	const [saving, setSaving] = useState(false);
	const exclude = (excluded: boolean) => {
		if (site === null) {
			return;
		}
		setSaving(true);
		void Effect.runPromise(
			control({ site, excluded, type: "set-excluded", integrationId: integration.id }).pipe(
				Effect.tap(({ failed }) =>
					Effect.sync(() => {
						setSaving(false);
						props.onSaved(failed);
					}),
				),
			),
		);
	};
	let action = null;
	if (page.state === "not-allowed") {
		action = (
			<Button size="sm" variant="secondary" onClick={openSetup}>
				{t(extensionMessage("page.review"))}
			</Button>
		);
	} else if (page.state !== "blocked" && site !== null) {
		const excluded = page.state === "excluded";
		action = (
			<Button size="sm" variant="ghost" loading={saving} onClick={() => exclude(!excluded)}>
				{t(extensionMessage(excluded ? "page.include-site" : "page.exclude-site"))}
			</Button>
		);
	}
	return (
		<Row trailing={action} title={title(integration)} description={statusText(integration, page)} />
	);
};

export const Popup = ({ tab, status, permitted }: ExtensionView) => {
	const t = useT();
	const [failed, setFailed] = useState(false);
	const { pages, origin, paused, problem, configuration } = status;
	const integrations = configuration?.integrations ?? [];
	const site = tab && browserSiteOf(tab.url);
	const connected = origin !== null && problem !== "signed-out";
	return (
		<main className="grid w-80 gap-4 p-4">
			<header className="flex items-center gap-2">
				<Logo />
				<h1 className="text-heading font-semibold">{t(extensionMessage("popup.title"))}</h1>
			</header>
			{!connected && (
				<EmptyState
					description={t(extensionMessage("popup.connect.description"))}
					action={
						<Button onClick={openSetup}>{t(extensionMessage("popup.connect.action"))}</Button>
					}
					title={t(
						extensionMessage(origin === null ? "popup.connect.title" : "popup.signed-out.title"),
					)}
				/>
			)}
			{connected && (
				<>
					<Problems {...status} />
					{integrations.length === 0 || (!permitted && integrations.length > 0) ? (
						<StatusMessage tone="pending">
							{t(
								extensionMessage(
									integrations.length === 0 ? "popup.no-integrations" : "popup.not-permitted",
								),
							)}
						</StatusMessage>
					) : (
						<RowGroup>
							{integrations.map((integration) => {
								const page = pages.find(({ integrationId }) => integrationId === integration.id);
								return (
									page && (
										<IntegrationRow
											page={page}
											site={site}
											onSaved={setFailed}
											key={integration.id}
											integration={integration}
										/>
									)
								);
							})}
							<SwitchRow
								checked={paused}
								title={t(extensionMessage("popup.pause.title"))}
								onChange={(next) =>
									void Effect.runPromise(control({ paused: next, type: "set-paused" }))
								}
							/>
						</RowGroup>
					)}
					{failed && (
						<StatusMessage tone="error">{t(extensionMessage("popup.change-failed"))}</StatusMessage>
					)}
					<Button width="full" variant="secondary" onClick={openSetup}>
						{t(extensionMessage("popup.manage"))}
					</Button>
				</>
			)}
		</main>
	);
};
