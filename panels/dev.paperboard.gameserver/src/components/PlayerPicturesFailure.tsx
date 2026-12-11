import { Show } from "solid-js";
import { PaperButton, PaperFlex, PaperQuote } from "@mileniumhq/paperui";
import type { SteamPictures } from "../lib/steamAvatars";
import { t } from "../lang";

/** Why players' pictures are missing, above the list that shows them; the list works without them. */
export default function PlayerPicturesFailure(props: { pictures: SteamPictures }) {
    return (
        <Show when={props.pictures.failure()}>
            {(failure) => (
                <PaperQuote variant="warning" icon="image" title={t("playerPicturesFailure.title")}>
                    <PaperFlex direction="column" gap="half" align="flex-start">
                        <span>{failure().reason}</span>
                        <span>
                            {t("playerPicturesFailure.missing", { count: failure().count })}
                        </span>
                        <PaperButton onClick={() => props.pictures.retry()}>{t("playerPicturesFailure.tryAgain")}</PaperButton>
                    </PaperFlex>
                </PaperQuote>
            )}
        </Show>
    );
}
