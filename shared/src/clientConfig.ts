import { ref } from "vue";
import type { AccessMap } from "./permissions/permissions";

/** Configuration returned by the API in response to the clientConfigReq socket event. */
export type ClientConfig = {
    syncPagination?: string;
    maxUploadFileSize: number;
    /** Absent from servers that predate the query-language limit. */
    maxQueryLanguages?: number;
    accessMap: AccessMap;
    dataSources?: string[];
};

/** Client-side capability enabled only by a recognized value in the API's clientConfig response. */
export const tuplePaginationSupported = ref(false);
