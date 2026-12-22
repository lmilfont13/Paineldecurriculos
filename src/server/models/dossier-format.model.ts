export type DossierFormattableCandidate = {
  id: string;
  name: string;
  cpf: string;
  rg: string;
  birthDateFormatted: string;
  email: string;
  phone: string;
  uniform: { formatted: string };
  itauAccount: string;
  fullAddress: string;
  parecerText: string;
  companiesAttended: string;
  companiesAttendedList?: string[];
  jobTitle?: string;
};

/**
 * Sincroniza menções explícitas à idade do candidato no texto do parecer com a
 * idade real calculada a partir da data de nascimento preenchida no cadastro.
 * Preserva intactos tempos de experiência e permanência em empresas.
 */
export function reconcileParecerWithRealAge(
  text: string,
  realAge: number | null
): string {
  if (!text || realAge === null || !Number.isFinite(realAge)) return text;

  let out = text;

  // 1. "idade (27 anos)", "idade de (27 anos)"
  out = out.replace(
    /(\bidade\s*(?:de\s*)?\(\s*)(\d{2})(\s*anos?\s*\))/gi,
    (_m, pre: string, _oldAge: string, post: string) => `${pre}${realAge}${post}`
  );

  // 2. "idade de 27 anos", "idade: 27 anos"
  out = out.replace(
    /(\bidade\s*(?:de|:)\s*)(\d{2})(\s*anos?\b)/gi,
    (_m, pre: string, _oldAge: string, post: string) => `${pre}${realAge}${post}`
  );

  // 3. "27 anos de idade"
  out = out.replace(
    /(\b)(\d{2})(\s*anos\s+de\s+idade\b)/gi,
    (_m, pre: string, _oldAge: string, post: string) => `${pre}${realAge}${post}`
  );

  // 4. "tem 27 anos", "possui 27 anos", "com 27 anos" (evita tempos de experiência/empresa)
  out = out.replace(
    /(\b(?:tem|possui|com)\s+)(\d{2})(\s*anos\b)(?!\s+de\s+(?:experi[eê]ncia|atua[çc][ãa]o|servi[çc]o|mercado|carreira|trabalho|casa|empresa))/gi,
    (match, pre: string, oldAge: string, post: string) => {
      const parsed = Number(oldAge);
      if (Math.abs(parsed - realAge) <= 5) {
        return `${pre}${realAge}${post}`;
      }
      return match;
    }
  );

  return out;
}

function ensureSentenceEnd(text: string): string {
  const cleaned = text.trim().replace(/\.{2,}/g, ".").replace(/[,;\s]+$/, "");
  if (!cleaned) return "";
  return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`;
}

/**
 * Monta o parecer final reconciliando a idade com a data de nascimento real
 * e normalizando pontuação para evitar pontos duplos ("..").
 */
export function buildDossierParecer({
  familyInfo,
  baseSummary,
  cnhInfo,
  vehicleInfo,
  realAge,
}: {
  familyInfo: string;
  baseSummary: string;
  cnhInfo?: string | null;
  vehicleInfo?: string | null;
  realAge: number | null;
}): string {
  const reconciled = reconcileParecerWithRealAge(baseSummary.trim(), realAge);
  const body = ensureSentenceEnd(reconciled);
  const extras = [cnhInfo?.trim(), vehicleInfo?.trim()]
    .filter((v): v is string => Boolean(v))
    .map(ensureSentenceEnd)
    .join(" ");

  return [familyInfo.trim() ? `${familyInfo.trim()} |` : null, body, extras]
    .filter(Boolean)
    .join(" ");
}

function resolveCompaniesList(c: DossierFormattableCandidate): string[] {
  if (c.companiesAttendedList && c.companiesAttendedList.length > 0) {
    return c.companiesAttendedList.map((item) => item.trim()).filter(Boolean);
  }
  const raw = c.companiesAttended?.trim();
  return raw ? [raw] : [];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeDoc(raw: string): string {
  if (!raw) return "Não informado";
  const cleaned = raw.replace(/\*/g, "").trim();
  return cleaned || "Não informado";
}

/** Formata um candidato para WhatsApp usando *negrito* nativo e seções bem espaçadas. */
export function formatCandidateWhatsApp(c: DossierFormattableCandidate): string {
  const companies = resolveCompaniesList(c);
  const lines = [
    `*${c.name}*`,
    ...(c.jobTitle ? [`_${c.jobTitle}_`] : []),
    "",
    "*DADOS PESSOAIS*",
    `• Nome completo: ${c.name}`,
    `• CPF: ${sanitizeDoc(c.cpf)}`,
    `• RG: ${sanitizeDoc(c.rg)}`,
    `• Data de nascimento: ${c.birthDateFormatted}`,
    "",
    "*CONTATOS*",
    `• Telefone: ${c.phone}`,
    `• E-mail: ${c.email}`,
    "",
    "*INFORMAÇÕES ADICIONAIS*",
    `• Uniforme: ${c.uniform.formatted}`,
    `• Possui conta no Itaú?: ${c.itauAccount}`,
    `• Endereço completo: ${c.fullAddress}`,
    "",
    "*PARECER*",
    c.parecerText,
  ];

  if (companies.length > 0) {
    lines.push("", "*PRINCIPAIS CLIENTES / MARCAS ATENDIDAS*");
    for (const item of companies) {
      lines.push(`• ${item}`);
    }
  }

  return lines.join("\n");
}

export function formatAllCandidatesWhatsApp(
  candidates: DossierFormattableCandidate[],
  jobTitle?: string
): string {
  const body = candidates
    .map((c) => formatCandidateWhatsApp(c))
    .join("\n\n━━━━━━━━━━━━━━━━━━━━━━\n\n");

  if (candidates.length > 1) {
    const header = jobTitle
      ? `*APRESENTAÇÃO DE CANDIDATOS*\nVaga: ${jobTitle}`
      : "*APRESENTAÇÃO DE CANDIDATOS*";
    return `${header}\n\n${body}`;
  }
  return body;
}

/** Formata um candidato em texto puro limpo para e-mail (sem asteriscos de markdown). */
export function formatCandidateEmailPlain(c: DossierFormattableCandidate): string {
  const companies = resolveCompaniesList(c);
  const lines = [
    c.name.toUpperCase(),
    ...(c.jobTitle ? [`Vaga: ${c.jobTitle}`] : []),
    "",
    "DADOS PESSOAIS",
    `Nome completo: ${c.name}`,
    `CPF: ${sanitizeDoc(c.cpf)}`,
    `RG: ${sanitizeDoc(c.rg)}`,
    `Data de nascimento: ${c.birthDateFormatted}`,
    "",
    "CONTATOS",
    `Telefone: ${c.phone}`,
    `E-mail: ${c.email}`,
    "",
    "INFORMAÇÕES ADICIONAIS",
    `Uniforme: ${c.uniform.formatted}`,
    `Possui conta no Itaú?: ${c.itauAccount}`,
    `Endereço completo: ${c.fullAddress}`,
    "",
    "PARECER",
    c.parecerText,
  ];

  if (companies.length > 0) {
    lines.push("", "PRINCIPAIS CLIENTES / MARCAS ATENDIDAS");
    for (const item of companies) {
      lines.push(`- ${item}`);
    }
  }

  return lines.join("\n");
}

export function formatAllCandidatesEmailPlain(
  candidates: DossierFormattableCandidate[],
  jobTitle?: string
): string {
  const body = candidates
    .map((c) => formatCandidateEmailPlain(c))
    .join("\n\n----------------------------------------------\n\n");

  if (candidates.length > 1) {
    const header = jobTitle
      ? `APRESENTAÇÃO DE CANDIDATOS\nVaga: ${jobTitle}`
      : "APRESENTAÇÃO DE CANDIDATOS";
    return `${header}\n\n${body}`;
  }
  return body;
}

/** Formata um candidato em HTML executivo inline-styled (Gmail, Outlook, Apple Mail). */
export function formatCandidateEmailHtml(c: DossierFormattableCandidate): string {
  const companies = resolveCompaniesList(c);
  const sectionTitle = (title: string) =>
    `<div style="margin:14px 0 6px;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;border-bottom:1px solid #e2e8f0;padding-bottom:3px;">${escapeHtml(title)}</div>`;
  const row = (label: string, value: string, mono = false) =>
    `<div style="margin:3px 0;font-size:13px;line-height:1.45;color:#1e293b;"><strong style="color:#0f172a;">${escapeHtml(label)}:</strong> <span${mono ? ' style="font-family:Consolas,Monaco,monospace;"' : ""}>${escapeHtml(value)}</span></div>`;

  const companiesHtml =
    companies.length > 0
      ? `${sectionTitle("Principais Clientes / Marcas Atendidas")}<ul style="margin:6px 0 0;padding-left:18px;font-size:13px;line-height:1.5;color:#1e293b;">${companies
          .map((item) => `<li style="margin:2px 0;">${escapeHtml(item)}</li>`)
          .join("")}</ul>`
      : "";

  const jobLine = c.jobTitle
    ? `<div style="margin-top:2px;font-size:12px;color:#64748b;">${escapeHtml(c.jobTitle)}</div>`
    : "";

  return [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#0f172a;border:1px solid #e2e8f0;border-radius:8px;padding:16px 18px;background:#ffffff;max-width:680px;margin:0 0 16px;">`,
    `<div style="font-size:15px;font-weight:700;color:#0f172a;">${escapeHtml(c.name)}</div>`,
    jobLine,
    sectionTitle("Dados Pessoais"),
    row("Nome completo", c.name),
    row("CPF", sanitizeDoc(c.cpf), true),
    row("RG", sanitizeDoc(c.rg), true),
    row("Data de nascimento", c.birthDateFormatted),
    sectionTitle("Contatos"),
    row("Telefone", c.phone),
    row("E-mail", c.email),
    sectionTitle("Informações Adicionais"),
    row("Uniforme", c.uniform.formatted),
    row("Possui conta no Itaú?", c.itauAccount),
    row("Endereço completo", c.fullAddress),
    sectionTitle("Parecer"),
    `<div style="margin-top:6px;padding:10px 12px;border-left:3px solid #334155;background:#f8fafc;font-size:13px;line-height:1.55;color:#1e293b;">${escapeHtml(c.parecerText)}</div>`,
    companiesHtml,
    `</div>`,
  ].join("");
}

export function formatAllCandidatesEmailHtml(
  candidates: DossierFormattableCandidate[],
  jobTitle?: string
): string {
  const header =
    candidates.length > 1
      ? `<div style="font-family:Arial,Helvetica,sans-serif;margin:0 0 14px;"><div style="font-size:15px;font-weight:700;color:#0f172a;text-transform:uppercase;letter-spacing:0.04em;">Apresentação de Candidatos</div>${
          jobTitle
            ? `<div style="margin-top:2px;font-size:13px;color:#475569;">Vaga: ${escapeHtml(jobTitle)}</div>`
            : ""
        }</div>`
      : "";
  return `${header}${candidates.map((c) => formatCandidateEmailHtml(c)).join("")}`;
}
