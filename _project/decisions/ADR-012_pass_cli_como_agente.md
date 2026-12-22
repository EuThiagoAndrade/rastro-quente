---
title: "O pass-cli local entra como agente só de leitura, um por computador"
tags:
  - arquitetura
  - seguranca
  - privacidade
author: "Responsável e Antigravity"
module: "governanca, scripts, ci"
last_updated: "2026-12-22"
origin_cycle: "implementacao-direta"
---

# ADR-012: O `pass-cli` local entra como agente só de leitura, um por computador

## Status

Aceito por instrução direta do responsável em 2026-12-22 (implementação direta, fora do rito formal de ciclo `014`), consolidando no `rastro-quente` o mesmo modelo operacional adotado na máquina `dev-casa` em 2026-12-21.

## Contexto

Os segredos locais de desenvolvimento (`RQ_GEMINI_CHAVE`, `MAP_KEY`, `RQ_EXECUTOR_PASSWORD`) ficam no cofre `11 - Dev` do Proton Pass, referenciados por ponteiros `pass://...` em `.env.pass` (ignorado pelo Git e pelo `.vercelignore`) e injetados em memória via `pass-cli run`, sem arquivos `.env` com segredos em texto puro no disco.

Enquanto o `pass-cli` permanece conectado à conta pessoal inteira, qualquer script ou agente de IA no terminal alcança todos os cofres pessoais: a separação ficava apenas como regra escrita. Além disso, como o `rastro-quente` é um repositório GitHub público (MIT, emenda à ADR-003), um vazamento acidental de token do Proton Pass (`pst_...`) ou de arquivo `.env` em um commit tem impacto imediato.

## Decisão

1. **Um agente por computador.** `dev-casa` e `dev-trabalho`, criados com `pass-cli agent`, papel `viewer` (somente leitura) e acesso restrito **apenas ao cofre `11 - Dev`**. Revogar um não afeta o outro. O token vale 3 meses.
2. **Separação de cofres.** No `11 - Dev` entram apenas segredos de desenvolvimento. Ficam fora, em cofre inacessível a qualquer agente: senha de proprietário do banco Supabase, tokens pessoais de CLI, segredos administrativos da Vercel/GitHub/Google Cloud, códigos de 2FA e logins pessoais.
3. **Login manual.** A sessão de agente dura 2 horas. O token `pst_...` fica guardado no cofre pessoal do responsável e é colado manualmente em uma janela do PowerShell fora do aplicativo do agente de IA quando necessário. Não se salva o token em disco nem no cofre do Windows para renovação automática, pois isso o deixaria ao alcance de qualquer processo do usuário.
4. **Motivo obrigatório.** Todo `pass-cli run` leva `PROTON_PASS_AGENT_REASON` (até 300 caracteres, sem segredos, tokens ou dados pessoais), registrado na auditoria do agente. No PowerShell, a variável vai em linha própria e é removida após o uso:

   ```powershell
   $env:PROTON_PASS_AGENT_REASON = "executar prova local"
   pass-cli run --env-file .env.pass -- npm run prova:interpretar
   Remove-Item Env:PROTON_PASS_AGENT_REASON
   ```

   No Git Bash:

   ```bash
   PROTON_PASS_AGENT_REASON="executar prova local" pass-cli run --env-file .env.pass -- npm run prova:interpretar
   ```

5. **Bloqueio de vazamento no `pre-commit` e no CI.** O repositório mantém:
   - `.gitleaks.toml` estendendo as regras padrão com a regra `proton-pass-token` (`pst_[A-Za-z0-9_-]{16,}::[A-Za-z0-9_=+/-]{16,}`);
   - `.githooks/pre-commit` (ativado por `git config core.hooksPath .githooks`) bloqueando `.env*` (exceto `.env.example`), arquivos acima de 2 MB e padrões de segredo incluindo `pst_...`, lendo também texto UTF-16 do PowerShell 5.1 e diffs grandes sem falso negativo de `pipefail`;
   - job `segredos` no `.github/workflows/governance.yml` executando os testes do hook e `gitleaks` em todo o histórico com `info/attributes` + `textconv` para UTF-16, mais autoteste com token fictício em UTF-8 e UTF-16.
6. **Fora do escopo.** Produção na Vercel, Supabase hospedado e CI continuam sem `pass-cli` nem token: as variáveis hospedadas são cadastradas pelo responsável nos painéis dos provedores (seções 11 e 12 de `docs/runbook.md`), e o CI não utiliza segredos reais.

## Consequências

### Positivas

- Nenhum agente de IA ou script no terminal alcança cofres pessoais fora de `11 - Dev`, nem consegue criar, editar ou apagar itens no cofre (`viewer`).
- Cada leitura de segredo por `pass-cli run` deixa rastro auditável com horário e motivo (`pass-cli agent monitor`).
- Tokens `pst_...`, arquivos `.env*` e outros segredos comuns são barrados antes do commit (localmente) e no CI (em todo o histórico), inclusive quando gravados em UTF-16 pelo PowerShell 5.1.
- Scripts locais (`carga.mjs`, `prova-interpretar.mjs`, `prova-real.mjs`, `obter.mjs`) passam a consumir segredos exclusivamente via variáveis de ambiente em memória, eliminando orientações de `.env` e `local/segredos/ex.env` em texto puro.

### Trade-offs

- Durante as 2 horas de sessão ativa, qualquer processo no mesmo usuário do Windows ainda lê todos os itens de `11 - Dev` (inclusive de outros projetos de desenvolvimento): o isolamento do Proton Pass Agent é por cofre, não por item.
- O motivo em `PROTON_PASS_AGENT_REASON` é informado por quem chama: ajuda na auditoria, mas não impede uso indevido durante a sessão aberta.
- O isolamento cobre o `pass-cli`, não outros programas abertos no mesmo usuário (como o aplicativo desktop do Proton Pass desbloqueado).
- Alterar ou rotacionar um segredo passa a ser feito no aplicativo ou no site do Proton Pass pelo responsável.
- Conteúdo comprimido ou codificado (dentro de PDF, imagem, zip ou base64) não é examinado pelo `pre-commit` nem pelo `gitleaks`.

## Alternativas consideradas

- **Manter o `pass-cli` autenticado na conta pessoal:** deixava todos os cofres pessoais acessíveis a qualquer comando no terminal. Rejeitada.
- **Criar um cofre e um agente separados por repositório:** aumenta atrito operacional (troca constante de sessão ou múltiplos diretórios `PROTON_PASS_SESSION_DIR`) sem necessidade atual para segredos apenas de desenvolvimento. Rejeitada por ora pelo responsável em 2026-12-22.
- **Guardar o token `pst_...` no Windows para renovação automática:** exporia o token de 3 meses a qualquer processo do mesmo usuário. Rejeitada.

## Procedimento operacional

Somente o responsável, em uma janela do PowerShell **fora** do aplicativo do agente de IA (que pode ler o terminal embutido). O token `pst_...` nunca vai para arquivo, chat, log nem argumento de linha de comando.

**Computador novo** (com o `pass-cli` ainda na conta pessoal e agentes de IA fechados):

1. `pass-cli agent create dev-trabalho --expiration 3m` — guardar o token no cofre pessoal com a data de vencimento.
2. `pass-cli agent access grant dev-trabalho --vault-name "11 - Dev" --role viewer`
3. `pass-cli logout` e, em seguida, autenticar como agente abaixo.

**Entrar (e entrar de novo a cada 2 horas de uso):**

```powershell
$s = Read-Host "Cole o token" -AsSecureString; $env:PROTON_PASS_PERSONAL_ACCESS_TOKEN = [Net.NetworkCredential]::new('', $s).Password; pass-cli login; Remove-Item Env:PROTON_PASS_PERSONAL_ACCESS_TOKEN; pass-cli info
```

O `pass-cli info` deve mostrar `[Agent] <nome>`, sem e-mail, e `pass-cli vault list` deve listar apenas `11 - Dev` como `Viewer`.

**Renovar antes do vencimento (3 meses).** A renovação abre por alguns minutos uma sessão da conta pessoal, alcançável por processos do mesmo usuário:

1. Feche todos os agentes de IA, editores com agente e tarefas em segundo plano. Só reabra ao fim do passo 5.
2. Abra a sessão pessoal em diretório temporário e liste os agentes:

   ```powershell
   $env:PROTON_PASS_SESSION_DIR = "$HOME\.pass-cli-dono"; New-Item -ItemType Directory -Force $env:PROTON_PASS_SESSION_DIR | Out-Null
   pass-cli login
   pass-cli agent list
   ```

3. Renove **o agente deste computador**, trocando `<nome>` por `dev-casa` ou `dev-trabalho` (o nome errado derruba o outro computador):

   ```powershell
   pass-cli agent renew <nome> --expiration 3m
   ```

4. Guarde o token novo no item desse agente no cofre pessoal, com a nova data de vencimento.
5. Encerre a sessão pessoal e apague o diretório temporário, **mesmo que a renovação tenha falhado ou parado no meio**. O `pass-cli info` deve responder que não há sessão:

   ```powershell
   pass-cli logout --force
   pass-cli info
   Remove-Item -Recurse -Force "$HOME\.pass-cli-dono"
   ```

6. Feche a janela, abra outra e entre com o token novo.

**Auditar:** `pass-cli agent monitor`, na própria sessão do agente.
**Revogar:** `pass-cli agent delete <nome>`, na conta pessoal, seguindo os mesmos cuidados dos passos 1, 2 e 5 da renovação.

## Referências

- `.agent/ai_behavior.md` (seção "Segurança e mudanças externas")
- `.env.example`, `docs/runbook.md`
- `.gitleaks.toml`, `.githooks/pre-commit`, `.github/workflows/governance.yml`, `scripts/seguranca-repo.test.mjs`
- Verificação de `dev-casa` registrada em 2026-12-21 (`vault list` e `share list` restritos a `11 - Dev` como `Viewer`; escrita recusada com `NotAllowed`; auditoria confirmada em `agent monitor`).
