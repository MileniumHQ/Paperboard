#!/usr/bin/env bun
// Backstop for AGENTS.md "Solid:" and the house rules that keep coming back —
// catches the mechanical mistakes a parser can decide on its own, with no
// type checker, so a whole target scans in well under a second.
// Usage: bun scripts/gate/check-solid.ts <dir>...
// Prints `path:line: <rule>: <why and what to do instead>` per hit and exits
// 1 on any hit, 0 when clean, 2 when the scan could not run.
//
// Scanned: .ts/.tsx/.js/.mjs/.cjs under the given dirs, skipping node_modules, vendor (third-party code), dist, out,
// build, release, coverage, dot-dirs and .d.ts files. Tests and their
// fixtures are scanned like any code: a fixture is code a test runs, and
// reaches into other packages and swallows failures as easily.
//
// "Prop objects" are the identifiers `props`, every name bound by
// `const [a, b] = splitProps(...)` and every name bound to `mergeProps(...)`
// in the same file, and the identifier first parameter of a component
// (below). A "component" is a function whose name (its declaration, or the
// variable it is assigned to) starts with an uppercase letter and that
// returns JSX from its own body (a JSX return, or a JSX arrow body).
//
// Rules:
//  read-jsx-prop-twice
//    Only JSX-valued members count: `children`, or a member whose every
//    property signature in the same file is typed JSX.Element/JSXElement.
//    Reading a string or number twice is harmless, so a member typed
//    elsewhere (an imported props type) or as a plain value is not flagged;
//    on the tree that is how `<Show when={props.error}>{props.error}</Show>`
//    with `error?: string` stays clean.
//    (a) <Show>/<Match> whose `when` is a prop-object member (`props.x`) and
//        whose children render that same member again in JSX child position
//        (`{props.x}`), at any depth, callbacks included. A child position is
//        the only place the second read is known to be rendered: `when` has
//        already evaluated the getter, so a JSX value is built twice. The
//        member passed as an attribute (`<Icon name={props.x} />`) is NOT
//        flagged: attributes are mostly strings/booleans and reading those
//        twice is harmless, and without types that is undecidable.
//    (b) `typeof P.x === "string" ? A : P.x` (also !==, ==, !=, operands in
//        either order): the branch where the value is NOT a string is exactly
//        `P.x` again. Only the "string" test is checked, because string-or-
//        JSX is the shape where the non-string branch is JSX; `typeof
//        local.style === "object" ? local.style : {}` and number/boolean
//        tests are values, not JSX, and are not flagged. The `if (typeof …)
//        return …` statement form is left out: on the tree it only appears in
//        text extraction (PaperCode's getCodeText), never in rendering.
//  destructured-props
//    (a) a component whose first parameter is an object binding pattern.
//    (b) `const { … } = P` where P is a prop object, inside any function in a
//        file that imports solid-js. Both drop reactivity: use splitProps.
//  cleanup-after-await
//    onCleanup called lexically after the first `await` (or `for await`) in an
//    async callback of createEffect/createRenderEffect/createComputed/onMount
//    (also through `on(deps, async …)`), at any depth that does not cross a
//    nested function boundary. After the first await the owner is gone, so
//    it registers nothing and the resource leaks. A nested function defined
//    after the await that calls onCleanup is NOT flagged: whether it runs
//    under the owner (runWithOwner, a later sync caller) is not decidable
//    from syntax.
//
// Deliberately NOT rules:
//  - `<Show … keyed>` whose `when` is a call returning an object from a list
//    lookup (a fresh object each time rebuilds the view). Whether the call
//    returns a stable reference is not mechanically decidable; review judges
//    it.
//  - `const x = props.x` and early returns on props: legitimate in event
//    handlers and untracked helpers, so syntax alone cannot tell the bug.
//  - Functions passed as components without an uppercase name (render
//    props, `component={…}`): which call sites render them as components is
//    not decidable without types.
//
// House rules (every scanned file; test-sleep in test files only). A
// deliberate exception carries `// quiet: <reason>` on the hit's line or the
// line above (for a catch clause, also inside its block); a marker with no
// reason is itself a hit.
//  swallowed-error ("Fail loudly")
//    A catch clause whose block is empty, only `console.x(...)` calls and a
//    bare `return;`, or ends in `return <value>` without a call, `new`,
//    await, throw or assignment anywhere in it and without the caught error
//    in the value (a fabricated answer with no trace); a `.catch(h)` whose
//    handler is `console.x`, does nothing, only logs, or returns a placeholder
//    literal (undefined, null, true/false, [], {}, "", 0). A catch that rethrows, sets state,
//    answers, or does any other work is not flagged: what that work shows the
//    user is for review.
//  effect-without-on ("Effects track what they mean")
//    createEffect whose first argument is not an `on(deps, fn)` call.
//  for-fresh-rows ("Rows keep their identity")
//    `<For each={…}>` given `x.map(cb)`/`x.flatMap(cb)` whose callback returns
//    an object or array literal, or `Object.entries(…)`: fresh objects every
//    read. A memo or store passed by name is not decidable and not flagged.
//  cross-package-import (packages talk through their entry points)
//    A relative import, export, import() or require() whose target lies in
//    another workspace package than the file: a package is the nearest
//    folder with a package.json, and the repository root (its scripts)
//    belongs to none, so reaching it, or reaching from it, is not flagged. Import the package by name, and
//    add a real public need to its package.json "exports". The files that
//    still cross, outside the parts already moved, are KNOWN_CROSSINGS below;
//    one that no longer crosses is a hit too, so the list only shrinks.
//  error-quote (PaperError's and PaperToast's docs)
//    A <PaperQuote> whose `variant` is, or can be, the string "danger", or a
//    red line of text: a <PaperText> with `preset="error"` or
//    `color="danger"` (or `"danger-ink"`) written as a string (a color picked by a condition is
//    not one). A failure that stands (a view that won't load, a setup that
//    failed) is said in place with PaperError, a one-off one (an action or a
//    save) with showError's toast, and a field's with the field's error. The files that still have
//    them are scripts/gate/errorQuotes.json, each with how many, until the
//    migration takes them out: a file over its count is a hit, and so is one
//    under it or an entry for a file that is gone, so the list only shrinks.
//  static-toast (PaperToast's docs: every toast goes by itself)
//    An object literal with `duration: null` handed to showToast, or one
//    that has a `title` too (toast options built ahead). A failure that
//    must stay is said in place with PaperError.
//  test-sleep ("Tests are CI": deterministic, no sleeps tuned to timing)
//    `Bun.sleep`/`Bun.sleepSync`, `await sleep(…)`, and `setTimeout` handed
//    the resolve of the `new Promise` it is in (a fixed wait). A promise
//    raced in `Promise.race([...])` is a deadline and is not flagged.
//
// typescript is resolved from packages/paperui, which depends on it; the root
// package.json does not, and a missing compiler fails the scan (exit 2).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import type * as TS from "typescript";

const ROOT = join(import.meta.dir, "..", "..");
let ts: typeof TS;
try {
    ts = createRequire(join(ROOT, "packages/paperui/package.json"))("typescript");
} catch (err) {
    console.error(`FAIL: could not load typescript from packages/paperui (${String(err)}); run bun install`);
    process.exit(2);
}

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "release", "coverage", "vendor"]);
const EFFECTS = new Set(["createEffect", "createRenderEffect", "createComputed", "onMount"]);

export type Hit = { file: string; line: number; rule: string; message: string };
export type Options = {
    /** the files allowed error quotes, and how many: scripts/gate/errorQuotes.json unless given */
    errorQuotes?: Record<string, number>;
};

function listFiles(dir: string, out: string[]): void {
    for (const name of readdirSync(dir)) {
        if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
        const path = join(dir, name);
        const st = statSync(path);
        if (st.isDirectory()) listFiles(path, out);
        else if (/\.(tsx?|[mc]?js)$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
    }
}

const isFunction = (n: TS.Node): n is TS.FunctionLikeDeclaration =>
    ts.isFunctionDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isGetAccessor(n) ||
    ts.isSetAccessor(n) ||
    ts.isConstructorDeclaration(n);

const unwrap = (e: TS.Expression): TS.Expression => {
    let cur = e;
    while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur) || ts.isSatisfiesExpression(cur))
        cur = cur.expression;
    return cur;
};

const isJsx = (e: TS.Node | undefined): boolean => {
    if (!e) return false;
    const u = ts.isExpression(e) ? unwrap(e) : e;
    if (ts.isJsxElement(u) || ts.isJsxSelfClosingElement(u) || ts.isJsxFragment(u)) return true;
    if (ts.isConditionalExpression(u)) return isJsx(u.whenTrue) || isJsx(u.whenFalse);
    if (ts.isBinaryExpression(u)) return isJsx(u.right);
    return false;
};

// Does this function return JSX from its own body (not from nested functions)?
function returnsJsx(fn: TS.FunctionLikeDeclaration): boolean {
    if (!fn.body) return false;
    if (!ts.isBlock(fn.body)) return isJsx(fn.body);
    let found = false;
    const walk = (n: TS.Node): void => {
        if (found || (n !== fn && isFunction(n)) || ts.isClassLike(n)) return;
        if (ts.isReturnStatement(n) && isJsx(n.expression)) {
            found = true;
            return;
        }
        ts.forEachChild(n, walk);
    };
    ts.forEachChild(fn.body, walk);
    return found;
}

function componentName(fn: TS.FunctionLikeDeclaration): string | undefined {
    let name: string | undefined;
    if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name) name = fn.name.text;
    if (!name && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        let p: TS.Node = fn.parent;
        while (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) p = p.parent;
        if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) name = p.name.text;
    }
    return name && /^[A-Z]/.test(name) && returnsJsx(fn) ? name : undefined;
}

// `props.x` / `local.x` where the object is a prop object; returns "obj.x".
function propMember(e: TS.Expression | undefined, propObjects: Set<string>): string | undefined {
    if (!e) return undefined;
    const u = unwrap(e);
    if (ts.isPropertyAccessExpression(u) && ts.isIdentifier(u.expression) && propObjects.has(u.expression.text))
        return `${u.expression.text}.${u.name.text}`;
    return undefined;
}

function tagName(n: TS.JsxElement): string {
    return n.openingElement.tagName.getText();
}

export function checkSource(file: string, text: string, options: Options = {}): Hit[] {
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.[mc]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const hits: Hit[] = [];
    const hit = (node: TS.Node, rule: string, message: string) =>
        hits.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, rule, message });

    const importsSolid = sf.statements.some(
        (s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && /^solid-js(\/|$)/.test(s.moduleSpecifier.text),
    );

    // Pass 1: prop objects.
    const propObjects = new Set<string>(["props"]);
    const collect = (n: TS.Node): void => {
        if (ts.isVariableDeclaration(n) && n.initializer) {
            const init = unwrap(n.initializer);
            if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
                const callee = init.expression.text;
                if (callee === "splitProps" && ts.isArrayBindingPattern(n.name)) {
                    for (const el of n.name.elements)
                        if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) propObjects.add(el.name.text);
                }
                if (callee === "mergeProps" && ts.isIdentifier(n.name)) propObjects.add(n.name.text);
            }
        }
        if (isFunction(n) && componentName(n)) {
            const first = n.parameters[0];
            if (first && ts.isIdentifier(first.name)) propObjects.add(first.name.text);
        }
        ts.forEachChild(n, collect);
    };
    collect(sf);

    // JSX-valued members: `children`, and any member name whose every property
    // signature in this file is typed with JSX.Element/JSXElement.
    const memberTypes = new Map<string, boolean[]>();
    const collectTypes = (n: TS.Node): void => {
        if (ts.isPropertySignature(n) && n.type && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))) {
            const list = memberTypes.get(n.name.text) ?? [];
            list.push(/\bJSX\.Element\b|\bJSXElement\b/.test(n.type.getText(sf)));
            memberTypes.set(n.name.text, list);
        }
        ts.forEachChild(n, collectTypes);
    };
    collectTypes(sf);
    const jsxMember = (member: string): boolean => {
        const name = member.slice(member.indexOf(".") + 1);
        if (name === "children") return true;
        const list = memberTypes.get(name);
        return list !== undefined && list.every(Boolean);
    };

    // Pass 2: rules.
    const visit = (n: TS.Node, inFunction: boolean): void => {
        // read-jsx-prop-twice (a)
        if (ts.isJsxElement(n) && /^(Show|Match)$/.test(tagName(n))) {
            const when = n.openingElement.attributes.properties.find(
                (a): a is TS.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "when",
            );
            const member =
                when?.initializer && ts.isJsxExpression(when.initializer) ? propMember(when.initializer.expression, propObjects) : undefined;
            if (member && jsxMember(member)) {
                const findChild = (c: TS.Node): void => {
                    if (ts.isJsxExpression(c) && (ts.isJsxElement(c.parent) || ts.isJsxFragment(c.parent))) {
                        if (propMember(c.expression, propObjects) === member) {
                            hit(
                                c,
                                "read-jsx-prop-twice",
                                `<${tagName(n)} when={${member}}> renders ${member} again, so a JSX value is built twice; resolve it once with children(() => ${member}) or use the callback child`,
                            );
                            return;
                        }
                    }
                    ts.forEachChild(c, findChild);
                };
                for (const c of n.children) findChild(c);
            }
        }
        // read-jsx-prop-twice (b)
        if (ts.isConditionalExpression(n)) {
            const cond = unwrap(n.condition);
            if (ts.isBinaryExpression(cond)) {
                const op = cond.operatorToken.kind;
                const eq = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
                const ne = op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
                const sides = [unwrap(cond.left), unwrap(cond.right)];
                const typeofSide = sides.find(ts.isTypeOfExpression);
                const stringSide = sides.find((s) => ts.isStringLiteral(s) && s.text === "string");
                if ((eq || ne) && typeofSide && stringSide) {
                    const member = propMember(typeofSide.expression, propObjects);
                    const nonString = eq ? n.whenFalse : n.whenTrue;
                    if (member && jsxMember(member) && propMember(nonString, propObjects) === member) {
                        hit(
                            nonString,
                            "read-jsx-prop-twice",
                            `typeof ${member} reads it, then the non-string branch reads ${member} again, so a JSX value is built twice; resolve it once with children(() => ${member})`,
                        );
                    }
                }
            }
        }
        // destructured-props (a)
        if (isFunction(n)) {
            const name = componentName(n);
            const first = n.parameters[0];
            if (name && first && ts.isObjectBindingPattern(first.name)) {
                hit(first, "destructured-props", `${name} destructures its props, which reads them once and drops reactivity; take props and use splitProps`);
            }
        }
        // destructured-props (b)
        if (
            importsSolid &&
            inFunction &&
            ts.isVariableDeclaration(n) &&
            ts.isObjectBindingPattern(n.name) &&
            n.initializer &&
            ts.isIdentifier(unwrap(n.initializer)) &&
            propObjects.has((unwrap(n.initializer) as TS.Identifier).text)
        ) {
            const obj = (unwrap(n.initializer) as TS.Identifier).text;
            hit(n, "destructured-props", `destructuring ${obj} reads each prop once and drops reactivity; use splitProps or read ${obj}.x where it is used`);
        }
        // cleanup-after-await
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && EFFECTS.has(n.expression.text)) {
            let cb: TS.Expression | undefined = n.arguments[0] && unwrap(n.arguments[0]);
            if (cb && ts.isCallExpression(cb) && ts.isIdentifier(cb.expression) && cb.expression.text === "on")
                cb = cb.arguments[1] && unwrap(cb.arguments[1]);
            if (
                cb &&
                (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) &&
                cb.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
            ) {
                checkCleanupAfterAwait(cb, n.expression.text);
            }
        }
        const nextIn = inFunction || isFunction(n);
        ts.forEachChild(n, (c) => visit(c, nextIn));
    };

    function checkCleanupAfterAwait(fn: TS.ArrowFunction | TS.FunctionExpression, effect: string): void {
        // Own-body nodes only, in source order.
        let firstAwaitEnd = -1;
        const own: TS.Node[] = [];
        const walk = (c: TS.Node): void => {
            if (isFunction(c) || ts.isClassLike(c)) return;
            own.push(c);
            ts.forEachChild(c, walk);
        };
        ts.forEachChild(fn.body, walk);
        if (!ts.isBlock(fn.body)) own.unshift(fn.body);
        for (const c of own) {
            if (ts.isAwaitExpression(c) || (ts.isForOfStatement(c) && c.awaitModifier)) {
                const end = ts.isAwaitExpression(c) ? c.end : (c as TS.ForOfStatement).expression.end;
                if (firstAwaitEnd < 0 || end < firstAwaitEnd) firstAwaitEnd = end;
            }
        }
        if (firstAwaitEnd < 0) return;
        for (const c of own) {
            if (
                ts.isCallExpression(c) &&
                ts.isIdentifier(c.expression) &&
                c.expression.text === "onCleanup" &&
                c.getStart(sf) >= firstAwaitEnd
            ) {
                hit(
                    c,
                    "cleanup-after-await",
                    `onCleanup after an await in an async ${effect} callback registers nothing (the owner is gone); register it before the first await`,
                );
            }
        }
    }

    visit(sf, false);
    checkHouseRules(sf, file, hit, options);
    return hits;
}


// ── House rules (not Solid-specific) ─────────────────────────────────────────

// A test file: `*.test.ts(x)` / `*.spec.ts(x)`, or anything under a `test`,
// `tests` or `__tests__` directory.
const isTestFile = (file: string): boolean =>
    /\.(test|spec)\.tsx?$/.test(file) || /(^|[\\/])(test|tests|__tests__)[\\/]/.test(file);

// `console.<anything>(...)`.
const isConsoleCall = (e: TS.Expression): boolean => {
    const u = unwrap(e);
    return (
        ts.isCallExpression(u) &&
        ts.isPropertyAccessExpression(u.expression) &&
        ts.isIdentifier(u.expression.expression) &&
        u.expression.expression.text === "console"
    );
};

// A block that does nothing but log: empty, or only `console.x(...)` calls
// and a bare `return;`.
const logsOnly = (block: TS.Block): boolean =>
    block.statements.every(
        (st) => (ts.isExpressionStatement(st) && isConsoleCall(st.expression)) || (ts.isReturnStatement(st) && !st.expression),
    );

// A literal that stands in for a missing answer: undefined, null, true/false,
// [], {}, "", 0.
const isFallbackLiteral = (e: TS.Expression): boolean => {
    const u = unwrap(e);
    return (
        (ts.isIdentifier(u) && u.text === "undefined") ||
        u.kind === ts.SyntaxKind.NullKeyword ||
        u.kind === ts.SyntaxKind.TrueKeyword ||
        u.kind === ts.SyntaxKind.FalseKeyword ||
        (ts.isArrayLiteralExpression(u) && u.elements.length === 0) ||
        (ts.isObjectLiteralExpression(u) && u.properties.length === 0) ||
        (ts.isStringLiteral(u) && u.text === "") ||
        (ts.isNumericLiteral(u) && u.text === "0") ||
        (ts.isVoidExpression(u) && ts.isNumericLiteral(unwrap(u.expression)))
    );
};

// Whether a node does anything a user or a log could see: a call, `new`, an
// await or yield, a throw, or an assignment, at any depth.
function actsAnywhere(node: TS.Node): boolean {
    if (
        ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isAwaitExpression(node) ||
        ts.isYieldExpression(node) ||
        ts.isThrowStatement(node) ||
        (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        (ts.isPrefixUnaryExpression(node) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) ||
        ts.isPostfixUnaryExpression(node)
    )
        return true;
    return ts.forEachChild(node, (c) => actsAnywhere(c) || undefined) ?? false;
}

// Whether a node reads the identifier `name` anywhere.
function mentions(node: TS.Node, name: string): boolean {
    if (ts.isIdentifier(node) && node.text === name) return true;
    return ts.forEachChild(node, (c) => mentions(c, name) || undefined) ?? false;
}

// The names a catch binding introduces: `e`, or `message` in `{ message }`.
function boundNames(name: TS.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap((el) => (ts.isBindingElement(el) ? boundNames(el.name) : []));
}

// What a catch clause does when it only swallows, or undefined: does nothing,
// only logs, or returns a value with no trace at all. A catch that logs and
// then returns an answer (a probe's false, a parser's null) leaves a trace,
// and one whose answer carries the caught error passes it on; both are for
// review.
function swallowingCatch(clause: TS.CatchClause): string | undefined {
    const block = clause.block;
    if (block.statements.length === 0) return "does nothing";
    if (logsOnly(block)) return "only logs";
    const last = block.statements[block.statements.length - 1]!;
    if (!ts.isReturnStatement(last) || !last.expression || actsAnywhere(block)) return undefined;
    const binding = clause.variableDeclaration?.name;
    if (binding && boundNames(binding).some((name) => mentions(last.expression!, name))) return undefined;
    return "returns a value with no trace";
}

// What a `.catch(handler)` handler does when it only swallows, or undefined.
function swallowingHandler(arg: TS.Expression): string | undefined {
    const u = unwrap(arg);
    if (ts.isPropertyAccessExpression(u) && ts.isIdentifier(u.expression) && u.expression.text === "console") return "only logs";
    if (!ts.isArrowFunction(u) && !ts.isFunctionExpression(u)) return undefined;
    if (ts.isBlock(u.body)) {
        if (u.body.statements.length === 0) return "does nothing";
        if (logsOnly(u.body)) return "only logs";
        const only = u.body.statements.length === 1 ? u.body.statements[0] : undefined;
        if (only && ts.isReturnStatement(only) && only.expression && isFallbackLiteral(only.expression)) return "returns a placeholder";
        return undefined;
    }
    if (isConsoleCall(u.body)) return "only logs";
    if (isFallbackLiteral(u.body)) return "returns a placeholder";
    return undefined;
}

// A callback whose result is an object or array literal (a fresh row each
// call): an expression body, or every `return` of its own block.
function buildsFreshRows(cb: TS.Expression | undefined): boolean {
    if (!cb) return false;
    const u = unwrap(cb);
    if (!ts.isArrowFunction(u) && !ts.isFunctionExpression(u)) return false;
    const fresh = (e: TS.Expression | undefined): boolean => {
        if (!e) return false;
        const x = unwrap(e);
        return ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x);
    };
    if (!ts.isBlock(u.body)) return fresh(u.body);
    const returns: TS.ReturnStatement[] = [];
    const walk = (n: TS.Node): void => {
        if (isFunction(n) || ts.isClassLike(n)) return;
        if (ts.isReturnStatement(n)) returns.push(n);
        ts.forEachChild(n, walk);
    };
    ts.forEachChild(u.body, walk);
    return returns.length > 0 && returns.every((r) => fresh(r.expression));
}

// Does `<For each={…}>` get an array rebuilt into fresh objects on every read?
function freshRowsSource(e: TS.Expression): string | undefined {
    const u = unwrap(e);
    if (!ts.isCallExpression(u)) return undefined;
    const callee = u.expression;
    if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text;
        if ((name === "map" || name === "flatMap") && buildsFreshRows(u.arguments[0])) return `.${name}() that returns a new object per row`;
        if (name === "entries" && ts.isIdentifier(callee.expression) && callee.expression.text === "Object") return "Object.entries(), a new [key, value] pair per row";
    }
    return undefined;
}

// `setTimeout(resolve, …)` / `setTimeout(() => resolve(), …)` inside a
// `new Promise((resolve) => …)` executor: a fixed wait. A promise raced in
// `Promise.race([...])` is a deadline and is not one.
function isTimerWait(call: TS.CallExpression): boolean {
    const first = call.arguments[0] && unwrap(call.arguments[0]);
    if (!first) return false;
    let p: TS.Node | undefined = call.parent;
    while (p && !(isFunction(p) && ts.isNewExpression(p.parent) && ts.isIdentifier(p.parent.expression) && p.parent.expression.text === "Promise"))
        p = p.parent;
    if (!p) return false;
    // a racer in Promise.race([...]) is a deadline, not a wait
    const promise = p.parent;
    const race = ts.isArrayLiteralExpression(promise.parent) ? promise.parent.parent : undefined;
    if (
        race &&
        ts.isCallExpression(race) &&
        ts.isPropertyAccessExpression(race.expression) &&
        ts.isIdentifier(race.expression.expression) &&
        race.expression.expression.text === "Promise" &&
        race.expression.name.text === "race"
    )
        return false;
    const executor = p as TS.FunctionLikeDeclaration;
    const resolve = executor.parameters[0];
    if (!resolve || !ts.isIdentifier(resolve.name)) return false;
    const name = resolve.name.text;
    if (ts.isIdentifier(first)) return first.text === name;
    if (ts.isArrowFunction(first) || ts.isFunctionExpression(first)) {
        const body = ts.isBlock(first.body)
            ? first.body.statements.length === 1 && ts.isExpressionStatement(first.body.statements[0])
                ? first.body.statements[0].expression
                : undefined
            : first.body;
        const c = body && unwrap(body);
        return !!c && ts.isCallExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === name;
    }
    return false;
}

const QUIET = /\/\/\s*quiet:(.*)$/;

// Files that still reach into another package by path, each until its part
// is moved to package imports (by repo-relative path, with why it is left).
const KNOWN_CROSSINGS: Record<string, string> = {};

const packageDirs = new Map<string, string>();
/** the workspace package a folder is in: the nearest one with a package.json, ROOT for none */
function packageOf(dir: string): string {
    const known = packageDirs.get(dir);
    if (known !== undefined) return known;
    const parent = dirname(dir);
    const found = dir === ROOT || parent === dir || !dir.startsWith(ROOT) ? ROOT : existsSync(join(dir, "package.json")) ? dir : packageOf(parent);
    packageDirs.set(dir, found);
    return found;
}

/** the relative module specifiers a file names: imports, exports, import(), import types and require() */
function relativeSpecifiers(sf: TS.SourceFile): TS.StringLiteralLike[] {
    const found: TS.StringLiteralLike[] = [];
    const take = (n: TS.Node | undefined) => {
        if (n && ts.isStringLiteralLike(n) && /^\.\.?\//.test(n.text)) found.push(n);
    };
    const visit = (n: TS.Node): void => {
        if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) take(n.moduleSpecifier);
        else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) take(n.argument.literal);
        else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) take(n.arguments[0]);
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

function checkPackageBoundary(sf: TS.SourceFile, file: string, report: (node: TS.Node, rule: string, message: string) => void, hit: (node: TS.Node, rule: string, message: string) => void): void {
    const path = resolve(file);
    const from = packageOf(dirname(path));
    const crossings = from === ROOT ? [] : relativeSpecifiers(sf).filter((spec) => {
        const target = resolve(dirname(path), spec.text.replace(/\?.*$/, ""));
        const to = packageOf(existsSync(target) && statSync(target).isDirectory() ? target : dirname(target));
        return to !== ROOT && to !== from;
    });
    const known = KNOWN_CROSSINGS[relative(ROOT, path)];
    if (known !== undefined) {
        if (crossings.length === 0) hit(sf, "cross-package-import", `this file no longer reaches into another package: take it off KNOWN_CROSSINGS in scripts/gate/check-solid.ts`);
        return;
    }
    for (const spec of crossings)
        report(
            spec,
            "cross-package-import",
            `${spec.text} reaches into another package by path; import that package by name, through an entry its package.json "exports" names`,
        );
}

const ERROR_QUOTES_FILE = join(ROOT, "scripts/gate/errorQuotes.json");
// the panels nobody changes: their error quotes go when they do
let errorQuotesListed: Record<string, number> | undefined;
function errorQuotesAllowed(options: Options): Record<string, number> {
    if (options.errorQuotes) return options.errorQuotes;
    errorQuotesListed ??= JSON.parse(readFileSync(ERROR_QUOTES_FILE, "utf8")) as Record<string, number>;
    return errorQuotesListed;
}

/** The string an attribute is set to, written as `a="x"` or `a={"x"}`; undefined for anything worked out. */
function literalAttribute(n: TS.JsxOpeningElement | TS.JsxSelfClosingElement, name: string): string | undefined {
    const attr = n.attributes.properties.find((a): a is TS.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
    const value = attr?.initializer;
    if (!value) return undefined;
    if (ts.isStringLiteral(value)) return value.text;
    if (ts.isJsxExpression(value) && value.expression && ts.isStringLiteralLike(unwrap(value.expression))) return (unwrap(value.expression) as TS.StringLiteralLike).text;
    return undefined;
}

/**
 * Does this JSX element say a failure in place: `<PaperQuote variant="danger">`
 * (or a variant that can be "danger"), or a red line of text,
 * `<PaperText preset="error">` or `<PaperText color="danger">`? A color picked
 * by a condition (a join in green, a leave in red) is no error line.
 */
function isErrorQuote(n: TS.Node): n is TS.JsxOpeningElement | TS.JsxSelfClosingElement {
    if (!(ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n))) return false;
    const tag = n.tagName.getText();
    if (tag === "PaperText") return literalAttribute(n, "preset") === "error" || ["danger", "danger-ink"].includes(literalAttribute(n, "color") ?? "");
    if (tag !== "PaperQuote") return false;
    const variant = n.attributes.properties.find((a): a is TS.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "variant");
    const value = variant?.initializer;
    if (!value) return false;
    let danger = false;
    const visit = (v: TS.Node): void => {
        if (ts.isStringLiteralLike(v) && v.text === "danger") danger = true;
        else ts.forEachChild(v, visit);
    };
    visit(value);
    return danger;
}

const ERROR_QUOTE_WHY = `a failure is no error quote or red line of text (PaperError's docs): one that stands (a view that won't load, a setup that failed) is a PaperError where it happens, a one-off one (an action, a save) is showError's toast or createAction's, and a field's is PaperInput's \`error\``;

/** Is this `duration: null` in toast options: an argument of showToast, or an object with a `title` too? */
function isStaticToast(n: TS.Node): n is TS.PropertyAssignment {
    if (!ts.isPropertyAssignment(n) || n.name.getText() !== "duration" || unwrap(n.initializer).kind !== ts.SyntaxKind.NullKeyword) return false;
    const options = n.parent;
    if (!ts.isObjectLiteralExpression(options)) return false;
    const call = options.parent;
    if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === "showToast") return true;
    return options.properties.some((p) => p.name?.getText() === "title");
}

function checkErrorQuotes(sf: TS.SourceFile, file: string, hit: (node: TS.Node, rule: string, message: string) => void, options: Options): void {
    const path = relative(ROOT, resolve(file));
    const sites: TS.Node[] = [];
    const visit = (n: TS.Node): void => {
        if (isErrorQuote(n)) sites.push(n);
        ts.forEachChild(n, visit);
    };
    visit(sf);
    const allowed = errorQuotesAllowed(options)[path] ?? 0;
    if (sites.length > allowed) {
        for (const site of sites)
            hit(site, "error-quote", allowed === 0 ? ERROR_QUOTE_WHY : `${ERROR_QUOTE_WHY}; this file has ${sites.length} and scripts/gate/errorQuotes.json allows ${allowed}, which only goes down`);
    } else if (sites.length < allowed) {
        hit(
            sf,
            "error-quote",
            sites.length === 0
                ? "this file has no error quotes left: take it off scripts/gate/errorQuotes.json"
                : `this file has ${sites.length} error quotes and scripts/gate/errorQuotes.json allows ${allowed}: lower its entry to ${sites.length}`,
        );
    }
}

function checkHouseRules(sf: TS.SourceFile, file: string, hit: (node: TS.Node, rule: string, message: string) => void, options: Options): void {
    const lines = sf.text.split("\n");
    const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line;
    // The `// quiet: <reason>` marker on the hit's line, the line above it, or
    // (for a catch clause) inside the catch block. undefined: no marker; "":
    // a marker with no reason.
    const marker = (node: TS.Node, inside?: TS.Node): string | undefined => {
        const at = lineOf(node.getStart(sf));
        const candidates = [lines[at], lines[at - 1]];
        if (inside) for (let l = lineOf(inside.getStart(sf)); l <= lineOf(inside.end); l++) candidates.push(lines[l]);
        for (const c of candidates) {
            const m = c === undefined ? null : QUIET.exec(c);
            if (m) return m[1].trim();
        }
        return undefined;
    };
    const report = (node: TS.Node, rule: string, message: string, inside?: TS.Node): void => {
        const reason = marker(node, inside);
        if (reason === undefined) hit(node, rule, message);
        else if (reason === "") hit(node, rule, "a `// quiet:` marker needs a reason after the colon: say why this is safe");
    };
    const testFile = isTestFile(file);
    checkPackageBoundary(sf, file, report, hit);
    checkErrorQuotes(sf, file, hit, options);
    const visit = (n: TS.Node): void => {
        // swallowed-error: a catch that does nothing, only logs, or returns a
        // value with no trace.
        if (ts.isCatchClause(n)) {
            const caught = swallowingCatch(n);
            if (caught)
                report(
                    n,
                    "swallowed-error",
                    `this catch ${caught}, so the failure never reaches the user (AGENTS.md "Fail loudly"); show it in state, rethrow, or mark a deliberate one with \`// quiet: <reason>\``,
                    n.block,
                );
        }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch" && n.arguments.length === 1) {
            const what = swallowingHandler(n.arguments[0]);
            if (what)
                report(
                    n.expression.name,
                    "swallowed-error",
                    `this .catch() ${what}, so the failure never reaches the user (AGENTS.md "Fail loudly"); show it in state, let it reject, or mark a deliberate one with \`// quiet: <reason>\``,
                    n.arguments[0],
                );
        }
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
            const callee = n.expression.text;
            // effect-without-on
            if (callee === "createEffect") {
                const first = n.arguments[0] && unwrap(n.arguments[0]);
                if (!(first && ts.isCallExpression(first) && ts.isIdentifier(first.expression) && first.expression.text === "on"))
                    report(
                        n,
                        "effect-without-on",
                        `createEffect tracks whatever its body happens to read (AGENTS.md "Effects track what they mean"); name the dependencies with createEffect(on(deps, fn))`,
                    );
            }
            // test-sleep: setTimeout as a wait
            if (testFile && callee === "setTimeout" && isTimerWait(n))
                report(n, "test-sleep", `a fixed setTimeout wait makes the test timing-tuned (AGENTS.md "Tests are CI": deterministic); wait for the observable outcome instead, or mark it with \`// quiet: <reason>\``);
            // test-sleep: await sleep(…)
            if (testFile && callee === "sleep" && ts.isAwaitExpression(n.parent))
                report(n, "test-sleep", `a fixed sleep makes the test timing-tuned (AGENTS.md "Tests are CI": deterministic); wait for the observable outcome instead, or mark it with \`// quiet: <reason>\``);
        }
        // test-sleep: Bun.sleep / Bun.sleepSync
        if (
            testFile &&
            ts.isCallExpression(n) &&
            ts.isPropertyAccessExpression(n.expression) &&
            ts.isIdentifier(n.expression.expression) &&
            n.expression.expression.text === "Bun" &&
            /^sleep(Sync)?$/.test(n.expression.name.text)
        )
            report(n, "test-sleep", `a fixed Bun.${n.expression.name.text} makes the test timing-tuned (AGENTS.md "Tests are CI": deterministic); wait for the observable outcome instead, or mark it with \`// quiet: <reason>\``);
        // static-toast: a toast that would never go
        if (isStaticToast(n))
            report(
                n,
                "static-toast",
                `every toast goes by itself (PaperToast's docs), so \`duration: null\` is not allowed; a failure that stands is said where it happens with PaperError, and a toast that needs longer takes a longer duration`,
            );
        // for-fresh-rows
        if ((ts.isJsxElement(n) && tagName(n) === "For") || (ts.isJsxSelfClosingElement(n) && n.tagName.getText(sf) === "For")) {
            const attrs = ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes;
            const each = attrs.properties.find((a): a is TS.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === "each");
            const expr = each?.initializer && ts.isJsxExpression(each.initializer) ? each.initializer.expression : undefined;
            const why = expr && freshRowsSource(expr);
            if (each && why)
                report(
                    each,
                    "for-fresh-rows",
                    `<For each> gets ${why}, so every row is rebuilt on each read (AGENTS.md "Rows keep their identity"); keep rows in a store reconciled by id, or use <Index>`,
                );
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
}

export function checkDirs(dirs: string[], options: Options = {}): Hit[] {
    const files: string[] = [];
    for (const d of dirs) listFiles(d, files);
    const hits = files.flatMap((f) => checkSource(f, readFileSync(f, "utf8"), options));
    // an entry for a file that is gone, under what was scanned
    const scanned = dirs.map((d) => resolve(d) + "/");
    for (const listed of Object.keys(errorQuotesAllowed(options))) {
        const path = join(ROOT, listed);
        if (scanned.some((dir) => path.startsWith(dir)) && !existsSync(path))
            hits.push({ file: ERROR_QUOTES_FILE, line: 1, rule: "error-quote", message: `${listed} is gone: take it off scripts/gate/errorQuotes.json` });
    }
    return hits;
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const dirs = args;
    if (dirs.length === 0) {
        console.error("usage: bun scripts/gate/check-solid.ts <dir>...");
        process.exit(2);
    }
    for (const d of dirs) {
        try {
            if (!statSync(d).isDirectory()) throw new Error("not a directory");
        } catch (err) {
            console.error(`FAIL: cannot scan ${d}: ${String(err)}`);
            process.exit(2);
        }
    }
    const hits = checkDirs(dirs);
    for (const h of hits) console.log(`${relative(process.cwd(), h.file)}:${h.line}: ${h.rule}: ${h.message}`);
    if (hits.length > 0) {
        console.error(`FAIL: ${hits.length} AGENTS.md rule break(s) found above`);
        process.exit(1);
    }
}
