/** A syntax node. Offsets are UTF-8 bytes into the source. */
export interface Node {
  type: string;
  start: number;
  end: number;
  /** The name its parent's rule gives it. */
  field?: string;
  children?: Node[];
  /** A leaf's text. */
  text?: string;
  /** True for a node the parser put in to recover from an error. */
  missing?: boolean;
  /** Set on an embedded region: the language it was parsed as. */
  language?: string;
  [field: string]: unknown;
}

/** A parsed document. */
export interface Tree {
  language: string;
  source: string;
  source_file: string;
  root: Node;
  [field: string]: unknown;
}

/** A range to paint. `scope` is a dotted name, such as `string.escape`. */
export interface Span {
  start: number;
  end: number;
  scope: string;
}
