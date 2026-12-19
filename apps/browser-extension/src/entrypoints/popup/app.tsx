import type { ClientCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import {
	Button,
	Field,
	IconButton,
	Notice,
	Row,
	RowGroup,
	StatusMessage,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { match } from "ts-pattern";

import { storage } from "#imports";

import logo from "../../assets/icon.png";
import { STORAGE_KEYS } from "../../lib/constants";
import { ExtensionStatus, type FormState } from "../../lib/extension-types";
import { extensionMessage } from "../../lib/i18n";
import { logger } from "../../lib/logger";
import { sendExtensionMessage } from "../../lib/messages";
import { fromPlatform, run } from "../../lib/platform";

const statusMessage = (status: ExtensionStatus, title: null | string): Message =>
	match(status)
		.with(ExtensionStatus.Idle, () => extensionMessage("status.idle"))
		.with(ExtensionStatus.VideoDetected, ExtensionStatus.LookupInProgress, () =>
			extensionMessage("status.looking-up"),
		)
		.with(ExtensionStatus.TrackingActive, () =>
			title
				? extensionMessage("status.tracking-title", { title })
				: extensionMessage("status.tracking"),
		)
		.with(ExtensionStatus.LookupFailed, () => extensionMessage("status.lookup-failed"))
		.exhaustive();

const statusTone = (status: ExtensionStatus) =>
	match(status)
		.with(ExtensionStatus.LookupFailed, () => "error" as const)
		.with(ExtensionStatus.TrackingActive, () => "success" as const)
		.otherwise(() => "pending" as const);

const urlError = (value: string): Message | undefined => {
	if (!value.trim()) {
		return undefined;
	}
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:"
			? undefined
			: extensionMessage("setup.url.unsupported-protocol");
	} catch {
		return extensionMessage("setup.url.invalid");
	}
};

const compatible: ClientCompatibility = { code: "compatible" };

const loadCompatibility = (onResult: (compatibility: ClientCompatibility) => void) =>
	sendExtensionMessage({ type: "GET_COMPATIBILITY" }).pipe(
		Effect.map((response) => onResult(response.success ? response.data : compatible)),
		Effect.catch((error) =>
			Effect.sync(() => {
				logger.error("Failed to check server compatibility", { error });
				onResult(compatible);
			}),
		),
	);

const UpdateRequired = (props: {
	compatibility: Exclude<ClientCompatibility, { code: "compatible" }>;
}) => {
	const t = useT();
	return props.compatibility.code === "client-update-required" ? (
		<Notice tone="danger" title={t(extensionMessage("update.client.title"))}>
			{t(extensionMessage("update.client.description"))}
		</Notice>
	) : (
		<Notice tone="danger" title={t(extensionMessage("update.server.title"))}>
			{t(extensionMessage("update.server.description", { release: props.compatibility.release }))}
		</Notice>
	);
};

const App = () => {
	const [currentPage, setCurrentPage] = useState<"main" | "settings">("main");
	const [url, setUrl] = useState("");
	const [formState, setFormState] = useState<FormState>({ status: "idle" });
	const [extensionStatus, setExtensionStatus] = useState<null | ExtensionStatus>(null);
	const [currentVideoTitle, setCurrentVideoTitle] = useState<null | string>(null);
	const [debugMode, setDebugMode] = useState(false);
	const [compatibility, setCompatibility] = useState<null | ClientCompatibility>(null);

	const t = useT();

	const validateUrl = (urlString: string) => {
		const error = urlError(urlString);
		setFormState((prev) => ({ ...prev, error }));
		return urlString.trim() !== "" && error === undefined;
	};

	useEffect(() => {
		const loadSavedUrl = () =>
			Effect.gen(function* () {
				const savedUrl = yield* fromPlatform(() =>
					storage.getItem<string>(STORAGE_KEYS.INTEGRATION_URL),
				);
				if (savedUrl) {
					setUrl(savedUrl);
					setFormState({ status: "submitted" });
					yield* loadCompatibility(setCompatibility);
				}
			});

		const loadExtensionStatus = () =>
			sendExtensionMessage({ type: "GET_STATUS" }).pipe(
				Effect.map((response) => {
					if (response.success) {
						setExtensionStatus(response.data);
					}
				}),
				Effect.catch((error) =>
					Effect.sync(() => {
						logger.error("Failed to get extension status", { error });
					}),
				),
			);

		const loadCurrentVideoTitle = () =>
			sendExtensionMessage({ type: "GET_CACHED_TITLE" }).pipe(
				Effect.map((response) => {
					if (response.success) {
						setCurrentVideoTitle(response.data);
					}
				}),
				Effect.catch((error) =>
					Effect.sync(() => {
						logger.error("Failed to get cached title", { error });
					}),
				),
			);

		const loadDebugMode = () =>
			fromPlatform(() => storage.getItem<boolean>(STORAGE_KEYS.DEBUG_MODE)).pipe(
				Effect.tap((savedDebugMode) => Effect.sync(() => setDebugMode(savedDebugMode ?? false))),
			);

		run(loadSavedUrl());
		run(loadExtensionStatus());
		run(loadCurrentVideoTitle());
		run(loadDebugMode());

		const handleStorageChange = () => {
			run(loadExtensionStatus());
			run(loadCurrentVideoTitle());
		};

		const unwatch = storage.watch(STORAGE_KEYS.EXTENSION_STATUS, handleStorageChange);

		return unwatch;
	}, []);

	const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();

		if (!validateUrl(url)) {
			return;
		}

		setFormState({ status: "submitting" });
		setCompatibility(null);
		void Effect.runPromise(
			fromPlatform(() => storage.setItem(STORAGE_KEYS.INTEGRATION_URL, url)).pipe(
				Effect.tap(() => Effect.sync(() => setFormState({ status: "submitted" }))),
				Effect.andThen(loadCompatibility(setCompatibility)),
			),
		);
	};

	const handleClear = () => {
		void Effect.runPromise(
			fromPlatform(() => storage.clear("local")).pipe(
				Effect.tap(() =>
					Effect.sync(() => {
						setUrl("");
						setFormState({ status: "idle" });
						setExtensionStatus(null);
						setCurrentVideoTitle(null);
						setDebugMode(false);
						setCompatibility(null);
						setCurrentPage("main");
					}),
				),
			),
		);
	};

	const handleDebugModeChange = (enabled: boolean) => {
		setDebugMode(enabled);
		void Effect.runPromise(fromPlatform(() => storage.setItem(STORAGE_KEYS.DEBUG_MODE, enabled)));
	};

	if (currentPage === "settings") {
		return (
			<main className="grid w-75 gap-4 p-4">
				<header className="flex items-center gap-2">
					<IconButton
						onClick={() => setCurrentPage("main")}
						label={t(extensionMessage("popup.back"))}
					>
						<AppIcon name="chevron-left" />
					</IconButton>
					<h1 className="text-heading font-semibold">{t(extensionMessage("popup.settings"))}</h1>
				</header>
				<RowGroup>
					<SwitchRow
						checked={debugMode}
						onChange={handleDebugModeChange}
						title={t(extensionMessage("settings.debug.title"))}
						description={t(extensionMessage("settings.debug.description"))}
					/>
					<Row
						title={t(extensionMessage("settings.reset.title"))}
						description={t(extensionMessage("settings.reset.description"))}
						trailing={
							<Button size="sm" variant="dangerGhost" onClick={() => handleClear()}>
								{t(extensionMessage("settings.reset.action"))}
							</Button>
						}
					/>
				</RowGroup>
			</main>
		);
	}

	return (
		<main className="grid w-75 gap-4 p-4">
			<header className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<span
						aria-hidden="true"
						className="size-8 bg-brand"
						style={{ mask: `url("${logo}") center / contain no-repeat` }}
					/>
					<h1 className="text-heading font-semibold">{t(extensionMessage("popup.title"))}</h1>
				</div>
				<IconButton
					onClick={() => setCurrentPage("settings")}
					label={t(extensionMessage("popup.settings"))}
				>
					<AppIcon name="settings" />
				</IconButton>
			</header>
			{formState.status !== "submitted" && (
				<form className="grid gap-3" onSubmit={(e) => handleSubmit(e)}>
					<Field
						hint={t(extensionMessage("setup.url.hint"))}
						error={formState.error && t(formState.error)}
						label={t(extensionMessage("setup.url.label"))}
					>
						{(control) => (
							<TextField
								{...control}
								type="text"
								value={url}
								className="w-full"
								onChange={(e) => {
									const newUrl = e.target.value;
									setUrl(newUrl);
									validateUrl(newUrl);
								}}
							/>
						)}
					</Field>
					<Button
						width="full"
						type="submit"
						loading={formState.status === "submitting"}
						disabled={!url.trim() || formState.error !== undefined}
					>
						{t(extensionMessage("setup.save"))}
					</Button>
				</form>
			)}
			{formState.status === "submitted" &&
				compatibility !== null &&
				compatibility.code !== "compatible" && <UpdateRequired compatibility={compatibility} />}
			{formState.status === "submitted" && compatibility?.code === "compatible" && (
				<StatusMessage tone={statusTone(extensionStatus ?? ExtensionStatus.Idle)}>
					{t(statusMessage(extensionStatus ?? ExtensionStatus.Idle, currentVideoTitle))}
				</StatusMessage>
			)}
		</main>
	);
};

export default App;
