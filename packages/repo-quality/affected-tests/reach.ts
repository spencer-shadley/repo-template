/**
 * Runtime reach through bindings for the affected-test selector (repo-template#589). Pure: no file system, no git.
 *
 * A changed file is reached whole, and so is every module that loads a module reached whole, or imports a name a
 * change reaches, or hands on a namespace holding one (a namespace passed on can call anything in it). A module that
 * only re-exports (a barrel) is reached in part: just the names it hands on, so importers of its other names stay
 * unreached. That is sound only while loading the change runs nothing: a change whose module (or anything it loads)
 * does work at load is reached by evaluation, which follows every runtime load, re-exports included, to the end.
 */
import type { ModuleEdge } from "./imports.ts";

/** A runtime edge into a module: the file that declares it and how it uses the module. */
export interface Dependent {
  readonly importer: string;
  readonly edge: ModuleEdge;
}

/** The edges reach selects by: the changed file itself, an import chain, or an upstream package import. */
export type ReachEdge = "changed" | "import" | "package";

type Select = (file: string, edge: ReachEdge, from: string) => void;

/** What a change reaches in one module: all of it, or some of the names it exports. */
interface Reach {
  whole: boolean;
  /** Every export but `default`: `export * from` a module reached whole. */
  allButDefault: boolean;
  names: Set<string>;
  /** Loading it runs changed code: every module that loads it is reached the same way. */
  evaluates: boolean;
  /** The changed path the reach came from. */
  readonly origin: string;
}

const compareStrings = (left: string, right: string): number => left.localeCompare(right);

export class Impact {
  private readonly state = new Map<string, Reach>();
  private readonly pending: string[] = [];
  private readonly dependents: ReadonlyMap<string, readonly Dependent[]>;
  private readonly select: Select;
  private readonly sideEffectFree: (file: string) => boolean;

  /** `dependents`: module path -> runtime edges into it. */
  constructor(dependents: ReadonlyMap<string, readonly Dependent[]>, select: Select, sideEffectFree: (file: string) => boolean) {
    this.dependents = dependents;
    this.select = select;
    this.sideEffectFree = sideEffectFree;
  }

  /** Loading `file` runs changed code (its load can throw or act): reach every module that loads it, to the end. */
  reachEvaluation(file: string, edge: ReachEdge, origin: string): void {
    const reach = this.entry(file, origin);
    if (reach.evaluates) return;
    reach.evaluates = true;
    this.reachWhole(file, edge, origin);
    this.pending.push(file);
  }

  reachWhole(file: string, edge: ReachEdge, origin: string): void {
    const reach = this.entry(file, origin);
    if (reach.whole) return;
    reach.whole = true;
    this.pending.push(file);
    this.select(file, edge, origin);
  }

  /** Propagates every pending reach to the modules that depend on it, until nothing grows. */
  settle(): void {
    for (let file = this.pending.pop(); file !== undefined; file = this.pending.pop()) {
      const reach = this.state.get(file);
      if (reach === undefined) continue;
      for (const { importer, edge } of this.dependents.get(file) ?? []) this.follow(importer, edge, file, reach);
    }
  }

  /** Reached files (only those reached whole, when `whole`), sorted, with the changed path each came from. */
  reached(whole: boolean): [string, string][] {
    return [...this.state]
      .filter(([, reach]) => !whole || reach.whole)
      .map(([file, reach]): [string, string] => [file, reach.origin])
      .toSorted(([left], [right]) => compareStrings(left, right));
  }

  private follow(importer: string, edge: ModuleEdge, file: string, reach: Reach): void {
    if (reach.evaluates) {
      this.reachEvaluation(importer, "import", reach.origin);
    } else if (edge.kind === "reexport-all") {
      this.reachNames(importer, [...reach.names].filter((name) => name !== "default"), reach.whole || reach.allButDefault, reach.origin);
    } else if (edge.kind === "reexport") {
      const names = edge.names.filter(([, there]) => there === "*" || this.has(file, there)).map(([here]) => here);
      this.reachNames(importer, names, false, reach.origin);
    } else if (edge.names === "*" || (edge.names.length === 0 ? reach.whole : edge.names.some((name) => this.has(file, name)))) {
      // An importer can use an affected binding during its own initialization.
      if (edge.names.length === 0 || this.sideEffectFree(importer)) this.reachWhole(importer, "import", reach.origin);
      else this.reachEvaluation(importer, "import", reach.origin);
    }
  }

  private reachNames(file: string, names: readonly string[], allButDefault: boolean, origin: string): void {
    if (names.length === 0 && !allButDefault) return;
    const reach = this.entry(file, origin);
    const before = reach.names.size + Number(reach.allButDefault);
    for (const name of names) reach.names.add(name);
    reach.allButDefault ||= allButDefault;
    if (reach.whole || reach.names.size + Number(reach.allButDefault) === before) return;
    this.pending.push(file);
    this.select(file, "import", origin);
  }

  private has(file: string, name: string): boolean {
    const reach = this.state.get(file);
    return reach !== undefined && (reach.whole || reach.names.has(name) || (reach.allButDefault && name !== "default"));
  }

  private entry(file: string, origin: string): Reach {
    const found = this.state.get(file);
    if (found) return found;
    const reach: Reach = { whole: false, allButDefault: false, names: new Set(), evaluates: false, origin };
    this.state.set(file, reach);
    return reach;
  }
}
