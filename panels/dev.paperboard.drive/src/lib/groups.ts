// Puts the people and pets found in photos (faces.ts) together: each with
// someone already named, or with the others that look like the same one. No
// model and no computer's APIs: only the numbers are compared, so the service
// and the page can both do it. Two different ones put together is far worse
// than one shown twice, and the bars below are set for that.
//
// Faces join by the average likeness of everyone in one group to everyone in
// the other, which a single look-alike can't pull together. Only faces already
// near each other are ever tried, found by sorting all into cells of similar
// ones first, so fifty thousand take seconds rather than a billion compares.

export type Kind = "person" | "cat" | "dog";

export interface GroupedFace {
    kind: Kind;
    numbers: Int8Array;
    /** ids of known ones a person said this isn't */
    not: readonly string[];
}

export interface Known {
    id: string;
    kind: Kind;
    /** a few of their faces */
    examples: readonly Int8Array[];
}

/** How alike two must be, from -1 to 1; each model has its own scale. */
interface Bars {
    /** two groups, on average, to become one */
    join: number;
    /** a face and the known one's three nearest examples to be theirs */
    known: number;
    /** and nearer to them than to anyone else by this much */
    clear: number;
    /** the examples of two groups, on average, to be the same one */
    same: number;
}

const BARS: Record<Kind, Bars> = {
    person: { join: 0.45, known: 0.5, clear: 0.05, same: 0.45 },
    cat: { join: 0.65, known: 0.65, clear: 0.05, same: 0.6 },
    dog: { join: 0.6, known: 0.65, clear: 0.05, same: 0.55 },
};

/** the most faces one stands for a group with */
const MOST_EXAMPLES = 8;
/** fewer than this are all compared with each other, which is exact */
const FEW = 4000;
/** the near ones kept of each face */
const NEAR = 12;

/**
 * For each face, in order: the id of the known one it is, or the number of its
 * group of unknowns (from 0, in the order they first appear), or null when it
 * is as near to one known one as to another. The same faces and known ones
 * give the same answer.
 */
export function groupFaces(faces: readonly GroupedFace[], known: readonly Known[]): (string | number | null)[] {
    const answer = new Array<string | number | null>(faces.length).fill(null);
    let groups = 0;
    for (const kind of Object.keys(BARS) as Kind[]) {
        const bars = BARS[kind];
        const of = known.filter((one) => one.kind === kind && one.examples.length > 0).map((one) => ({ id: one.id, examples: units(one.examples) }));
        const rest: number[] = [];
        const points = units(faces.flatMap((face) => (face.kind === kind ? [face.numbers] : [])));
        let at = 0;
        const unknown: Float32Array[] = [];
        faces.forEach((face, i) => {
            if (face.kind !== kind) return;
            const point = points[at++]!;
            let best = -1;
            let second = -1;
            let whose = "";
            for (const one of of) {
                if (face.not.includes(one.id)) continue;
                const score = nearest(point, one.examples);
                if (score > best) [second, best, whose] = [best, score, one.id];
                else if (score > second) second = score;
            }
            if (best >= bars.known) {
                if (best - second >= bars.clear) answer[i] = whose;
                return;
            }
            rest.push(i);
            unknown.push(point);
        });
        for (const group of join(unknown, bars.join)) {
            // a group as a whole can be someone's when no face of it was near enough alone
            let whose: string | null = null;
            let best = bars.join;
            for (const one of of) {
                const score = dot(group.sum, sumOf(one.examples)) / (group.members.length * one.examples.length);
                if (score >= best) [best, whose] = [score, one.id];
            }
            let number: number | null = null;
            for (const member of group.members) {
                const i = rest[member]!;
                answer[i] = whose !== null && !faces[i]!.not.includes(whose) ? whose : (number ??= groups++);
            }
        }
    }
    // numbered in the order they first appear, whatever their kind
    const numbers = new Map<number, number>();
    return answer.map((one) => {
        if (typeof one !== "number") return one;
        if (!numbers.has(one)) numbers.set(one, numbers.size);
        return numbers.get(one)!;
    });
}

/** The few faces that stand for a group best: the most typical one first, then ones unlike those already taken. */
export function examplesOf<Face extends { numbers: Int8Array }>(faces: readonly Face[]): Face[] {
    if (faces.length === 0) return [];
    const points = units(faces.map((face) => face.numbers));
    const middle = unit(sumOf(points));
    // the quarter least like the rest may be blurred, or someone else
    const usual = points.map((point, i) => ({ i, typical: dot(point, middle) })).sort((a, b) => b.typical - a.typical || a.i - b.i);
    const from = usual.slice(0, Math.max(MOST_EXAMPLES, Math.ceil(usual.length * 0.75))).map(({ i }) => i);
    const taken = [from.shift()!];
    const likest = from.map((i) => dot(points[i]!, points[taken[0]!]!));
    while (taken.length < MOST_EXAMPLES && from.length > 0) {
        let next = 0;
        for (let i = 1; i < from.length; i++) if (likest[i]! < likest[next]!) next = i;
        const [one] = from.splice(next, 1);
        likest.splice(next, 1);
        taken.push(one!);
        from.forEach((i, n) => (likest[n] = Math.max(likest[n]!, dot(points[i]!, points[one!]!))));
    }
    return taken.map((i) => faces[i]!);
}

/** Whether two groups of one kind, each found on its own computer, are the same one, by their examples. */
export function sameOne(kind: Kind, a: readonly Int8Array[], b: readonly Int8Array[]): boolean {
    if (a.length === 0 || b.length === 0) return false;
    return dot(sumOf(units(a)), sumOf(units(b))) / (a.length * b.length) >= BARS[kind].same;
}

/** the mean likeness to the three examples nearest */
function nearest(point: Float32Array, examples: readonly Float32Array[]): number {
    const scores = examples.map((example) => dot(point, example)).sort((a, b) => b - a);
    const most = Math.min(3, scores.length);
    let sum = 0;
    for (let i = 0; i < most; i++) sum += scores[i]!;
    return sum / most;
}

interface Group {
    members: number[];
    sum: Float32Array;
}

/** Joins points into groups whose members are, on average, at least `bar` alike. */
function join(points: readonly Float32Array[], bar: number): Group[] {
    let groups: Group[] = points.map((point, i) => ({ members: [i], sum: Float32Array.from(point) }));
    // groups that have grown find others their faces alone didn't, so go again while that still joins more than a few
    for (let before = Infinity; groups.length < before * 0.99; ) {
        before = groups.length;
        const pairs = near(
            groups.map((group) => (group.members.length === 1 ? points[group.members[0]!]! : unit(group.sum))),
            bar,
        );
        // each group's place after joining: its own, until it joins another
        const into = groups.map((_, i) => i);
        const root = (i: number) => {
            while (into[i] !== i) i = into[i] = into[into[i]!]!;
            return i;
        };
        for (const { a, b } of pairs) {
            const [x, y] = [root(a), root(b)];
            if (x === y) continue;
            const one = groups[x]!;
            const other = groups[y]!;
            if (dot(one.sum, other.sum) < bar * one.members.length * other.members.length) continue;
            const [to, from] = one.members.length >= other.members.length ? [x, y] : [y, x];
            for (let i = 0; i < one.sum.length; i++) groups[to]!.sum[i]! += groups[from]!.sum[i]!;
            for (const member of groups[from]!.members) groups[to]!.members.push(member);
            into[from] = to;
        }
        groups = groups.filter((_, i) => into[i] === i);
    }
    return groups;
}

interface Pair {
    a: number;
    b: number;
    likeness: number;
}

/** The pairs of points at least `bar` alike, the most alike first; of many near ones, only each one's nearest. */
function near(points: readonly Float32Array[], bar: number): Pair[] {
    const count = points.length;
    const kept: Pair[][] = points.map(() => []);
    const keep = (of: Pair[], pair: Pair) => {
        if (of.length === NEAR && of[NEAR - 1]!.likeness >= pair.likeness) return;
        // two that share several cells are tried in each
        if (of.some(({ a, b }) => a === pair.a && b === pair.b)) return;
        let at = of.length;
        while (at > 0 && of[at - 1]!.likeness < pair.likeness) at--;
        of.splice(at, 0, pair);
        if (of.length > NEAR) of.pop();
    };
    for (const cell of cells(points)) {
        for (let i = 1; i < cell.length; i++) {
            const a = cell[i]!;
            const point = points[a]!;
            for (let j = 0; j < i; j++) {
                const b = cell[j]!;
                const likeness = dot(point, points[b]!);
                if (likeness < bar) continue;
                const pair = a < b ? { a, b, likeness } : { a: b, b: a, likeness };
                keep(kept[a]!, pair);
                keep(kept[b]!, pair);
            }
        }
    }
    const pairs = new Map<number, Pair>();
    for (const of of kept) for (const pair of of) pairs.set(pair.a * count + pair.b, pair);
    return [...pairs.values()].sort((x, y) => y.likeness - x.likeness || x.a - y.a || x.b - y.b);
}

/** Which points to compare: all of them when few, else by cells of similar ones, each point in its three nearest. */
function cells(points: readonly Float32Array[]): number[][] {
    const count = points.length;
    if (count <= FEW) return [points.map((_, i) => i)];
    const many = Math.ceil(2 * Math.sqrt(count));
    let middles = Array.from({ length: many }, (_, i) => points[Math.floor((i * count) / many)]!);
    const nearestOf = (point: Float32Array) => {
        let best = 0;
        let score = -2;
        for (let m = 0; m < middles.length; m++) {
            const here = dot(point, middles[m]!);
            if (here > score) [best, score] = [m, here];
        }
        return best;
    };
    // the middles settle on a part of the points, which is enough to share them out evenly
    const step = Math.max(1, Math.floor(count / (many * 20)));
    for (let round = 0; round < 3; round++) {
        const sums = middles.map((middle) => Float32Array.from(middle));
        for (let p = 0; p < count; p += step) {
            const sum = sums[nearestOf(points[p]!)]!;
            for (let i = 0; i < sum.length; i++) sum[i]! += points[p]![i]!;
        }
        middles = sums.map(unit);
    }
    const found: number[][] = middles.map(() => []);
    const score = [0, 0, 0];
    const cell = [0, 0, 0];
    points.forEach((point, p) => {
        score.fill(-2);
        for (let m = 0; m < middles.length; m++) {
            const here = dot(point, middles[m]!);
            if (here <= score[2]!) continue;
            let at = 2;
            while (at > 0 && here > score[at - 1]!) {
                score[at] = score[at - 1]!;
                cell[at] = cell[at - 1]!;
                at--;
            }
            score[at] = here;
            cell[at] = m;
        }
        for (const m of cell) found[m]!.push(p);
    });
    return found;
}

/** Each of these, made as long as 1, all in one block of memory. */
function units(all: readonly Int8Array[]): Float32Array[] {
    const size = all[0]?.length ?? 0;
    const block = new Float32Array(all.length * size);
    return all.map((numbers, n) => {
        if (numbers.length !== size) throw new Error("Faces described by different models can't be compared.");
        const one = block.subarray(n * size, (n + 1) * size);
        let square = 0;
        for (let i = 0; i < size; i++) square += numbers[i]! ** 2;
        const long = Math.sqrt(square) || 1;
        for (let i = 0; i < size; i++) one[i] = numbers[i]! / long;
        return one;
    });
}

function unit(sum: Float32Array): Float32Array {
    const long = Math.sqrt(dot(sum, sum)) || 1;
    return sum.map((value) => value / long);
}

function sumOf(points: readonly Float32Array[]): Float32Array {
    const sum = new Float32Array(points[0]!.length);
    for (const point of points) for (let i = 0; i < sum.length; i++) sum[i]! += point[i]!;
    return sum;
}

/** eight at a time: it is where nearly all the time goes, and the models' numbers come in eights */
function dot(a: Float32Array, b: Float32Array): number {
    let sum = 0;
    let i = 0;
    for (const whole = a.length - (a.length % 8); i < whole; i += 8) {
        sum += a[i]! * b[i]! + a[i + 1]! * b[i + 1]! + a[i + 2]! * b[i + 2]! + a[i + 3]! * b[i + 3]! + a[i + 4]! * b[i + 4]! + a[i + 5]! * b[i + 5]! + a[i + 6]! * b[i + 6]! + a[i + 7]! * b[i + 7]!;
    }
    for (; i < a.length; i++) sum += a[i]! * b[i]!;
    return sum;
}
