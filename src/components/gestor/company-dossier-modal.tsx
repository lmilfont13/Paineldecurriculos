"use client";

import { useState } from "react";
import {
  X,
  Check,
  Printer,
  Mail,
  Phone,
  FileSpreadsheet,
  MessageCircle,
  Building2,
} from "lucide-react";
import type { CompanyCandidateDossierItem } from "@/server/services/application.service";
import {
  formatAllCandidatesEmailHtml,
  formatAllCandidatesEmailPlain,
  formatAllCandidatesWhatsApp,
  formatCandidateEmailHtml,
  formatCandidateEmailPlain,
  formatCandidateWhatsApp,
} from "@/server/models/dossier-format.model";

export type CompanyDossierModalProps = {
  open: boolean;
  onClose: () => void;
  companyName: string;
  jobTitle?: string;
  candidates: CompanyCandidateDossierItem[];
};

type CopyChannel = "whatsapp" | "email";

async function copyEmailToClipboard(html: string, plain: string): Promise<void> {
  if (
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  ) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        }),
      ]);
      return;
    } catch {
      // Fallback para texto simples se o navegador bloquear ClipboardItem
    }
  }
  await navigator.clipboard.writeText(plain);
}

export function CompanyDossierModal({
  open,
  onClose,
  companyName,
  jobTitle,
  candidates,
}: CompanyDossierModalProps) {
  const [copiedSingle, setCopiedSingle] = useState<{
    id: string;
    channel: CopyChannel;
  } | null>(null);
  const [copiedAllChannel, setCopiedAllChannel] = useState<CopyChannel | null>(null);
  const [activeView, setActiveView] = useState<"standard" | "cards" | "table">("standard");
  const [previewChannel, setPreviewChannel] = useState<CopyChannel>("whatsapp");

  if (!open || candidates.length === 0) return null;

  function markAllCopied(channel: CopyChannel) {
    setCopiedAllChannel(channel);
    setTimeout(() => {
      setCopiedAllChannel((cur) => (cur === channel ? null : cur));
    }, 3000);
  }

  function markSingleCopied(id: string, channel: CopyChannel) {
    setCopiedSingle({ id, channel });
    setTimeout(() => {
      setCopiedSingle((cur) =>
        cur && cur.id === id && cur.channel === channel ? null : cur
      );
    }, 3000);
  }

  function handleCopyAllWhatsApp() {
    const text = formatAllCandidatesWhatsApp(candidates, jobTitle);
    navigator.clipboard.writeText(text).then(() => markAllCopied("whatsapp"));
  }

  function handleCopyAllEmail() {
    const html = formatAllCandidatesEmailHtml(candidates, jobTitle);
    const plain = formatAllCandidatesEmailPlain(candidates, jobTitle);
    void copyEmailToClipboard(html, plain).then(() => markAllCopied("email"));
  }

  function handleCopySingleWhatsApp(c: CompanyCandidateDossierItem) {
    const text = formatCandidateWhatsApp(c);
    navigator.clipboard.writeText(text).then(() => markSingleCopied(c.id, "whatsapp"));
  }

  function handleCopySingleEmail(c: CompanyCandidateDossierItem) {
    const html = formatCandidateEmailHtml(c);
    const plain = formatCandidateEmailPlain(c);
    void copyEmailToClipboard(html, plain).then(() => markSingleCopied(c.id, "email"));
  }

  function handleExportCsv() {
    const headers = [
      "Nome Completo",
      "CPF",
      "RG",
      "Data de Nascimento",
      "Telefone",
      "E-mail",
      "Uniforme",
      "Conta no Itaú",
      "Endereço Completo",
      "Parecer",
      "Principais Clientes/Marcas Atendidas",
    ];

    const sanitizeDoc = (doc: string) => {
      if (!doc || doc === "Não informado") return "Não informado";
      const unmasked = doc.replace(/\*/g, "").trim();
      return unmasked || "Não informado";
    };

    const rows = candidates.map((c) => [
      `"${c.name.replace(/"/g, '""')}"`,
      `"${sanitizeDoc(c.cpf).replace(/"/g, '""')}"`,
      `"${sanitizeDoc(c.rg).replace(/"/g, '""')}"`,
      `"${c.birthDateFormatted.replace(/"/g, '""')}"`,
      `"${c.phone.replace(/"/g, '""')}"`,
      `"${c.email.replace(/"/g, '""')}"`,
      `"${c.uniform.formatted.replace(/"/g, '""')}"`,
      `"${c.itauAccount.replace(/"/g, '""')}"`,
      `"${c.fullAddress.replace(/"/g, '""')}"`,
      `"${c.parecerText.replace(/\r?\n/g, " ").replace(/"/g, '""')}"`,
      `"${c.companiesAttended.replace(/\r?\n/g, " ").replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      "\uFEFF" + [headers.join(";"), ...rows.map((r) => r.join(";"))].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const filename = `resumo_candidatos_${companyName
      .toLowerCase()
      .replace(/\s+/g, "_")}_${new Date().toISOString().slice(0, 10)}.csv`;
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function handlePrint() {
    window.print();
  }

  function isSingleCopied(id: string, channel: CopyChannel) {
    return copiedSingle?.id === id && copiedSingle.channel === channel;
  }

  function renderSingleCopyButtons(c: CompanyCandidateDossierItem, compact = false) {
    const waCopied = isSingleCopied(c.id, "whatsapp");
    const emCopied = isSingleCopied(c.id, "email");
    const btnBase = compact
      ? "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-bold transition shadow-2xs"
      : "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-bold transition shadow-2xs";

    return (
      <div className="flex items-center gap-1.5 print:hidden">
        <button
          type="button"
          onClick={() => handleCopySingleWhatsApp(c)}
          className={`${btnBase} ${
            waCopied
              ? "border-emerald-600 bg-emerald-600 text-white"
              : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
          }`}
          title="Copiar este candidato formatado para WhatsApp"
        >
          {waCopied ? (
            <>
              <Check className="size-3" />
              <span>Copiado!</span>
            </>
          ) : (
            <>
              <MessageCircle className="size-3" />
              <span>WhatsApp</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleCopySingleEmail(c)}
          className={`${btnBase} ${
            emCopied
              ? "border-slate-900 bg-slate-900 text-white"
              : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
          }`}
          title="Copiar este candidato formatado em HTML rico para E-mail"
        >
          {emCopied ? (
            <>
              <Check className="size-3" />
              <span>Copiado!</span>
            </>
          ) : (
            <>
              <Mail className="size-3" />
              <span>E-mail</span>
            </>
          )}
        </button>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/70 p-2 sm:p-4 md:p-6 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="relative my-auto flex max-h-[94vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-300 bg-white shadow-2xl overflow-hidden print:max-h-none print:shadow-none print:border-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* CABEÇALHO DO MODAL */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-100 px-5 py-3.5 print:bg-white print:border-b-2 print:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-white shadow-xs print:hidden">
              <Building2 className="size-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Modelo Oficial p/ Envio
                </span>
                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700 tabular-nums">
                  {candidates.length} candidato{candidates.length > 1 ? "s" : ""}
                </span>
              </div>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                {companyName} {jobTitle ? `· ${jobTitle}` : ""}
              </h2>
            </div>
          </div>

          {/* Alternância de Abas e Fechar */}
          <div className="flex items-center gap-2 print:hidden">
            <div className="hidden sm:flex rounded-lg border border-slate-300 bg-white p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setActiveView("standard")}
                className={`px-3 py-1 rounded-md transition ${
                  activeView === "standard"
                    ? "bg-slate-800 text-white font-bold"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Modelo Oficial
              </button>
              <button
                type="button"
                onClick={() => setActiveView("cards")}
                className={`px-3 py-1 rounded-md transition ${
                  activeView === "cards"
                    ? "bg-slate-800 text-white font-bold"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Fichas Visuais
              </button>
              <button
                type="button"
                onClick={() => setActiveView("table")}
                className={`px-3 py-1 rounded-md transition ${
                  activeView === "table"
                    ? "bg-slate-800 text-white font-bold"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Tabela
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="flex size-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-700 transition"
            >
              <X className="size-5" />
            </button>
          </div>
        </header>

        {/* BARRA DE AÇÕES PRINCIPAIS */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-xs print:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyAllWhatsApp}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 font-bold text-white shadow-xs transition hover:bg-emerald-700"
              title="Copiar todos os candidatos formatados com negrito nativo para WhatsApp"
            >
              {copiedAllChannel === "whatsapp" ? (
                <>
                  <Check className="size-4" />
                  <span>Copiado p/ WhatsApp!</span>
                </>
              ) : (
                <>
                  <MessageCircle className="size-4" />
                  <span>Copiar p/ WhatsApp ({candidates.length})</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopyAllEmail}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 font-bold text-white shadow-xs transition hover:bg-slate-800"
              title="Copiar todos os candidatos em HTML formatado para Gmail, Outlook e Apple Mail"
            >
              {copiedAllChannel === "email" ? (
                <>
                  <Check className="size-4" />
                  <span>Copiado p/ E-mail!</span>
                </>
              ) : (
                <>
                  <Mail className="size-4" />
                  <span>Copiar p/ E-mail ({candidates.length})</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-100 transition shadow-2xs"
              title="Baixar planilha compatível com Excel (.csv UTF-8)"
            >
              <FileSpreadsheet className="size-3.5 text-emerald-700" />
              <span>Baixar Excel / CSV</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-100 transition shadow-2xs"
              title="Imprimir ou Salvar em PDF"
            >
              <Printer className="size-3.5 text-slate-600" />
              <span>Imprimir / PDF</span>
            </button>
          </div>
        </div>

        {/* CONTEÚDO PRINCIPAL */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* VISUALIZAÇÃO 1: MODELO OFICIAL */}
          {activeView === "standard" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                <span>
                  {previewChannel === "whatsapp"
                    ? "WhatsApp: títulos em *negrito* nativo, seções espaçadas, CPF/RG sem asteriscos e marcas linha a linha."
                    : "E-mail: copia com formatação visual (negrito, caixa de parecer e lista de marcas) — sem asteriscos de texto."}
                </span>
                <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setPreviewChannel("whatsapp")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      previewChannel === "whatsapp"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Prévia: WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewChannel("email")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      previewChannel === "email"
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Prévia: E-mail
                  </button>
                </div>
              </div>

              {candidates.map((c, idx) => {
                const companiesList =
                  c.companiesAttendedList && c.companiesAttendedList.length > 0
                    ? c.companiesAttendedList
                    : c.companiesAttended
                    ? [c.companiesAttended]
                    : [];

                return (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-300 bg-white shadow-xs overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100 px-4 py-2 text-xs">
                      <span className="font-bold text-slate-700">
                        Candidato #{idx + 1} · {c.name}
                      </span>
                      {renderSingleCopyButtons(c)}
                    </div>

                    {previewChannel === "whatsapp" ? (
                      <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800 p-4 select-all bg-white overflow-x-auto">
                        {formatCandidateWhatsApp(c)}
                      </pre>
                    ) : (
                      <div className="p-4 sm:p-5 bg-white text-[13px] text-slate-900 space-y-3">
                        <div>
                          <div className="text-[15px] font-bold text-slate-900">{c.name}</div>
                          {c.jobTitle && (
                            <div className="text-xs text-slate-500">{c.jobTitle}</div>
                          )}
                        </div>

                        <div>
                          <div className="mb-1.5 border-b border-slate-200 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            Dados Pessoais
                          </div>
                          <div className="space-y-0.5 text-slate-800">
                            <p>
                              <strong className="text-slate-900">Nome completo:</strong> {c.name}
                            </p>
                            <p>
                              <strong className="text-slate-900">CPF:</strong>{" "}
                              <span className="font-mono">{c.cpf}</span>
                            </p>
                            <p>
                              <strong className="text-slate-900">RG:</strong>{" "}
                              <span className="font-mono">{c.rg}</span>
                            </p>
                            <p>
                              <strong className="text-slate-900">Data de nascimento:</strong>{" "}
                              {c.birthDateFormatted}
                            </p>
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5 border-b border-slate-200 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            Contatos
                          </div>
                          <div className="space-y-0.5 text-slate-800">
                            <p>
                              <strong className="text-slate-900">Telefone:</strong> {c.phone}
                            </p>
                            <p>
                              <strong className="text-slate-900">E-mail:</strong> {c.email}
                            </p>
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5 border-b border-slate-200 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            Informações Adicionais
                          </div>
                          <div className="space-y-0.5 text-slate-800">
                            <p>
                              <strong className="text-slate-900">Uniforme:</strong>{" "}
                              {c.uniform.formatted}
                            </p>
                            <p>
                              <strong className="text-slate-900">Possui conta no Itaú?:</strong>{" "}
                              {c.itauAccount}
                            </p>
                            <p>
                              <strong className="text-slate-900">Endereço completo:</strong>{" "}
                              {c.fullAddress}
                            </p>
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5 border-b border-slate-200 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            Parecer
                          </div>
                          <div className="rounded-r-md border-l-3 border-slate-700 bg-slate-50 px-3 py-2.5 leading-relaxed text-slate-800">
                            {c.parecerText}
                          </div>
                        </div>

                        {companiesList.length > 0 && (
                          <div>
                            <div className="mb-1.5 border-b border-slate-200 pb-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                              Principais Clientes / Marcas Atendidas
                            </div>
                            <ul className="list-disc pl-5 space-y-0.5 text-slate-800">
                              {companiesList.map((item, i) => (
                                <li key={`${c.id}-company-${i}`}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* VISUALIZAÇÃO 2: FICHAS VISUAIS CORPORATIVAS */}
          {activeView === "cards" && (
            <div className="grid grid-cols-1 gap-4">
              {candidates.map((c, idx) => {
                const companiesList =
                  c.companiesAttendedList && c.companiesAttendedList.length > 0
                    ? c.companiesAttendedList
                    : [];

                return (
                  <article
                    key={c.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-slate-300 print:border-b print:rounded-none print:shadow-none"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3 mb-4">
                      <div className="flex items-center gap-2.5">
                        <span className="flex size-7 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-white">
                          {idx + 1}
                        </span>
                        <div>
                          <h3 className="text-base font-extrabold uppercase tracking-tight text-slate-900">
                            {c.name}
                          </h3>
                          <p className="text-xs text-slate-500">
                            Nascimento: <strong>{c.birthDateFormatted}</strong>
                          </p>
                        </div>
                      </div>

                      {renderSingleCopyButtons(c, true)}
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 text-xs">
                      {/* Documentos */}
                      <div className="rounded-lg bg-slate-50 p-3 border border-slate-200/80 space-y-1">
                        <p className="font-bold uppercase text-[10px] text-slate-500 tracking-wider">
                          Documentos (Sem Asteriscos)
                        </p>
                        <p className="text-slate-800">
                          CPF: <strong className="font-mono text-slate-900">{c.cpf}</strong>
                        </p>
                        <p className="text-slate-800">
                          RG: <strong className="font-mono text-slate-900">{c.rg}</strong>
                        </p>
                      </div>

                      {/* Contatos */}
                      <div className="rounded-lg bg-slate-50 p-3 border border-slate-200/80 space-y-1">
                        <p className="font-bold uppercase text-[10px] text-slate-500 tracking-wider">
                          Contatos
                        </p>
                        <div className="flex items-center gap-1.5 text-slate-800">
                          <Phone className="size-3 text-slate-400" />
                          <span className="font-semibold">{c.phone}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-slate-700">
                          <Mail className="size-3 text-slate-400" />
                          <span className="truncate">{c.email}</span>
                        </div>
                      </div>

                      {/* Fardamento & Itaú */}
                      <div className="rounded-lg bg-amber-50/70 p-3 border border-amber-200/80 space-y-1">
                        <p className="font-bold uppercase text-[10px] text-amber-900 tracking-wider">
                          Fardamento & Itaú
                        </p>
                        <p className="font-bold text-slate-800">
                          {c.uniform.formatted}
                        </p>
                        <p className="text-slate-700">
                          Conta Itaú?: <strong>{c.itauAccount}</strong>
                        </p>
                      </div>
                    </div>

                    {/* Endereço Completo */}
                    <div className="mt-3 text-xs text-slate-700">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Endereço Completo:
                      </p>
                      <p className="mt-0.5 text-slate-800 font-medium">
                        {c.fullAddress}
                      </p>
                    </div>

                    {/* Parecer */}
                    <div className="mt-3 border-t border-slate-100 pt-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                        Parecer
                      </p>
                      <p className="text-xs leading-relaxed text-slate-800 bg-slate-50 p-3 rounded-lg border border-slate-200/80">
                        {c.parecerText}
                      </p>
                    </div>

                    {/* Principais Clientes / Marcas */}
                    <div className="mt-2.5">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                        Principais Clientes / Marcas Atendidas
                      </p>
                      {companiesList.length > 1 ? (
                        <ul className="list-disc pl-5 space-y-0.5 text-xs text-slate-700 font-medium">
                          {companiesList.map((item, i) => (
                            <li key={`${c.id}-card-company-${i}`}>{item}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-700 font-medium">
                          {c.companiesAttended}
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* VISUALIZAÇÃO 3: TABELA CORPORATIVA */}
          {activeView === "table" && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto shadow-xs">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                    <th className="px-3.5 py-2.5">#</th>
                    <th className="px-3.5 py-2.5">Nome</th>
                    <th className="px-3.5 py-2.5">CPF</th>
                    <th className="px-3.5 py-2.5">RG</th>
                    <th className="px-3.5 py-2.5">Nascimento</th>
                    <th className="px-3.5 py-2.5">Telefone</th>
                    <th className="px-3.5 py-2.5">Uniforme</th>
                    <th className="px-3.5 py-2.5">Conta Itaú?</th>
                    <th className="px-3.5 py-2.5 text-right">Copiar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {candidates.map((c, idx) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-3.5 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-3.5 py-2.5 font-bold text-slate-900 whitespace-nowrap">
                        {c.name}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                        {c.cpf}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                        {c.rg}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                        {c.birthDateFormatted}
                      </td>
                      <td className="px-3.5 py-2.5 font-semibold text-slate-800 whitespace-nowrap">
                        {c.phone}
                      </td>
                      <td className="px-3.5 py-2.5 font-bold text-amber-900 bg-amber-50/40 whitespace-nowrap">
                        {c.uniform.formatted}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                        {c.itauAccount}
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex justify-end">
                          {renderSingleCopyButtons(c, true)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* RODAPÉ DO MODAL */}
        <footer className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs text-slate-500 print:hidden">
          <span>
            {candidates.length} candidato{candidates.length > 1 ? "s" : ""} formatado{candidates.length > 1 ? "s" : ""} para envio.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 transition"
          >
            Fechar
          </button>
        </footer>
      </div>
    </div>
  );
}
