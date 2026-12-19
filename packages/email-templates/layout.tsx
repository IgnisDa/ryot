import { brand, fontFamilies, palette } from "@ryot-io/brand";
import type { TextDirection } from "@ryot-io/i18n/locale";
import type { ReactNode } from "react";
import {
	Body,
	Container,
	Head,
	Heading,
	Html,
	Img,
	Link,
	Preview,
	Section,
	Tailwind,
} from "react-email";

export type LayoutProps = {
	lang: string;
	dir: TextDirection;
	headingText: string;
	previewText: string;
	children: ReactNode;
};

const brandName = "Ryot";
const copyright = "©";
const copyrightYear = new Date().getFullYear();

const colors = {
	ink: brand.ink,
	page: brand.page,
	line: brand.line,
	pine: brand.pine,
	muted: brand.muted,
	ember: brand.ember,
	"ember-ink": brand.emberInk,
	surface: palette.light.surface,
	link: palette.light["accent-text"],
};

const Layout = (props: LayoutProps) => (
	<Html dir={props.dir} lang={props.lang}>
		<Head />
		<Preview>{props.previewText}</Preview>
		<Tailwind config={{ theme: { extend: { colors } } }}>
			<Body className="m-0 bg-page text-ink" style={{ fontFamily: fontFamilies.ui }}>
				<Container className="mx-auto max-w-xl px-0 py-10">
					<Section className="rounded-t-lg bg-pine px-8 py-5">
						<Img
							width="40"
							height="40"
							alt={brandName}
							src="https://ryot.io/icon.png"
							className="rounded-full bg-surface p-1"
						/>
					</Section>
					<Section className="rounded-b-lg border border-solid border-line border-t-0 bg-surface px-8 pt-6 pb-8">
						<Heading className="m-0 text-2xl leading-tight font-semibold text-ink">
							{props.headingText}
						</Heading>
						<Section className="pt-4">{props.children}</Section>
					</Section>
					<Section className="px-8 pt-6">
						<Link href="https://ryot.io" className="text-xs text-muted">
							{brandName} {copyright} {copyrightYear}
						</Link>
					</Section>
				</Container>
			</Body>
		</Tailwind>
	</Html>
);

export default Layout;
