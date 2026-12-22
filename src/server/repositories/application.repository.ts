import type { AppStatus, JobStatus } from "@prisma/client";
import { removeNulChars } from "@/server/models/text.model";
import { withLargePhotoPaths } from "@/server/models/photo.model";
import "server-only";

import { Prisma, type AIState } from "@prisma/client";

import { prisma } from "@/lib/prisma";



export async function createAgentRun(data: {
  companyId: string;
  applicationId?: string;
  agent: "TRIAGE" | "COMMUNICATION" | "INTELLIGENCE";
  eventName: string;
}) {
  return prisma.agentRun.create({
    data: { ...data, status: "QUEUED" },
  });
}

export async function updateAgentRun(
  id: string,
  data: {
    status?: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
    attempts?: number;
    durationMs?: number;
    summary?: string;
    error?: string;
    startedAt?: Date;
    finishedAt?: Date;
  }
) {
  return prisma.agentRun.update({ where: { id }, data });
}

/** Execuções da triagem por candidatura desde `since` (para o teto da reanálise automática). */
export function findRecentTriageRuns(applicationIds: string[], since: Date) {
  if (applicationIds.length === 0) return Promise.resolve([]);
  return prisma.agentRun.findMany({
    where: { agent: "TRIAGE", applicationId: { in: applicationIds }, createdAt: { gte: since } },
    select: { applicationId: true, status: true, error: true },
  });
}

const ACTIVE_RUN_STATUSES = ["QUEUED", "RUNNING"] as const;
const ANALYZING_AI_STATES = ["WAITING", "PROCESSING"] as const;

/**
 * Watchdog: execuções QUEUED/RUNNING paradas há mais que o limite viram
 * FAILED (a função foi congelada ou o evento nunca chegou). Candidaturas
 * presas em "Analisando…" voltam como FAILED para o gestor poder reanalisar.
 * Regra 2: só mexe em aiState, nunca em AppStatus.
 */
export async function failStaleAgentRuns(
  cutoff: Date,
  reason: string,
  companyId?: string
): Promise<{ runs: number; applications: number }> {
  const scope = companyId ? { companyId } : {};
  const now = new Date();

  const runs = await prisma.agentRun.updateMany({
    where: {
      ...scope,
      status: { in: [...ACTIVE_RUN_STATUSES] },
      OR: [
        { startedAt: { lt: cutoff } },
        { startedAt: null, createdAt: { lt: cutoff } },
      ],
    },
    data: { status: "FAILED", error: reason, finishedAt: now },
  });

  const applications = await prisma.application.updateMany({
    where: {
      ...scope,
      aiState: { in: [...ANALYZING_AI_STATES] },
      updatedAt: { lt: cutoff },
    },
    data: { aiState: "FAILED" },
  });

  return { runs: runs.count, applications: applications.count };
}

/** Candidaturas por IDs, sempre filtradas pelo tenant (para o relatório gerencial). */
export function findApplicationsByIds(companyId: string, ids: string[]) {
  return prisma.application.findMany({
    where: { companyId, id: { in: ids } },
    select: { id: true },
  });
}

/** Candidaturas com dados completos para o relatório executivo p/ empresas parceiras. */
export function findApplicationsForCompanyReport(companyId: string, ids: string[]) {
  return prisma.application.findMany({
    where: { companyId, id: { in: ids } },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      birthDate: true,
      bootSize: true,
      pantsSize: true,
      shirtSize: true,
      city: true,
      state: true,
      neighborhood: true,
      street: true,
      streetNumber: true,
      complement: true,
      zipCode: true,
      cpf: true,
      rg: true,
      maritalStatus: true,
      hasChildren: true,
      childrenCount: true,
      hasBankAccount: true,
      bankNames: true,
      bankAccountType: true,
      hasCnh: true,
      professionalSummary: true,
      aiReasoning: true,
      aiProfile: true,
      aiScore: true,
      aiTenure: true,
      aiCareer: true,
      resumeText: true,
      status: true,
      desiredRole: true,
      createdAt: true,
      answers: {
        include: {
          field: true,
        },
      },
      candidate: {
        select: {
          birthDate: true,
        },
      },
      job: {
        select: {
          id: true,
          title: true,
          code: true,
          location: true,
        },
      },
      company: {
        select: {
          id: true,
          name: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
}

/** Estado da IA de algumas candidaturas do tenant (polling leve da UI). */
export function findAiStates(companyId: string, ids: string[]) {
  return prisma.application.findMany({
    where: { companyId, id: { in: ids } },
    select: { id: true, aiState: true },
  });
}

/** Execuções ativas do tenant (polling leve da tela de agentes). */
export function findActiveAgentRuns(companyId: string) {
  return prisma.agentRun.findMany({
    where: { companyId, status: { in: [...ACTIVE_RUN_STATUSES] } },
    select: { id: true, status: true, summary: true },
  });
}

export async function getAgentRuns(companyId: string) {
  return prisma.agentRun.findMany({
    where: { companyId },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: {
      application: { select: { name: true, job: { select: { title: true } } } },
    },
  });
}

export async function getAgentCenterData(companyId: string) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  // Sequencial: com connection_limit=1 o Promise.all só enfileira.
  // Números reais: a simulação (isDemo) fica de fora.
  const applications = await prisma.application.findMany({
    where: { companyId, isDemo: false },
    orderBy: { updatedAt: "desc" },
    take: 500,
    select: {
      id: true,
      name: true,
      status: true,
      aiState: true,
      aiScore: true,
      createdAt: true,
      updatedAt: true,
      job: { select: { title: true } },
    },
  });
  const communications = await prisma.statusEvent.count({
    where: {
      createdAt: { gte: since },
      application: { companyId, isDemo: false },
    },
  });
  const runs = await prisma.agentRun.findMany({
    where: { companyId },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: {
      application: {
        select: { name: true, job: { select: { title: true } } },
      },
    },
  });

  const recentApplications = applications.slice(0, 6);
  const recentRuns = runs;
  const totalRuns = runs.filter((run) => run.createdAt >= since).length;
  const succeeded = runs.filter((run) => run.createdAt >= since && run.status === "SUCCEEDED").length;
  const failed = runs.filter((run) => run.createdAt >= since && run.status === "FAILED").length;
  const queued = runs.filter((run) => run.status === "QUEUED").length;
  const running = runs.filter((run) => run.status === "RUNNING").length;

  return {
    windowLabel: "Últimos 7 dias",
    submitted: applications.filter((a) => a.createdAt >= since).length,
    aiDone: applications.filter((a) => a.aiState === "DONE" && a.updatedAt >= since).length,
    aiProcessing: applications.filter((a) => a.aiState === "PROCESSING").length,
    aiFailed: applications.filter((a) => a.aiState === "FAILED").length,
    communications,
    recentApplications,
    runs: recentRuns,
    runMetrics: { total: totalRuns, succeeded, failed, queued, running },
  };
}

export async function getCompanyIntelligenceSnapshot(companyId: string) {
  // A leitura da Inteligência olha só candidaturas reais (sem simulação).
  const applications = await prisma.application.findMany({
    where: { companyId, isDemo: false },
    select: {
      status: true,
      aiState: true,
      aiScore: true,
      createdAt: true,
      job: {
        select: {
          title: true,
          aiMinScore: true,
          aiCriteria: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const byJob = new Map<string, {
    total: number;
    analyzed: number;
    qualified: number;
    pending: number;
    interview: number;
    approved: number;
    rejected: number;
    scoreSum: number;
    scored: number;
    minScore: number;
  }>();

  for (const app of applications) {
    const current = byJob.get(app.job.title) ?? {
      total: 0, analyzed: 0, qualified: 0, pending: 0, interview: 0,
      approved: 0, rejected: 0, scoreSum: 0, scored: 0, minScore: app.job.aiMinScore,
    };

    current.total += 1;
    if (app.aiState === "DONE") current.analyzed += 1;
    if (app.aiScore !== null) {
      current.scored += 1;
      current.scoreSum += app.aiScore;
      if (app.aiScore >= app.job.aiMinScore) current.qualified += 1;
    }
    if (app.status === "PENDING") current.pending += 1;
    if (app.status === "INTERVIEW") current.interview += 1;
    if (app.status === "APPROVED") current.approved += 1;
    if (app.status === "REJECTED") current.rejected += 1;
    byJob.set(app.job.title, current);
  }

  const jobs = Array.from(byJob.entries()).map(([title, value]) => ({
    title,
    ...value,
    averageScore: value.scored ? Math.round(value.scoreSum / value.scored) : null,
    qualificationRate: value.scored ? Math.round((value.qualified / value.scored) * 100) : null,
  }));

  return {
    totalApplications: applications.length,
    analyzed: applications.filter((a) => a.aiState === "DONE").length,
    processing: applications.filter((a) => a.aiState === "PROCESSING").length,
    failed: applications.filter((a) => a.aiState === "FAILED").length,
    averageScore: (() => {
      const scored = applications.filter((a) => a.aiScore !== null);
      return scored.length ? Math.round(scored.reduce((sum, a) => sum + (a.aiScore ?? 0), 0) / scored.length) : null;
    })(),
    jobs,
  };
}

export function countApplicationsByJobId(jobId: string) {
  return prisma.application.count({ where: { jobId } });
}

export function countApplicationsByCompany(
  companyId: string,
  filters?: { since?: Date; status?: AppStatus; onlyOpenJobs?: boolean }
) {
  return prisma.application.count({
    where: {
      companyId,
      isDemo: false,
      ...(filters?.since ? { createdAt: { gte: filters.since } } : {}),
      ...(filters?.since ? { createdAt: { gte: filters.since } } : {}),
      ...(filters?.status ? { status: filters.status } : {}),
      job: { isTalentPool: false, ...(filters?.onlyOpenJobs ? { status: "OPEN" } : {}) },
    },
  });
}

/** Pendentes por vaga (badge "N novas" da lista E2). */
export async function countPendingGroupedByJob(companyId: string) {
  const groups = await prisma.application.groupBy({
    by: ["jobId"],
    where: { companyId, status: "PENDING", isDemo: false },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.jobId, g._count._all]));
}

/**
 * Candidaturas com a vaga (para score vs. aiMinScore e listas do gestor).
 * `includeDemo: false` tira a simulação (painel e números).
 */
export async function findApplicationsByCompany(
  companyId: string,
  options: { includeDemo?: boolean; onlyOpenJobs?: boolean } = {}
) {
  await syncCompanyImpediments(companyId);
  return prisma.application.findMany({
    where: {
      companyId,
      ...(options.includeDemo === false ? { isDemo: false } : {}),
      job: { isTalentPool: false, ...(options.onlyOpenJobs ? { status: "OPEN" } : {}) },
    },
    orderBy: [{ aiScore: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    include: { job: { select: { id: true, title: true, code: true, aiMinScore: true } } },
  });
}

export type DashboardApplicationRow = {
  id: string;
  name: string;
  email?: string;
  cpf?: string | null;
  candidateId?: string | null;
  birthDate?: Date | null;
  city?: string | null;
  neighborhood?: string | null;
  hasCnh?: string | null;
  availability?: string | null;
  status: AppStatus;
  aiScore: number | null;
  aiState: AIState;
  aiProfile?: string | null;
  aiArea?: string | null;
  aiLevel?: string | null;
  createdAt: Date;
  updatedAt: Date;
  photoPath: string | null;
  hasImpediment: boolean;
  impedimentReason: string | null;
  job: {
    id: string;
    title: string;
    code: string | null;
    aiMinScore: number;
    status?: JobStatus;
    isTalentPool?: boolean;
  };
};

/** Dados leves do painel: nunca carregar currículo, RG ou notas internas. */
export async function findDashboardApplications(
  companyId: string
): Promise<DashboardApplicationRow[]> {
  await syncCompanyImpediments(companyId);
  return prisma.application.findMany({
    where: { companyId, isDemo: false },
    orderBy: [{ aiScore: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    select: {
      id: true,
      name: true,
      email: true,
      cpf: true,
      candidateId: true,
      birthDate: true,
      city: true,
      neighborhood: true,
      hasCnh: true,
      availability: true,
      status: true,
      aiScore: true,
      aiState: true,
      aiProfile: true,
      aiArea: true,
      aiLevel: true,
      createdAt: true,
      updatedAt: true,
      photoPath: true,
      hasImpediment: true,
      impedimentReason: true,
      job: {
        select: {
          id: true,
          title: true,
          code: true,
          aiMinScore: true,
          status: true,
          isTalentPool: true,
        },
      },
    },
  });
}

/** Data de nascimento e texto do currículo de uma vaga, só para calcular a idade exibida ao gestor. */
export function findAgeSourcesForJob(companyId: string, jobId: string) {
  return prisma.application.findMany({
    where: { companyId, jobId },
    select: {
      id: true,
      birthDate: true,
      resumeText: true,
      candidate: { select: { birthDate: true } },
      answers: {
        where: {
          field: {
            label: { contains: "nasc", mode: "insensitive" },
          },
        },
        select: {
          field: { select: { label: true } },
          value: true,
        },
      },
    },
  });
}

/** Data de nascimento de todas as candidaturas da empresa para cálculo de idade exata. */
export async function findAgeSourcesForCompany(companyId: string) {
  return prisma.application.findMany({
    where: { companyId },
    select: {
      id: true,
      birthDate: true,
      resumeText: true,
      candidate: { select: { birthDate: true } },
      answers: {
        where: {
          field: {
            label: { contains: "nasc", mode: "insensitive" },
          },
        },
        select: {
          field: { select: { label: true } },
          value: true,
        },
      },
    },
  });
}

/** Busca avançada de CVs (nível Michelin): dados enriquecidos para busca facetada e snippets. */
export async function findApplicationsForCvSearch(companyId: string) {
  await syncCompanyImpediments(companyId);
  return prisma.application.findMany({
    where: { companyId },
    orderBy: [{ aiScore: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    include: {
      job: {
        select: {
          id: true,
          title: true,
          location: true,
          workMode: true,
          contract: true,
          aiMinScore: true,
        },
      },
      answers: {
        select: {
          value: true,
          field: {
            select: {
              label: true,
              type: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Planilha "todos os cadastrados": todas as candidaturas reais da empresa
 * (vagas abertas ou não, e banco de talentos). Só os campos da planilha —
 * RG, CPF, PcD, notas internas e texto do currículo não são lidos.
 */
export function findApplicationsForExport(companyId: string) {
  return prisma.application.findMany({
    where: { companyId, isDemo: false },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      candidateId: true,
      name: true,
      cpf: true,
      rg: true,
      email: true,
      phone: true,
      birthDate: true,
      city: true,
      state: true,
      neighborhood: true,
      desiredRole: true,
      salaryExpectation: true,
      workPreference: true,
      availability: true,
      hasCnh: true,
      source: true,
      status: true,
      aiState: true,
      aiScore: true,
      aiArea: true,
      aiLevel: true,
      hasImpediment: true,
      consentAt: true,
      createdAt: true,
      interviewAt: true,
      interviewMode: true,
      job: { select: { title: true, code: true, aiMinScore: true, isTalentPool: true } },
    },
  });
}

/** Busca por conteúdo: ids das candidaturas do tenant cujo nome/e-mail/currículo contêm o termo. */
export async function searchApplicationIds(companyId: string, term: string) {
  const rows = await prisma.application.findMany({
    where: {
      companyId,
      OR: [
        { resumeText: { contains: term, mode: "insensitive" } },
        { name: { contains: term, mode: "insensitive" } },
        { email: { contains: term, mode: "insensitive" } },
        { aiProfile: { contains: term, mode: "insensitive" } },
        { aiArea: { contains: term, mode: "insensitive" } },
      ],
    },
    select: { id: true },
    take: 500,
  });
  return rows.map((r) => r.id);
}

export function updateApplicationResumeText(id: string, resumeText: string) {
  return prisma.application.update({ where: { id }, data: { resumeText: removeNulChars(resumeText) } });
}

/** IDs de vagas em que o candidato já tem candidatura (para indicador na lista). */
export async function findAppliedJobIds(
  candidateId: string,
  jobIds: string[]
): Promise<string[]> {
  const rows = await prisma.application.findMany({
    where: { candidateId, jobId: { in: jobIds } },
    select: { jobId: true },
  });
  return rows.map((r) => r.jobId);
}

/** Dedupe (CA6): candidato só se candidata uma vez por vaga. */
export function findApplicationByCandidateAndJob(
  candidateId: string,
  jobId: string
) {
  return prisma.application.findUnique({
    where: { candidateId_jobId: { candidateId, jobId } },
  });
}

/** Última candidatura do candidato na empresa — pré-preenche extras (CA3). */
export function findLatestApplicationWithAnswers(
  candidateId: string,
  companyId: string
) {
  return prisma.application.findFirst({
    where: { candidateId, companyId },
    orderBy: { createdAt: "desc" },
    include: { answers: true },
  });
}

/** Caminhos de currículo no Storage ligados ao candidato (CA8). */
export async function findResumePathsByCandidate(candidateId: string) {
  const apps = await prisma.application.findMany({
    where: {
      candidateId,
      OR: [{ resumeUrl: { not: null } }, { photoPath: { not: null } }],
    },
    select: { resumeUrl: true, photoPath: true },
  });
  // Currículos e fotos recortadas (LGPD: tudo sai junto com a conta).
  return withLargePhotoPaths(
    apps.flatMap((a) => [a.resumeUrl, a.photoPath]).filter((p): p is string => !!p)
  );
}

/**
 * CA8 (LGPD): anonimiza as candidaturas do candidato — a empresa mantém o
 * registro do processo, mas sem dados pessoais.
 */
export function anonymizeApplicationsByCandidate(candidateId: string) {
  return prisma.application.updateMany({
    where: { candidateId },
    data: {
      name: "Candidato(a) — conta excluída",
      email: "conta-excluida",
      phone: null,
      resumeUrl: null,
      photoPath: null,
      // pré-entrevista: dados pessoais e sensíveis também saem (LGPD)
      maritalStatus: null,
      hasChildren: null,
      childrenCount: null,
      professionalSummary: null,
      rg: null,
      cpf: null,
      infoRequestedFields: [],
      infoRequestedAt: null,
      infoAnsweredAt: null,
      // vitrine de contratados: o nome some da página pública
      showcaseConsent: null,
      showcaseConsentAt: null,
    },
  });
}

/** Candidaturas do candidato em todas as empresas (CA4). */
export function findApplicationsByCandidate(candidateId: string) {
  return prisma.application.findMany({
    where: { candidateId },
    orderBy: { createdAt: "desc" },
    include: {
      job: { select: { title: true } },
      company: { select: { name: true, slug: true } },
    },
  });
}

function buildSamePersonOrClauses(identity: {
  email?: string | null;
  candidateId?: string | null;
  cpf?: string | null;
}): Prisma.ApplicationWhereInput[] {
  const clauses: Prisma.ApplicationWhereInput[] = [];
  const email = identity.email?.trim();
  if (email && email.includes("@") && !email.includes("conta-excluida")) {
    clauses.push({ email: { equals: email, mode: "insensitive" } });
  }
  const candidateId = identity.candidateId?.trim();
  if (candidateId) {
    clauses.push({ candidateId });
  }
  const cpf = identity.cpf?.trim();
  if (cpf && cpf.replace(/\D/g, "").length >= 11) {
    clauses.push({ cpf });
  }
  return clauses;
}

/**
 * Verifica se esta pessoa já possui Tarja Preta (impedimento de contratação)
 * ativa em alguma candidatura na empresa.
 */
export async function findPersonImpedimentInCompany(
  companyId: string,
  identity: { email?: string | null; candidateId?: string | null; cpf?: string | null }
) {
  const orClauses = buildSamePersonOrClauses(identity);
  if (orClauses.length === 0) return null;
  return prisma.application.findFirst({
    where: {
      companyId,
      isDemo: false,
      hasImpediment: true,
      OR: orClauses,
    },
    orderBy: [{ impedimentAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    select: {
      hasImpediment: true,
      impedimentReason: true,
      impedimentAt: true,
    },
  });
}

/**
 * Garante que qualquer candidato com Tarja Preta ativa na empresa tenha a
 * marcação propagada para todas as suas candidaturas (atuais, antigas ou novas).
 */
export async function syncCompanyImpediments(companyId: string): Promise<void> {
  try {
    const flagged = await prisma.application.findMany({
      where: { companyId, isDemo: false, hasImpediment: true },
      orderBy: [{ impedimentAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      select: {
        id: true,
        email: true,
        candidateId: true,
        cpf: true,
        impedimentReason: true,
        impedimentAt: true,
      },
    });
    if (flagged.length === 0) return;

    for (const item of flagged) {
      const orClauses = buildSamePersonOrClauses(item);
      if (orClauses.length === 0) continue;
      await prisma.application.updateMany({
        where: {
          companyId,
          isDemo: false,
          hasImpediment: false,
          OR: orClauses,
        },
        data: {
          hasImpediment: true,
          impedimentReason: item.impedimentReason,
          impedimentAt: item.impedimentAt ?? new Date(),
        },
      });
    }
  } catch {
    // sincronização oportuna nunca bloqueia a listagem
  }
}

export async function findApplicationById(id: string) {
  const app = await prisma.application.findUnique({
    where: { id },
    include: {
      job: {
        select: {
          id: true,
          title: true,
          code: true,
          aiMinScore: true,
          aiCriteria: true,
          requirements: true,
        },
      },
      company: { select: { id: true, name: true, slug: true, primaryColor: true, logoUrl: true } },
      answers: { include: { field: true } },
      statusEvents: { orderBy: { createdAt: "asc" } },
    },
  });

  if (app && !app.isDemo && !app.hasImpediment) {
    const inherited = await findPersonImpedimentInCompany(app.companyId, {
      email: app.email,
      candidateId: app.candidateId,
      cpf: app.cpf,
    }).catch(() => null);
    if (inherited) {
      const impedimentAt = inherited.impedimentAt ?? new Date();
      await prisma.application
        .update({
          where: { id: app.id },
          data: {
            hasImpediment: true,
            impedimentReason: inherited.impedimentReason,
            impedimentAt,
          },
        })
        .catch(() => {});
      app.hasImpediment = true;
      app.impedimentReason = inherited.impedimentReason;
      app.impedimentAt = impedimentAt;
    }
  }

  return app;
}

/** Trilha de status (histórico do gestor + timeline do candidato). */
export function createStatusEvent(data: {
  applicationId: string;
  from: AppStatus | null;
  to: AppStatus;
  actor: "candidato" | "gestor" | "sistema";
}) {
  return prisma.statusEvent.create({ data });
}

export function findStatusEvents(applicationId: string) {
  return prisma.statusEvent.findMany({
    where: { applicationId },
    orderBy: { createdAt: "asc" },
  });
}

export function updateManagerNotes(id: string, managerNotes: string | null) {
  return prisma.application.update({ where: { id }, data: { managerNotes } });
}

/**
 * Ativa ou desativa a Tarja Preta e propaga automaticamente para TODAS as
 * candidaturas da mesma pessoa na empresa (por e-mail, candidateId ou CPF).
 */
export async function updateApplicationImpediment(
  id: string,
  hasImpediment: boolean,
  reason: string | null
) {
  const impedimentReason = hasImpediment ? reason : null;
  const impedimentAt = hasImpediment ? new Date() : null;
  const updated = await prisma.application.update({
    where: { id },
    data: {
      hasImpediment,
      impedimentReason,
      impedimentAt,
    },
    select: {
      id: true,
      companyId: true,
      email: true,
      candidateId: true,
      cpf: true,
      hasImpediment: true,
      impedimentReason: true,
      impedimentAt: true,
    },
  });

  try {
    const orClauses = buildSamePersonOrClauses(updated);
    if (orClauses.length > 0) {
      await prisma.application.updateMany({
        where: {
          companyId: updated.companyId,
          id: { not: updated.id },
          OR: orClauses,
        },
        data: {
          hasImpediment,
          impedimentReason,
          impedimentAt,
        },
      });
    }
  } catch {
    // propagar Tarja Preta para outras candidaturas da mesma pessoa nunca bloqueia a ação principal
  }

  return updated;
}

/** Combina (ou remarca) a conversa da candidatura. */
export function updateInterview(
  id: string,
  data: {
    interviewAt: Date;
    interviewMode: string;
    interviewLocation: string | null;
    status?: "INTERVIEW";
  }
) {
  return prisma.application.update({ where: { id }, data });
}

/** Candidatura do candidato (detalhe da timeline), com posse verificada. */
export function findApplicationForCandidate(
  candidateId: string,
  applicationId: string
) {
  return prisma.application.findFirst({
    where: { id: applicationId, candidateId },
    include: {
      job: { select: { title: true } },
      company: { select: { name: true, slug: true } },
      answers: { include: { field: true } },
      statusEvents: { orderBy: { createdAt: "asc" } },
      notifications: {
        where: { type: "MANAGER_MESSAGE" },
        orderBy: { createdAt: "desc" },
      },
    },
  });
}

/** Corrige o texto de respostas da candidatura (só as que pertencem a ela). */
export function updateAnswerValues(applicationId: string, updates: { id: string; value: string }[]) {
  return prisma.$transaction(
    updates.map((u) =>
      prisma.answer.updateMany({ where: { id: u.id, applicationId }, data: { value: removeNulChars(u.value) ?? "" } })
    )
  );
}

export function deleteApplication(id: string) {
  return prisma.application.delete({ where: { id } });
}

/** Regra 2: a IA só escreve aiScore/aiReasoning/aiState — nunca AppStatus. */
export function updateApplicationAi(
  id: string,
  data: {
    aiScore?: number | null;
    aiReasoning?: string | null;
    aiModel?: string | null;
    aiChecklist?: Prisma.InputJsonValue | typeof Prisma.DbNull;
    aiTenure?: Prisma.InputJsonValue | typeof Prisma.DbNull;
    aiProfile?: string | null;
    aiArea?: string | null;
    aiLevel?: string | null;
    resumeText?: string | null;
    aiState: "WAITING" | "PROCESSING" | "DONE" | "FAILED" | "NO_RESUME";
  }
) {
  // Texto de PDF pode trazer U+0000, que o Postgres recusa: sem isto a análise
  // inteira falhava na hora de salvar o resultado.
  const clean = {
    ...data,
    aiReasoning: removeNulChars(data.aiReasoning),
    aiProfile: removeNulChars(data.aiProfile),
    aiArea: removeNulChars(data.aiArea),
    aiLevel: removeNulChars(data.aiLevel),
    resumeText: removeNulChars(data.resumeText),
    aiChecklist:
      data.aiChecklist === Prisma.DbNull ? data.aiChecklist : removeNulChars(data.aiChecklist),
    aiTenure:
      data.aiTenure === Prisma.DbNull ? data.aiTenure : removeNulChars(data.aiTenure),
  };
  return prisma.application.update({ where: { id }, data: clean });
}

export function updateApplicationStatus(
  id: string,
  status: AppStatus
) {
  return prisma.application.update({ where: { id }, data: { status } });
}

export async function createApplication(data: {
  jobId: string;
  companyId: string;
  candidateId: string;
  name: string;
  email: string;
  phone: string | null;
  resumeUrl: string | null;
  birthDate?: Date | null;
  city?: string | null;
  state?: string | null;
  neighborhood?: string | null;
  zipCode?: string | null;
  street?: string | null;
  streetNumber?: string | null;
  complement?: string | null;
  rg?: string | null;
  cpf?: string | null;
  bootSize?: string | null;
  hasBankAccount?: string | null;
  bankNames?: string | null;
  bankAccountType?: string | null;
  pantsSize?: string | null;
  shirtSize?: string | null;
  desiredRole?: string | null;
  instagram?: string | null;
  salaryExpectation?: string | null;
  workPreference?: string | null;
  availability?: string | null;
  hasCnh?: string | null;
  isPcd?: boolean;
  pcdDetails?: string | null;
  source?: string | null;
  referrerCode?: string | null;
  aiState: AIState;
  answers: { fieldId: string; value: string }[];
  consentAt?: Date | null;
  consentVersion?: string | null;
  isDemo?: boolean;
  preRegistered?: boolean;
}) {
  const { answers, ...application } = data;
  const existingImpediment = application.isDemo
    ? null
    : await findPersonImpedimentInCompany(application.companyId, {
        email: application.email,
        candidateId: application.candidateId,
        cpf: application.cpf,
      }).catch(() => null);

  return prisma.application.create({
    data: {
      ...application,
      ...(existingImpediment
        ? {
            hasImpediment: true,
            impedimentReason: existingImpediment.impedimentReason,
            impedimentAt: existingImpediment.impedimentAt ?? new Date(),
          }
        : {}),
      answers: { create: answers },
    },
  });
}
/** Candidaturas da sala de simulação (para "Limpar simulação"). */
export async function findDemoApplicationIds(companyId: string) {
  const rows = await prisma.application.findMany({
    where: { companyId, isDemo: true },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Foto recortada do currículo (null quando o PDF não tem foto). Propaga também para outras candidaturas da mesma pessoa na empresa. */
export async function updateApplicationPhoto(id: string, photoPath: string | null) {
  const updated = await prisma.application.update({
    where: { id },
    data: { photoPath },
    select: { id: true, companyId: true, email: true, candidateId: true, photoPath: true },
  });
  if (photoPath) {
    try {
      await prisma.application.updateMany({
        where: {
          companyId: updated.companyId,
          id: { not: updated.id },
          photoPath: null,
          OR: [
            { email: { equals: updated.email.trim(), mode: "insensitive" } },
            ...(updated.candidateId ? [{ candidateId: updated.candidateId }] : []),
          ],
        },
        data: { photoPath },
      });
    } catch {
      // propagar foto para outras candidaturas da mesma pessoa nunca bloqueia a atualização principal
    }
  }
  return updated;
}

/** Verifica se outra candidatura da mesma pessoa na empresa já possui foto extraída. */
export async function findExistingPersonPhotoPath(
  companyId: string,
  email: string,
  candidateId?: string | null
): Promise<string | null> {
  const found = await prisma.application.findFirst({
    where: {
      companyId,
      isDemo: false,
      photoPath: { not: null },
      OR: [
        { email: { equals: email.trim(), mode: "insensitive" } },
        ...(candidateId ? [{ candidateId }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    select: { photoPath: true },
  });
  return found?.photoPath ?? null;
}

/**
 * Busca candidaturas do tenant que ainda estão sem foto extraída (photoPath: null),
 * abrangendo todas as vagas (abertas, encerradas e Banco de Talentos) e permitindo
 * excluir IDs já verificados na varredura em lote.
 */
export async function findApplicationsMissingPhoto(
  companyId: string,
  options?: { ids?: string[]; excludeIds?: string[]; limit?: number }
) {
  const take = Math.max(1, Math.min(options?.limit ?? 8, 50));
  const where: Prisma.ApplicationWhereInput = {
    companyId,
    isDemo: false,
    ...(options?.ids?.length
      ? { id: { in: options.ids } }
      : {
          photoPath: null,
          OR: [
            { resumeUrl: { not: null } },
            { candidate: { resumeUrl: { not: null } } },
          ],
          ...(options?.excludeIds?.length ? { id: { notIn: options.excludeIds } } : {}),
        }),
  };

  const [items, totalRemaining] = await Promise.all([
    prisma.application.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take,
      select: {
        id: true,
        name: true,
        email: true,
        candidateId: true,
        resumeUrl: true,
        photoPath: true,
      },
    }),
    prisma.application.count({ where }),
  ]);

  return {
    items,
    remaining: Math.max(0, totalRemaining - items.length),
    totalPending: totalRemaining,
  };
}

/** IDs das candidaturas de uma vaga do tenant (exclusão da vaga). */
export async function findApplicationIdsByJob(companyId: string, jobId: string) {
  const rows = await prisma.application.findMany({
    where: { companyId, jobId },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * Candidaturas reais (não demonstração) para a sala de simulação: prioriza
 * quem ainda NÃO foi avaliado (aiScore null ou WAITING/FAILED/PROCESSING) e
 * completa o restante com as mais recentes.
 */
export async function findRealApplicationsForSimulation(
  companyId: string,
  jobId: string | null,
  limit: number
) {
  const baseWhere = { companyId, isDemo: false, ...(jobId ? { jobId } : {}) };
  const unevaluated = await prisma.application.findMany({
    where: {
      ...baseWhere,
      aiState: { not: "NO_RESUME" },
      OR: [
        { aiScore: null },
        { aiState: { in: ["WAITING", "FAILED", "PROCESSING"] } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, name: true },
  });

  if (unevaluated.length >= limit) return unevaluated;

  const rest = await prisma.application.findMany({
    where: {
      ...baseWhere,
      id: { notIn: unevaluated.map((u) => u.id) },
    },
    orderBy: { createdAt: "desc" },
    take: limit - unevaluated.length,
    select: { id: true, name: true },
  });

  return [...unevaluated, ...rest];
}

/**
 * Candidaturas reais sem nota da IA (WAITING, FAILED ou aiScore null) ou
 * explicitamente selecionadas pelo gestor para avaliação em lote.
 */
export function findUnevaluatedApplications(
  companyId: string,
  options: { jobId?: string; applicationIds?: string[]; limit?: number } = {}
) {
  const { jobId, applicationIds, limit = 15 } = options;
  return prisma.application.findMany({
    where: {
      companyId,
      isDemo: false,
      hasImpediment: false,
      ...(jobId ? { jobId } : {}),
      ...(applicationIds && applicationIds.length > 0
        ? { id: { in: applicationIds } }
        : {
            OR: [
              { aiState: { in: ["WAITING", "FAILED"] } },
              { aiScore: null, aiState: { notIn: ["NO_RESUME", "PROCESSING"] } },
            ],
          }),
    },
    orderBy: [
      { aiScore: { sort: "asc", nulls: "first" } },
      { createdAt: "desc" },
    ],
    take: limit,
    select: { id: true, name: true, aiState: true, aiScore: true },
  });
}

/** Quantas candidaturas reais cada vaga tem (seletor da sala). */
export async function countRealApplicationsByJob(companyId: string) {
  const rows = await prisma.application.groupBy({
    by: ["jobId"],
    where: { companyId, isDemo: false },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.jobId, r._count._all]));
}

/** Análise de perfil sob demanda (não mexe em etapa nem na nota da vaga). */
export function updateApplicationCareer(id: string, aiCareer: Prisma.InputJsonValue) {
  return prisma.application.update({ where: { id }, data: { aiCareer: removeNulChars(aiCareer) } });
}

/**
 * O candidato completou o cadastro rápido feito pelo gestor: troca dados,
 * currículo e respostas e volta a candidatura para a fila da IA.
 */
export async function completePreRegisteredApplication(
  id: string,
  data: {
    name: string;
    phone: string | null;
    resumeUrl: string | null;
    birthDate?: Date | null;
    city?: string | null;
    state?: string | null;
    neighborhood?: string | null;
    zipCode?: string | null;
    street?: string | null;
    streetNumber?: string | null;
    complement?: string | null;
    rg?: string | null;
    cpf?: string | null;
    bootSize?: string | null;
    hasBankAccount?: string | null;
    bankNames?: string | null;
    bankAccountType?: string | null;
    pantsSize?: string | null;
    shirtSize?: string | null;
    desiredRole?: string | null;
    instagram?: string | null;
    salaryExpectation?: string | null;
    workPreference?: string | null;
    availability?: string | null;
    hasCnh?: string | null;
    isPcd?: boolean;
    pcdDetails?: string | null;
    answers: { fieldId: string; value: string }[];
    consentAt?: Date | null;
    consentVersion?: string | null;
  }
) {
  const { answers, ...rest } = data;
  const current = await prisma.application.findUnique({
    where: { id },
    select: { companyId: true, email: true, candidateId: true, hasImpediment: true },
  });
  const inherited =
    current && !current.hasImpediment
      ? await findPersonImpedimentInCompany(current.companyId, {
          email: current.email,
          candidateId: current.candidateId,
          cpf: rest.cpf,
        }).catch(() => null)
      : null;

  return prisma.$transaction(async (tx) => {
    await tx.answer.deleteMany({ where: { applicationId: id } });
    return tx.application.update({
      where: { id },
      data: {
        ...rest,
        ...(inherited
          ? {
              hasImpediment: true,
              impedimentReason: inherited.impedimentReason,
              impedimentAt: inherited.impedimentAt ?? new Date(),
            }
          : {}),
        preRegistered: false,
        aiState: "WAITING",
        answers: { create: answers },
      },
    });
  });
}

/** Currículo anexado pelo gestor (ex.: recebido por e-mail ou sincronizado do cadastro). */
export function updateApplicationResume(id: string, resumeUrl: string, resumeText?: string | null) {
  return prisma.application.update({
    where: { id },
    data: {
      resumeUrl,
      ...(resumeText !== undefined ? { resumeText } : {}),
      aiState: "WAITING",
    },
  });
}

/** Registra o pedido de pré-entrevista (quais perguntas e quando); reabre a resposta. */
export function updateInfoRequest(
  id: string,
  data: { infoRequestedFields: string[]; infoRequestedAt: Date }
) {
  return prisma.application.update({
    where: { id },
    data: { ...data, infoAnsweredAt: null },
  });
}

/** Atualiza todos os dados cadastrais da candidatura editados pelo gestor. */
export function updateApplicationRegistration(
  id: string,
  data: {
    name: string;
    email: string;
    phone: string | null;
    birthDate: Date | null;
    rg: string | null;
    cpf: string | null;
    maritalStatus: string | null;
    hasChildren: boolean | null;
    childrenCount: number | null;
    zipCode: string | null;
    street: string | null;
    streetNumber: string | null;
    complement: string | null;
    neighborhood: string | null;
    city: string | null;
    state: string | null;
    desiredRole: string | null;
    salaryExpectation: string | null;
    instagram: string | null;
    workPreference: string | null;
    availability: string | null;
    hasCnh: string | null;
    isPcd: boolean;
    pcdDetails: string | null;
    bootSize: string | null;
    pantsSize: string | null;
    shirtSize: string | null;
    hasBankAccount: string | null;
    bankNames: string | null;
    bankAccountType: string | null;
    professionalSummary: string | null;
    aiProfile: string | null;
    aiArea: string | null;
    aiLevel: string | null;
  }
) {
  return prisma.application.update({
    where: { id },
    data,
  });
}

/** Grava o que o candidato respondeu (só as chaves pedidas chegam aqui). */
export function updateInfoAnswers(
  id: string,
  data: {
    maritalStatus?: string;
    hasChildren?: boolean;
    childrenCount?: number | null;
    professionalSummary?: string;
    rg?: string;
    cpf?: string;
    zipCode?: string;
    street?: string;
    streetNumber?: string;
    complement?: string | null;
    neighborhood?: string;
    city?: string;
    state?: string;
    bootSize?: string;
    pantsSize?: string;
    shirtSize?: string;
    infoAnsweredAt: Date;
  }
) {
  return prisma.application.update({ where: { id }, data });
}

/** Outras candidaturas da mesma pessoa (pelo e-mail ou candidateId) na empresa, para o aviso da ficha. */
export function findOtherApplicationsByEmail(
  companyId: string,
  email: string,
  excludeId: string,
  candidateId?: string | null
) {
  const orClauses = buildSamePersonOrClauses({ email, candidateId });
  if (orClauses.length === 0) return Promise.resolve([]);
  return prisma.application.findMany({
    where: {
      companyId,
      id: { not: excludeId },
      isDemo: false,
      OR: orClauses,
    },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: {
      id: true,
      status: true,
      hasImpediment: true,
      impedimentReason: true,
      createdAt: true,
      updatedAt: true,
      managerNotes: true,
      job: { select: { id: true, title: true, code: true, location: true } },
    },
  });
}

/** Candidaturas de uma vaga com o material que a análise comparativa lê. */
export function findApplicationsForShortlist(companyId: string, jobId: string) {
  return prisma.application.findMany({
    where: { companyId, jobId, isDemo: false },
    select: {
      id: true,
      name: true,
      status: true,
      aiScore: true,
      aiReasoning: true,
      aiProfile: true,
      aiArea: true,
      aiLevel: true,
      aiChecklist: true,
      resumeText: true,
    },
  });
}

/** Candidaturas de uma vaga com a avaliação já gravada, para o relatório da diretoria. */
export function findApplicationsForReport(companyId: string, jobId: string) {
  return prisma.application.findMany({
    where: { companyId, jobId, isDemo: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      status: true,
      aiScore: true,
      aiReasoning: true,
      aiProfile: true,
      aiArea: true,
      aiLevel: true,
      aiChecklist: true,
      salaryExpectation: true,
      availability: true,
      city: true,
      neighborhood: true,
      createdAt: true,
    },
  });
}

/** Candidaturas da empresa (só as dela) com o necessário para um recado em massa. */
export function findApplicationsForBulkMessage(companyId: string, ids: string[]) {
  return prisma.application.findMany({
    where: { companyId, id: { in: ids } },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      candidateId: true,
      isDemo: true,
      job: { select: { title: true, code: true } },
    },
  });
}

/** Candidaturas reais da empresa (todas as vagas) para o relatório geral em PDF. */
export function findApplicationsForPortfolio(companyId: string) {
  return prisma.application.findMany({
    where: { companyId, isDemo: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      jobId: true,
      name: true,
      email: true,
      status: true,
      aiScore: true,
      aiReasoning: true,
      aiProfile: true,
      aiArea: true,
      aiLevel: true,
      aiChecklist: true,
      salaryExpectation: true,
      availability: true,
      city: true,
      neighborhood: true,
      hasCnh: true,
      workPreference: true,
      createdAt: true,
    },
  });
}

/** Teste de modelo: últimas candidaturas já analisadas da empresa (com material). */
export function findRecentAnalyzedApplications(companyId: string, limit: number) {
  return prisma.application.findMany({
    where: { companyId, isDemo: false, aiState: "DONE", resumeUrl: { not: null } },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      name: true,
      job: { select: { title: true, aiMinScore: true, aiCriteria: true, requirements: true } },
    },
  });
}


/** Fila de candidatos da mesma vaga (modo fila: anterior, próximo e próximo pendente). */
export function findJobQueueSiblings(companyId: string, jobId: string) {
  return prisma.application.findMany({
    where: { companyId, jobId, isDemo: false },
    orderBy: [{ createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      status: true,
      aiScore: true,
      createdAt: true,
    },
  });
}

/**
 * Resgata/importa um candidato de Stand-by ou Banco de Talentos para uma vaga aberta
 * da mesma empresa (regra 1: companyId validado; regra 2: decisão manual do gestor).
 */
export async function cloneStandbyApplicationToJob(
  companyId: string,
  sourceApplicationId: string,
  targetJobId: string
): Promise<
  | { ok: true; applicationId: string; alreadyExisted: boolean }
  | { ok: false; error: string }
> {
  const source = await prisma.application.findFirst({
    where: { id: sourceApplicationId, companyId },
  });
  if (!source) {
    return { ok: false, error: "Candidato de origem não encontrado." };
  }

  const targetJob = await prisma.job.findFirst({
    where: { id: targetJobId, companyId },
    select: { id: true, title: true },
  });
  if (!targetJob) {
    return { ok: false, error: "Vaga de destino não encontrada." };
  }

  const existing = await prisma.application.findFirst({
    where: {
      companyId,
      jobId: targetJobId,
      OR: [
        ...(source.candidateId ? [{ candidateId: source.candidateId }] : []),
        { email: { equals: source.email, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });

  if (existing) {
    return { ok: true, applicationId: existing.id, alreadyExisted: true };
  }

  const inheritedImpediment = source.hasImpediment
    ? {
        hasImpediment: true,
        impedimentReason: source.impedimentReason,
        impedimentAt: source.impedimentAt ?? new Date(),
      }
    : await findPersonImpedimentInCompany(companyId, {
        email: source.email,
        candidateId: source.candidateId,
        cpf: source.cpf,
      }).catch(() => null);

  const created = await prisma.application.create({
    data: {
      jobId: targetJobId,
      companyId,
      candidateId: source.candidateId,
      name: source.name,
      email: source.email,
      phone: source.phone,
      resumeUrl: source.resumeUrl,
      resumeText: source.resumeText,
      photoPath: source.photoPath,
      birthDate: source.birthDate,
      city: source.city,
      state: source.state,
      neighborhood: source.neighborhood,
      zipCode: source.zipCode,
      street: source.street,
      streetNumber: source.streetNumber,
      complement: source.complement,
      rg: source.rg,
      cpf: source.cpf,
      bootSize: source.bootSize,
      hasBankAccount: source.hasBankAccount,
      bankNames: source.bankNames,
      bankAccountType: source.bankAccountType,
      pantsSize: source.pantsSize,
      shirtSize: source.shirtSize,
      desiredRole: source.desiredRole,
      salaryExpectation: source.salaryExpectation,
      instagram: source.instagram,
      workPreference: source.workPreference,
      availability: source.availability,
      hasCnh: source.hasCnh,
      isPcd: source.isPcd,
      pcdDetails: source.pcdDetails,
      hasImpediment: Boolean(inheritedImpediment),
      impedimentReason: inheritedImpediment?.impedimentReason ?? null,
      impedimentAt: inheritedImpediment ? (inheritedImpediment.impedimentAt ?? new Date()) : null,
      aiProfile: source.aiProfile,
      aiArea: source.aiArea,
      aiLevel: source.aiLevel,
      source: "standby",
      status: "SHORTLISTED",
      aiState: "WAITING",
      consentAt: source.consentAt,
      consentVersion: source.consentVersion,
      managerNotes: source.managerNotes
        ? `[Resgatado do Stand-by]\n${source.managerNotes}`
        : "[Resgatado do Stand-by]",
    },
  });

  await prisma.statusEvent.create({
    data: {
      applicationId: created.id,
      from: null,
      to: "SHORTLISTED",
      actor: "gestor",
    },
  });

  return { ok: true, applicationId: created.id, alreadyExisted: false };
}

/** Busca o currículo mais recente da mesma pessoa (outras vagas ou cadastro de perfil). */
export async function findLatestPersonResumeInfo(
  companyId: string,
  email: string,
  candidateId?: string | null,
  currentResumeUrl?: string | null
) {
  // 1. Verifica se há currículo atualizado no perfil do candidato
  if (candidateId) {
    const cand = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { resumeUrl: true, updatedAt: true },
    });
    if (cand?.resumeUrl && cand.resumeUrl !== currentResumeUrl) {
      return {
        resumeUrl: cand.resumeUrl,
        resumeText: null,
        sourceTitle: "Cadastro do Perfil",
        updatedAt: cand.updatedAt,
      };
    }
  }

  // 2. Busca em outras candidaturas da mesma pessoa na empresa
  const others = await prisma.application.findMany({
    where: {
      companyId,
      isDemo: false,
      OR: [
        { email: { equals: email.trim(), mode: "insensitive" } },
        ...(candidateId ? [{ candidateId }] : []),
      ],
      resumeUrl: { not: null },
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: {
      id: true,
      resumeUrl: true,
      resumeText: true,
      createdAt: true,
      job: { select: { title: true, code: true } },
    },
  });

  const newer = others.find((o) => o.resumeUrl && o.resumeUrl !== currentResumeUrl);
  if (newer && newer.resumeUrl) {
    return {
      resumeUrl: newer.resumeUrl,
      resumeText: newer.resumeText,
      sourceTitle: `${newer.job.title}${newer.job.code ? ` #${newer.job.code}` : ""}`,
      sourceApplicationId: newer.id,
      updatedAt: newer.createdAt,
    };
  }

  return null;
}

/**
 * Vitrine de contratados: aprovados que autorizaram aparecer e não foram
 * ocultados pelo gestor. Só nome, vaga e data da aprovação saem daqui.
 */
export function findShowcaseHires(companyId: string, excludeJobId: string | null, take = 60) {
  return prisma.application.findMany({
    where: {
      companyId,
      status: "APPROVED",
      showcaseConsent: true,
      showcaseHidden: false,
      isDemo: false,
      ...(excludeJobId ? { jobId: { not: excludeJobId } } : {}),
    },
    orderBy: { updatedAt: "desc" },
    take,
    select: {
      id: true,
      name: true,
      updatedAt: true,
      job: { select: { title: true, location: true } },
      statusEvents: {
        where: { to: "APPROVED" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { createdAt: true },
      },
    },
  });
}

/** Resposta do candidato sobre aparecer na vitrine — só na própria candidatura aprovada. */
export function updateShowcaseConsent(candidateId: string, applicationId: string, consent: boolean) {
  return prisma.application.updateMany({
    where: { id: applicationId, candidateId, status: "APPROVED" },
    data: { showcaseConsent: consent, showcaseConsentAt: new Date() },
  });
}

/** Gestor oculta ou volta a mostrar alguém na vitrine (escopo da empresa). */
export function updateShowcaseHidden(companyId: string, applicationId: string, hidden: boolean) {
  return prisma.application.updateMany({
    where: { id: applicationId, companyId },
    data: { showcaseHidden: hidden },
  });
}

/** Aprovados com conta que ainda não responderam nem receberam o pedido da vitrine. */
export function findShowcaseAskTargets(companyId: string, excludeJobId: string | null) {
  return prisma.application.findMany({
    where: {
      companyId,
      status: "APPROVED",
      candidateId: { not: null },
      isDemo: false,
      showcaseConsent: null,
      showcaseAskedAt: null,
      ...(excludeJobId ? { jobId: { not: excludeJobId } } : {}),
    },
    select: { id: true },
    take: 300,
  });
}

export function markShowcaseAsked(companyId: string, ids: string[]) {
  return prisma.application.updateMany({
    where: { companyId, id: { in: ids } },
    data: { showcaseAskedAt: new Date() },
  });
}

/** Todas as candidaturas da empresa (ou de uma vaga) para recálculo geral de notas. */
export function findAllApplicationsForRecalculate(
  companyId: string,
  options: { jobId?: string } = {}
) {
  return prisma.application.findMany({
    where: {
      companyId,
      isDemo: false,
      hasImpediment: false,
      ...(options.jobId ? { jobId: options.jobId } : {}),
    },
    select: { id: true, name: true },
    orderBy: { createdAt: "desc" },
  });
}

/** Marca candidaturas como WAITING para recálculo de notas em lote. */
export function markApplicationsWaiting(ids: string[]) {
  if (ids.length === 0) return Promise.resolve({ count: 0 });
  return prisma.application.updateMany({
    where: { id: { in: ids } },
    data: { aiState: "WAITING" },
  });
}
