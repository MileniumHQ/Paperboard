/** A yes-or-no question main asks: a modal in an open window, or the system's own prompt. */
export interface Question {
    title: string;
    body: string;
    /** the button that says yes */
    confirm: string;
    /** yes ends or removes something */
    danger?: boolean;
}
