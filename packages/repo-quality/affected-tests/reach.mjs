// @generated from affected-tests/reach.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
const compareStrings = (left, right) => left.localeCompare(right);
export class Impact {
    state = new Map();
    pending = [];
    dependents;
    select;
    sideEffectFree;
    /** `dependents`: module path -> runtime edges into it. */
    constructor(dependents, select, sideEffectFree) {
        this.dependents = dependents;
        this.select = select;
        this.sideEffectFree = sideEffectFree;
    }
    /** Loading `file` runs changed code (its load can throw or act): reach every module that loads it, to the end. */
    reachEvaluation(file, edge, origin) {
        const reach = this.entry(file, origin);
        if (reach.evaluates)
            return;
        reach.evaluates = true;
        this.reachWhole(file, edge, origin);
        this.pending.push(file);
    }
    reachWhole(file, edge, origin) {
        const reach = this.entry(file, origin);
        if (reach.whole)
            return;
        reach.whole = true;
        this.pending.push(file);
        this.select(file, edge, origin);
    }
    /** Propagates every pending reach to the modules that depend on it, until nothing grows. */
    settle() {
        for (let file = this.pending.pop(); file !== undefined; file = this.pending.pop()) {
            const reach = this.state.get(file);
            if (reach === undefined)
                continue;
            for (const { importer, edge } of this.dependents.get(file) ?? [])
                this.follow(importer, edge, file, reach);
        }
    }
    /** Reached files (only those reached whole, when `whole`), sorted, with the changed path each came from. */
    reached(whole) {
        return [...this.state]
            .filter(([, reach]) => !whole || reach.whole)
            .map(([file, reach]) => [file, reach.origin])
            .toSorted(([left], [right]) => compareStrings(left, right));
    }
    follow(importer, edge, file, reach) {
        if (reach.evaluates) {
            this.reachEvaluation(importer, "import", reach.origin);
        }
        else if (edge.kind === "reexport-all") {
            this.reachNames(importer, [...reach.names].filter((name) => name !== "default"), reach.whole || reach.allButDefault, reach.origin);
        }
        else if (edge.kind === "reexport") {
            const names = edge.names.filter(([, there]) => there === "*" || this.has(file, there)).map(([here]) => here);
            this.reachNames(importer, names, false, reach.origin);
        }
        else if (edge.names === "*" || (edge.names.length === 0 ? reach.whole : edge.names.some((name) => this.has(file, name)))) {
            // An importer can use an affected binding during its own initialization.
            if (edge.names.length === 0 || this.sideEffectFree(importer))
                this.reachWhole(importer, "import", reach.origin);
            else
                this.reachEvaluation(importer, "import", reach.origin);
        }
    }
    reachNames(file, names, allButDefault, origin) {
        if (names.length === 0 && !allButDefault)
            return;
        const reach = this.entry(file, origin);
        const before = reach.names.size + Number(reach.allButDefault);
        for (const name of names)
            reach.names.add(name);
        reach.allButDefault ||= allButDefault;
        if (reach.whole || reach.names.size + Number(reach.allButDefault) === before)
            return;
        this.pending.push(file);
        this.select(file, "import", origin);
    }
    has(file, name) {
        const reach = this.state.get(file);
        return reach !== undefined && (reach.whole || reach.names.has(name) || (reach.allButDefault && name !== "default"));
    }
    entry(file, origin) {
        const found = this.state.get(file);
        if (found)
            return found;
        const reach = { whole: false, allButDefault: false, names: new Set(), evaluates: false, origin };
        this.state.set(file, reach);
        return reach;
    }
}
