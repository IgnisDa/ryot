import type { ClientCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import { Effect } from "effect";
import { Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { match } from "ts-pattern";

import { storage } from "#imports";
import logo from "~/assets/icon.png";

import { STORAGE_KEYS } from "../../lib/constants";
import { ExtensionStatus, type FormState } from "../../lib/extension-types";
import { logger } from "../../lib/logger";
import { sendExtensionMessage } from "../../lib/messages";
import { fromPlatform, run } from "../../lib/platform";

const getStatusMessage = (status: ExtensionStatus, title: null | string): string =>
	match(status)
		.with(ExtensionStatus.Idle, () => "Play a video on a streaming site to track it.")
		.with(
			ExtensionStatus.VideoDetected,
			ExtensionStatus.LookupInProgress,
			() => "Finding this video in Ryot…",
		)
		.with(ExtensionStatus.TrackingActive, () =>
			title ? `Tracking “${title}”` : "Tracking this video",
		)
		.with(
			ExtensionStatus.LookupFailed,
			() => "Couldn't find this video in Ryot, so it isn't being tracked.",
		)
		.exhaustive();

const getStatusBackgroundClass = (status: ExtensionStatus): string =>
	match(status)
		.with(ExtensionStatus.LookupFailed, () => "bg-red-50")
		.with(ExtensionStatus.TrackingActive, () => "bg-green-50")
		.otherwise(() => "bg-gray-100");

const getStatusTextClass = (status: ExtensionStatus): string =>
	match(status)
		.with(ExtensionStatus.LookupFailed, () => "text-red-800")
		.with(ExtensionStatus.TrackingActive, () => "text-green-800")
		.otherwise(() => "text-gray-800");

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
}) => (
	<div role="alert" className="p-3 rounded-md bg-red-50 text-red-800">
		<h2 className="text-sm font-semibold mb-1">
			{props.compatibility.code === "client-update-required"
				? "Extension update needed"
				: "Server update needed"}
		</h2>
		<p className="text-sm">
			{props.compatibility.code === "client-update-required"
				? "Your Ryot server needs a newer version of this extension. Install the latest one from Ryot's releases on GitHub."
				: `This extension needs a server running Ryot ${props.compatibility.release} or later. Ask your server administrator to update it.`}
		</p>
	</div>
);

const App = () => {
	const [currentPage, setCurrentPage] = useState<"main" | "settings">("main");
	const [url, setUrl] = useState("");
	const [formState, setFormState] = useState<FormState>({ status: "idle" });
	const [extensionStatus, setExtensionStatus] = useState<null | ExtensionStatus>(null);
	const [currentVideoTitle, setCurrentVideoTitle] = useState<null | string>(null);
	const [debugMode, setDebugMode] = useState(false);
	const [compatibility, setCompatibility] = useState<null | ClientCompatibility>(null);

	const validateUrl = (urlString: string) => {
		if (!urlString.trim()) {
			setFormState((prev) => ({ ...prev, error: undefined }));
			return false;
		}

		try {
			const parsedUrl = new URL(urlString);
			if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
				setFormState((prev) => ({ ...prev, error: "URL must start with http:// or https://" }));
				return false;
			}
			setFormState((prev) => ({ ...prev, error: undefined }));
			return true;
		} catch {
			setFormState((prev) => ({ ...prev, error: "Enter a valid URL." }));
			return false;
		}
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
			<div className="w-75 p-5 font-sans">
				<div className="flex items-center justify-between mb-5">
					<button
						type="button"
						onClick={() => setCurrentPage("main")}
						className="text-blue-600 text-sm hover:text-blue-700 transition-colors"
					>
						← Back
					</button>
					<h1 className="text-xl font-semibold text-gray-800">Settings</h1>
					<div className="w-10" />
				</div>
				<div className="space-y-4">
					<div className="p-4 bg-gray-50 rounded-md">
						<div className="flex items-center gap-3">
							<input
								type="checkbox"
								id="debug-mode"
								checked={debugMode}
								onChange={(e) => handleDebugModeChange(e.target.checked)}
								className="w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded"
							/>
							<label htmlFor="debug-mode" className="text-sm text-gray-700">
								Log details to the browser console
							</label>
						</div>
					</div>
					<div className="p-4 bg-gray-50 rounded-md">
						<h3 className="font-medium text-gray-800 mb-2">Reset extension</h3>
						<p className="text-sm text-gray-600 mb-3">
							Removes all of the extension's data from this browser, including your integration URL
							and settings.
						</p>
						<button
							type="button"
							onClick={() => handleClear()}
							className="w-full py-2.5 px-4 bg-red-500 text-white border-none rounded-md text-sm font-medium cursor-pointer transition-colors hover:bg-red-600"
						>
							Clear all data
						</button>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="w-75 p-5 font-sans">
			<div className="flex items-center justify-between mb-5">
				<div className="flex items-center gap-2">
					<img alt="" src={logo} className="w-8 h-8" />
					<h1 className="text-2xl font-semibold text-gray-800">Ryot</h1>
				</div>
				<button
					type="button"
					title="Settings"
					onClick={() => setCurrentPage("settings")}
					className="p-2 text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-md transition-colors"
				>
					<Settings size={18} />
				</button>
			</div>
			<form className="flex flex-col gap-3" onSubmit={(e) => handleSubmit(e)}>
				{formState.status !== "submitted" && (
					<>
						<label htmlFor="url-input" className="text-sm font-medium text-gray-600 mb-1">
							Integration URL
						</label>
						<input
							type="text"
							value={url}
							id="url-input"
							aria-invalid={formState.error ? true : undefined}
							aria-describedby={formState.error ? "url-error" : "url-help"}
							onChange={(e) => {
								const newUrl = e.target.value;
								setUrl(newUrl);
								validateUrl(newUrl);
							}}
							className={`w-full py-2.5 px-3 border-2 rounded-md text-sm transition-colors box-border focus:outline-none ${formState.error ? "border-red-500 focus:border-red-500" : "border-gray-300 focus:border-blue-600"}`}
						/>
						{formState.error ? (
							<p role="alert" id="url-error" className="text-red-500 text-xs mt-1">
								{formState.error}
							</p>
						) : (
							<p id="url-help" className="text-xs text-gray-500">
								Copy it from the browser extension integration under Settings → Integrations in
								Ryot.
							</p>
						)}
					</>
				)}
				<div className="flex gap-2 mt-2">
					{formState.status !== "submitted" && (
						<button
							type="submit"
							disabled={formState.status === "submitting" || !url.trim() || !!formState.error}
							className="flex-2 py-2.5 px-4 bg-blue-600 text-white border-none rounded-md text-sm font-medium cursor-pointer transition-colors hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
						>
							{formState.status === "submitting" ? "Saving…" : "Save"}
						</button>
					)}
					{formState.status === "submitted" &&
						compatibility !== null &&
						compatibility.code !== "compatible" && (
							<div className="w-full">
								<UpdateRequired compatibility={compatibility} />
							</div>
						)}
					{formState.status === "submitted" && compatibility?.code === "compatible" && (
						<div className="w-full">
							{extensionStatus ? (
								<div
									className={`p-3 rounded-md text-sm font-medium ${getStatusBackgroundClass(extensionStatus)} ${getStatusTextClass(extensionStatus)}`}
								>
									{getStatusMessage(extensionStatus, currentVideoTitle)}
								</div>
							) : (
								<div className="p-3 bg-gray-100 rounded-md text-sm text-gray-600">
									{getStatusMessage(ExtensionStatus.Idle, null)}
								</div>
							)}
						</div>
					)}
				</div>
			</form>
		</div>
	);
};

export default App;
