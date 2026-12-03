/** What kind of computer it is, as the Material symbol that shows it. */
export type ComputerIcon = (typeof COMPUTER_ICONS)[number];
// the last: one of its own kind (a container, a hand-held), or one nothing is known of
const COMPUTER_ICONS = ["computer", "monitor", "laptop_mac", "desktop_mac", "laptop_windows", "desktop_windows", "laptop_chromebook", "dns", "indeterminate_question_box"] as const;

/** The icon a computer said it has; one a newer version made up is drawn as a question. */
export function computerIcon(said: string | undefined): ComputerIcon {
    return COMPUTER_ICONS.find((icon) => icon === said) ?? "indeterminate_question_box";
}
