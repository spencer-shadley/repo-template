/**
 * Runtime reach through bindings for the affected-test selector (repo-template#589). Pure: no file system, no git.
 *
 * A changed file is reached whole, and so is every module that loads a module reached whole, or imports a name a
 * change reaches. A module that only re-exports (a barrel) is reached in part: just the names it hands on, so
 * importers of its other names stay unreached. A module that hands on the whole namespace of a module reached only
 * in part may or may not use a reached name; it and its direct importers are selected and followed no further.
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
  /** The changed path the reach came from. */
  readonly origin: string;
}

const compareStrings = (left: string, right: string): number => left.localeCompare(right);

export class Impact {
  private readonly state = new Map<string, Reach>();
  private readonly pending: string[] = [];
  private readonly dependents: ReadonlyMap<string, readonly Dependent[]>;
  private readonly importers: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly select: Select;

  /** `dependents`: module path -> runtime edges into it; `importers`: module path -> files that load it. */
  constructor(dependents: ReadonlyMap<string, readonly Dependent[]>, importers: ReadonlyMap<string, ReadonlySet<string>>, select: Select) {
    this.dependents = dependents;
    this.importers = importers;
    this.select = select;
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
    if (edge.kind === "reexport-all") {
      this.reachNames(importer, [...reach.names].filter((name) => name !== "default"), reach.whole || reach.allButDefault, reach.origin);
    } else if (edge.kind === "reexport") {
      const names = edge.names.filter(([, there]) => there === "*" || this.has(file, there)).map(([here]) => here);
      this.reachNames(importer, names, false, reach.origin);
    } else if (edge.names === "*" && !reach.whole) {
      this.reachPossibly(importer, reach.origin);
    } else if (edge.names === "*" || (edge.names.length === 0 ? reach.whole : edge.names.some((name) => this.has(file, name)))) {
      // A bare `import "./x"` runs only x's own code.
      this.reachWhole(importer, "import", reach.origin);
    }
  }

  /** A namespace handed on (passed to a function, spread) may or may not reach a used name: one step, no closure. */
  private reachPossibly(file: string, origin: string): void {
    if (this.state.get(file)?.whole === true) return;
    this.select(file, "import", origin);
    for (const importer of this.importers.get(file) ?? []) this.select(importer, "import", `${file} (via ${origin})`);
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
    const reach: Reach = { whole: false, allButDefault: false, names: new Set(), origin };
    this.state.set(file, reach);
    return reach;
  }
}
