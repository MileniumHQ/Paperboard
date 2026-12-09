import { For } from "solid-js";
import {
    PaperButton,
    PaperFlex,
    PaperGrid,
    PaperPageHeader,
    PaperSeparator,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";
import styles from "../site.module.css";

// The files under /brand/ are copies of branding/ at the repo root;
// scripts/check-marketing-artifacts.mjs fails the build when they drift.
interface LogoFile {
    id: string;
    title: string;
    description: string;
    file: string;
    /** the tile it is shown on */
    background: "light" | "dark";
}

const LOGOS: LogoFile[] = [
    {
        id: "light",
        title: "Logo for light backgrounds",
        description: "Dark lettering, for white and light surfaces.",
        file: "paperboard-light",
        background: "light",
    },
    {
        id: "dark",
        title: "Logo for dark backgrounds",
        description: "White lettering, for black and dark surfaces.",
        file: "paperboard-dark",
        background: "dark",
    },
    {
        id: "icon",
        title: "Icon",
        description: "The mark alone, for small spaces.",
        file: "paperboard-icon",
        background: "light",
    },
];

interface BrandColor {
    name: string;
    hex: string;
    use: string;
}

// PaperUI's own tokens (packages/paperui/src/styles/colors.css), per theme.
const LIGHT_COLORS: BrandColor[] = [
    { name: "Primary blue", hex: "#217BF4", use: "Buttons, links, and selection." },
    { name: "Primary deep", hex: "#025DC9", use: "Edges under blue controls, and blue text." },
    { name: "Text", hex: "#0F1319", use: "Body text and the light logo's lettering." },
    { name: "Background", hex: "#EEF0F3", use: "Behind everything." },
];

const DARK_COLORS: BrandColor[] = [
    { name: "Primary blue", hex: "#3E89F7", use: "Buttons, links, and selection." },
    { name: "Primary deep", hex: "#1B6AD4", use: "Edges under blue controls." },
    { name: "Text", hex: "#F5F5F5", use: "Body text." },
    { name: "Background", hex: "#141517", use: "Behind everything." },
];

const DO = [
    "Use the logo file that matches your background.",
    "Leave space around the logo at least as wide as half the icon.",
    "Write the name as one word with one capital: Paperboard.",
    "Make it clear when something is yours and not made by Paperboard.",
];

const DONT = [
    "Recolor, stretch, rotate, or outline the logo, or add effects to it.",
    "Redraw the lettering or set the name in another font next to the icon.",
    "Put the logo on busy photos or colors it can't stand out against.",
    "Use the logo or the name in your own product's name or logo, or in a way that suggests we endorse it.",
];

function ColorGrid(props: { label: string; colors: BrandColor[] }) {
    return (
        <PaperFlex direction="column" gap="half">
            <PaperText preset="title" as="h3">{props.label}</PaperText>
            <PaperGrid min="10rem" fit>
                <For each={props.colors}>
                    {(color) => (
                        <figure class={styles.brandCard}>
                            <div class={styles.brandColorTile} style={{ background: color.hex }} />
                            <figcaption class={styles.brandCardCaption}>
                                <PaperText preset="body" as="span">{color.name}</PaperText>
                                <PaperText family="code" color="text-subtle" as="span">{color.hex}</PaperText>
                                <PaperText preset="caption" color="text-subtle" as="span">{color.use}</PaperText>
                            </figcaption>
                        </figure>
                    )}
                </For>
            </PaperGrid>
        </PaperFlex>
    );
}

export function Brand() {
    return (
        <>
            <PaperPageHeader
                icon="palette"
                title="Brand"
                subtitle="How to show the Paperboard logo, colors, and type."
            />
            <div class={styles.stack}>
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="subheader" as="h2">Logo</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        The logo is the icon and the Paperboard wordmark side by side. Use the files below as they
                        are, and pick the one made for your background.
                    </PaperText>
                    <PaperGrid min="16rem" fit>
                        <For each={LOGOS}>
                            {(logo) => (
                                <figure class={styles.brandCard}>
                                    <div
                                        class={styles.brandLogoTile}
                                        classList={{ [styles.brandLogoTileDark]: logo.background === "dark" }}
                                    >
                                        <img
                                            src={`/brand/${logo.file}.svg`}
                                            alt={logo.title}
                                            class={logo.id === "icon" ? styles.brandIcon : styles.brandWordmark}
                                        />
                                    </div>
                                    <figcaption class={styles.brandCardCaption}>
                                        <PaperText preset="body" as="span">{logo.title}</PaperText>
                                        <PaperText preset="caption" color="text-subtle" as="span">
                                            {logo.description}
                                        </PaperText>
                                        <PaperFlex direction="row" gap="half" wrap>
                                            <PaperButton size="small" href={`/brand/${logo.file}.svg`} aria-label={`${logo.title}, SVG`}>
                                                SVG
                                            </PaperButton>
                                            <PaperButton size="small" href={`/brand/${logo.file}.png`} aria-label={`${logo.title}, PNG`}>
                                                PNG
                                            </PaperButton>
                                        </PaperFlex>
                                    </figcaption>
                                </figure>
                            )}
                        </For>
                    </PaperGrid>
                </PaperFlex>
                <PaperSeparator />
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="subheader" as="h2">Colors</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        The logo's blues are only for the logo. Everything around it, from buttons to banners,
                        uses the primary blue. Each color has a light and a dark version: the dark one is a little
                        brighter, so it holds up on a near-black background.
                    </PaperText>
                    <div class={styles.stack}>
                        <ColorGrid label="Light" colors={LIGHT_COLORS} />
                        <ColorGrid label="Dark" colors={DARK_COLORS} />
                    </div>
                </PaperFlex>
                <PaperSeparator />
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="subheader" as="h2">Type</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        Paperboard is set in Nunito Sans, with the rounded Nunito for headlines and the wordmark,
                        and SUSE Mono for code. All three are free on Google Fonts.
                    </PaperText>
                </PaperFlex>
                <PaperSeparator />
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="subheader" as="h2">Using the brand</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        You're welcome to use the logo and name to write about Paperboard, link to it, or show
                        that your project works with it.
                    </PaperText>
                    <PaperText preset="title" as="h3">Do</PaperText>
                    <PaperTextList preset="body">
                        <For each={DO}>{(rule) => <PaperTextList.Item>{rule}</PaperTextList.Item>}</For>
                    </PaperTextList>
                    <PaperText preset="title" as="h3">Don't</PaperText>
                    <PaperTextList preset="body">
                        <For each={DONT}>{(rule) => <PaperTextList.Item>{rule}</PaperTextList.Item>}</For>
                    </PaperTextList>
                </PaperFlex>
            </div>
        </>
    );
}
