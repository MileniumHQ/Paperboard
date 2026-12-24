import { paperRoles, type PaperRole } from "../types";
import { getVarCss } from "./theme";

/**
 * The one place role names become CSS variables. Variant components set
 * these on their root and style with var(--role-base|--role-deep|--role-on|--role-ink),
 * so a new role is added in colors.css and here, and every component picks
 * it up.
 */
export function isPaperRole(value: string | undefined): value is PaperRole {
    return (
        typeof value === "string" &&
        (paperRoles as readonly string[]).includes(value)
    );
}

export interface RoleVars {
    "--role-base": string;
    "--role-deep": string;
    "--role-on": string;
    /** the role as small text on a plain or tinted surface: its ink where it has one, else its deep shade */
    "--role-ink": string;
}

// the roles whose plain color is under 4.5:1 as small text, and have an ink for it
const INKS: Partial<Record<PaperRole, string>> = { primary: "primary-ink", brand: "primary-ink", success: "success-ink", danger: "danger-ink", warning: "warning-ink" };

// the roles with their own color for text on their fill: a theme's action color may be light
const ON: Partial<Record<PaperRole, string>> = { primary: "on-primary", brand: "on-primary" };

export function roleVars(role: PaperRole): RoleVars {
    return {
        "--role-base": getVarCss(role),
        "--role-deep": getVarCss(`${role}-deep`),
        "--role-on": getVarCss(ON[role] ?? "on-color"),
        "--role-ink": getVarCss(INKS[role] ?? `${role}-deep`),
    };
}

