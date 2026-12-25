import { createContext, useContext } from "react";

/** The name of the title the surrounding screen is about, for notices that outlive the screen. */
export const MediaTitleNameContext = createContext<string | undefined>(undefined);

/** Message arguments that name the title where it is known. */
export const useTitleArguments = () => {
	const name = useContext(MediaTitleNameContext);
	return { name: name ?? "", named: name === undefined ? ("no" as const) : ("yes" as const) };
};
