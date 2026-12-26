import { ryoMark } from "@ryot-io/brand/ryo";
import { useId } from "react";

export const RyoMark = (props: { label?: string }) => {
	const gradient = `ryo-${useId().replaceAll(/[^\w-]/g, "")}`;
	const { catchlight } = ryoMark.eyes;
	return (
		<svg
			className="sprite"
			aria-label={props.label}
			viewBox={ryoMark.viewBox}
			role={props.label ? "img" : undefined}
			aria-hidden={props.label ? undefined : true}
		>
			<defs>
				<linearGradient x1="0" y1="0" x2="0" y2="1" id={gradient}>
					{ryoMark.flameStops.map((stop) => (
						<stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
					))}
				</linearGradient>
			</defs>
			<ellipse {...ryoMark.shadow} className="ryo-shadow" />
			<path d={ryoMark.flame} fill={`url(#${gradient})`} />
			<ellipse {...ryoMark.glow} fill={ryoMark.highlight} />
			<ellipse {...ryoMark.shine} fill={ryoMark.highlight} />
			{ryoMark.cheeks.xs.map((x) => (
				<ellipse
					cx={x}
					key={x}
					className="ryo-cheek"
					cy={ryoMark.cheeks.cy}
					rx={ryoMark.cheeks.rx}
					ry={ryoMark.cheeks.ry}
					opacity={ryoMark.cheeks.opacity}
				/>
			))}
			{ryoMark.eyes.xs.map((x) => (
				<g key={x}>
					<circle cx={x} r={ryoMark.eyes.r} className="ryo-ink" cy={ryoMark.eyes.cy} />
					<circle
						cx={x + catchlight.dx}
						fill={ryoMark.highlight}
						cy={ryoMark.eyes.cy + catchlight.dy}
						r={ryoMark.eyes.r * catchlight.scale}
					/>
				</g>
			))}
			<path d={ryoMark.mouth.d} className="ryo-ink-line" strokeWidth={ryoMark.mouth.width} />
		</svg>
	);
};
