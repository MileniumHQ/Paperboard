// Builder's background service: it keeps the pages, their documents and
// their values, fires a page's button events into Blocks, and registers
// Builder's blocks (src/blocks.ts). The work lives in src/service/.
import { definePanelService } from "@mileniumhq/paperapi";
import { builderContract } from "./lib/contract";

// the contract is settled before the service behind it: every call says so until src/service/ answers it
const notBuilt = (call: string) => (): never => {
    throw new Error(`Builder's service doesn't answer ${call} yet`);
};

export default definePanelService({
    contract: builderContract,
    calls: {
        createPage: notBuilt("createPage"),
        renamePage: notBuilt("renamePage"),
        closePage: notBuilt("closePage"),
        reorderPages: notBuilt("reorderPages"),
        loadPage: notBuilt("loadPage"),
        savePage: notBuilt("savePage"),
        fireEvent: notBuilt("fireEvent"),
    },
});
