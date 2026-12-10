import { GAME_DESIGN_KNOWLEDGE_BASE } from "./corpus.js";
import type {
  KnowledgePrinciple,
  RetrievedPrinciple,
  SpecialistDomain,
} from "./types.js";

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

/**
 * Lightweight local Retrieval-Augmented Generation (RAG) retriever over the
 * curated game design knowledge base. Zero external vector DB or model
 * fine-tuning required.
 */
export class KnowledgeBaseRetriever {
  constructor(
    private readonly corpus: readonly KnowledgePrinciple[] = GAME_DESIGN_KNOWLEDGE_BASE,
  ) {}

  retrieve(input: {
    query: string;
    domain?: SpecialistDomain;
    genre?: string;
    topK?: number;
  }): RetrievedPrinciple[] {
    const topK = input.topK ?? 4;
    const queryTokens = new Set(tokenize(input.query));
    const results: RetrievedPrinciple[] = [];

    for (const principle of this.corpus) {
      let score = 0;
      const matchedTerms: string[] = [];

      if (input.domain && principle.domains.includes(input.domain)) {
        score += 3.0;
      }
      if (
        input.genre &&
        principle.genres?.some(
          (g) => g.toLowerCase() === input.genre!.toLowerCase(),
        )
      ) {
        score += 2.0;
      }

      for (const kw of principle.keywords) {
        const kwLower = kw.toLowerCase();
        if (input.query.toLowerCase().includes(kwLower)) {
          score += 2.2;
          matchedTerms.push(kw);
        } else {
          for (const qt of queryTokens) {
            if (kwLower.includes(qt) || qt.includes(kwLower)) {
              score += 1.0;
              matchedTerms.push(kw);
              break;
            }
          }
        }
      }

      const summaryTokens = tokenize(principle.title + " " + principle.summary);
      for (const st of summaryTokens) {
        if (queryTokens.has(st)) {
          score += 0.35;
        }
      }

      if (score > 0) {
        results.push({
          principle,
          score: Number(score.toFixed(2)),
          matchedTerms: [...new Set(matchedTerms)],
        });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, topK);
  }

  listAll(): readonly KnowledgePrinciple[] {
    return this.corpus;
  }
}
