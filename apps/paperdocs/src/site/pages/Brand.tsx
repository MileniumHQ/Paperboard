import { For } from "solid-js";
import {
    PaperButton,
    PaperFlex,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperPageHeader,
    PaperSeparator,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";
import { DARK_COLORS, LIGHT_COLORS, type BrandColor } from "../brandColors";
import styles from "../site.module.css";

// The files under /brand/ are branding/ at the repo root, which
// scripts/prerender-site.mjs copies into the build.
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

const LOGO_BANNER_HEIGHT = "180px";
const COLOR_BANNER_HEIGHT = "96px";

function ColorGrid(props: { label: string; colors: BrandColor[] }) {
    return (
        <PaperFlex direction="column" gap="half">
            <PaperText preset="title" as="h3">{props.label}</PaperText>
            <PaperMediaCardGroup minCardWidth="12rem">
                <For each={props.colors}>
                    {(color) => (
                        <PaperMediaCard
                            banner={<div class={styles.brandColor} style={{ background: color.hex }} />}
                            bannerHeight={COLOR_BANNER_HEIGHT}
                            title={color.name}
                            subtitle={<PaperText family="code" color="text-subtle" as="span">{color.hex}</PaperText>}
                            description={color.use}
                        />
                    )}
                </For>
            </PaperMediaCardGroup>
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
                    <PaperMediaCardGroup minCardWidth="16rem">
                        <For each={LOGOS}>
                            {(logo) => (
                                <PaperMediaCard
                                    banner={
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
                                    }
                                    bannerHeight={LOGO_BANNER_HEIGHT}
                                    title={logo.title}
                                    description={logo.description}
                                    footerLeft={
                                        <PaperFlex direction="row" gap="half" wrap>
                                            <PaperButton size="small" href={`/brand/${logo.file}.svg`} aria-label={`${logo.title}, SVG`}>
                                                SVG
                                            </PaperButton>
                                            <PaperButton size="small" href={`/brand/${logo.file}.png`} aria-label={`${logo.title}, PNG`}>
                                                PNG
                                            </PaperButton>
                                        </PaperFlex>
                                    }
                                />
                            )}
                        </For>
                    </PaperMediaCardGroup>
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
