import { describe, expect, it } from "vitest";

import {
  aiRankInGroups,
  groupRowsByJob,
  sortRows,
  type CandidaturaRow,
} from "@/server/models/candidate-list.model";

const row = (
  id: string,
  jobId: string,
  aiScore: number | null,
  aiIndex: number | null,
  aiMinScore = 70,
  extra?: Partial<CandidaturaRow>
) =>
  ({
    id,
    jobId,
    aiScore,
    aiIndex,
    aiMinScore,
    createdAt: "2026-10-30T12:00:00.000Z",
    ...extra,
  }) as unknown as CandidaturaRow;

describe("sortRows por indicação da IA", () => {
  it("quem atende o corte vem antes; depois o índice; sem nota por último", () => {
    const rows = [
      row("abaixo", "j", 68, 80.8), // índice alto, mas abaixo do corte
      row("atende", "j", 72, 43.2),
      row("topo", "j", 90, 94),
      row("sem", "j", null, null),
    ];
    expect(sortRows(rows, "AI").map((r) => r.id)).toEqual(["topo", "atende", "abaixo", "sem"]);
  });
  it("empate de índice desempata pela nota", () => {
    const rows = [row("a", "j", 80, 85), row("b", "j", 90, 85)];
    expect(sortRows(rows, "AI").map((r) => r.id)).toEqual(["b", "a"]);
  });
  it("sem índice calculado usa a nota", () => {
    const rows = [row("a", "j", 75, null), row("b", "j", 95, null)];
    expect(sortRows(rows, "AI").map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("sortRows por pontuação", () => {
  it("SCORE ordena do maior para o menor, desempata por aiIndex e createdAt, e joga sem nota e impedidos para o fim", () => {
    const rows = [
      row("sem", "j", null, null, 70, { createdAt: "2026-10-01T12:00:00.000Z" }),
      row("impedido", "j", 99, 99, 70, { hasImpediment: true }),
      row("empate-novo", "j", 85, 80, 70, { createdAt: "2026-10-20T12:00:00.000Z" }),
      row("empate-antigo", "j", 85, 80, 70, { createdAt: "2026-10-10T12:00:00.000Z" }),
      row("empate-indice-maior", "j", 85, 90, 70, { createdAt: "2026-10-25T12:00:00.000Z" }),
      row("topo", "j", 92, 92),
      row("baixo", "j", 45, 45),
    ];
    expect(sortRows(rows, "SCORE").map((r) => r.id)).toEqual([
      "topo",
      "empate-indice-maior",
      "empate-antigo",
      "empate-novo",
      "baixo",
      "sem",
      "impedido",
    ]);
  });

  it("SCORE_ASC ordena do menor para o maior e mantém sem nota e impedidos no final", () => {
    const rows = [
      row("impedido", "j", 10, 10, 70, { hasImpediment: true }),
      row("sem", "j", null, null),
      row("alto", "j", 92, 92),
      row("baixo", "j", 35, 35),
      row("medio-novo", "j", 75, 70, 70, { createdAt: "2026-10-20T12:00:00.000Z" }),
      row("medio-antigo", "j", 75, 70, 70, { createdAt: "2026-10-10T12:00:00.000Z" }),
    ];
    expect(sortRows(rows, "SCORE_ASC").map((r) => r.id)).toEqual([
      "baixo",
      "medio-antigo",
      "medio-novo",
      "alto",
      "sem",
      "impedido",
    ]);
  });

  it("AI também coloca impedidos no final", () => {
    const rows = [
      row("impedido", "j", 99, 99, 70, { hasImpediment: true }),
      row("valido", "j", 75, 75, 70),
      row("sem", "j", null, null),
    ];
    expect(sortRows(rows, "AI").map((r) => r.id)).toEqual(["valido", "sem", "impedido"]);
  });
});

describe("aiRankInGroups", () => {
  it("numera 1º, 2º... dentro de cada vaga, na ordem recebida", () => {
    const rows = [row("a1", "A", 90, 90), row("b1", "B", 80, 80), row("a2", "A", 70, 70), row("b2", "B", 60, 60)];
    const ranks = aiRankInGroups(rows);
    expect(ranks.get("a1")).toBe(1);
    expect(ranks.get("a2")).toBe(2);
    expect(ranks.get("b1")).toBe(1);
    expect(ranks.get("b2")).toBe(2);
  });
  it("candidato sem nota ou com impedimento não recebe posição", () => {
    const ranks = aiRankInGroups([
      row("imp", "A", 95, 95, 70, { hasImpediment: true }),
      row("a", "A", 90, 90),
      row("s", "A", null, null),
    ]);
    expect(ranks.has("imp")).toBe(false);
    expect(ranks.get("a")).toBe(1);
    expect(ranks.has("s")).toBe(false);
  });
});

describe("groupRowsByJob com jobOrder", () => {
  it("mantém a ordem fixa de jobOrder mesmo com itens embaralhados e preserva vagas extras no fim", () => {
    const rows = [
      row("x1", "extra", 90, 90),
      row("b1", "B", 80, 80),
      row("a1", "A", 95, 95),
      row("b2", "B", 70, 70),
      row("a2", "A", 85, 85),
    ];
    expect(groupRowsByJob(rows, ["A", "B"]).map((r) => r.id)).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
      "x1",
    ]);
  });
});
