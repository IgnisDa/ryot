import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Field, TextField } from "@ryot-io/plugin-ui-sdk";
import { slugify } from "@ryot-io/ts-utils/slug";
import { useState } from "react";

export const usePageIdentity = (initialName = "") => {
	const [name, setName] = useState(initialName);
	const [slug, setSlug] = useState<null | string>(null);
	return {
		name,
		setSlug,
		setName,
		slug: slug ?? slugify(name),
		complete: name.trim() !== "" && (slug ?? slugify(name)).trim() !== "",
	};
};

export function PageIdentityFields(props: {
	readonly disabled: boolean;
	readonly identity: ReturnType<typeof usePageIdentity>;
}) {
	const t = useT();
	const { identity } = props;
	return (
		<>
			<Field label={t(kernelMessage("client.page-authoring.identity.name"))}>
				{(control) => (
					<TextField
						{...control}
						required
						value={identity.name}
						disabled={props.disabled}
						onChange={(event) => identity.setName(event.target.value)}
					/>
				)}
			</Field>
			<Field label={t(kernelMessage("client.page-authoring.identity.address"))}>
				{(control) => (
					<TextField
						{...control}
						required
						className="font-mono"
						value={identity.slug}
						disabled={props.disabled}
						onChange={(event) => identity.setSlug(event.target.value)}
					/>
				)}
			</Field>
		</>
	);
}
