import { blocksApi, definePanelService } from "@mileniumhq/paperapi";
import { builderBlocks, PRESSED } from "./blocks";
import { t } from "./lang";
import { builderContract, PANEL_ID } from "./lib/contract";
import { cancelImage, finishImage, putImage, readImage, sweepImages } from "./service/images";
import { Pages } from "./service/pages";

const blocks = blocksApi.panel(PANEL_ID);
let pages: Pages;

export default definePanelService({
    contract: builderContract,
    async onInit(ctx) {
        pages = new Pages(ctx);
        await pages.init();
        // a page that couldn't be read may show pictures no other page does: none go until every page reads
        if (pages.complete()) await sweepImages(pages.documents());
        await blocks.register(() => builderBlocks(pages));
    },
    calls: {
        createPage: ({ name }) => pages.create(name),
        renamePage: ({ id, name }) => pages.rename(id, name),
        closePage: ({ id }) => pages.close(id),
        reorderPages: ({ ids }) => pages.reorder(ids),
        loadPage: ({ id }) => pages.load(id),
        savePage: ({ id, document, renamed }) => pages.save(id, document, renamed),
        fireEvent: ({ page, event }) => {
            if (!pages.events(page).has(event)) throw new Error(t("service.event", { event }));
            return blocks.fire(PRESSED, { page, event });
        },
        readImage: ({ name, offset }) => readImage(name, offset),
        putImage: ({ name, offset, data }) => putImage(name, offset, data),
        finishImage: ({ name }) => finishImage(name),
        cancelImage: ({ name }) => cancelImage(name),
    },
});
