// The parts of PaperUI that need no page: state helpers, sizes in words,
// haptics and the toast calls (PaperToastRegion, a component, draws them), and
// getVarHex, which reads the page only when it's called, for
// code a test runs outside a browser (a page's logic in a Bun test, a
// widget's store). They import nothing but Solid, no component and no CSS.
// A page may import them from here or from "@mileniumhq/paperui"; both are
// the same modules.
export * from "./utils/latest";
export * from "./utils/read";
export * from "./utils/action";
export * from "./utils/keepUnchanged";
export * from "./utils/bytes";
export * from "./utils/savedValue";
export * from "./utils/haptics";
export * from "./utils/hex";
export {
    dismissToast,
    showError,
    showToast,
    type ShowErrorOptions,
    type PaperToastAction,
    type PaperToastOptions,
    type PaperToastVariant,
} from "./utils/toasts";
