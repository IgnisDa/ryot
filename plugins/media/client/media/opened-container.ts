import { createContext, useContext } from "react";

/** The season or podcast an address inside a title points into, where its page starts. */
export const OpenedContainerContext = createContext<null | string>(null);

export const useOpenedContainer = () => useContext(OpenedContainerContext);
