import type { AIState, AppStatus } from "@prisma/client";

import type { AppStatusKey } from "@/server/models/application.model";

/** Linha da lista de candidatos (contrato entre a página e a tabela). */
export type CandidaturaRow = {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  cpf?: string | null;
  rg?: string | null;
  createdAt: string; // ISO
  status: AppStatus;
  aiState: AIState;
  aiScore: number | null;
  resumeUrl: string | null;
  jobId: string;
  jobTitle: string;
  /** Código da vaga, para distinguir vagas com o mesmo cargo. */
  jobCode?: string | null;
  /** Índice de decisão da IA (nota + cobertura dos critérios), o mesmo do relatório da diretoria. */
  aiIndex?: number | null;
  /** Pré-entrevista: aguardando resposta do candidato ou já respondida. */
  infoState?: "WAITING" | "ANSWERED" | null;
  aiMinScore: number;
  /** Candidatura da sala de simulação (mostra o selo "Demonstração"). */
  isDemo?: boolean;
  preRegistered?: boolean;
  photoUrl?: string | null;
  /** Perfil profissional identificado pela IA (área, função, nível). */
  aiArea?: string | null;
  aiProfile?: string | null;
  aiLevel?: string | null;
  /** Idade, só para o gestor conferir (nunca entra na nota nem vai para a IA). */
  age?: number | null;
  /** Estabilidade, tempo médio e mediana nas empresas (análise de durabilidade e rotatividade). */
  tenureStability?: "ALTA" | "MEDIA" | "BAIXA" | "INSUFICIENTE" | null;
  tenureAvg?: string | null;
  tenureMedian?: string | null;
  tenureCompanies?: { empresa: string; duracaoFormatada: string; periodo: string; meses?: number }[] | null;
  tenureRisk?: "BAIXO" | "MEDIO" | "ALTO" | "NEUTRO" | null;
  /** Impedimento de contratação (Tarja Preta manual pelo gestor). */
  hasImpediment?: boolean;
  impedimentReason?: string | null;
  impedimentAt?: string | null;
};

export type StageKey = AppStatusKey | "ALL";

export type SortKey = "WAITING" | "RECENT" | "SCORE" | "SCORE_ASC" | "AI";

export type ListFilters = {
  search: string;
  jobId: string;
  onlyMeets: boolean;
  /** Somente candidatos com foto extraída do currículo. */
  onlyPhoto?: boolean;
  /** Somente candidatos sem foto extraída do currículo. */
  onlyWithoutPhoto?: boolean;
  /** Ids que casaram com o termo no conteúdo do currículo (busca no servidor). */
  contentMatches?: ReadonlySet<string> | null;
};

/** Atende o mínimo definido na vaga? (null = sem análise, não atende) */
export function meetsMinimum(row: CandidaturaRow): boolean {
  return row.aiScore !== null && row.aiScore >= row.aiMinScore;
}

/**
 * Aplica tudo menos a etapa — é a base das contagens de cada aba, para o
 * número ao lado do rótulo ser honesto com os filtros ativos.
 */
export function applyFilters(
  rows: CandidaturaRow[],
  { search, jobId, onlyMeets, onlyPhoto, onlyWithoutPhoto, contentMatches }: ListFilters
): CandidaturaRow[] {
  const q = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (
      q &&
      !row.name.toLowerCase().includes(q) &&
      !row.email.toLowerCase().includes(q) &&
      !(row.aiProfile ?? "").toLowerCase().includes(q) &&
      !(row.aiArea ?? "").toLowerCase().includes(q) &&
      !contentMatches?.has(row.id)
    )
      return false;
    if (jobId && row.jobId !== jobId) return false;
    if (onlyMeets && !meetsMinimum(row)) return false;
    if (onlyPhoto && !row.photoUrl) return false;
    if (onlyWithoutPhoto && row.photoUrl) return false;
    return true;
  });
}

export function countByStage(rows: CandidaturaRow[]): Record<StageKey, number> {
  const counts: Record<StageKey, number> = {
    PENDING: 0,
    SHORTLISTED: 0,
    INTERVIEW: 0,
    STANDBY: 0,
    APPROVED: 0,
    REJECTED: 0,
    ALL: rows.length,
  };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/** Sem análise e impedidos vão para o fim na ordem por aderência/pontuação, nunca para o topo. */
export function sortRows(
  rows: CandidaturaRow[],
  sort: SortKey
): CandidaturaRow[] {
  const time = (row: CandidaturaRow) => new Date(row.createdAt).getTime();
  const impededRank = (row: CandidaturaRow) => (row.hasImpediment ? 1 : 0);
  return [...rows].sort((a, b) => {
    if (sort === "AI") {
      // Indicação da IA: impedidos por último; quem atende o corte vem antes; depois o índice; sem nota por último.
      const rank = (r: CandidaturaRow) => (r.aiScore === null ? 0 : meetsMinimum(r) ? 2 : 1);
      return (
        impededRank(a) - impededRank(b) ||
        rank(b) - rank(a) ||
        (b.aiIndex ?? b.aiScore ?? -1) - (a.aiIndex ?? a.aiScore ?? -1) ||
        (b.aiScore ?? -1) - (a.aiScore ?? -1)
      );
    }
    if (sort === "SCORE") {
      return (
        impededRank(a) - impededRank(b) ||
        (a.aiScore === null ? 1 : 0) - (b.aiScore === null ? 1 : 0) ||
        (b.aiScore ?? -1) - (a.aiScore ?? -1) ||
        (b.aiIndex ?? -1) - (a.aiIndex ?? -1) ||
        time(a) - time(b)
      );
    }
    if (sort === "SCORE_ASC") {
      return (
        impededRank(a) - impededRank(b) ||
        (a.aiScore === null ? 1 : 0) - (b.aiScore === null ? 1 : 0) ||
        (a.aiScore ?? Number.POSITIVE_INFINITY) - (b.aiScore ?? Number.POSITIVE_INFINITY) ||
        (a.aiIndex ?? Number.POSITIVE_INFINITY) - (b.aiIndex ?? Number.POSITIVE_INFINITY) ||
        time(a) - time(b)
      );
    }
    if (sort === "WAITING") return time(a) - time(b);
    return time(b) - time(a);
  });
}

export function selectStage(
  rows: CandidaturaRow[],
  stage: StageKey
): CandidaturaRow[] {
  return stage === "ALL" ? rows : rows.filter((row) => row.status === stage);
}

/** "Promotor de Vendas #1123": o código separa vagas com o mesmo cargo. */
export function jobLabel(title: string, code: string | null | undefined): string {
  const c = code?.trim();
  return c ? `${title} #${c}` : title;
}

/** Junta as candidaturas de cada vaga (respeita `jobOrder` quando informado; ordem interna preservada). */
export function groupRowsByJob(
  rows: CandidaturaRow[],
  jobOrder?: readonly string[]
): CandidaturaRow[] {
  const groups = new Map<string, CandidaturaRow[]>();
  for (const row of rows) {
    const list = groups.get(row.jobId);
    if (list) list.push(row);
    else groups.set(row.jobId, [row]);
  }
  if (!jobOrder || jobOrder.length === 0) {
    return [...groups.values()].flat();
  }
  const result: CandidaturaRow[] = [];
  for (const id of jobOrder) {
    const group = groups.get(id);
    if (group) {
      result.push(...group);
      groups.delete(id);
    }
  }
  for (const remaining of groups.values()) {
    result.push(...remaining);
  }
  return result;
}

/** Pré-entrevista na fila: pedida e sem resposta, ou já respondida (null se nunca pedida). */
export function infoRequestState(
  requestedAt: Date | null,
  answeredAt: Date | null
): "WAITING" | "ANSWERED" | null {
  if (!requestedAt) return null;
  return answeredAt ? "ANSWERED" : "WAITING";
}

/** Próximo da fila de triagem: quem espera resposta há mais tempo (null se a fila está limpa). */
export function nextToTriage(rows: CandidaturaRow[]): CandidaturaRow | null {
  return sortRows(selectStage(rows, "PENDING"), "WAITING")[0] ?? null;
}

/** Posição (1º, 2º...) de cada candidato com nota dentro da própria vaga, na ordem em que as linhas chegam. */
export function aiRankInGroups(rows: CandidaturaRow[]): Map<string, number> {
  const perJob = new Map<string, number>();
  const ranks = new Map<string, number>();
  for (const r of rows) {
    if (r.aiScore === null || r.hasImpediment) continue;
    const next = (perJob.get(r.jobId) ?? 0) + 1;
    perJob.set(r.jobId, next);
    ranks.set(r.id, next);
  }
  return ranks;
}

export type CutoffSelection = "ALL" | "ABOVE" | "BELOW" | "UNANALYZED";

/**
 * Atalhos de seleção em massa. O corte é o da vaga de cada candidato; nota igual
 * ao corte atende. Quem não tem nota não entra em "acima" nem em "abaixo".
 */
export function selectByCutoff(rows: CandidaturaRow[], mode: CutoffSelection): CandidaturaRow[] {
  switch (mode) {
    case "ALL":
      return rows;
    case "ABOVE":
      return rows.filter((r) => meetsMinimum(r));
    case "BELOW":
      return rows.filter((r) => r.aiScore !== null && !meetsMinimum(r));
    case "UNANALYZED":
      return rows.filter((r) => r.aiScore === null);
  }
}
