import { For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { MarketingGlyph, MarketingText } from "@mileniumhq/paperui/marketing";
import { MarketingChrome, DownloadCta } from "../landing/Landing";
import { MarketingHeading } from "../landing/MarketingHeading";
import { Icon, Screenshot } from "../landing/Screenshot";
import { withBase } from "../../utils/base";
import { featuresOf, LEARN_PANELS, storyOf, type FeaturesPanel, type LearnPanel, type StoryPanel } from "./panels";
import { blendField } from "./blend";
import { learnPageText } from "../trademarks";
import { LiveWorld, StillWorld } from "./world/World";

// Slot widths for the screenshot variants (learn.css): the hero is
// min(1040px, 100%) of the padded column; features share a two-column row on
// wide screens and take the full column at 760px and below.
const HERO_SIZES = "(max-width: 1112px) calc(100vw - 48px), 1040px";
const FEATURE_SIZES = "(max-width: 760px) calc(100vw - 48px), 560px";
const CHAPTER_SIZES = "(max-width: 900px) calc(100vw - 48px), 520px";
const INTEGRATION_SIZES = "(max-width: 900px) calc(100vw - 48px), 400px";

// The design size of an intro's lettering (learn.css sets the real one);
// its shadows and grain scale from it.
const LOCKUP_SIZE = 140;

// Each screenshot links to its image file, so it still opens without
// JavaScript; public/js/learn-lightbox.js upgrades the link to open the image
// full screen in the page's one <dialog>.
function ZoomableScreenshot(props: { src: string; alt: string; sizes: string; priority?: boolean }) {
    return (
        <a
            class="learn-shot-link"
            href={withBase(props.src)}
            aria-label={`View full size: ${props.alt}`}
            data-lightbox
        >
            <Screenshot src={props.src} alt={props.alt} sizes={props.sizes} priority={props.priority} />
        </a>
    );
}

export function LearnPage(props: { panel: LearnPanel }) {
    return (
        <div
            class="learn-page"
            data-blend={props.panel.blend?.length ? "" : undefined}
            style={props.panel.blend?.length ? { "--learn-field": blendField(props.panel.blend) } : undefined}
        >
            <MarketingChrome text={learnPageText(props.panel)}>
                <main>
                    <Show when={storyOf(props.panel)}>{(panel) => <StoryPage panel={panel()} />}</Show>
                    <Show when={featuresOf(props.panel)}>{(panel) => <FeaturesPage panel={panel()} />}</Show>
                </main>
                <dialog class="learn-lightbox" aria-label="Screenshot">
                    <button class="learn-lightbox-close" type="button" aria-label="Close">
                        <span class="icon icon-close" aria-hidden="true" />
                    </button>
                    <img class="learn-lightbox-image" alt="" />
                </dialog>
            </MarketingChrome>
        </div>
    );
}

/** The headline and hero screenshot, the features, then the download, the note and the other panels. */
function FeaturesPage(props: { panel: FeaturesPanel }) {
    return (
        <div class="learn-column">
            <section class="learn-hero">
                <div class="learn-identity">
                    <Icon src={props.panel.icon} size={44} />
                    <span>{props.panel.name}</span>
                </div>
                <MarketingHeading level={1} text={props.panel.headline} lines={props.panel.headlineLines} size={76} />
                <p class="learn-intro">{props.panel.description}</p>
                <DownloadCta />
                <figure class="learn-hero-shot screenshot-card">
                    <ZoomableScreenshot src={props.panel.image} alt={props.panel.alt} sizes={HERO_SIZES} priority />
                </figure>
            </section>
            <div class="learn-features">
                <For each={props.panel.features}>
                    {(feature, index) => (
                        <section class={`learn-feature ${index() % 2 ? "learn-feature--reverse" : ""}`} data-reveal>
                            <figure class="learn-feature-shot screenshot-card">
                                <ZoomableScreenshot src={feature.image} alt={feature.alt} sizes={FEATURE_SIZES} />
                            </figure>
                            <div class="learn-feature-copy">
                                <MarketingHeading level={2} text={feature.title} size={42} />
                                <p>{feature.description}</p>
                            </div>
                        </section>
                    )}
                </For>
            </div>
            <section class="learn-outro" data-reveal>
                <MarketingHeading level={2} text={`Get ${props.panel.name}`} size={54} />
                <DownloadCta />
                <Show when={props.panel.note}>
                    <p class="learn-footnote">{props.panel.note}</p>
                </Show>
                <nav class="learn-related" aria-label="Explore more panels">
                    <For each={LEARN_PANELS.filter((panel) => panel.slug !== props.panel.slug)}>
                        {(panel) => (
                            <a href={`/${panel.slug}/`}>
                                <Icon src={panel.icon} size={28} lazy />
                                {panel.name}
                                <span aria-hidden="true">↗</span>
                            </a>
                        )}
                    </For>
                </nav>
            </section>
        </div>
    );
}

/** The glyph between the panel's name, the chapters beside their world, the integrations, then the finale as wide as the page. */
function StoryPage(props: { panel: StoryPanel }) {
    return (
        <>
            <div class="learn-column">
                <section class="learn-hero learn-cover">
                    <h1 class="learn-lockup">
                        <span class="learn-lockup-label">{props.panel.name}</span>
                        <span class="learn-lockup-art" aria-hidden="true">
                            <MarketingText text={props.panel.intro.words[0]} size={LOCKUP_SIZE} fluid deep />
                            <MarketingGlyph class="learn-lockup-glyph" svg={props.panel.intro.glyph} alt="" size={LOCKUP_SIZE} fluid deep />
                            <MarketingText text={props.panel.intro.words[1]} size={LOCKUP_SIZE} fluid deep />
                        </span>
                    </h1>
                    <p class="learn-intro">{props.panel.intro.subtitle}</p>
                    <DownloadCta />
                </section>
                <div class="learn-chapters" data-chapters>
                    <div class="learn-chapters-steps">
                        <For each={props.panel.chapters.steps}>
                            {(chapter, index) => (
                                <section class="learn-chapter" data-chapter={index() + 1}>
                                    <div class="learn-chapter-copy">
                                        <MarketingHeading level={2} text={chapter.title} lines={chapter.lines} size={54} />
                                        <p>{chapter.body}</p>
                                        <figure class="learn-chapter-shot screenshot-card">
                                            <ZoomableScreenshot src={chapter.image.src} alt={chapter.image.alt} sizes={CHAPTER_SIZES} />
                                        </figure>
                                    </div>
                                    <StillWorld name={props.panel.chapters.world} render={`world-${props.panel.chapters.world}-${index() + 1}`} />
                                </section>
                            )}
                        </For>
                    </div>
                    <div class="learn-chapters-stage">
                        <LiveWorld name={props.panel.chapters.world} />
                    </div>
                </div>
                <section class="learn-integrations">
                    <MarketingHeading level={2} text={props.panel.integrations.title} lines={props.panel.integrations.lines} size={54} />
                    <div class="learn-integrations-list">
                        <For each={props.panel.integrations.items}>
                            {(item) => (
                                <div class="learn-integration">
                                    <div class="learn-integration-shot screenshot-card">
                                        {"scene" in item ? (
                                            <Dynamic component={item.scene} />
                                        ) : (
                                            <ZoomableScreenshot src={item.image.src} alt={item.image.alt} sizes={INTEGRATION_SIZES} />
                                        )}
                                    </div>
                                    <MarketingHeading
                                        level={3}
                                        text={item.title}
                                        size={30}
                                        fitLength={Math.max(...props.panel.integrations.items.map((other) => other.title.length))}
                                    />
                                </div>
                            )}
                        </For>
                    </div>
                </section>
            </div>
            <section class="learn-finale">
                <div class="learn-finale-sky">
                    <MarketingHeading level={2} text={props.panel.finale.title} lines={props.panel.finale.lines} size={60} />
                    <p class="learn-finale-lead">{props.panel.finale.body}</p>
                    <DownloadCta />
                </div>
                <div class="learn-finale-world">
                    <LiveWorld name={props.panel.finale.world} still={`world-${props.panel.finale.world}`} />
                </div>
                <ul class="learn-supported" aria-label={`What ${props.panel.name} runs`}>
                    <For each={props.panel.finale.supported}>
                        {(name) => (
                            <li>
                                <span class="icon icon-check" aria-hidden="true" />
                                {name}
                            </li>
                        )}
                    </For>
                </ul>
            </section>
        </>
    );
}
