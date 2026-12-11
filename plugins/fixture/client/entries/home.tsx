import {
	type ManagedAssetLocator,
	RyotClientError,
	type TemporaryUploadToken,
} from "@ryot-io/plugin-client-sdk";
import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotMutation,
	createRyotQuery,
	formatError,
	ManagedAssetProvider,
	useFormatters,
	useManagedAssetUrl,
	useMessages,
	useRyot,
	useRyotMutation,
	useRyotQuery,
	useRyotTheme,
	useStampedMessages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { Button, FileButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { useState } from "react";

// oxlint-disable-next-line import/no-unassigned-import
import "../styles.css";

import { greetQuery } from "../../shared/greet";
import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import importedLogo from "../imported-logo.png";
import logo from "../logo.svg";
import { fixtureClientPluginCatalogRecipe } from "../query-recipes";
import { fixtureRoute } from "../targets";

const catalogTones = { error: "error", pending: "pending", success: "success" } as const;

const greetingTones = { error: "error", pending: "pending", success: "success" } as const;

const fixtureClientPluginCatalogQuery = createRyotQuery(({ client }) =>
	client.data.query(fixtureClientPluginCatalogRecipe, {}),
);

const greetingQuery = createRyotQuery<string, string>(({ input, client }) =>
	client.data
		.queryDeclared(
			greetQuery,
			{ scope: "user", kind: "plugin", query: "greet", packageId: PLUGIN_PACKAGE_ID },
			{ name: input },
		)
		.pipe(Effect.map(({ greetings }) => greetings.items[0]?.greeting ?? "")),
);

const uploadTones = {
	error: "error",
	idle: "pending",
	pending: "pending",
	success: "success",
} as const;

const uploadMutation = createRyotMutation<File, TemporaryUploadToken>(({ input, client }) =>
	client.uploads.uploadTemporary({ source: input, fileName: input.name, contentType: input.type }),
);

const permanentUploadMutation = createRyotMutation<File, ManagedAssetLocator>(({ input, client }) =>
	client.uploads.uploadPermanent({ source: input, fileName: input.name, contentType: input.type }),
);

function PermanentUploadImage(props: { readonly asset: ManagedAssetLocator }) {
	const url = useManagedAssetUrl(props.asset);
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	return url === undefined ? null : <img src={url} alt={text("home.permanent-upload.image-alt")} />;
}

function ServerGreeting(props: { readonly name: string }) {
	const t = useT();
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const greeting = useRyotQuery(greetingQuery, props.name);
	let message: string = text("home.greeting.pending");
	if (greeting.status === "error") {
		const refused =
			greeting.error instanceof RyotClientError && greeting.error.reason === "query-failed";
		message = formatError(
			t,
			greeting.error,
			refused ? text("home.greeting.refused") : text("home.greeting.unavailable"),
		);
	} else if (greeting.status === "success") {
		message = greeting.data ?? "";
	}
	return (
		<>
			<StatusMessage tone={greetingTones[greeting.status]}>{message}</StatusMessage>
			{greeting.status === "error" ? (
				<Button variant="secondary" onClick={greeting.refetch}>
					{text("common.action.try-again")}
				</Button>
			) : null}
		</>
	);
}

export const Home = () => {
	const ryot = useRyot();
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const message = useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const formatters = useFormatters();
	const theme = useRyotTheme();
	const [greetings, setGreetings] = useState(0);
	const [requested, setRequested] = useState<null | string>(null);
	const [shouldCrash, setShouldCrash] = useState(false);
	const upload = useRyotMutation(uploadMutation);
	const [uploadName, setUploadName] = useState("");
	const permanentUpload = useRyotMutation(permanentUploadMutation);
	const [permanentUploadName, setPermanentUploadName] = useState("");
	const catalog = useRyotQuery(fixtureClientPluginCatalogQuery);
	const permanentAsset = permanentUpload.status === "success" ? permanentUpload.data : undefined;
	const installedPackageIds = formatters
		.list({ type: "conjunction" })
		.format(catalog.data?.map(({ packageId }) => packageId) ?? []);
	let catalogStatusMessage = text("home.catalog.unavailable");
	if (catalog.status === "pending") {
		catalogStatusMessage = text("home.catalog.loading");
	} else if (catalog.status === "success") {
		catalogStatusMessage = text("home.catalog.installed", { packageIds: installedPackageIds });
	}
	let uploadMessage = text("home.upload.prompt");
	if (upload.status === "pending") {
		uploadMessage = text("home.upload.pending", { fileName: uploadName });
	} else if (upload.status === "error") {
		uploadMessage = text("home.upload.failed");
	} else if (upload.status === "success") {
		uploadMessage = text("home.upload.succeeded", {
			fileName: uploadName,
			token: upload.data?.token ?? "",
		});
	}
	let permanentUploadMessage = text("home.permanent-upload.prompt");
	if (permanentUpload.status === "pending") {
		permanentUploadMessage = text("home.upload.pending", { fileName: permanentUploadName });
	} else if (permanentUpload.status === "error") {
		permanentUploadMessage = text("home.permanent-upload.failed");
	} else if (permanentUpload.status === "success") {
		permanentUploadMessage = text("home.permanent-upload.succeeded", {
			fileName: permanentUploadName,
		});
	}

	if (shouldCrash) {
		throw new Error("fixture render failure");
	}

	return (
		<PluginScreenFrame title={message("home.title")}>
			<div className="flex w-full flex-col items-center gap-4 text-text">
				<img alt="" src={logo} className="plugin-logo" />
				<section
					className="flex flex-col items-center gap-3"
					aria-labelledby="fixture-binary-assets-title"
				>
					<h2 id="fixture-binary-assets-title" className="font-display text-heading">
						{text("home.binary-assets.title")}
					</h2>
					<div className="flex items-center gap-2">
						<img
							src={importedLogo}
							className="plugin-logo"
							alt={text("home.binary-assets.imported-logo-alt")}
						/>
						<span>{text("home.binary-assets.imported-logo-label")}</span>
					</div>
					<div className="flex items-center gap-2">
						<div
							role="img"
							className="css-logo"
							aria-label={text("home.binary-assets.css-logo-alt")}
						/>
						<span>{text("home.binary-assets.css-logo-label")}</span>
					</div>
				</section>
				<p className="text-text-muted">{text("home.greeted", { count: greetings })}</p>
				<Button onClick={() => setGreetings((count) => count + 1)}>{text("home.greet")}</Button>
				<Button variant="secondary" onClick={() => setShouldCrash(true)}>
					{text("home.crash")}
				</Button>
				<section
					aria-labelledby="fixture-theme-title"
					className={clsx("w-full max-w-md", "rounded-lg border border-border bg-surface p-4")}
				>
					<h2 id="fixture-theme-title" className="font-display text-heading text-accent-text">
						{text("home.theme.title")}
					</h2>
					<p role="status" aria-live="polite" className="text-body text-text-muted">
						{text("home.theme.resolved-mode")}{" "}
						<strong className="text-accent-text">
							{text("home.theme.mode", { mode: theme.resolvedMode })}
						</strong>
					</p>
					<StatusMessage tone="success" className="mt-2">
						{text("home.theme.synchronized")}
					</StatusMessage>
					<div className="mt-3 rounded-md border border-accent bg-accent-soft p-3 text-body text-text">
						{text("home.theme.accent-sample")}
					</div>
				</section>
				<section
					aria-labelledby="fixture-catalog-title"
					className="flex flex-col items-center gap-2"
				>
					<h2 id="fixture-catalog-title" className="font-display text-heading">
						{text("home.catalog.title")}
					</h2>
					<StatusMessage id="fixture-catalog-status" tone={catalogTones[catalog.status]}>
						{catalogStatusMessage}
					</StatusMessage>
					<Button
						onClick={catalog.refetch}
						disabled={catalog.isFetching}
						aria-describedby="fixture-catalog-status"
					>
						{text("home.catalog.refresh")}
					</Button>
				</section>
				<section
					aria-labelledby="fixture-greeting-title"
					className="flex flex-col items-center gap-2"
				>
					<h2 id="fixture-greeting-title" className="font-display text-heading">
						{text("home.greeting.title")}
					</h2>
					{requested === null ? null : <ServerGreeting name={requested} />}
					<Button onClick={() => setRequested("Ryot")}>{text("home.greeting.fetch")}</Button>
					<Button variant="ghost" onClick={() => setRequested("")}>
						{text("home.greeting.fetch-unnamed")}
					</Button>
				</section>
				<section
					aria-labelledby="fixture-upload-title"
					className="flex flex-col items-center gap-3"
				>
					<h2 id="fixture-upload-title" className="font-display text-heading">
						{text("home.upload.title")}
					</h2>
					<StatusMessage tone={uploadTones[upload.status]}>{uploadMessage}</StatusMessage>
					<FileButton
						accept="text/csv"
						variant="secondary"
						onPick={(file) => {
							setUploadName(file.name);
							upload.mutate(file);
						}}
					>
						{text("home.upload.choose")}
					</FileButton>
				</section>
				<section
					className="flex flex-col items-center gap-3"
					aria-labelledby="fixture-permanent-upload-title"
				>
					<h2 id="fixture-permanent-upload-title" className="font-display text-heading">
						{text("home.permanent-upload.title")}
					</h2>
					<StatusMessage tone={uploadTones[permanentUpload.status]}>
						{permanentUploadMessage}
					</StatusMessage>
					<FileButton
						accept="image/png"
						variant="secondary"
						onPick={(file) => {
							setPermanentUploadName(file.name);
							permanentUpload.mutate(file);
						}}
					>
						{text("home.permanent-upload.choose")}
					</FileButton>
					{permanentAsset === undefined ? null : (
						<ManagedAssetProvider assets={[permanentAsset]}>
							<PermanentUploadImage asset={permanentAsset} />
						</ManagedAssetProvider>
					)}
				</section>
				<PluginLink to={fixtureRoute("/details/item-1", { tab: "stats" })}>
					{text("home.link.item-1")}
				</PluginLink>
				<Button
					variant="secondary"
					onClick={() => ryot.navigation.push(fixtureRoute("/details/item-2"))}
				>
					{text("home.link.item-2")}
				</Button>
				<PluginLink to={fixtureRoute("/full-bleed")}>{text("full-bleed.heading")}</PluginLink>
				<PluginLink to={{ kind: "entity", entityId: "fixture-entity" }}>
					{text("home.link.entity")}
				</PluginLink>
			</div>
		</PluginScreenFrame>
	);
};

export default Home;
