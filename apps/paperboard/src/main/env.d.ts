// Build-time values electron-vite reads from apps/paperboard/.env.local
interface ImportMetaEnv {
    readonly MAIN_VITE_GOOGLE_CLIENT_ID?: string;
    readonly MAIN_VITE_GOOGLE_CLIENT_SECRET?: string;
    readonly MAIN_VITE_MICROSOFT_CLIENT_ID?: string;
    readonly MAIN_VITE_DROPBOX_CLIENT_ID?: string;
}

declare module "*?raw" {
    const text: string;
    export default text;
}
declare module "*?inline" {
    const dataUrl: string;
    export default dataUrl;
}
