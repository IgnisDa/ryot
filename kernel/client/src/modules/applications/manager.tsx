import type { AppDirectory, AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import type { SavedQuestion } from "@ryot-io/contract/modules/applications/questions";
import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Badge,
	Button,
	buttonClassName,
	IconButton,
	Notice,
	Row,
	RowGroup,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useRef, useState } from "react";

import { DemoProtectionMessage } from "#/modules/demo-protection";

import type { ChangeApp } from "./manager-change";
import { CreateApp } from "./manager-create";
import { AppEditor, AppLaunch } from "./manager-editor";
import { ShareTracker } from "./template-export";
import { TemplateInstall } from "./template-install";

export function ApplicationsManager(props: {
	readonly demo: boolean;
	readonly change: ChangeApp;
	readonly reload: () => void;
	readonly directory: AppDirectory;
	readonly currentId: null | string;
	readonly hrefOf: (app: AppProfile) => string;
	readonly questions: readonly SavedQuestion[];
	readonly trackers: readonly ApplicationDestination[];
}) {
	const t = useT();
	const { apps } = props.directory;
	const newRef = useRef<HTMLButtonElement>(null);
	const [creating, setCreating] = useState(false);
	const [editing, setEditing] = useState<null | string>(null);
	const [created, setCreated] = useState<null | string>(null);
	const defaultApp = apps.find((app) => app.isDefault);
	const currentId = props.currentId ?? defaultApp?.id;
	const current = apps.find((app) => app.id === currentId);
	const locked = current?.readOnly === true;
	const disabled = props.demo || locked;
	const defaultName = defaultApp?.name ?? "";
	const editingApp = apps.find((app) => app.id === editing);
	const createdApp = apps.find((app) => app.id === created);
	return (
		<div className="grid gap-6">
			{props.demo ? <DemoProtectionMessage /> : null}
			{locked && defaultApp !== undefined ? (
				<Notice
					tone="info"
					action={
						<a href={props.hrefOf(defaultApp)} className={buttonClassName("secondary", "sm")}>
							{t(kernelMessage("client.apps.open-label", { name: defaultApp.name }))}
						</a>
					}
				>
					{t(kernelMessage("client.apps.locked", { name: defaultApp.name }))}
				</Notice>
			) : null}
			{createdApp === undefined ? null : (
				<Notice
					tone="success"
					title={t(kernelMessage("client.apps.created", { name: createdApp.name }))}
				>
					<div className="mt-2">
						<AppLaunch name={createdApp.name} href={props.hrefOf(createdApp)} />
					</div>
				</Notice>
			)}
			<RowGroup>
				{apps.map((app) => {
					const isCurrent = app.id === currentId;
					return (
						<Row
							key={app.id}
							title={app.name}
							description={t(
								kernelMessage("client.apps.detail", {
									start: app.start,
									current: isCurrent ? "yes" : "no",
									isDefault: app.isDefault ? "yes" : "no",
								}),
							)}
							trailing={
								<span className="flex shrink-0 items-center gap-1">
									{app.readOnly ? (
										<Badge variant="neutral">{t(kernelMessage("client.apps.read-only"))}</Badge>
									) : null}
									{isCurrent ? null : (
										<a
											href={props.hrefOf(app)}
											className={buttonClassName("ghost", "sm")}
											aria-label={t(kernelMessage("client.apps.open-label", { name: app.name }))}
										>
											{t(kernelMessage("client.apps.open"))}
										</a>
									)}
									<IconButton
										size="sm"
										onClick={() => setEditing(app.id)}
										label={t(kernelMessage("client.apps.edit-label", { name: app.name }))}
									>
										<AppIcon name="pencil" />
									</IconButton>
								</span>
							}
						/>
					);
				})}
			</RowGroup>
			<div className="grid gap-2">
				<div className="flex flex-wrap items-start gap-2">
					{disabled ? null : (
						<Button ref={newRef} variant="secondary" onClick={() => setCreating(true)}>
							<AppIcon name="plus" />
							{t(kernelMessage("client.apps.new"))}
						</Button>
					)}
					<TemplateInstall
						disabled={disabled}
						onInstalled={setCreated}
						directory={props.directory}
					/>
					<ShareTracker />
				</div>
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.template-export.links"))}
				</p>
			</div>
			{creating ? (
				<CreateApp
					apps={apps}
					triggerRef={newRef}
					change={props.change}
					trackers={props.trackers}
					onClose={() => setCreating(false)}
					onCreated={(id) => {
						setCreating(false);
						setCreated(id);
					}}
				/>
			) : null}
			{editingApp === undefined ? null : (
				<AppEditor
					app={editingApp}
					key={editingApp.id}
					disabled={disabled}
					change={props.change}
					reload={props.reload}
					defaultName={defaultName}
					questions={props.questions}
					onClose={() => setEditing(null)}
					launchHref={props.hrefOf(editingApp)}
				/>
			)}
		</div>
	);
}
