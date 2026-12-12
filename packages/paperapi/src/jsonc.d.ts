// lang/*.jsonc files, imported as the strings they hold (see strings.ts)
declare module "*.jsonc" {
    const strings: import("./strings").StringTree;
    export default strings;
}
