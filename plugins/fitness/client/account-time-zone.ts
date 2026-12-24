import { deviceTimeZone } from "@ryot-io/plugin-client-sdk/plugin";
import { useUserPreferences } from "@ryot-io/plugin-client-sdk/react";

/** The account's zone, or the device's while the account is out of reach. */
export const useAccountTimeZone = () => useUserPreferences().data?.timeZone ?? deviceTimeZone();
