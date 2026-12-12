// Where a computer's daemon answers for panel file transfers, from the
// paired-computer pool. Kept apart from panelFileTransfer.ts so that module
// can be exercised without constructing the pool.
import connectionPool from "./communication/papercrane/ConnectionPool";
import { PanelFileTransferError } from "../shared/fileTransfer";
import { isLoopback } from "./communication/papercrane/probeTarget";
import type { DaemonEndpoint } from "./panelFileTransfer";
import { t } from "../shared/lang";

export function poolEndpoint(computerId: string): DaemonEndpoint {
    let client: ReturnType<typeof connectionPool.getClient>;
    try {
        client = connectionPool.getClient(computerId);
    } catch (err) {
        throw new PanelFileTransferError("unreachable", (err as Error).message);
    }
    const token = client.getToken();
    if (!token) throw new PanelFileTransferError("unreachable", t("fileTransfer.notConnected", { computer: computerId }));
    const host = client.getHost();
    const cert = client.getCert();
    if (!isLoopback(host) && !cert) {
        throw new PanelFileTransferError("unreachable", t("connection.noCert", { host }));
    }
    return { host, port: client.getPort(), token, ...(isLoopback(host) ? {} : { cert }) };
}
