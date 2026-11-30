import { Fragment, type ReactNode } from "react";

export type IndexCardRow = readonly [label: string, value: ReactNode];

type IndexCardHeadProps = { call: string; kind: string; title: ReactNode };

export const IndexCardHead = (props: IndexCardHeadProps) => (
	<div className="card-head">
		<span className="call">{props.call}</span>
		<span>
			<span className="kind">{props.kind}</span>
			<br />
			<span className="ttl">{props.title}</span>
		</span>
	</div>
);

export const IndexCardRows = (props: { rows: readonly IndexCardRow[] }) => (
	<dl>
		{props.rows.map(([label, value]) => (
			<Fragment key={label}>
				<dt>{label}</dt>
				<dd>{value}</dd>
			</Fragment>
		))}
	</dl>
);

export const CardStack = (props: { variant: string; children: ReactNode }) => (
	<div className={`drawer ${props.variant}`}>
		<div className="stack">{props.children}</div>
	</div>
);

export const IndexCard = (
	props: IndexCardHeadProps & { label: string; rows: readonly IndexCardRow[] },
) => (
	<article className="card" aria-label={props.label}>
		<IndexCardHead call={props.call} kind={props.kind} title={props.title} />
		<IndexCardRows rows={props.rows} />
	</article>
);
