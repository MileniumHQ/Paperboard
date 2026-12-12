import { ErrorBoundary } from "solid-js";
import { render } from "solid-js/web";
import { PaperButton, PaperEmptyState, PaperFlex, PaperIcon, PaperProvider } from "@mileniumhq/paperui";
import App from "./App";
import { errorMessage } from "@mileniumhq/paperapi";
import { t } from "./lang";

const root = document.getElementById("app");
if (!root) throw new Error("The terminal page has no #app element to render into");

// every panel is its own document: without the provider there is no
// .paperui-root / [data-paperui-theme] contract, so scoped scrollbars,
// selection rules, disabled treatment and forced theming all drop out
render(
    () => (
        <PaperProvider fullWidth fullHeight>
            {/* a screen that can't start says why, instead of leaving the panel blank */}
            <ErrorBoundary
                fallback={(err) => {
                    console.error("[terminal] could not start:", err);
                    return (
                        <PaperFlex fullWidth fullHeight align="center" justify="center" padding="double">
                            <PaperEmptyState icon="error" title={t("start.failed")} description={errorMessage(err)} role="alert">
                                <PaperButton variant="primary" onClick={() => location.reload()}>
                                    <PaperIcon>refresh</PaperIcon> {t("start.reload")}
                                </PaperButton>
                            </PaperEmptyState>
                        </PaperFlex>
                    );
                }}
            >
                <App />
            </ErrorBoundary>
        </PaperProvider>
    ),
    root,
);
