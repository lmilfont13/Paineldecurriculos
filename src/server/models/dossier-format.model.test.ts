import { describe, expect, it } from "vitest";

import {
  buildDossierParecer,
  formatAllCandidatesEmailPlain,
  formatAllCandidatesWhatsApp,
  formatCandidateEmailHtml,
  formatCandidateEmailPlain,
  formatCandidateWhatsApp,
  reconcileParecerWithRealAge,
  type DossierFormattableCandidate,
} from "@/server/models/dossier-format.model";

const sampleCandidate: DossierFormattableCandidate = {
  id: "app-1",
  name: "Jefferson Kilder Soares Evangelista",
  cpf: "07930408337",
  rg: "20085952260",
  birthDateFormatted: "21/06/1998 (28 anos)",
  phone: "(85) 99687-9212",
  email: "jeffersonkilder6170@gmail.com",
  uniform: { formatted: "Bota 42 · Calça 50 · Blusa GG" },
  itauAccount: "Não (Possui Caixa econômica)",
  fullAddress: "Rua Renato Câmara, 491 - Casa - Prefeito José Walter, Fortaleza/CE - CEP 60751-195",
  parecerText:
    "Solteiro(a) | O candidato possui experiência comprovada e recorrente como promotor de vendas em diversas empresas, atendendo ao critério essencial da vaga. A idade (28 anos) e a disponibilidade implícita no histórico de trabalho contínuo satisfazem os requisitos demográficos e de prontidão. Possui CNH categoria AB. Possui veículo próprio.",
  companiesAttended:
    "Itambé (4 meses), Nova Zelândia Industria de Lácteos e Comércio de Alimentos LTDA (1 ano e 1 mês) e Fortal Empreendimentos (1 ano)",
  companiesAttendedList: [
    "Itambé (4 meses)",
    "Nova Zelândia Industria de Lácteos e Comércio de Alimentos LTDA (1 ano e 1 mês)",
    "Fortal Empreendimentos (1 ano)",
  ],
  jobTitle: "Promotor(a) Merchan Ferista",
};

describe("reconcileParecerWithRealAge", () => {
  it("corrige 'A idade (27 anos)' do caso Jefferson Kilder para 28 anos", () => {
    const raw =
      "O candidato possui experiência comprovada. A idade (27 anos) e a disponibilidade implícita satisfazem os requisitos.";
    expect(reconcileParecerWithRealAge(raw, 28)).toBe(
      "O candidato possui experiência comprovada. A idade (28 anos) e a disponibilidade implícita satisfazem os requisitos."
    );
  });

  it("atualiza outros padrões explícitos de idade do candidato", () => {
    expect(reconcileParecerWithRealAge("Idade de 27 anos e boa comunicação.", 28)).toBe(
      "Idade de 28 anos e boa comunicação."
    );
    expect(reconcileParecerWithRealAge("Idade: 27 anos.", 28)).toBe("Idade: 28 anos.");
    expect(reconcileParecerWithRealAge("Profissional com 27 anos de idade.", 28)).toBe(
      "Profissional com 28 anos de idade."
    );
    expect(reconcileParecerWithRealAge("O candidato tem 27 anos e CNH AB.", 28)).toBe(
      "O candidato tem 28 anos e CNH AB."
    );
  });

  it("preserva tempos de experiência, permanência e durações de empresa", () => {
    const raw =
      "Atuou por 5 anos e 6 meses na empresa X, 1 ano e 4 meses na Y, 3 anos de experiência em vendas, há 2 anos no mercado e com 10 anos de mercado. A idade (27 anos) atende ao perfil.";
    expect(reconcileParecerWithRealAge(raw, 28)).toBe(
      "Atuou por 5 anos e 6 meses na empresa X, 1 ano e 4 meses na Y, 3 anos de experiência em vendas, há 2 anos no mercado e com 10 anos de mercado. A idade (28 anos) atende ao perfil."
    );
  });

  it("não altera quando 'com X anos' estiver distante da idade real", () => {
    const raw = "Candidato com 12 anos no setor de alimentos.";
    expect(reconcileParecerWithRealAge(raw, 28)).toBe(raw);
  });

  it("mantém texto original quando realAge for null", () => {
    const raw = "A idade (27 anos) atende.";
    expect(reconcileParecerWithRealAge(raw, null)).toBe(raw);
  });
});

describe("buildDossierParecer", () => {
  it("reconcilia idade e evita pontos duplos", () => {
    const out = buildDossierParecer({
      familyInfo: "Solteiro(a)",
      baseSummary: "A idade (27 anos) atende aos requisitos..",
      cnhInfo: "Possui CNH categoria AB.",
      vehicleInfo: "Possui veículo próprio",
      realAge: 28,
    });
    expect(out).toBe(
      "Solteiro(a) | A idade (28 anos) atende aos requisitos. Possui CNH categoria AB. Possui veículo próprio."
    );
  });
});

describe("formatadores de dossiê", () => {
  it("formatCandidateWhatsApp usa *negrito* nativo, seções espaçadas e empresas em linhas com •", () => {
    const out = formatCandidateWhatsApp(sampleCandidate);
    expect(out).toContain("*DADOS PESSOAIS*");
    expect(out).toContain("*CONTATOS*");
    expect(out).toContain("*INFORMAÇÕES ADICIONAIS*");
    expect(out).toContain("*PARECER*");
    expect(out).toContain("*PRINCIPAIS CLIENTES / MARCAS ATENDIDAS*");
    expect(out).toContain("• CPF: 07930408337");
    expect(out).toContain("• RG: 20085952260");
    expect(out).toContain("• Itambé (4 meses)\n• Nova Zelândia");
    expect(out).toContain("\n\n*CONTATOS*\n");
  });

  it("formatAllCandidatesWhatsApp adiciona cabeçalho quando há mais de 1 candidato", () => {
    const out = formatAllCandidatesWhatsApp(
      [sampleCandidate, { ...sampleCandidate, id: "app-2", name: "Outro Candidato" }],
      "Promotor"
    );
    expect(out).toContain("*APRESENTAÇÃO DE CANDIDATOS*");
    expect(out).toContain("Vaga: Promotor");
    expect(out).toContain("━━━━━━━━━━━━━━━━━━━━━━");
  });

  it("formatCandidateEmailPlain não usa asteriscos nos títulos e lista marcas com -", () => {
    const out = formatCandidateEmailPlain(sampleCandidate);
    expect(out).not.toContain("*DADOS PESSOAIS*");
    expect(out).toContain("DADOS PESSOAIS\n");
    expect(out).toContain("- Itambé (4 meses)\n- Nova Zelândia");
    const multi = formatAllCandidatesEmailPlain(
      [sampleCandidate, { ...sampleCandidate, id: "app-2", name: "Outro" }],
      "Promotor"
    );
    expect(multi).toContain("APRESENTAÇÃO DE CANDIDATOS");
  });

  it("formatCandidateEmailHtml escapa HTML malicioso e gera lista <ul><li>", () => {
    const out = formatCandidateEmailHtml({
      ...sampleCandidate,
      name: "<script>alert('x')</script>",
      companiesAttendedList: ["Marca <A> (1 ano)", "Marca B (6 meses)"],
    });
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(out).toContain("<ul ");
    expect(out).toContain("<li ");
    expect(out).toContain("Marca &lt;A&gt; (1 ano)");
  });
});
