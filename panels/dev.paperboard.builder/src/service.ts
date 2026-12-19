import { blocksApi, definePanelService } from "@mileniumhq/paperapi";
import { builderBlocks, PRESSED } from "./blocks";
import { t } from "./lang";
import { builderContract, PANEL_ID } from "./lib/contract";
import { cancelImage, finishImage, putImage, readImage, sweepImages } from "./service/images";
import { Sites } from "./service/sites";

const blocks = blocksApi.panel(PANEL_ID);
let sites: Sites;

export default definePanelService({
    contract: builderContract,
    async onInit(ctx) {
        sites = new Sites(ctx);
        await sites.init();
        // a site that couldn't be read may show pictures no other site does: none go until every site reads
        if (sites.complete()) await sweepImages(sites.pages());
        await blocks.register(() => builderBlocks(sites));
    },
    calls: {
        createSite: ({ name }) => sites.create(name),
        renameSite: ({ site, name }) => sites.rename(site, name),
        duplicateSite: ({ site }) => sites.duplicate(site),
        deleteSite: ({ site }) => sites.delete(site),
        loadSite: ({ site }) => sites.load(site),
        saveSite: ({ site, document, base, renamed }) => sites.save(site, document, base, renamed),
        fireEvent: ({ page, event }) => {
            if (!sites.events(page).has(event)) throw new Error(t("service.event", { event }));
            return blocks.fire(PRESSED, { page, event });
        },
        readImage: ({ name, offset }) => readImage(name, offset),
        putImage: ({ name, offset, data }) => putImage(name, offset, data),
        finishImage: ({ name }) => finishImage(name),
        cancelImage: ({ name }) => cancelImage(name),
    },
});
