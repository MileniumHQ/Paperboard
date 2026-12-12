// A page that is only UI: state that lives and dies with the window.
import { createSignal } from "solid-js";
import { PaperButton, PaperCard, PaperFlex, PaperPageHeader, PaperText } from "@mileniumhq/paperui";
import { t } from "../lang";

export default function CounterPage() {
    const [count, setCount] = createSignal(0);

    return (
        <>
            <PaperPageHeader icon="add" title={t("counter.title")} subtitle={t("counter.subtitle")} />
            <PaperCard>
                <PaperFlex direction="column" padding="full" gap="full" align="center">
                    <PaperText size={8} weight={700}>
                        {count()}
                    </PaperText>
                    <PaperFlex direction="row" gap="half">
                        <PaperButton onClick={() => setCount((c) => c - 1)}>{t("counter.decrement")}</PaperButton>
                        <PaperButton onClick={() => setCount((c) => c + 1)}>{t("counter.increment")}</PaperButton>
                        <PaperButton variant="text" onClick={() => setCount(0)}>
                            {t("counter.reset")}
                        </PaperButton>
                    </PaperFlex>
                </PaperFlex>
            </PaperCard>
        </>
    );
}
