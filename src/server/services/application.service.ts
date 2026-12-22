import type { AppStatus } from "@prisma/client";
import { replyToEmail } from "@/server/models/company.model";
import "server-only";

import { runInBackground } from "@/lib/background";
import { createAdminClient } from "@/lib/supabase/admin";
import { trySendEvent } from "@/lib/inngest";
import { getCompanyById } from "@/server/services/company.service";
import {
  applicationResumePrefix,
  isAllowedResumePath,
  isDemoResumePath,
  isImageResumePath,
  managerUpdateRegistrationSchema,
  profileResumePrefix,
  type ApplicationInput,
  type ManagerUpdateRegistrationInput,
  type ResumeUploadTarget,
  type SubmitApplicationResult,
} from "@/server/models/application.model";
import type { CandidateProfile } from "@/server/models/candidate.model";
import {
  countApplicationsByCompany,
  createAgentRun,
  createApplication,
  createStatusEvent,
  deleteApplication,
  findActiveAgentRuns,
  findAiStates,
  getAgentCenterData,
  findAppliedJobIds,
  findApplicationByCandidateAndJob,
  findApplicationById,
  findApplicationForCandidate,
  findApplicationsByCandidate,
  findApplicationsByCompany,
  findApplicationsByIds,
  findApplicationsForCompanyReport,
  findLatestApplicationWithAnswers,
  completePreRegisteredApplication,
  updateApplicationResume,
  updateAgentRun,
  updateApplicationAi,
  updateApplicationStatus,
  updateApplicationImpediment,
  updateInterview,
  updateInfoRequest,
  findOtherApplicationsByEmail,
  updateInfoAnswers,
  updateManagerNotes,
  searchApplicationIds,
  updateApplicationResumeText,
  findApplicationsForCvSearch,
  findJobQueueSiblings,
  cloneStandbyApplicationToJob,
  findUnevaluatedApplications,
  findAllApplicationsForRecalculate,
  markApplicationsWaiting,
  findLatestPersonResumeInfo,
  findApplicationsMissingPhoto,
  findExistingPersonPhotoPath,
  updateApplicationPhoto,
  updateApplicationRegistration,
} from "@/server/repositories/application.repository";
import { formatInterviewAt } from "@/server/models/interview.model";
import { formatPhone } from "@/lib/phone";
import { titleCasePt } from "@/server/models/text.model";
import {
  ageOn,
  formatBirthDate,
  extractBirthDateFromAnswers,
  parseBirthDate,
} from "@/server/models/age.model";
import { buildDossierParecer } from "@/server/models/dossier-format.model";
import { extractBirthDateFromText } from "@/server/models/cv-search.model";
import { formatAddress } from "@/server/models/address.model";
import { readTenure } from "@/server/models/tenure.model";
import {
  buildInfoAnswerSchema,
  knownInfoOf,
  pendingRequestedFields,
  type InfoField,
} from "@/server/models/pre-interview.model";
import {
  describeDelivery,
  reachedCandidate,
  type DeliveryReport,
  type EmailOutcome,
  type SiteOutcome,
} from "@/server/models/communication.model";
import {
  notifyApplicationReceived,
  notifyInfoRequested,
  notifyInterviewScheduled,
  notifyManagerMessage,
  notifyStageChange,
} from "@/server/services/notification.service";
import { findManagerByCompanyId, findUserByEmail } from "@/server/repositories/user.repository";
import { createCandidate, findCandidateByEmail } from "@/server/repositories/candidate.repository";
import { updateCandidateProfile } from "@/server/services/candidate.service";
import {
  sendApplicationConfirmation,
  sendInfoRequestEmail,
  sendInterviewScheduledEmail,
  sendManagerMessageEmail,
  sendNewApplicationNotification,
  sendStatusUpdateEmail,
  type EmailBrand,
} from "@/server/services/email.service";
import { findFieldsForJob } from "@/server/services/form.service";
import { findJobById } from "@/server/repositories/job.repository";
import { findAgeSourcesForCompany, findAgeSourcesForJob, findRecentTriageRuns, updateAnswerValues } from "@/server/repositories/application.repository";
import {
  AUTO_RETRY_WINDOW_MS,
  canAutoRetry,
  isStuckForAutoRetry,
  isTransientAiError,
} from "@/server/models/ai-retry.model";
import { effectiveAge } from "@/server/models/age.model";
import { cepDigits } from "@/server/models/address.model";
import { DEFAULT_CHANNELS, serverChannels, type ContactChannel } from "@/server/models/contact-channels.model";
import { parseAdmissionInput } from "@/server/models/admission.model";
import { addToSpontaneousFolder } from "@/server/services/talent-bank.service";
import {
  extractResumeContact,
  generateCandidateSummary,
  loadResumeBytes,
  readResumeText,
  runTriageWithTracking,
  type CandidateSummary,
} from "@/server/services/ai.service";

export { type CandidateSummary };
import {
  BATCH_RESUME_LIMIT,
  batchResumePrefix,
  findContacts,
  guessName,
  isValidEmail,
} from "@/server/models/intake.model";
import { formatNotesWithStandbyReason } from "@/server/models/standby.model";
import {
  captureResumePhoto,
  captureResumePhotoFromImage,
  removeResumePhotos,
  signLargePhotoUrl,
  withPhotoUrls,
} from "@/server/services/resume-photo.service";
import { withLargePhotoPaths } from "@/server/models/photo.model";
import { parseInstagram } from "@/server/models/instagram.model";
import { CONSENT_REQUIRED_MESSAGE, CONSENT_VERSION } from "@/server/models/consent.model";
import { readChecklist } from "@/server/models/ai.model";
import { activeRunsSignature } from "@/server/models/simulation.model";
import { sweepStaleAgentRunsThrottled } from "@/server/services/agent-watchdog.service";
import {
  RESUMES_BUCKET,
  createResumeUploadTarget,
  verifyUploadedResume,
} from "@/server/services/resume-storage.service";

/** Para o candidato, quem escreve é a empresa: nome, símbolo e cor dela. */
function emailBrand(company: {
  name: string;
  slug: string;
  primaryColor: string;
  logoUrl: string | null;
  senderEmail?: string | null;
}): EmailBrand {
  return {
    name: company.name,
    slug: company.slug,
    primaryColor: company.primaryColor,
    senderEmail: company.senderEmail,
    logoUrl: company.logoUrl,
  };
}

/** Contagem de candidaturas pendentes (badge da sidebar do gestor). */
export function countPendingApplications(companyId: string): Promise<number> {
  return countApplicationsByCompany(companyId, { status: "PENDING", onlyOpenJobs: true });
}

/** Candidaturas criadas desde uma data (ex: hoje). */
export function countCompanyApplicationsSince(companyId: string, since: Date): Promise<number> {
  return countApplicationsByCompany(companyId, { since });
}

/** Lista de candidaturas do tenant (E3), com filtro opcional por vaga. */
export async function listCompanyApplications(
  companyId: string,
  jobId?: string
) {
  const applications = await findApplicationsByCompany(companyId, {
    includeDemo: false,
    onlyOpenJobs: !jobId,
  });
  return jobId
    ? applications.filter((a) => a.job.id === jobId)
    : applications;
}

/** Idade (só para exibir e filtrar) de cada candidato de uma vaga, por id da candidatura. */
export async function listJobApplicantAges(companyId: string, jobId: string) {
  const rows = await findAgeSourcesForJob(companyId, jobId);
  return Object.fromEntries(
    rows.map((r) => [
      r.id,
      effectiveAge(
        r.birthDate,
        r.resumeText,
        new Date(),
        r.answers,
        r.candidate?.birthDate
      ),
    ])
  ) as Record<string, number | null>;
}

/** Idade (só para exibir) de cada candidatura da empresa, por id. */
export async function listCompanyApplicantAges(companyId: string) {
  const rows = await findAgeSourcesForCompany(companyId);
  return Object.fromEntries(
    rows.map((r) => [
      r.id,
      effectiveAge(
        r.birthDate,
        r.resumeText,
        new Date(),
        r.answers,
        r.candidate?.birthDate
      ),
    ])
  ) as Record<string, number | null>;
}

/** Busca avançada de CVs (nível Michelin): lista enriquecida com fotos assinadas e respostas. */
export async function listApplicationsForCvSearch(companyId: string) {
  const raw = await findApplicationsForCvSearch(companyId);
  return withPhotoUrls(raw);
}

/** Detalhe da candidatura (E4) — sempre valida a posse pelo tenant. */
export async function getCompanyApplication(companyId: string, id: string) {
  const application = await findApplicationById(id);
  if (!application || application.companyId !== companyId) return null;
  return application;
}

/**
 * Mudança de status — SEMPRE decisão manual do gestor (regra 2).
 * A IA jamais chama esta função. Q2: o candidato é avisado por e-mail
 * (fire-and-forget) quando o status muda.
 */
export async function setApplicationStatus(
  companyId: string,
  id: string,
  status: AppStatus,
  /**
   * communicate=false: muda a etapa sem o aviso/e-mail automático da etapa —
   * usado quando o gestor manda a própria mensagem no lugar (reprovação em
   * massa), para o candidato não receber duas.
   */
  options: { communicate?: boolean; standbyReason?: string } = {}
) {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return null;

  // Candidato com impedimento de contratação (Tarja Preta) não pode ir para Entrevista nem Aprovado
  if (application.hasImpediment && (status === "INTERVIEW" || status === "APPROVED")) {
    return null;
  }

  const updated = await updateApplicationStatus(id, status);

  if (options.standbyReason && status === "STANDBY") {
    const updatedNotes = formatNotesWithStandbyReason(application.managerNotes, options.standbyReason);
    await updateManagerNotes(id, updatedNotes);
  }

  if (status !== application.status) {
    await createStatusEvent({
      applicationId: id,
      from: application.status,
      to: status,
      actor: "gestor",
    });
    if (status === "STANDBY") {
      runInBackground("categorizar stand-by no banco de talentos", async () => {
        const { autoCategorizeTalent } = await import("@/server/services/talent.service");
        await autoCategorizeTalent(companyId, id, {
          area: application.aiArea ?? null,
          role: application.aiProfile ?? "Banco de reserva",
        });
      });
    }
  }

  if (status !== application.status && options.communicate !== false) {
    // O gestor não espera e-mail/notificação: o evento é processado em
    // background. O fallback em after() mantém a comunicação funcionando
    // enquanto o Inngest de produção não estiver configurado.
    const queued = await trySendEvent({
      name: "application/status-changed",
      data: { applicationId: id, status },
    });
    if (!queued) {
      runInBackground("comunicar mudança de status", () =>
        communicateStatusChange(id, status)
      );
    }
  }
  return updated;
}

type StageStatus = AppStatus;

/**
 * Comunicação pós-mudança de status: novidade no portal e e-mail. Devolve o
 * que aconteceu em cada canal (o e-mail pode "sair" e não chegar, quando o
 * remetente ainda é o de teste do Resend).
 */
export async function notifyApplicationStatusChange(
  applicationId: string,
  status: StageStatus
): Promise<DeliveryReport | null> {
  const application = await findApplicationById(applicationId);
  if (!application) return null;

  // Roda dentro do job do Inngest ou de um after(): aqui dá para (e é
  // preciso) esperar, senão a função termina antes do e-mail sair.
  const [site, email] = await Promise.allSettled([
    notifyStageChange({
      candidateId: application.candidateId,
      applicationId,
      to: status,
      companyName: application.company.name,
      jobTitle: application.job.title,
    }),
    // Etapas internas (triagem, "passou da triagem", stand-by) só viram novidade no portal; e-mail é para entrevista e resultado.
    status !== "PENDING" && status !== "SHORTLISTED" && status !== "STANDBY" && application.email.includes("@")
      ? sendStatusUpdateEmail({
          brand: emailBrand(application.company),
          to: application.email,
          candidateName: application.name,
          jobTitle: application.job.title,
          status,
          applicationId,
        })
      : Promise.resolve<EmailOutcome>("none"),
  ]);

  const siteOutcome: SiteOutcome =
    site.status === "rejected" ? "failed" : site.value ? "ok" : "no-account";
  const emailOutcome: EmailOutcome =
    email.status === "rejected" ? "failed" : email.value;
  return { site: siteOutcome, email: emailOutcome };
}

/**
 * Agente de Comunicação com rastreio: registra a execução (AgentRun) com o
 * resultado de cada canal. Usado pelo job do Inngest e pelo plano B.
 */
export async function communicateStatusChange(
  applicationId: string,
  status: StageStatus,
  options: { eventName?: string; rethrow?: boolean } = {}
) {
  const application = await findApplicationById(applicationId);
  if (!application) return;
  if (application.isDemo) return; // simulação: nunca fala com ninguém

  const run = await createAgentRun({
    companyId: application.company.id,
    applicationId,
    agent: "COMMUNICATION",
    eventName: options.eventName ?? "application/status-changed",
  });
  const startedAt = new Date();
  await updateAgentRun(run.id, { status: "RUNNING", attempts: 1, startedAt });

  try {
    const report = await notifyApplicationStatusChange(applicationId, status);
    const ok = !!report && reachedCandidate(report);
    await updateAgentRun(run.id, {
      // Nada chegou ao candidato: fica como falha, para o gestor ver.
      status: ok || !report ? "SUCCEEDED" : "FAILED",
      summary: report
        ? describeDelivery(status, report)
        : "Candidatura não encontrada.",
      error: ok || !report ? undefined : "Nenhum canal chegou ao candidato.",
      durationMs: Date.now() - startedAt.getTime(),
      finishedAt: new Date(),
    });
  } catch (error) {
    await updateAgentRun(run.id, {
      status: "FAILED",
      error:
        error instanceof Error
          ? error.message.slice(0, 500)
          : "Falha desconhecida.",
      durationMs: Date.now() - startedAt.getTime(),
      finishedAt: new Date(),
    });
    if (options.rethrow) throw error;
  }
}

/** Respostas da última candidatura na empresa — pré-preenche extras (CA3). */
export async function getApplicationPrefill(
  candidateId: string,
  companyId: string
): Promise<{ answers: Record<string, string>; hasPreviousApplication: boolean }> {
  const latest = await findLatestApplicationWithAnswers(candidateId, companyId);
  return {
    answers: latest ? Object.fromEntries(latest.answers.map((a) => [a.fieldId, a.value])) : {},
    hasPreviousApplication: Boolean(latest && !latest.preRegistered),
  };
}

/** Candidaturas do candidato em todas as empresas (CA4). */
export function listCandidateApplications(candidateId: string) {
  return findApplicationsByCandidate(candidateId);
}

/** IDs de vagas em que o candidato já se candidatou (para lista pública). */
export function getAppliedJobIds(candidateId: string, jobIds: string[]) {
  return findAppliedJobIds(candidateId, jobIds);
}

/** Já existe candidatura deste candidato nesta vaga? (detecção precoce) */
export async function getExistingApplicationId(
  candidateId: string,
  jobId: string
): Promise<string | null> {
  const existing = await findApplicationByCandidateAndJob(candidateId, jobId);
  // Cadastro rápido do gestor ainda não conta: o candidato precisa completar.
  if (!existing || existing.preRegistered) return null;
  return existing.id;
}

/** Verifica se os bytes parecem um PDF (%PDF-) ou uma imagem (JPEG/PNG/WebP). */
function looksLikePdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  // Procura "%PDF-" nos primeiros 1024 bytes (alguns PDFs têm BOM/espaços no início)
  const limit = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Re-extrai a foto do currículo sem re-rodar a análise de IA. Útil para
 * candidatos já analisados cujo currículo tem foto mas ela não foi capturada
 * (ex.: antes do relaxamento dos filtros de proporção). Não toca em aiState.
 * Nunca lança exceção.
 */
export async function extractApplicationPhoto(
  companyId: string,
  applicationId: string
): Promise<boolean> {
  try {
    const application = await getCompanyApplication(companyId, applicationId);
    if (!application) return false;

    // Se esta candidatura está sem foto, mas outra candidatura da mesma pessoa já tem foto extraída, reaproveita.
    if (!application.photoPath) {
      const existingPhoto = await findExistingPersonPhotoPath(
        companyId,
        application.email,
        application.candidateId
      ).catch(() => null);
      if (existingPhoto) {
        await updateApplicationPhoto(applicationId, existingPhoto);
        return true;
      }
    }

    let targetResumeUrl = application.resumeUrl;
    if (!targetResumeUrl) {
      const latest = await findLatestPersonResumeInfo(
        companyId,
        application.email,
        application.candidateId,
        null
      ).catch(() => null);
      targetResumeUrl = latest?.resumeUrl ?? null;
    }
    if (!targetResumeUrl) return false;

    let bytes: Uint8Array;
    try {
      bytes = await loadResumeBytes(targetResumeUrl);
    } catch {
      const latest = await findLatestPersonResumeInfo(
        companyId,
        application.email,
        application.candidateId,
        targetResumeUrl
      ).catch(() => null);
      if (!latest?.resumeUrl) return false;
      bytes = await loadResumeBytes(latest.resumeUrl);
      targetResumeUrl = latest.resumeUrl;
    }

    const target = {
      companyId,
      applicationId,
      currentPath: application.photoPath ?? null,
    };

    if (isImageResumePath(targetResumeUrl) || !looksLikePdfBytes(bytes)) {
      return await captureResumePhotoFromImage(bytes, target);
    }

    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(bytes);
    // Aproveita a leitura do PDF para indexar o texto (busca por conteúdo).
    if (!application.resumeText) {
      try {
        const text = (await extractText(pdf, { mergePages: true })).text.trim();
        if (text) await updateApplicationResumeText(applicationId, text.slice(0, 100_000));
      } catch (error) {
        console.error("[busca] Não foi possível indexar o texto do currículo:", error);
      }
    }
    return await captureResumePhoto(pdf, target, bytes);
  } catch (error) {
    console.error("[foto] Falha ao extrair foto do currículo:", applicationId, error);
    return false;
  }
}

/**
 * URL da foto ampliada (clique na foto). Sempre do tenant da sessão.
 * Fotos recortadas antes da versão ampliada não a têm: gera agora a partir
 * do PDF (uma vez só; das próximas já existe) e, se não der, devolve o
 * avatar normal para o gestor ver ao menos a foto.
 */
export async function getLargePhotoUrl(
  companyId: string,
  applicationId: string
): Promise<string | null> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application?.photoPath) return null;
  const existing = await signLargePhotoUrl(application.photoPath);
  if (existing) return existing;
  try {
    if (await extractApplicationPhoto(companyId, applicationId)) {
      const fresh = await getCompanyApplication(companyId, applicationId);
      if (fresh?.photoPath) {
        const regenerated = await signLargePhotoUrl(fresh.photoPath);
        if (regenerated) return regenerated;
      }
    }
  } catch (error) {
    console.error("[foto] Não foi possível gerar a foto ampliada:", applicationId, error);
  }
  const [fallback] = await withPhotoUrls([{ photoPath: application.photoPath }]);
  return fallback?.photoUrl ?? null;
}

/**
 * Extrai fotos (e indexa o texto) de várias candidaturas do tenant, em série
 * para não estourar memória/conexões. Suporta exclusão de IDs já verificados
 * para varrer 100% dos currículos pendentes em lotes sequenciais.
 */
export async function extractPhotosBulk(
  companyId: string,
  options?: string[] | { ids?: string[]; excludeIds?: string[]; limit?: number }
): Promise<{
  processed: number;
  found: number;
  processedIds: string[];
  remaining: number;
}> {
  const normalized = Array.isArray(options)
    ? { ids: options, limit: 15 }
    : {
        ids: options?.ids,
        excludeIds: options?.excludeIds,
        limit: options?.limit ?? 8,
      };

  const { items: targets, remaining } = await findApplicationsMissingPhoto(
    companyId,
    normalized
  );

  let found = 0;
  const processedIds: string[] = [];
  for (const app of targets) {
    processedIds.push(app.id);
    try {
      if (await extractApplicationPhoto(companyId, app.id)) found += 1;
    } catch (error) {
      console.error("[foto] Falha em lote:", app.id, error);
    }
  }
  return { processed: targets.length, found, processedIds, remaining };
}

/** Busca por nome, e-mail, perfil e conteúdo do currículo (sempre do tenant). */
export async function searchCompanyApplicationIds(companyId: string, term: string) {
  const q = term.trim();
  if (q.length < 2) return [];
  return searchApplicationIds(companyId, q.slice(0, 100));
}

/**
 * Reenfileira a análise de IA (gestor, para FAILED/NO_RESUME). Continua
 * respeitando a regra 2: só aiState muda aqui; o job em background faz o resto.
 */
/** O gestor corrige respostas que o candidato errou. Só mexe em respostas desta candidatura. */
export async function correctApplicationAnswers(
  companyId: string,
  id: string,
  values: Record<string, string>
): Promise<{ ok: true; changed: string[] } | { ok: false; error: string }> {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return { ok: false, error: "Candidatura não encontrada." };

  const current = new Map(application.answers.map((a) => [a.id, a]));
  const updates: { id: string; value: string }[] = [];
  const changed: string[] = [];
  for (const [answerId, raw] of Object.entries(values)) {
    const answer = current.get(answerId);
    if (!answer) continue;
    const value = raw.trim().slice(0, 2000);
    if (!value) return { ok: false, error: `A resposta de "${answer.field.label}" não pode ficar vazia.` };
    if (value === answer.value) continue;
    updates.push({ id: answerId, value });
    changed.push(answer.field.label);
  }
  if (updates.length > 0) await updateAnswerValues(id, updates);
  return { ok: true, changed };
}

/**
 * Permite ao gestor abrir e editar todo o cadastro do candidato
 * (dados pessoais, contato, endereço, documentos, admissão, perfil e respostas).
 * Regra 1: sempre valida que a candidatura pertence ao companyId da sessão.
 */
export async function updateCandidateRegistrationByManager(
  companyId: string,
  applicationId: string,
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application) {
    return { ok: false, error: "Candidatura não encontrada." };
  }

  const parsed = managerUpdateRegistrationSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }

  const d: ManagerUpdateRegistrationInput = parsed.data;
  const igParsed = parseInstagram(d.instagram ?? "");
  if ("error" in igParsed) {
    return { ok: false, error: igParsed.error };
  }

  let birthDate: Date | null = null;
  if (d.birthDate && d.birthDate.trim()) {
    const dt = new Date(`${d.birthDate.trim()}T12:00:00Z`);
    if (!Number.isNaN(dt.getTime())) {
      birthDate = dt;
    }
  }

  const cleanName = titleCasePt(d.name.trim());
  const cleanEmail = d.email.trim().toLowerCase();
  const cleanPhone = d.phone?.trim() || null;
  const cleanZip = cepDigits(d.zipCode) || null;
  const cleanState = d.state?.trim().toUpperCase().slice(0, 2) || null;

  const registrationData = {
    name: cleanName,
    email: cleanEmail,
    phone: cleanPhone,
    birthDate,
    rg: d.rg?.trim() || null,
    cpf: d.cpf?.trim() || null,
    maritalStatus: d.maritalStatus?.trim() || null,
    hasChildren: d.hasChildren ?? null,
    childrenCount: d.hasChildren ? (d.childrenCount ?? null) : null,
    zipCode: cleanZip,
    street: d.street?.trim() || null,
    streetNumber: d.streetNumber?.trim() || null,
    complement: d.complement?.trim() || null,
    neighborhood: d.neighborhood?.trim() || null,
    city: d.city?.trim() || null,
    state: cleanState,
    desiredRole: d.desiredRole?.trim() || null,
    salaryExpectation: d.salaryExpectation?.trim() || null,
    instagram: igParsed.handle ?? null,
    workPreference: d.workPreference?.trim() || null,
    availability: d.availability?.trim() || null,
    hasCnh: d.hasCnh?.trim() || null,
    isPcd: Boolean(d.isPcd),
    pcdDetails: d.isPcd ? (d.pcdDetails?.trim() || null) : null,
    bootSize: d.bootSize?.trim() || null,
    pantsSize: d.pantsSize?.trim() || null,
    shirtSize: d.shirtSize?.trim() || null,
    hasBankAccount: d.hasBankAccount?.trim() || null,
    bankNames: d.bankNames?.trim() || null,
    bankAccountType: d.bankAccountType?.trim() || null,
    professionalSummary: d.professionalSummary?.trim() || null,
    aiProfile: d.aiProfile?.trim() || null,
    aiArea: d.aiArea?.trim() || null,
    aiLevel: d.aiLevel?.trim() || null,
  };

  await updateApplicationRegistration(applicationId, registrationData);

  if (application.candidateId) {
    await updateCandidateProfile(application.candidateId, {
      name: registrationData.name,
      phone: registrationData.phone,
      birthDate: registrationData.birthDate,
      rg: registrationData.rg,
      cpf: registrationData.cpf,
      zipCode: registrationData.zipCode,
      street: registrationData.street,
      streetNumber: registrationData.streetNumber,
      complement: registrationData.complement,
      neighborhood: registrationData.neighborhood,
      city: registrationData.city,
      state: registrationData.state,
      desiredRole: registrationData.desiredRole,
      salaryExpectation: registrationData.salaryExpectation,
      instagram: registrationData.instagram,
      workPreference: registrationData.workPreference,
      availability: registrationData.availability,
      hasCnh: registrationData.hasCnh,
      isPcd: registrationData.isPcd,
      pcdDetails: registrationData.pcdDetails,
      bootSize: registrationData.bootSize,
      pantsSize: registrationData.pantsSize,
      shirtSize: registrationData.shirtSize,
      hasBankAccount: registrationData.hasBankAccount,
      bankNames: registrationData.bankNames,
      bankAccountType: registrationData.bankAccountType,
    }).catch(() => {});
  }

  if (d.answers && Object.keys(d.answers).length > 0) {
    const current = new Map(application.answers.map((a) => [a.id, a]));
    const answerUpdates: { id: string; value: string }[] = [];
    for (const [ansId, rawVal] of Object.entries(d.answers)) {
      const existing = current.get(ansId);
      if (!existing) continue;
      const val = String(rawVal ?? "").trim().slice(0, 2000);
      if (val && val !== existing.value) {
        answerUpdates.push({ id: ansId, value: val });
      }
    }
    if (answerUpdates.length > 0) {
      await updateAnswerValues(applicationId, answerUpdates);
    }
  }

  return { ok: true };
}

/**
 * Candidaturas que ainda podem ser reenfileiradas sozinhas: abaixo do teto de
 * execuções na janela. Falhas passageiras (limite de uso da IA, tempo
 * esgotado) não contam — só tentativas que de fato rodaram ou falharam por
 * causa do arquivo. Sem isso, um PDF vazio voltava para a fila a cada visita.
 */
export async function autoRetryAllowedIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const runs = await findRecentTriageRuns(ids, new Date(Date.now() - AUTO_RETRY_WINDOW_MS));
  const counts = new Map<string, number>();
  for (const run of runs) {
    if (!run.applicationId) continue;
    if (run.status === "FAILED" && isTransientAiError(run.error)) continue;
    counts.set(run.applicationId, (counts.get(run.applicationId) ?? 0) + 1);
  }
  return new Set(ids.filter((id) => canAutoRetry(counts.get(id) ?? 0)));
}

type StuckCandidate = {
  id: string;
  aiState: string;
  hasImpediment: boolean;
  resumeUrl: string | null;
  updatedAt: Date;
};

/**
 * Reenfileira sozinho, ao abrir as telas do gestor, quem ficou sem leitura
 * do currículo (análise falhou ou ficou "sem currículo"). Respeita o teto de
 * execuções. Nota já concluída nunca é refeita aqui (isStuckForAutoRetry).
 * Devolve os ids reenfileirados (a tela mostra "Analisando…").
 */
export async function autoRetryStuckTriage(
  companyId: string,
  apps: StuckCandidate[],
  options: { limit: number; minAgeMs: number }
): Promise<string[]> {
  const stuck = apps.filter((a) => isStuckForAutoRetry(a, options.minAgeMs));
  if (stuck.length === 0) return [];
  const allowed = await autoRetryAllowedIds(stuck.map((a) => a.id));
  const targets = stuck.filter((a) => allowed.has(a.id)).slice(0, options.limit);
  for (const app of targets) {
    await requestReanalysis(companyId, app.id).catch(() => {});
  }
  return targets.map((a) => a.id);
}

export async function requestReanalysis(
  companyId: string,
  id: string
): Promise<{ ok: boolean }> {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return { ok: false };
  if (application.hasImpediment) return { ok: false };
  await updateApplicationAi(id, { aiState: "WAITING" });
  enqueueTriage(id);
  return { ok: true };
}

/**
 * Avalia em lote candidatos sem nota (WAITING, FAILED ou aiScore null) ou
 * explicitamente selecionados pelo gestor. Roda em série no background com
 * tentativas automáticas para respeitar limites de execução da função.
 * Regra 1: valida tenant (`companyId`); Regra 2: só mexe em campos de IA.
 */
export async function reanalyzePendingApplications(
  companyId: string,
  options: { jobId?: string; applicationIds?: string[]; limit?: number; auto?: boolean } = {}
): Promise<{ queued: number; names: string[] }> {
  const batchLimit = Math.min(options.limit ?? 10, 15);
  const found = await findUnevaluatedApplications(companyId, {
    jobId: options.jobId,
    applicationIds: options.applicationIds,
    // Na recuperação automática, busca mais para sobrar após o teto.
    limit: options.auto ? 15 : batchLimit,
  });
  // Recuperação automática respeita o teto de execuções; pedido do gestor, não.
  const allowed = options.auto ? await autoRetryAllowedIds(found.map((a) => a.id)) : null;
  const targets = (allowed ? found.filter((a) => allowed.has(a.id)) : found).slice(0, batchLimit);

  if (targets.length === 0) {
    return { queued: 0, names: [] };
  }

  for (const app of targets) {
    await updateApplicationAi(app.id, { aiState: "WAITING" });
  }

  runInBackground("avaliar candidaturas pendentes em lote", async () => {
    for (const app of targets) {
      await runTriageWithTracking(app.id, {
        eventName: "application/reanalyze-batch",
        maxAttempts: 3,
      });
    }
  });

  return {
    queued: targets.length,
    names: targets.map((t) => t.name),
  };
}

/**
 * Recalcula as notas de todas as candidaturas ativas da empresa utilizando o novo
 * prompt calibrado e a régua oficial da IA. Roda em segundo plano.
 * Regra 1: companyId da sessão; Regra 2: só atualiza aiScore, aiReasoning e aiState.
 */
export async function recalculateAllCompanyScores(
  companyId: string,
  options: { jobId?: string } = {}
): Promise<{ queued: number; total: number }> {
  const apps = await findAllApplicationsForRecalculate(companyId, options);

  if (apps.length === 0) {
    return { queued: 0, total: 0 };
  }

  // Marca todas como WAITING para o gestor acompanhar visualmente na tabela
  await markApplicationsWaiting(apps.map((a) => a.id));

  runInBackground("recalcular todas as notas com nova régua", async () => {
    for (const app of apps) {
      await runTriageWithTracking(app.id, {
        eventName: "application/recalculate-all",
        maxAttempts: 3,
      }).catch((err) => console.error(`[recalculate] erro no app ${app.id}:`, err));
    }
  });

  return { queued: apps.length, total: apps.length };
}

/**
 * Combina a conversa: move para Entrevista se ainda não estiver, grava a
 * trilha, avisa o candidato dentro do site e por e-mail. É o momento em que
 * as duas personas se encontram — por isso tudo acontece num ato só, em vez
 * de o gestor mudar o status aqui e combinar o horário por fora.
 */
export async function scheduleInterview(
  companyId: string,
  id: string,
  input: { at: Date; mode: string; location: string | null },
  channels: ContactChannel[] = DEFAULT_CHANNELS
): Promise<{ ok: boolean }> {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return { ok: false };
  if (application.hasImpediment) return { ok: false };

  const wasInterview = application.status === "INTERVIEW";
  await updateInterview(id, {
    interviewAt: input.at,
    interviewMode: input.mode,
    interviewLocation: input.location,
    ...(wasInterview ? {} : { status: "INTERVIEW" as const }),
  });

  if (!wasInterview) {
    await createStatusEvent({
      applicationId: id,
      from: application.status,
      to: "INTERVIEW",
      actor: "gestor",
    });
  }

  const company = await getCompanyById(companyId);
  if (!company) return { ok: true };
  const when = formatInterviewAt(input.at);
  const send = serverChannels(channels);
  if (!send.system && !send.email) return { ok: true };

  runInBackground("avisar entrevista marcada", async () => {
    if (send.system) {
      await notifyInterviewScheduled({
        candidateId: application.candidateId,
        applicationId: id,
        companyName: company.name,
        jobTitle: application.job.title,
        when,
        mode: input.mode,
        location: input.location,
      }).catch((e) => console.error("[notificação] entrevista:", e));
    }

    if (send.email && application.email.includes("@")) {
      const manager = await findManagerByCompanyId(companyId);
      await sendInterviewScheduledEmail({
        brand: emailBrand(company),
        to: application.email,
        candidateName: application.name,
        jobTitle: application.job.title,
        when,
        mode: input.mode,
        location: input.location,
        managerEmail: replyToEmail(company.email, manager?.email),
        applicationId: id,
      });
    }
  });
  return { ok: true };
}

/** Recado do gestor ao candidato — vira novidade no site e e-mail. */
export async function sendManagerMessage(
  companyId: string,
  id: string,
  message: string,
  subject?: string,
  channels: ContactChannel[] = DEFAULT_CHANNELS
): Promise<{ ok: boolean }> {
  const text = message.trim();
  const application = await getCompanyApplication(companyId, id);
  if (!application || text.length === 0) return { ok: false };

  const company = await getCompanyById(companyId);
  if (!company) return { ok: false };

  const send = serverChannels(channels);
  if (!send.system && !send.email) return { ok: true };

  runInBackground("enviar recado do gestor", async () => {
    if (send.system) {
      await notifyManagerMessage({
        candidateId: application.candidateId,
        applicationId: id,
        companyName: company.name,
        jobTitle: application.job.title,
        message: text,
        subject,
      }).catch((e) => console.error("[notificação] recado:", e));
    }

    if (send.email && application.email.includes("@")) {
      const manager = await findManagerByCompanyId(companyId);
      await sendManagerMessageEmail({
        brand: emailBrand(company),
        to: application.email,
        candidateName: application.name,
        jobTitle: application.job.title,
        message: text,
        subject,
        managerEmail: replyToEmail(company.email, manager?.email),
        applicationId: id,
      });
    }
  });
  return { ok: true };
}

/** Notas internas do gestor sobre a candidatura. */
export async function saveManagerNotes(
  companyId: string,
  id: string,
  notes: string
) {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return null;
  return updateManagerNotes(id, notes.trim() || null);
}

/** Detalhe da candidatura na visão do candidato (timeline, respostas). */
export function getCandidateApplication(
  candidateId: string,
  applicationId: string
) {
  return findApplicationForCandidate(candidateId, applicationId);
}

/**
 * Candidato retira a candidatura: apaga o registro (e respostas/eventos em
 * cascata). Currículo enviado só para esta vaga sai do Storage; o do perfil
 * (path profile/…) é preservado.
 */
export async function withdrawApplication(
  candidateId: string,
  applicationId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const application = await findApplicationForCandidate(
    candidateId,
    applicationId
  );
  if (!application) return { ok: false, error: "Candidatura não encontrada." };

  if (
    application.resumeUrl &&
    !application.resumeUrl.startsWith("profile/") &&
    !isDemoResumePath(application.resumeUrl)
  ) {
    const supabase = createAdminClient();
    await supabase.storage.from(RESUMES_BUCKET).remove([application.resumeUrl]);
  }
  if (application.photoPath) await removeResumePhotos([application.photoPath]);
  await deleteApplication(applicationId);
  return { ok: true };
}

/** Gera um nome de arquivo limpo para download do currículo em PDF. */
export function buildResumeDownloadFilename(name?: string | null, ext = ".pdf"): string {
  const clean = (name || "candidato")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  const normalizedExt = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  return `curriculo-${clean || "candidato"}${normalizedExt}`;
}

/** URL assinada do currículo, na visão do candidato (posse verificada). */
export async function getCandidateResumeSignedUrl(
  candidateId: string,
  resumePath: string | null,
  options?: { download?: boolean; candidateName?: string | null }
): Promise<string | null> {
  if (!resumePath) return null;
  if (isDemoResumePath(resumePath)) {
    return `/${resumePath}`;
  }
  const supabase = createAdminClient();
  const extMatch = resumePath.match(/\.[a-zA-Z0-9]+$/);
  const downloadFilename = options?.download
    ? buildResumeDownloadFilename(options.candidateName, extMatch ? extMatch[0] : ".pdf")
    : undefined;
  const { data, error } = await supabase.storage
    .from(RESUMES_BUCKET)
    .createSignedUrl(
      resumePath,
      600,
      downloadFilename ? { download: downloadFilename } : undefined
    );
  return error ? null : data.signedUrl;
}

/** URL assinada (10 min) para visualizar ou baixar o currículo do Storage privado. */
export async function getResumeSignedUrl(
  companyId: string,
  applicationId: string,
  resumeUrlOverride?: string | null,
  options?: { download?: boolean }
): Promise<string | null> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application && !resumeUrlOverride) return null;

  let targetResumeUrl = resumeUrlOverride || application?.resumeUrl || null;

  // Fallback automático: se esta candidatura não tinha arquivo anexado diretamente,
  // verifica se a mesma pessoa já enviou currículo no perfil ou em outra vaga.
  if (!targetResumeUrl && application) {
    const latest = await findLatestPersonResumeInfo(
      companyId,
      application.email,
      application.candidateId,
      null
    ).catch(() => null);
    targetResumeUrl = latest?.resumeUrl ?? null;
  }

  if (!targetResumeUrl) return null;

  // Demo: arquivo estático de /public. Caminho relativo — a rota monta a
  // URL absoluta a partir do próprio request (não depende de
  // NEXT_PUBLIC_APP_URL estar certa).
  if (isDemoResumePath(targetResumeUrl)) {
    return `/${targetResumeUrl}`;
  }

  const supabase = createAdminClient();
  const extMatch = targetResumeUrl.match(/\.[a-zA-Z0-9]+$/);
  const downloadFilename = options?.download
    ? buildResumeDownloadFilename(application?.name, extMatch ? extMatch[0] : ".pdf")
    : undefined;

  const { data, error } = await supabase.storage
    .from(RESUMES_BUCKET)
    .createSignedUrl(
      targetResumeUrl,
      600,
      downloadFilename ? { download: downloadFilename } : undefined
    );
  if (error) return null;
  return data.signedUrl;
}

/**
 * Monta os dados estruturados da candidatura para gerar um PDF de currículo/dossiê
 * quando o candidato não possui arquivo físico no Storage ou quando solicitado.
 */
export async function getApplicationResumePdfData(
  companyId: string,
  applicationId: string
) {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application) return null;

  let resumeText = application.resumeText;
  if (!resumeText) {
    const latest = await findLatestPersonResumeInfo(
      companyId,
      application.email,
      application.candidateId,
      application.resumeUrl
    ).catch(() => null);
    if (latest?.resumeText) {
      resumeText = latest.resumeText;
    }
  }

  const checklist = readChecklist(application.aiChecklist);
  const rawHighlights = checklist
    .filter((item) => item.met === "sim" || item.met === "parcial")
    .map((item) => `${item.criterion}: ${item.evidence || item.met}`);

  return {
    id: application.id,
    name: application.name,
    email: application.email,
    phone: application.phone,
    city: application.city,
    state: application.state,
    neighborhood: application.neighborhood,
    desiredRole: application.desiredRole,
    instagram: application.instagram,
    salaryExpectation: application.salaryExpectation,
    workPreference: application.workPreference,
    availability: application.availability,
    hasCnh: application.hasCnh,
    maritalStatus: application.maritalStatus,
    professionalSummary: application.professionalSummary,
    status: application.status,
    aiScore: application.aiScore,
    aiReasoning: application.aiReasoning,
    aiProfile: application.aiProfile,
    aiArea: application.aiArea,
    aiLevel: application.aiLevel,
    aiHighlights: rawHighlights,
    aiCareerSummary: null,
    resumeText,
    jobTitle: application.job.title,
    companyName: application.company.name,
    brandColor: application.company.primaryColor,
    createdAt: application.createdAt,
    answers: application.answers.map((a) => ({
      label: a.field.label,
      value: a.value,
    })),
  };
}

/**
 * Enfileira a triagem da IA. Com o Inngest configurado, vai como evento (com
 * retries). Sem ele — ou se o envio falhar — roda em after(), depois da
 * resposta, para a candidatura nunca ficar presa em "Aguardando análise".
 */
export function enqueueTriage(applicationId: string): void {
  runInBackground("enfileirar triagem", async () => {
    const queued = await trySendEvent({
      name: "application/submitted",
      data: { applicationId },
    });
    if (!queued) {
      await runTriageWithTracking(applicationId, {
        eventName: "application/submitted (fallback)",
        maxAttempts: 3,
      });
    }
  });
}

/**
 * Regra 5: URL assinada para o navegador subir o PDF direto no Storage.
 * Só para vaga aberta da própria empresa; o caminho inclui o candidato,
 * e o envio da candidatura só aceita caminhos com esse prefixo.
 */
export async function requestApplicationResumeUpload(
  companyId: string,
  jobId: string,
  candidateId: string,
  ext = ".pdf"
): Promise<ResumeUploadTarget | null> {
  const job = await findJobById(jobId);
  if (!job || job.companyId !== companyId || job.status !== "OPEN") return null;
  return createResumeUploadTarget(
    applicationResumePrefix(companyId, jobId, candidateId),
    ext
  );
}

/**
 * Regra 2: a candidatura é salva e respondida imediatamente — a análise de IA
 * roda depois, em background, e nunca bloqueia o candidato.
 * A IA só escreve aiScore/aiReasoning/aiState; AppStatus é decisão do gestor.
 *
 * CA1/CA2/CA6: exige candidato logado, impede candidatura duplicada e
 * salva os dados básicos no perfil para reaproveitar nas próximas vagas.
 *
 * Regra 5: o PDF já foi enviado pelo navegador direto ao Storage
 * (requestApplicationResumeUpload); aqui chega só o caminho, que é validado.
 */
export async function submitApplication(
  companyId: string,
  candidate: CandidateProfile,
  input: Omit<ApplicationInput, "slug">,
  uploadedResumePath: string | null,
  attribution?: { source: string | null; referrerCode: string | null }
): Promise<SubmitApplicationResult> {
  // LGPD: sem o aceite do Aviso de Privacidade, nada é gravado.
  if (input.consent !== true) {
    return { ok: false, error: CONSENT_REQUIRED_MESSAGE };
  }
  const job = await findJobById(input.jobId);
  if (!job || job.companyId !== companyId || job.status !== "OPEN") {
    return { ok: false, error: "Esta vaga não está mais aberta." };
  }

  const existing = await findApplicationByCandidateAndJob(candidate.id, job.id);
  if (existing && !existing.preRegistered) {
    return { ok: false, error: "Você já se candidatou a esta vaga." };
  }

  // Valida respostas contra os campos definidos pela empresa
  const fields = await findFieldsForJob(companyId, job.id);
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  const answers: { fieldId: string; value: string }[] = [];

  for (const [fieldId, value] of Object.entries(input.answers)) {
    if (!fieldById.has(fieldId)) continue; // ignora campo de outro tenant
    if (value.trim().length === 0) continue;
    answers.push({ fieldId, value: value.trim() });
  }

  const answered = new Set(answers.map((a) => a.fieldId));
  for (const field of fields) {
    if (field.required && field.type !== "FILE_UPLOAD" && !answered.has(field.id)) {
      return { ok: false, error: `Preencha o campo "${field.label}".` };
    }
  }

  // Admissão (opcional): em branco passa; preenchido precisa ser válido.
  const admissionParsed = parseAdmissionInput({
    rg: input.rg,
    cpf: input.cpf,
    bootSize: input.bootSize,
    hasBankAccount: input.hasBankAccount,
    bankNames: input.bankNames,
    bankAccountType: input.bankAccountType,
    pantsSize: input.pantsSize,
    shirtSize: input.shirtSize,
  });
  if (!admissionParsed.ok) return { ok: false, error: admissionParsed.error };

  // Sem arquivo novo, reaproveita o currículo salvo no perfil (CA3) ou o
  // que o gestor já anexou no cadastro rápido.
  let resumeUrl: string | null = candidate.resumeUrl ?? existing?.resumeUrl ?? null;
  if (uploadedResumePath) {
    const allowed =
      isAllowedResumePath(
        uploadedResumePath,
        applicationResumePrefix(companyId, job.id, candidate.id)
      ) ||
      isAllowedResumePath(uploadedResumePath, profileResumePrefix(candidate.id));
    if (!allowed) {
      return { ok: false, error: "Currículo inválido. Envie o PDF novamente." };
    }
    const verified = await verifyUploadedResume(uploadedResumePath);
    if (!verified.ok) return verified;
    resumeUrl = uploadedResumePath;
  }

  // Currículo é obrigatório: novo, do perfil ou o que o gestor já anexou.
  if (!resumeUrl) {
    return { ok: false, error: "Anexe seu currículo em PDF para se candidatar." };
  }

  const rawBirthDate = input.birthDate;
  const birthDate = rawBirthDate
    ? new Date(rawBirthDate)
    : candidate.birthDate ?? null;
  const city = input.city ?? candidate.city ?? null;
  const state = input.state ?? candidate.state ?? null;
  const neighborhood = input.neighborhood ?? candidate.neighborhood ?? null;
  const zipCode = cepDigits(input.zipCode ?? candidate.zipCode) || null;
  const street = input.street ?? candidate.street ?? null;
  const streetNumber = input.streetNumber ?? candidate.streetNumber ?? null;
  const complement = input.complement ?? candidate.complement ?? null;
  const rg = admissionParsed.data.rg ?? candidate.rg ?? null;
  const cpf = admissionParsed.data.cpf ?? candidate.cpf ?? null;
  const bootSize = admissionParsed.data.bootSize ?? candidate.bootSize ?? null;
  const hasBankAccount = admissionParsed.data.hasBankAccount ?? candidate.hasBankAccount ?? null;
  const bankNames = admissionParsed.data.bankNames ?? candidate.bankNames ?? null;
  const bankAccountType = admissionParsed.data.bankAccountType ?? candidate.bankAccountType ?? null;
  const pantsSize = admissionParsed.data.pantsSize ?? candidate.pantsSize ?? null;
  const shirtSize = admissionParsed.data.shirtSize ?? candidate.shirtSize ?? null;
  const desiredRole = input.desiredRole ?? candidate.desiredRole ?? null;
  // Instagram: o candidato digita como quiser (@, usuário ou link); guarda o usuário.
  const instagramParsed = parseInstagram(input.instagram);
  if ("error" in instagramParsed) return { ok: false, error: instagramParsed.error };
  const instagram = instagramParsed.handle ?? candidate.instagram ?? null;
  const salaryExpectation = input.salaryExpectation ?? candidate.salaryExpectation ?? null;
  const workPreference = input.workPreference ?? candidate.workPreference ?? null;
  const availability = input.availability ?? candidate.availability ?? null;
  const hasCnh = input.hasCnh ?? candidate.hasCnh ?? null;
  const isPcd = input.isPcd ?? candidate.isPcd ?? false;
  const pcdDetails = input.pcdDetails ?? candidate.pcdDetails ?? null;

  // Cadastro rápido do gestor: o candidato completa a mesma candidatura
  // (mantém histórico e notas); senão, cria uma nova.
  const consentAt = new Date();
  const application = existing
    ? await completePreRegisteredApplication(existing.id, {
        name: titleCasePt(input.name),
        phone: input.phone || null,
        resumeUrl,
        birthDate,
        city,
        state,
        neighborhood,
        zipCode,
        street,
        streetNumber,
        complement,
        rg,
        cpf,
        bootSize,
        hasBankAccount,
        bankNames,
        bankAccountType,
        pantsSize,
        shirtSize,
        desiredRole,
        instagram,
        salaryExpectation,
        workPreference,
        availability,
        hasCnh,
        isPcd,
        pcdDetails,
        answers,
        consentAt,
        consentVersion: CONSENT_VERSION,
      })
    : await createApplication({
        jobId: job.id,
        companyId,
        candidateId: candidate.id,
        name: titleCasePt(input.name),
        email: candidate.email,
        phone: input.phone || null,
        resumeUrl,
        birthDate,
        city,
        state,
        neighborhood,
        zipCode,
        street,
        streetNumber,
        complement,
        rg,
        cpf,
        bootSize,
        hasBankAccount,
        bankNames,
        bankAccountType,
        pantsSize,
        shirtSize,
        desiredRole,
        instagram,
        salaryExpectation,
        workPreference,
        availability,
        hasCnh,
        isPcd,
        pcdDetails,
        // Atribuição de origem (de onde o candidato veio)
        source: attribution?.source ?? null,
        referrerCode: attribution?.referrerCode ?? null,
        // Toda candidatura entra na análise: com PDF, só com as respostas, ou as
        // duas coisas. A própria análise marca NO_RESUME se não houver material.
        aiState: "WAITING",
        answers,
        consentAt,
        consentVersion: CONSENT_VERSION,
      });

  // CA2: o que o candidato preencheu vira perfil para as próximas vagas
  await updateCandidateProfile(candidate.id, {
    name: titleCasePt(input.name),
    phone: input.phone || null,
    resumeUrl,
    birthDate,
    city,
    state,
    neighborhood,
    zipCode,
    street,
    streetNumber,
    complement,
    rg,
    cpf,
    bootSize,
    hasBankAccount,
    bankNames,
    bankAccountType,
    pantsSize,
    shirtSize,
    desiredRole,
    instagram,
    salaryExpectation,
    workPreference,
    availability,
    hasCnh,
    isPcd,
    pcdDetails,
  });

  // Timeline: registra o envio (primeiro evento da candidatura). No cadastro
  // rápido, o primeiro evento já foi gravado quando o gestor cadastrou.
  if (!existing) {
    await createStatusEvent({
      applicationId: application.id,
      from: null,
      to: "PENDING",
      actor: "candidato",
    }).catch(() => {});
  }

  // Regra 2: candidatura já salva — daqui pra baixo nada pode falhar o fluxo.
  enqueueTriage(application.id);
  if (job.isTalentPool) {
    runInBackground("guardar no banco de talentos", () => addToSpontaneousFolder(companyId, application.id));
  }

  runInBackground("avisos da nova candidatura", async () => {
    const company = await getCompanyById(companyId);
    if (!company) return;
    const manager = await findManagerByCompanyId(companyId);
    await Promise.allSettled([
      notifyApplicationReceived({
        candidateId: candidate.id,
        applicationId: application.id,
        companyName: company.name,
        jobTitle: job.title,
      }),
      sendApplicationConfirmation({
        brand: emailBrand(company),
        to: application.email,
        candidateName: application.name,
        jobTitle: job.title,
        applicationId: application.id,
      }),
      // G14: avisa o gestor da empresa
      manager
        ? sendNewApplicationNotification({
            brand: emailBrand(company),
            to: manager.email,
            candidateName: application.name,
            jobTitle: job.title,
            aiEnabled: true,
            applicationId: application.id,
          })
        : Promise.resolve(),
    ]);
  });

  return { ok: true, applicationId: application.id };
}

/**
 * Estado da IA de candidaturas do tenant + execuções de agente ativas, para o
 * polling leve da UI (substitui router.refresh() em loop). Aproveita a
 * consulta para rodar o watchdog de forma oportunista (no máx. 1×/min) e
 * destravar automaticamente candidaturas em WAITING/FAILED quando não há runs ativos.
 */
const lastAutoRecoverByCompany = new Map<string, number>();

export async function getAiProgress(companyId: string, ids: string[]) {
  await sweepStaleAgentRunsThrottled(companyId);
  const states = ids.length > 0 ? await findAiStates(companyId, ids) : [];
  const runs = await findActiveAgentRuns(companyId);

  // Se não há execuções ativas no momento mas existem candidaturas paradas em WAITING/FAILED,
  // re-enfileira automaticamente até 3 por vez (com throttle de 45s por empresa).
  const now = Date.now();
  if (runs.length === 0 && now - (lastAutoRecoverByCompany.get(companyId) ?? 0) > 45_000) {
    const hasPendingInList =
      states.length === 0 || states.some((s) => s.aiState === "WAITING" || s.aiState === "FAILED");
    if (hasPendingInList) {
      lastAutoRecoverByCompany.set(companyId, now);
      reanalyzePendingApplications(companyId, { limit: 3, auto: true }).catch((err) =>
        console.error("[ia] falha na recuperação automática:", err)
      );
    }
  }

  return {
    states,
    activeRuns: runs.length,
    runsSignature: activeRunsSignature(runs),
  };
}

/** Central de agentes: varre execuções travadas antes de montar a tela. */
export async function getAgentCenter(companyId: string) {
  await sweepStaleAgentRunsThrottled(companyId);
  return getAgentCenterData(companyId);
}

/**
 * Exclusão definitiva de candidaturas pelo gestor. Regra 1: cada id é
 * conferido contra a empresa da sessão (id de outro tenant é ignorado).
 * Respostas, histórico, avisos e execuções de agente saem em cascata no
 * banco; o PDF enviado só para a vaga sai do Storage (o do perfil do
 * candidato e o de demonstração ficam). A conta do candidato não é apagada.
 */
export async function deleteCompanyApplications(
  companyId: string,
  ids: string[]
): Promise<{ deleted: { id: string; name: string; jobTitle: string }[] }> {
  const deleted: { id: string; name: string; jobTitle: string }[] = [];
  const resumePaths: string[] = [];

  for (const id of ids.slice(0, 100)) {
    const application = await getCompanyApplication(companyId, id);
    if (!application) continue;
    await deleteApplication(id);
    deleted.push({ id, name: application.name, jobTitle: application.job.title });
    if (
      application.resumeUrl &&
      !application.resumeUrl.startsWith("profile/") &&
      !isDemoResumePath(application.resumeUrl)
    ) {
      resumePaths.push(application.resumeUrl);
    }
    if (application.photoPath) resumePaths.push(...withLargePhotoPaths([application.photoPath]));
  }

  if (resumePaths.length > 0) {
    runInBackground("remover currículos excluídos", async () => {
      const supabase = createAdminClient();
      await supabase.storage.from(RESUMES_BUCKET).remove(resumePaths);
    });
  }
  return { deleted };
}

/**
 * Cadastro rápido pelo gestor: só com o e-mail (nome e telefone opcionais)
 * cria o candidato e a candidatura na vaga, marcada como "incompleta". O
 * candidato completa depois pelo link da vaga, criando a senha com o mesmo
 * e-mail. Nada é analisado até ter currículo ou respostas.
 */
export async function preRegisterCandidates(
  companyId: string,
  jobId: string,
  entries: { email: string; name: string; phone: string | null }[]
): Promise<{
  jobTitle: string;
  created: { id: string; email: string; name: string; phone: string | null }[];
  skipped: { email: string; reason: string }[];
} | null> {
  const job = await findJobById(jobId);
  if (!job || job.companyId !== companyId) return null;

  const created: { id: string; email: string; name: string; phone: string | null }[] = [];
  const skipped: { email: string; reason: string }[] = [];

  for (const entry of entries) {
    if (await findUserByEmail(entry.email)) {
      skipped.push({ email: entry.email, reason: "é e-mail de alguém da equipe" });
      continue;
    }
    const candidate =
      (await findCandidateByEmail(entry.email)) ??
      (await createCandidate({ email: entry.email, name: entry.name, authId: null }));
    if (await findApplicationByCandidateAndJob(candidate.id, job.id)) {
      skipped.push({ email: entry.email, reason: "já está nesta vaga" });
      continue;
    }
    const application = await createApplication({
      jobId: job.id,
      companyId,
      candidateId: candidate.id,
      name: candidate.authId ? candidate.name : entry.name,
      email: entry.email,
      phone: entry.phone ?? candidate.phone ?? null,
      resumeUrl: candidate.resumeUrl ?? null,
      aiState: candidate.resumeUrl ? "WAITING" : "NO_RESUME",
      answers: [],
      preRegistered: true,
    });
    await createStatusEvent({
      applicationId: application.id,
      from: null,
      to: "PENDING",
      actor: "gestor",
    }).catch(() => {});
    // Quem já tinha currículo no perfil entra direto na análise.
    if (candidate.resumeUrl) enqueueTriage(application.id);
    created.push({ id: application.id, email: entry.email, name: application.name, phone: application.phone });
  }
  return { jobTitle: job.title, created, skipped };
}

/** URL assinada para o gestor anexar o currículo (PDF ou imagem recebida por e-mail/WhatsApp). */
export async function requestManagerResumeUpload(
  companyId: string,
  applicationId: string,
  ext = ".pdf"
): Promise<ResumeUploadTarget | null> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application?.candidateId) return null;
  return createResumeUploadTarget(
    applicationResumePrefix(companyId, application.jobId, application.candidateId),
    ext
  );
}

/**
 * Gestor anexou o currículo: confere o arquivo (regra 5), grava na
 * candidatura (e no perfil, se o candidato ainda não tem) e manda para a IA.
 */
export async function attachManagerResume(
  companyId: string,
  applicationId: string,
  path: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application?.candidateId) return { ok: false, error: "Candidatura não encontrada." };
  const prefix = applicationResumePrefix(companyId, application.jobId, application.candidateId);
  if (!isAllowedResumePath(path, prefix)) {
    return { ok: false, error: "Currículo inválido. Envie o PDF novamente." };
  }
  const verified = await verifyUploadedResume(path);
  if (!verified.ok) return verified;
  await updateApplicationResume(applicationId, path);
  enqueueTriage(applicationId);
  return { ok: true };
}

/** Lote de currículos (PDF ou imagem): URLs assinadas para o navegador subir direto ao Storage. */
export async function requestBatchResumeUploads(
  companyId: string,
  jobId: string,
  count: number,
  exts?: string[]
): Promise<ResumeUploadTarget[] | null> {
  const job = await findJobById(jobId);
  if (!job || job.companyId !== companyId) return null;
  const targets: ResumeUploadTarget[] = [];
  for (let i = 0; i < Math.min(Math.max(count, 0), BATCH_RESUME_LIMIT); i++) {
    const ext = exts?.[i] ?? ".pdf";
    const target = await createResumeUploadTarget(batchResumePrefix(companyId, jobId), ext);
    if (target) targets.push(target);
  }
  return targets;
}

export type BatchImportResult =
  | { status: "created"; id: string; name: string; email: string; phone: string | null }
  | { status: "exists"; id: string; name: string; email: string }
  | { status: "needs_email"; name: string }
  | { status: "skipped"; reason: string };

/**
 * Pré-cadastro a partir de um PDF do lote: lê o currículo, tira nome, e-mail
 * e telefone (texto primeiro, IA para completar), cria o candidato e a
 * candidatura incompleta já com o currículo e manda para a análise. Sem
 * e-mail no PDF, pede para o gestor digitar (emailOverride).
 */
export async function importBatchResume(
  companyId: string,
  jobId: string,
  path: string,
  fileName: string,
  emailOverride?: string
): Promise<BatchImportResult> {
  const job = await findJobById(jobId);
  if (!job || job.companyId !== companyId) return { status: "skipped", reason: "vaga não encontrada" };
  if (!isAllowedResumePath(path, batchResumePrefix(companyId, jobId))) {
    return { status: "skipped", reason: "arquivo inválido" };
  }
  const verified = await verifyUploadedResume(path);
  if (!verified.ok) return { status: "skipped", reason: verified.error };

  let text = "";
  try {
    text = await readResumeText(path);
  } catch (error) {
    console.error("[lote] PDF ilegível:", error);
  }
  const found = findContacts(text);
  let ai: { name: string | null; email: string | null; phone: string | null } = {
    name: null,
    email: null,
    phone: null,
  };
  // O texto do PDF costuma vir sem quebras de linha: o nome sai mais certo
  // pela IA (só contato). Sem IA, cai na adivinhação pelo texto/arquivo.
  if (text.trim().length >= 40) {
    ai = await extractResumeContact(text).catch(() => ai);
  }
  const override = emailOverride?.trim().toLowerCase();
  const email = (override && isValidEmail(override) ? override : null) ?? found.email ?? ai.email;
  const name = ai.name ?? guessName(text, fileName);
  const phone = found.phone ?? ai.phone;
  if (!email) return { status: "needs_email", name };

  if (await findUserByEmail(email)) return { status: "skipped", reason: "é e-mail de alguém da equipe" };
  const candidate =
    (await findCandidateByEmail(email)) ?? (await createCandidate({ email, name, authId: null }));
  const existing = await findApplicationByCandidateAndJob(candidate.id, job.id);
  if (existing) return { status: "exists", id: existing.id, name: existing.name, email };

  const application = await createApplication({
    jobId: job.id,
    companyId,
    candidateId: candidate.id,
    name: candidate.authId ? candidate.name : name,
    email,
    phone: phone ?? candidate.phone ?? null,
    resumeUrl: path,
    aiState: "WAITING",
    answers: [],
    preRegistered: true,
  });
  await createStatusEvent({ applicationId: application.id, from: null, to: "PENDING", actor: "gestor" }).catch(
    () => {}
  );
  enqueueTriage(application.id);
  return { status: "created", id: application.id, name: application.name, email, phone: application.phone };
}

/**
 * Resumos gerenciais de candidaturas selecionadas para a diretoria.
 * Regra 1: cada id é validado pelo tenant. Sequencial para não estourar o
 * limite de tokens/minuto do Groq no plano gratuito.
 */
export async function getApplicationSummaries(
  companyId: string,
  applicationIds: string[]
): Promise<CandidateSummary[]> {
  const owned = await findApplicationsByIds(companyId, applicationIds.slice(0, 10));
  const results: CandidateSummary[] = [];
  for (const { id } of owned) {
    results.push(await generateCandidateSummary(id));
  }
  return results;
}

export type CompanyCandidateDossierItem = {
  id: string;
  name: string;
  cpf: string;
  rg: string;
  age: number | null;
  birthDateFormatted: string;
  email: string;
  phone: string;
  rawPhone: string | null;
  uniform: {
    bootSize: string | null;
    pantsSize: string | null;
    shirtSize: string | null;
    formatted: string;
  };
  itauAccount: string;
  fullAddress: string;
  familyInfo: string;
  vehicleInfo: string;
  cnhInfo: string;
  parecerText: string;
  companiesAttended: string;
  companiesAttendedList: string[];
  jobTitle: string;
  status: string;
  location: string;
  resumo: string;
  cpfMasked: string | null;
};

/**
 * Dossiê de candidatos selecionados para envio a empresas clientes / parceiras (Padrão Ever e GPS).
 * Reúne Nome, CPF e RG sem asteriscos, Nascimento, Telefone, E-mail, Fardamento, Conta Itaú,
 * Endereço completo, Parecer com segmento e veículo próprio, e Principais Clientes/Marcas Atendidas.
 */
export async function getCompanyReportDossier(
  companyId: string,
  applicationIds: string[]
): Promise<{
  companyName: string;
  jobTitle?: string;
  candidates: CompanyCandidateDossierItem[];
}> {
  const apps = await findApplicationsForCompanyReport(companyId, applicationIds);
  const companyName = apps[0]?.company?.name ?? "Empresa";
  const jobTitle = apps[0]?.job?.title;

  const candidates: CompanyCandidateDossierItem[] = apps.map((app) => {
    const uniformParts = [
      app.bootSize && `Bota ${app.bootSize}`,
      app.pantsSize && `Calça ${app.pantsSize}`,
      app.shirtSize && `Blusa ${app.shirtSize}`,
    ].filter(Boolean);

    const uniformFormatted = uniformParts.length > 0 ? uniformParts.join(" · ") : "Não informado";

    const locParts = [app.city, app.state].filter(Boolean);
    const location = locParts.length > 0 ? locParts.join(" / ") : "Não informada";

    const fullAddress =
      formatAddress(app) ||
      [app.neighborhood, [app.city, app.state].filter(Boolean).join("/")].filter(Boolean).join(" - ") ||
      "Não informado";

    const effectiveBirth = parseBirthDate(
      app.birthDate ??
        app.candidate?.birthDate ??
        extractBirthDateFromAnswers(app.answers) ??
        extractBirthDateFromText(app.resumeText)
    );
    const realAge = effectiveBirth ? ageOn(effectiveBirth) : null;
    const birthDateFormatted = formatBirthDate(effectiveBirth) || "Não informada";

    // CPF e RG limpos sem asteriscos, pois são avaliados no compliance admissional (Ever / GPS)
    const cpfClean = app.cpf ? app.cpf.replace(/\D/g, "") || app.cpf : "Não informado";
    const rgClean = app.rg ? app.rg.trim() : "Não informado";

    // Informações de família / estado civil
    const marital = app.maritalStatus?.trim() || "Solteiro(a)";
    let children = "";
    if (app.hasChildren === true) {
      children =
        app.childrenCount && app.childrenCount > 0
          ? `${app.childrenCount} Filho${app.childrenCount > 1 ? "s" : ""}`
          : "Com filhos";
    } else if (app.hasChildren === false) {
      children = "Sem filhos";
    }
    const familyInfo = [marital, children].filter(Boolean).join(" ");

    // Conta no Itaú / Bancos cadastrados
    const itauAnswer = app.answers?.find((a) => /ita[uú]|conta/i.test(a.field?.label || ""));
    let itauAccount = "Não";
    if (itauAnswer) {
      const val = itauAnswer.value.trim();
      itauAccount = /sim/i.test(val) ? "Sim" : /n[aã]o/i.test(val) ? "Não" : val;
    } else if (app.bankNames && /ita[uú]/i.test(app.bankNames)) {
      itauAccount = "Sim";
    } else if (app.hasBankAccount === "no") {
      itauAccount = "Não";
    } else if (app.hasBankAccount === "yes" && app.bankNames) {
      itauAccount = `Não (Possui ${app.bankNames})`;
    }

    // Veículo Próprio (destaque exigido no parecer)
    const vehicleAnswer = app.answers?.find((a) =>
      /ve[ií]culo|moto|carro|transporte|condu[çc][ãa]o/i.test(a.field?.label || "")
    );
    let vehicleInfo = "Não possui veículo próprio";
    if (vehicleAnswer) {
      const v = vehicleAnswer.value.trim().toLowerCase();
      if (v.includes("sim") || v.includes("possui") || v.includes("moto") || v.includes("carro")) {
        vehicleInfo = `Possui veículo próprio (${vehicleAnswer.value.trim()})`;
      } else if (v.includes("não") || v.includes("nao")) {
        vehicleInfo = "Não possui veículo próprio";
      } else {
        vehicleInfo = vehicleAnswer.value.trim();
      }
    } else if (/n[aã]o possui ve[íi]culo|sem ve[íi]culo|sem moto|sem carro/i.test(app.resumeText || "")) {
      vehicleInfo = "Não possui veículo próprio";
    } else if (/possui ve[íi]culo|ve[íi]culo pr[oó]prio|moto pr[oó]pria|carro pr[oó]prio/i.test(app.resumeText || "")) {
      vehicleInfo = "Possui veículo próprio";
    }

    // CNH
    const cnhInfo = app.hasCnh ? `Possui CNH categoria ${app.hasCnh}` : "Não possui CNH";

    // Principais Clientes / Marcas Atendidas (extraído de aiTenure ou currículo)
    const tenure = readTenure(app.aiTenure, app.resumeText);
    const tenureCompanies = tenure?.empresas && tenure.empresas.length > 0 ? tenure.empresas : [];
    const companiesAttendedList =
      tenureCompanies.length > 0
        ? tenureCompanies.slice(0, 6).map((c) => `${c.empresa} (${c.duracaoFormatada})`)
        : ["Experiências detalhadas no currículo em anexo"];
    let companiesAttended = "";
    if (tenureCompanies.length > 0) {
      companiesAttended =
        companiesAttendedList.length === 1
          ? companiesAttendedList[0]
          : `${companiesAttendedList.slice(0, -1).join(", ")} e ${companiesAttendedList[companiesAttendedList.length - 1]}`;
    } else {
      companiesAttended = companiesAttendedList[0];
    }

    // Parecer enriquecido no padrão Ever / GPS, com idade sempre sincronizada à data de nascimento real
    const baseSummary =
      app.professionalSummary?.trim() ||
      app.aiReasoning?.trim() ||
      app.aiProfile?.trim() ||
      "Possui experiência profissional sólida e perfil alinhado aos requisitos da vaga.";

    const parecerText = buildDossierParecer({
      familyInfo,
      baseSummary,
      cnhInfo,
      vehicleInfo,
      realAge,
    });

    return {
      id: app.id,
      name: app.name,
      cpf: cpfClean,
      rg: rgClean,
      age: realAge,
      birthDateFormatted,
      email: app.email,
      phone: formatPhone(app.phone) || app.phone || "Não informado",
      rawPhone: app.phone,
      uniform: {
        bootSize: app.bootSize,
        pantsSize: app.pantsSize,
        shirtSize: app.shirtSize,
        formatted: uniformFormatted,
      },
      itauAccount,
      fullAddress,
      familyInfo,
      vehicleInfo,
      cnhInfo,
      parecerText,
      companiesAttended,
      companiesAttendedList,
      jobTitle: app.job?.title || "",
      status: app.status,
      location,
      resumo: baseSummary,
      cpfMasked: cpfClean,
    };
  });

  return { companyName, jobTitle, candidates };
}

/**
 * Pré-entrevista: o gestor escolhe o que pedir e o candidato é avisado (site +
 * e-mail). Só se pede o que falta; não muda status nem a nota (regras 2 e 3).
 */
export async function requestApplicationInfo(
  companyId: string,
  id: string,
  fields: InfoField[],
  channels: ContactChannel[] = DEFAULT_CHANNELS
): Promise<{ ok: true } | { ok: false; error: string }> {
  const application = await getCompanyApplication(companyId, id);
  if (!application) return { ok: false, error: "Candidatura não encontrada." };
  const pending = pendingRequestedFields(fields, knownInfoOf(application));
  if (pending.length === 0)
    return {
      ok: false,
      error: "Nada a pedir: escolha ao menos uma informação que ainda falta.",
    };
  const company = await getCompanyById(companyId);
  if (!company) return { ok: false, error: "Empresa não encontrada." };

  await updateInfoRequest(id, {
    infoRequestedFields: pending,
    infoRequestedAt: new Date(),
  });

  const send = serverChannels(channels);
  if (!send.system && !send.email) return { ok: true };

  runInBackground("pedir informações da pré-entrevista", async () => {
    if (send.system) {
      await notifyInfoRequested({
        candidateId: application.candidateId,
        applicationId: id,
        companyName: company.name,
        jobTitle: application.job.title,
      }).catch((e) => console.error("[notificação] pedido de informações:", e));
    }

    if (send.email && application.email.includes("@")) {
      const manager = await findManagerByCompanyId(companyId);
      await sendInfoRequestEmail({
        brand: emailBrand(company),
        to: application.email,
        candidateName: application.name,
        jobTitle: application.job.title,
        managerEmail: replyToEmail(company.email, manager?.email),
        applicationId: id,
      });
    }
  });
  return { ok: true };
}

/** Resposta do candidato: só a candidatura dele, só as perguntas pedidas. */
export async function saveInfoAnswers(
  candidateId: string,
  applicationId: string,
  input: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const application = await findApplicationForCandidate(candidateId, applicationId);
  if (!application) return { ok: false, error: "Candidatura não encontrada." };
  const requested = application.infoRequestedFields as InfoField[];
  if (requested.length === 0 || application.infoAnsweredAt)
    return { ok: false, error: "Não há nada pendente nesta candidatura." };

  const parsed = buildInfoAnswerSchema(requested).safeParse(input);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const a = parsed.data as Record<string, unknown>;

  await updateInfoAnswers(applicationId, {
    ...(a.maritalStatus !== undefined ? { maritalStatus: a.maritalStatus as string } : {}),
    ...(a.hasChildren !== undefined
      ? {
          hasChildren: a.hasChildren as boolean,
          childrenCount: a.hasChildren ? ((a.childrenCount as number | undefined) ?? null) : null,
        }
      : {}),
    ...(a.professionalSummary !== undefined
      ? { professionalSummary: a.professionalSummary as string }
      : {}),
    ...(a.rg !== undefined ? { rg: a.rg as string } : {}),
    ...(a.cpf !== undefined ? { cpf: a.cpf as string } : {}),
    ...(a.zipCode !== undefined
      ? {
          zipCode: a.zipCode as string,
          street: a.street as string,
          streetNumber: a.streetNumber as string,
          complement: ((a.complement as string | undefined) ?? "") || null,
          neighborhood: a.neighborhood as string,
          city: a.city as string,
          state: a.state as string,
        }
      : {}),
    ...(a.bootSize !== undefined
      ? { bootSize: a.bootSize as string, pantsSize: a.pantsSize as string, shirtSize: a.shirtSize as string }
      : {}),
    infoAnsweredAt: new Date(),
  });

  // O que foi respondido também vira perfil, para as próximas candidaturas e a admissão.
  await updateCandidateProfile(candidateId, {
    ...(a.rg !== undefined ? { rg: a.rg as string } : {}),
    ...(a.cpf !== undefined ? { cpf: a.cpf as string } : {}),
    ...(a.zipCode !== undefined
      ? {
          zipCode: a.zipCode as string,
          street: a.street as string,
          streetNumber: a.streetNumber as string,
          complement: ((a.complement as string | undefined) ?? "") || null,
          neighborhood: a.neighborhood as string,
          city: a.city as string,
          state: a.state as string,
        }
      : {}),
    ...(a.bootSize !== undefined
      ? { bootSize: a.bootSize as string, pantsSize: a.pantsSize as string, shirtSize: a.shirtSize as string }
      : {}),
  });
  return { ok: true };
}

/** Outras candidaturas da mesma pessoa na empresa (por e-mail ou candidateId). */
export async function getOtherApplicationsOfPerson(
  companyId: string,
  email: string,
  excludeId: string,
  candidateId?: string | null
) {
  if (!email.includes("@") && !candidateId) return [];
  return findOtherApplicationsByEmail(companyId, email, excludeId, candidateId);
}

export type QueueSiblingInfo = {
  currentPosition: number;
  total: number;
  prevId: string | null;
  nextId: string | null;
  nextPendingId: string | null;
};

/** Fila da vaga: anterior, próximo e próximo pendente para navegação rápida de triagem. */
export async function getQueueSiblings(
  companyId: string,
  applicationId: string,
  jobId: string
): Promise<QueueSiblingInfo> {
  const siblings = await findJobQueueSiblings(companyId, jobId);
  const total = siblings.length;
  const index = siblings.findIndex((s) => s.id === applicationId);
  if (index === -1) {
    return {
      currentPosition: 1,
      total,
      prevId: null,
      nextId: null,
      nextPendingId: null,
    };
  }
  const prevId = index > 0 ? siblings[index - 1].id : null;
  const nextId = index < total - 1 ? siblings[index + 1].id : null;
  const pendingAfter = siblings.slice(index + 1).find((s) => s.status === "PENDING");
  const pendingBefore = !pendingAfter ? siblings.slice(0, index).find((s) => s.status === "PENDING") : null;
  const nextPendingId = (pendingAfter || pendingBefore)?.id ?? null;

  return {
    currentPosition: index + 1,
    total,
    prevId,
    nextId,
    nextPendingId,
  };
}

/** Resgata/importa um candidato de Stand-by ou Banco de Talentos para uma vaga aberta. */
export async function importStandbyToJob(
  companyId: string,
  sourceApplicationId: string,
  targetJobId: string
) {
  const result = await cloneStandbyApplicationToJob(companyId, sourceApplicationId, targetJobId);
  if (result.ok && !result.alreadyExisted) {
    runInBackground("triagem de candidato resgatado", async () => {
      await runTriageWithTracking(result.applicationId, { eventName: "standby/rescued" });
    });
  }
  return result;
}

/**
 * Ativa ou desativa o impedimento de contratação (Tarja Preta) do candidato.
 * Decisão manual exclusiva do gestor (Regra 2), com validação de tenant (Regra 1).
 * Bloqueia reanálise pela IA e avanço para entrevista/aprovação.
 */
export async function toggleApplicationImpediment(
  companyId: string,
  applicationId: string,
  hasImpediment: boolean,
  reason?: string | null
): Promise<{ ok: boolean; hasImpediment: boolean; reason?: string | null; error?: string }> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application) {
    return { ok: false, hasImpediment: false, error: "Candidatura não encontrada." };
  }

  const cleanReason = reason?.trim() || null;
  await updateApplicationImpediment(applicationId, hasImpediment, cleanReason);

  return { ok: true, hasImpediment, reason: cleanReason };
}

/**
 * Sincroniza a candidatura com o currículo mais recente da candidata
 * (vindo do cadastro ou de outra vaga mais recente) e enfileira reanálise.
 */
export async function syncApplicationWithLatestResume(
  companyId: string,
  applicationId: string
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const application = await getCompanyApplication(companyId, applicationId);
  if (!application) {
    return { ok: false, error: "Candidatura não encontrada." };
  }

  const latestResume = await findLatestPersonResumeInfo(
    companyId,
    application.email,
    application.candidateId,
    application.resumeUrl
  );

  if (!latestResume?.resumeUrl) {
    return {
      ok: false,
      error: "Nenhum currículo mais recente foi encontrado para esta candidata.",
    };
  }

  await updateApplicationResume(
    applicationId,
    latestResume.resumeUrl,
    latestResume.resumeText
  );

  await requestReanalysis(companyId, applicationId).catch(() => {});

  return {
    ok: true,
    message: `Currículo sincronizado com sucesso com "${latestResume.sourceTitle}"! A IA está reavaliando a candidatura.`,
  };
}

/**
 * Busca se existe uma versão de currículo mais recente enviada pela mesma candidata.
 */
export async function getLatestPersonResumeInfo(
  companyId: string,
  email: string,
  candidateId?: string | null,
  currentResumeUrl?: string | null
) {
  return findLatestPersonResumeInfo(companyId, email, candidateId, currentResumeUrl);
}

