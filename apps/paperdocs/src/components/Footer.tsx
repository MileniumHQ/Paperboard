import { PaperText } from "@mileniumhq/paperui";
import { For } from "solid-js";
import { withBase } from "../utils/base";
import { DOCS_LINKS, FOOTER_SITE_LINKS, LEARN_LINKS } from "../site/links";
import styles from "./footer.module.css";

interface FooterLink {
    label: string;
    href: string;
}

// Link contents come from src/site/links.ts (one source for the docs SPA,
// the prerendered root pages, and the injected landing chrome). All hrefs are
// site-root absolute; docs links carry their /docs prefix already.
const ABOUT_LINKS: FooterLink[] = [
    { label: "About Paperboard", href: "/" },
    ...LEARN_LINKS.map(({ label, href }) => ({ label, href })),
];

function XIcon() {
    return (
        <svg viewBox="1.254 2.25 21.573 19.5" fill="currentColor" aria-hidden="true">
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.657l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
        </svg>
    );
}

function GitHubIcon() {
    return (
        <svg viewBox="0.5 0.5 23 22.443" fill="currentColor" aria-hidden="true">
            <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2.17c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
        </svg>
    );
}

function TikTokIcon() {
    return (
        <svg viewBox="1.574 0 20.851 24" fill="currentColor" aria-hidden="true">
            <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07Z" />
        </svg>
    );
}

function YouTubeIcon() {
    return (
        <svg viewBox="0 3.545 24 16.91" fill="currentColor" aria-hidden="true">
            <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
        </svg>
    );
}

function LinkColumn(props: { heading: string; links: FooterLink[] }) {
    return (
        <nav class={styles.column} aria-label={props.heading}>
            <PaperText
                as="h3"
                size={2}
                weight={700}
                class={styles.heading}
            >
                {props.heading}
            </PaperText>
            <For each={props.links}>
                {(link) => (
                    <a class={styles.link} href={link.href}>
                        {link.label}
                    </a>
                )}
            </For>
        </nav>
    );
}

export function Footer() {
    const wordmarkMask = `url(${withBase("/milenium.svg")})`;

    return (
        <footer class={styles.footer}>
            <div class={styles.inner}>
                <LinkColumn heading="Learn" links={ABOUT_LINKS} />
                <LinkColumn heading="Docs" links={DOCS_LINKS} />
                <LinkColumn heading="Site" links={FOOTER_SITE_LINKS} />
            </div>
            <div class={styles.bottom}>
                <PaperText size={2}>
                    &copy; {new Date().getFullYear()} Milenium
                </PaperText>
                <div class={styles.right}>
                    <a
                        class={styles.social}
                        href="https://x.com/PaperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="X"
                    >
                        <XIcon />
                    </a>
                    <a
                        class={styles.social}
                        href="https://github.com/MileniumHQ/Paperboard"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="GitHub"
                    >
                        <GitHubIcon />
                    </a>
                    <a
                        class={styles.social}
                        href="https://www.tiktok.com/@paperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="TikTok"
                    >
                        <TikTokIcon />
                    </a>
                    <a
                        class={styles.social}
                        href="https://www.youtube.com/@PaperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="YouTube"
                    >
                        <YouTubeIcon />
                    </a>
                    <span class={styles.separator} aria-hidden="true" />
                    <a
                        class={styles.mileniumLink}
                        href="https://mileniumhq.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Milenium"
                    >
                        <span
                            class={styles.milenium}
                            style={{
                                "-webkit-mask-image": wordmarkMask,
                                "mask-image": wordmarkMask,
                            }}
                        />
                    </a>
                </div>
            </div>
        </footer>
    );
}
