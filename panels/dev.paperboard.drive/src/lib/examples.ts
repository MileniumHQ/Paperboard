// A few faces that stand for someone, as they go between computers: their
// numbers in base64.

/** The most faces kept to know someone by: a merge keeps some of both. */
export const MOST_EXAMPLES = 16;

export const toText = (numbers: Int8Array) => btoa(String.fromCharCode(...new Uint8Array(numbers.buffer, numbers.byteOffset, numbers.length)));
export const fromText = (text: string) => Int8Array.from(atob(text), (one) => one.charCodeAt(0));
