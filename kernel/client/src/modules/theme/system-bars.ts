import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { palette, pineSurface, type Theme } from "@ryot-io/brand";
import { Effect } from "effect";

export type SystemBarsAppearance = {
	readonly top: string;
	readonly mode: Theme;
	readonly bottom: string;
};

const windowColors = registerPlugin<{
	paint(colors: { top: string; bottom: string }): Promise<void>;
}>("WindowColors");

export const systemBarsAppearance = (mode: Theme, bottomBar: boolean): SystemBarsAppearance => ({
	mode,
	top: palette[mode].bg,
	bottom: (bottomBar ? pineSurface[mode].bg : undefined) ?? palette[mode].bg,
});

/** Android WebViews before 140 cannot draw behind the system bars, so the window there is coloured too. */
export const paintSystemBars = ({ top, mode, bottom }: SystemBarsAppearance) =>
	Capacitor.isNativePlatform()
		? Effect.tryPromise(() =>
				SystemBars.setStyle({
					style: mode === "dark" ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
				}),
			).pipe(
				Effect.andThen(
					Capacitor.getPlatform() === "android"
						? Effect.tryPromise(() => windowColors.paint({ top, bottom }))
						: Effect.void,
				),
				Effect.catch((error) => Effect.logWarning("Colouring the system bars failed", error)),
			)
		: Effect.void;
