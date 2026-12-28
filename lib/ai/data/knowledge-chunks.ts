import type { KnowledgeKind } from "./knowledge-sources";

export type ChunkStatus = "draft" | "published";

export type KnowledgePassage = {
  sourceId: string;
  sourceTitle: string;
  kind: KnowledgeKind;
  text: string;
  distance: number;
  /** The source's "What is this?" value. Missing on passages saved before it was stored. */
  purpose?: string;
};

export type ChunkToStore = { ordinal: number; text: string; embedding: number[] };
