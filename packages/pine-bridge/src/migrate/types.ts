/** The original script that took a DegenView script's place: a bundled indicator or a demo. */
export type OriginalRef =
  | { readonly kind: 'bundled'; readonly id: string }
  | { readonly kind: 'demo'; readonly name: string };

/** A DegenView script Live Market Charts shipped, as the migration table holds it. */
export interface DegenViewScript {
  readonly original: OriginalRef;
  /** `[DegenView's id, ours in the original]` for each output that had a style row. */
  readonly ids: readonly (readonly [number, number])[];
}

/** Where the originals' sources are: the bundled indicators by id, and the demo scripts. */
export interface OriginalSources {
  readonly bundled: Readonly<Record<string, string>>;
  readonly demos: readonly { readonly name: string; readonly source: string }[];
}
