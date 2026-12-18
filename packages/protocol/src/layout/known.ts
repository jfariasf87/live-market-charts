// The type of a parsed document without the index signatures `z.looseObject` adds. Unknown fields
// a newer version wrote ride along at run time (spread a value to edit it and they are kept), but
// code cannot name them, so a misspelt field is still a type error. Records keep their typed
// index signatures: only the `[key: string]: unknown` of a loose object is removed.

/** `T` with every `[key: string]: unknown` signature removed, all the way down. */
export type Known<T> = T extends readonly (infer Item)[]
  ? Known<Item>[]
  : T extends object
    ? {
        [Key in keyof T as string extends Key
          ? unknown extends T[Key]
            ? never
            : Key
          : Key]: Known<T[Key]>;
      }
    : T;
