import { createContext, type ReactNode, useContext, useMemo } from "react";

type Viewport = { readonly compact: boolean; readonly safeAreaBottom: number };

const ViewportContext = createContext<Viewport>({ compact: false, safeAreaBottom: 0 });

export const useViewport = () => useContext(ViewportContext);

export function ViewportProvider({
	compact,
	children,
	safeAreaBottom,
}: Viewport & { readonly children: ReactNode }) {
	const value = useMemo(() => ({ compact, safeAreaBottom }), [compact, safeAreaBottom]);
	return <ViewportContext value={value}>{children}</ViewportContext>;
}
