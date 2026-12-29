import { BUILTIN_CN_PROVIDERS } from "./builtin-cn";
import { BUILTIN_GLOBAL_AND_PARTNER_PROVIDERS } from "./builtin-global";
import type { ProviderCatalog } from "./types";

export const BUILTIN_PROVIDER_CATALOG_VERSION = "2026.12.29.1";

export const BUILTIN_PROVIDER_CATALOG: ProviderCatalog = {
  version: BUILTIN_PROVIDER_CATALOG_VERSION,
  providers: [
    ...BUILTIN_CN_PROVIDERS,
    ...BUILTIN_GLOBAL_AND_PARTNER_PROVIDERS,
  ],
};
