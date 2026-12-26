import {
	type PageAudience,
	PublicAddress,
	publicPath,
	type SharedPageSummary,
} from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	CopyField,
	DestructiveConfirmation,
	entitlementActionLabel,
	Field,
	MenuButton,
	RadioList,
	Skeleton,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect, Schema } from "effect";
import { useState } from "react";

import { useShareAction } from "#/modules/device/share";
import { useEntitlement } from "#/modules/entitlements/context";

import { SharingFailure } from "./controls";
import {
	addLinkMutation,
	audienceMutation,
	linkQuery,
	removeLinkMutation,
	resetLinkMutation,
	sharingMessage,
} from "./service";

type PageLink = SharedPageSummary["links"][number];

const isAddress = Schema.is(PublicAddress);

const done = (effect: Effect.Effect<unknown, unknown>, then: () => void = () => undefined) =>
	void Effect.runPromise(
		effect.pipe(Effect.match({ onSuccess: then, onFailure: () => undefined })),
	);

export type SharedAudience = Exclude<PageAudience, "private">;

type Change = Removal | { readonly kind: "private" };

type Removal = { readonly link: PageLink; readonly kind: "reset" | "delete" };
function LinkDates({ link }: { readonly link: PageLink }) {
	const t = useT();
	const format = useFormatters().dateTime({ timeStyle: "short", dateStyle: "medium" });
	return (
		<>
			{link.expiresAt ? (
				<span className="block">
					{t(
						kernelMessage("client.shared-pages.expires", {
							time: format.format(new Date(link.expiresAt)),
						}),
					)}
				</span>
			) : null}
			{link.openedAt ? (
				<span className="block">
					{t(
						kernelMessage("client.shared-pages.opened", {
							time: format.format(new Date(link.openedAt)),
						}),
					)}
				</span>
			) : null}
		</>
	);
}

/** One link to the page, ready to send. */
function PageLinkField({ link, page }: { readonly page: string; readonly link: PageLink }) {
	const t = useT();
	const share = useShareAction();
	const read = useRyotQuery(linkQuery, { page, link: link.id });
	if (read.isError) {
		return <SharingFailure error={read.error} />;
	}
	return read.data ? (
		<CopyField
			href={read.data.url}
			value={read.data.url}
			action={share({ url: read.data.url })}
			label={link.label ?? t(kernelMessage("client.shared-pages.link"))}
			{...(link.openedAt || link.expiresAt ? { hint: <LinkDates link={link} /> } : {})}
		/>
	) : (
		<Skeleton className="h-16 rounded-md" />
	);
}

const sharedAudiences = (
	t: ReturnType<typeof useT>,
	pro: boolean,
	current?: PageAudience,
): readonly {
	readonly label: Text;
	readonly disabled?: boolean;
	readonly description?: Text;
	readonly value: SharedAudience;
}[] => [
	{
		value: "link",
		label: t(kernelMessage("client.shared-pages.audience.link")),
		description: t(kernelMessage("client.shared-pages.audience.link-hint")),
	},
	{
		value: "public",
		disabled: !pro && current !== "public",
		description: t(kernelMessage("client.shared-pages.audience.public-hint")),
		label: entitlementActionLabel(
			t,
			t(kernelMessage("client.shared-pages.audience.public")),
			"pro",
			pro,
		),
	},
];

const confirmations = {
	reset: {
		action: kernelMessage("client.shared-pages.reset"),
		title: kernelMessage("client.shared-pages.reset-title"),
		detail: kernelMessage("client.shared-pages.reset-detail"),
	},
	private: {
		title: kernelMessage("client.shared-pages.private-title"),
		detail: kernelMessage("client.shared-pages.private-detail"),
		action: kernelMessage("client.shared-pages.private-action"),
	},
	delete: {
		action: kernelMessage("client.shared-pages.delete-link"),
		title: kernelMessage("client.shared-pages.delete-link-title"),
		detail: kernelMessage("client.shared-pages.delete-link-detail"),
	},
} as const;

export function FirstAudience(props: {
	readonly value: SharedAudience;
	readonly onChange: (audience: SharedAudience) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	return (
		<RadioList
			variant="card"
			value={props.value}
			onChange={props.onChange}
			options={sharedAudiences(t, pro)}
			label={t(kernelMessage("client.shared-pages.audience"))}
		/>
	);
}

/** Who can open a published page, and the links they use. */
export function PageAccess({
	page,
	origin,
	suggested,
	onPrivate,
	addressFirst,
}: {
	readonly origin: string;
	/** The profile name the owner already uses for another page. */
	readonly suggested: string;
	readonly onPrivate?: () => void;
	readonly addressFirst?: boolean;
	readonly page: SharedPageSummary;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const audience = useRyotMutation(audienceMutation);
	const reset = useRyotMutation(resetLinkMutation);
	const remove = useRyotMutation(removeLinkMutation);
	const [adding, setAdding] = useState(false);
	const [addressing, setAddressing] = useState(addressFirst === true);
	const [change, setChange] = useState<null | Change>(null);
	const shared = { reset, delete: remove, private: audience }[change?.kind ?? "private"];
	const choose = (next: PageAudience) => {
		if (next === page.audience) {
			setAddressing(false);
		} else if (next === "public") {
			setAddressing(true);
		} else if (next === "private") {
			setChange({ kind: "private" });
		} else {
			done(audience.mutateEffect({ page: page.page, audience: "link" }));
		}
	};
	const closeChange = () => setChange(null);
	const confirm = () => {
		if (!change) {
			return;
		}
		if (change.kind === "private") {
			done(audience.mutateEffect({ page: page.page, audience: "private" }), () => {
				closeChange();
				onPrivate?.();
			});
		} else {
			const input = { page: page.page, link: change.link.id };
			done(
				change.kind === "reset" ? reset.mutateEffect(input) : remove.mutateEffect(input),
				closeChange,
			);
		}
	};
	const copy = change === null ? null : confirmations[change.kind];
	const links = [...page.links].sort(
		(left, right) => Number(left.label !== null) - Number(right.label !== null),
	);
	return (
		<div className="grid min-w-0 gap-6">
			{page.audience === "public" && page.address ? (
				<PublicLink page={page} origin={origin} address={page.address} />
			) : null}
			{links.map((link) => (
				<div key={link.id} className="flex min-w-0 items-start gap-1">
					<div className="min-w-0 flex-1">
						<PageLinkField link={link} page={page.page} />
					</div>
					<div className="pt-6">
						<LinkMenu link={link} onChange={setChange} />
					</div>
				</div>
			))}
			{pro && !adding ? (
				<Button
					size="sm"
					variant="secondary"
					onClick={() => setAdding(true)}
					className="-mt-2 justify-self-start"
				>
					<AppIcon name="plus" />
					{t(kernelMessage("client.shared-pages.another-link"))}
				</Button>
			) : null}
			{adding ? <AddLink page={page.page} onClose={() => setAdding(false)} /> : null}
			<div className="grid gap-2.5">
				<h3 className="text-label font-semibold">
					{t(kernelMessage("client.shared-pages.audience"))}
				</h3>
				<RadioList
					variant="card"
					onChange={choose}
					value={addressing ? "public" : page.audience}
					label={t(kernelMessage("client.shared-pages.audience"))}
					options={[
						{
							value: "private" as const,
							label: t(kernelMessage("client.shared-pages.audience.private")),
						},
						...sharedAudiences(t, pro, page.audience),
					]}
				/>
				{page.audience === "public" && pro && !addressing ? (
					<Button variant="link" className="justify-self-start" onClick={() => setAddressing(true)}>
						{t(kernelMessage("client.shared-pages.edit-address"))}
					</Button>
				) : null}
			</div>
			{addressing ? (
				<AddressForm
					page={page}
					origin={origin}
					suggested={suggested}
					onClose={() => setAddressing(false)}
				/>
			) : null}
			{change === null ? <SharingFailure error={audience.error} /> : null}
			{copy === null ? null : (
				<DestructiveConfirmation
					onConfirm={confirm}
					title={t(copy.title)}
					onClose={closeChange}
					detail={t(copy.detail)}
					pending={shared.isPending}
					actionLabel={t(copy.action)}
					errorMessage={shared.error ? t(sharingMessage(shared.error)) : undefined}
				/>
			)}
		</div>
	);
}

function LinkMenu({
	link,
	onChange,
}: {
	readonly link: PageLink;
	readonly onChange: (change: Removal) => void;
}) {
	const t = useT();
	return (
		<MenuButton
			label={t(kernelMessage("client.shared-pages.link-actions"))}
			items={[
				{
					key: "reset",
					icon: "refresh-cw",
					onSelect: () => onChange({ link, kind: "reset" }),
					label: t(kernelMessage("client.shared-pages.reset")),
				},
				...(link.label === null
					? []
					: [
							{
								key: "delete",
								icon: "trash-2",
								destructive: true,
								onSelect: () => onChange({ link, kind: "delete" }),
								label: t(kernelMessage("client.shared-pages.delete-link")),
							},
						]),
			]}
		/>
	);
}

function PublicLink({
	page,
	origin,
	address,
}: {
	readonly origin: string;
	readonly address: PublicAddress;
	readonly page: SharedPageSummary;
}) {
	const t = useT();
	const share = useShareAction();
	const url = origin + publicPath(address);
	const code = `<iframe src="${origin}/embed${publicPath(address)}" title="${page.title.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}" width="100%" height="640" loading="lazy"></iframe>`;
	return (
		<>
			<CopyField
				href={url}
				value={url}
				action={share({ url })}
				label={t(kernelMessage("client.shared-pages.address"))}
			/>
			{address.embed ? (
				<CopyField
					multiline
					value={code}
					action={share({ text: code })}
					label={t(kernelMessage("client.shared-pages.embed-code"))}
				/>
			) : null}
		</>
	);
}

function AddLink({ page, onClose }: { readonly page: string; readonly onClose: () => void }) {
	const t = useT();
	const add = useRyotMutation(addLinkMutation);
	const [label, setLabel] = useState("");
	const [expiry, setExpiry] = useState("");
	return (
		<form
			className="grid gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				const expiresAt = new Date(`${expiry}T23:59:59`);
				done(
					add.mutateEffect({
						page,
						label: label.trim(),
						...(expiry === "" ? {} : { expiresAt: expiresAt.toISOString() }),
					}),
					onClose,
				);
			}}
		>
			<Field label={t(kernelMessage("client.shared-pages.link-for"))}>
				{(control) => (
					<TextField
						{...control}
						required
						autoFocus
						value={label}
						maxLength={180}
						onChange={(event) => setLabel(event.currentTarget.value)}
					/>
				)}
			</Field>
			<Field optional label={t(kernelMessage("client.shared-pages.expiry"))}>
				{(control) => (
					<TextField
						{...control}
						type="date"
						value={expiry}
						onChange={(event) => setExpiry(event.currentTarget.value)}
					/>
				)}
			</Field>
			<SharingFailure error={add.error} />
			<div className="flex flex-wrap gap-2">
				<Button type="submit" loading={add.isPending} disabled={label.trim() === ""}>
					{t(kernelMessage("client.shared-pages.add-link"))}
				</Button>
				<Button type="button" onClick={onClose} variant="secondary">
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			</div>
		</form>
	);
}

function AddressForm({
	page,
	origin,
	onClose,
	suggested,
}: {
	readonly origin: string;
	readonly suggested: string;
	readonly onClose: () => void;
	readonly page: SharedPageSummary;
}) {
	const t = useT();
	const audience = useRyotMutation(audienceMutation);
	const [handle, setHandle] = useState(page.address?.handle ?? suggested);
	const [path, setPath] = useState(page.address?.path ?? "");
	const [indexed, setIndexed] = useState(page.address?.indexed ?? false);
	const [embed, setEmbed] = useState(page.address?.embed ?? false);
	const [invalid, setInvalid] = useState(false);
	const address = { embed, handle, indexed, ...(path === "" ? {} : { path }) };
	const field = (value: string, change: (next: string) => void) => ({
		value,
		maxLength: 40,
		autoCorrect: "off",
		autoComplete: "off",
		autoCapitalize: "none",
		onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
			setInvalid(false);
			change(event.currentTarget.value.toLowerCase());
		},
	});
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (!isAddress(address)) {
					setInvalid(true);
					return;
				}
				done(audience.mutateEffect({ address, page: page.page, audience: "public" }), onClose);
			}}
		>
			<Field
				label={t(kernelMessage("client.shared-pages.handle"))}
				error={invalid ? t(kernelMessage("error.publishing.address")) : undefined}
			>
				{(control) => <TextField {...control} {...field(handle, setHandle)} />}
			</Field>
			<Field
				optional
				label={t(kernelMessage("client.shared-pages.path"))}
				hint={
					<span className="break-all">
						{origin}
						{publicPath({ ...address, handle: handle || "…" })}
					</span>
				}
			>
				{(control) => <TextField {...control} {...field(path, setPath)} />}
			</Field>
			<div className="divide-y divide-border border-y border-border">
				<SwitchRow
					checked={indexed}
					onChange={setIndexed}
					title={t(kernelMessage("client.shared-pages.indexed"))}
				/>
				<SwitchRow
					checked={embed}
					onChange={setEmbed}
					title={t(kernelMessage("client.shared-pages.embed"))}
				/>
			</div>
			<SharingFailure error={audience.error} />
			<div className="flex flex-wrap gap-2">
				<Button type="submit" loading={audience.isPending}>
					{t(
						page.audience === "public"
							? kernelMessage("common.action.save")
							: kernelMessage("client.shared-pages.make-public"),
					)}
				</Button>
				<Button type="button" onClick={onClose} variant="secondary">
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			</div>
		</form>
	);
}
