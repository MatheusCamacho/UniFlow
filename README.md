# UniFlow — Personal Academic Management

Aplicativo web instalável (**PWA**) e motor de automação em **Python** para centralizar a rotina acadêmica — disciplinas, tarefas, avaliações, eventos e lembretes — com sincronização bidirecional com o **Google Calendar**, importação automática de calendários **iCalendar (`.ics`)** e alertas automatizados.

---

## 1. Sobre o Projeto e Problema Resolvido

Na rotina universitária, informações críticas ficam fragmentadas entre o ambiente virtual de aprendizagem (LMS), calendários pessoais, grupos de mensagens e anotações soltas. Essa dispersão exige conferência manual diária e aumenta o risco de esquecer entregas ou conflitar horários de avaliações.

O **UniFlow** resolve essa dor centralizando toda a vida acadêmica em um banco relacional (**SQLite** em modo WAL localmente ou **PostgreSQL** em produção) e automatizando o que antes era repetitivo:

- **Sincronização bidirecional com o Google Calendar:** tarefas e eventos criados no UniFlow aparecem automaticamente no Google Calendar, e alterações feitas no Google voltam para o UniFlow de forma incremental (`syncToken`).
- **Importação de calendários acadêmicos (`.ics`):** consome feeds HTTPS ou arquivos `.ics` exportados pela instituição como eventos somente leitura, evitando duplicação por `UID` e respeitando cache HTTP (`ETag` / `If-Modified-Since`).
- **Detecção automática de prazos e alertas:** um worker dedicado avalia prazos críticos (24h antes, 2h antes e tarefas atrasadas), gera notificações sem duplicação na central interna e dispara alertas externos via Webhook (Discord/Telegram).

---

## 2. Arquitetura e Fluxo de Funcionamento

A aplicação separa a interface web (**React + TypeScript**) da API REST (**FastAPI**) e do **Worker de Automação** (**Python + APScheduler**). Essa separação impede que múltiplos workers HTTP executem agendamentos em duplicidade e permite que as automações rodem continuamente em segundo plano.

```mermaid
flowchart LR
    U[Estudante — Desktop / Mobile PWA] <-->|HTTP/HTTPS REST JSON| API[Backend FastAPI]
    API <--> DB[(Banco Relacional — SQLite / PostgreSQL)]

    subgraph Motor de Automação
        W[Worker Python + APScheduler]
    end

    W <--> DB
    W <-->|OAuth 2.0 + REST API v3| GCAL[Google Calendar API]
    W -->|HTTPS + ETag + Anti-SSRF| ICS[Feeds / Arquivos .ics]
    W -->|HTTPS POST JSON| WH[Webhook Discord / Telegram]
```

**Fluxo de dados (Gatilho → Processamento → Saída):**
1. **Gatilho (Trigger):** agendamento periódico via `APScheduler` (Google a cada 5 min, ICS a cada 30 min, prazos a cada 5 min) ou disparo manual pela interface/API.
2. **Processamento:** validação de payload com Pydantic, parsing de JSON (Google) e RFC 5545 (`.ics`), normalização de fusos horários (`America/Sao_Paulo` ↔ UTC), cálculo de hash SHA-256 para detectar alterações e regras condicionais (`if/else`) para evitar duplicações e classificar urgência de prazos.
3. **Saída (Action):** gravação no banco de dados, criação/atualização/remoção na Google Calendar API, geração de notificações deduplicadas, disparo de alertas via Webhook e registro auditável na tabela `sync_runs`.

---

## 3. Tecnologias e APIs Utilizadas

| Camada | Tecnologias / Protocolos | Papel no projeto |
|---|---|---|
| **Motor de Automação** | Python 3.11+, `APScheduler`, `httpx` | Rotinas agendadas, polling incremental e retentativas com backoff exponencial |
| **Backend & API** | `FastAPI`, `Pydantic v2`, `SQLAlchemy 2` | API REST JSON, validação de dados e persistência relacional |
| **Banco de Dados** | `SQLite` (WAL mode, zero config) / `PostgreSQL` | Fonte de verdade para entidades, mappings externos e logs de execução (`sync_runs`) |
| **Integrações de Rede** | Google Calendar API v3 (REST/HTTPS + OAuth 2.0), iCalendar (`.ics` / `icalendar`), Webhook HTTPS (Discord/Telegram) | Sincronização bidirecional, importação acadêmica somente leitura e envio de alertas |
| **Segurança** | `argon2-cffi`, `cryptography` (Fernet), cookies `HttpOnly` + CSRF, `.env` | Hash de senhas, criptografia de tokens OAuth/URLs ICS em repouso e proteção anti-SSRF |
| **Frontend (PWA)** | React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons | Interface editorial minimalista responsiva para desktop e celular |
| **Testes** | `pytest` | Testes automatizados de segurança, anti-SSRF, idempotência ICS, deduplicação e resiliência |

---

## 4. Pré-requisitos e Como Executar

### Pré-requisitos
- **Python 3.11+** ([python.org](https://www.python.org/downloads/))
- **Node.js 18+** ([nodejs.org](https://nodejs.org/))
- *(Sem necessidade de Docker ou instalação manual de banco de dados.)*

### Execução rápida (1 comando)

1. **Clone ou extraia o repositório:**
   ```bash
   git clone https://github.com/SEU_USUARIO/uniflow.git
   cd uniflow
   ```

2. **Inicie tudo automaticamente:**
   - **Windows:** dê dois cliques em `iniciar.bat` (ou rode `python start.py` no terminal)
   - **Linux / macOS:** rode `./iniciar.sh` (ou `python3 start.py`)

   Na primeira execução, o inicializador cria automaticamente `backend/.env` com chaves seguras, monta o ambiente virtual `.venv`, instala as dependências Python e Node, cria o banco `backend/uniflow.db` com dados acadêmicos de demonstração e abre o navegador.

3. **Acesse a aplicação:**
   - **Frontend (PWA):** http://localhost:5173
   - **Documentação interativa da API (Swagger):** http://localhost:8000/docs
   - **Login inicial:** `estudante@uniflow.local` / **Senha:** `uniflow123`

4. ***(Opcional)* Ativar Google Calendar e Webhook de alertas:**
   Abra **Integrações → Google Calendar → Configurar o Google Calendar**. O guia mostra o endereço de redirecionamento para copiar. Para alertas externos da conta inicial, configure `ALERT_WEBHOOK_URL` em `backend/.env` e reinicie o app.

5. **Executar os testes automatizados:**
   ```bash
   cd backend
   # Windows: .venv\Scripts\pytest -v
   # Linux/macOS: .venv/bin/pytest -v
   ```

---

### Google Calendar para uso pessoal ou convidados

- **Uma conta Google.** Num projeto novo, o Google oferece o [modo Pessoal](https://support.google.com/cloud/answer/15544987). Só a conta Google criadora pode conectar o app. Esse modo dispensa verificação OAuth e não tem a expiração de sete dias do Testing. Um projeto externo existente não pode ser convertido em Pessoal.
- **Convidados na mesma instalação.** Um cliente OAuth do tipo **Aplicativo da Web** é compartilhado pela instalação. Cada convidado entra em uma conta própria do UniFlow e autoriza o próprio Google. Em **Externo → Testing**, adicione os e-mails Google dos convidados em **Usuários de teste**. Para acesso ao Calendar, a autorização de teste expira após sete dias. A publicação aberta é uma etapa separada e pode exigir a verificação de escopos. [Público do aplicativo](https://support.google.com/cloud/answer/15549945) · [Verificação de escopos sensíveis](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
- **Sem cobrança.** Mantenha a Calendar API na modalidade **Standard**. [Cotas e modalidades da Calendar API](https://developers.google.com/workspace/calendar/api/guides/quotas)

Habilite a Google Calendar API no projeto e registre o endereço exato mostrado pelo UniFlow. No ambiente local padrão, é `http://localhost:8000/api/v1/integrations/google/callback`. Baixe o JSON do cliente e salve em `backend/google-oauth-client.json`, com `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` vazios no `backend/.env`. Se os dois valores estiverem preenchidos no `.env`, eles têm prioridade. Reinicie o app e clique em **Conectar Google**. Guarde o arquivo JSON apenas no servidor local. [OAuth para aplicações web](https://developers.google.com/identity/protocols/oauth2/web-server)

Cada pessoa pode criar uma conta pela tela inicial com e-mail e senha, ou usar **Continuar com Google** quando o OAuth estiver configurado. Em **Minha conta**, é possível alterar o nome e o fuso horário. A conexão com o Google Calendar é feita uma vez por usuário em **Integrações** e o UniFlow guarda a autorização para continuar sincronizando em segundo plano.

### Hospedar no Vercel Hobby com Neon Free

Importe o repositório como um projeto **Services** na Vercel, com a raiz na pasta que contém `vercel.json`. Crie um banco Neon Free exclusivo para o UniFlow e use a URL Postgres **direta**. As automações usam bloqueios por sessão do Postgres. [Vercel Services](https://vercel.com/docs/services) · [Neon Free](https://neon.com/docs/introduction/plans)

Cadastre as variáveis no ambiente **Production** do projeto e use um banco separado para testar ambientes de preview.

| Variável | Valor |
| --- | --- |
| `APP_ENV` | `production` |
| `DATABASE_URL` | URL Postgres direta do Neon, com SSL |
| `FRONTEND_ORIGIN` | URL HTTPS do projeto, sem barra final |
| `TOKEN_ENCRYPTION_KEY` | A chave Fernet da instalação local para preservar tokens e feeds privados já gravados |
| `CRON_SECRET` | Segredo aleatório para o agendamento da Vercel |
| `GOOGLE_REDIRECT_URI` | URL do projeto seguida de `/api/v1/integrations/google/callback` |
| `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` | Credenciais do Google Calendar, quando habilitado |
| `GOOGLE_OAUTH_ENABLED` | `false` enquanto o redirecionamento público estiver pendente no Google Cloud |
| `ADMIN_EMAIL` | E-mail da conta inicial existente, caso tenha sido personalizado |

Para levar uma instalação local existente ao Neon, faça um backup consistente do SQLite e rode a migração para um banco de destino vazio. O script pede a URL do Postgres sem exibir a entrada. Uma conta que ainda usa a senha de demonstração recebe uma nova senha para a versão online. As sessões locais ficam no SQLite e você entra novamente na versão online.

```bash
backend/.venv/bin/python -m pip install -r backend/requirements.txt
backend/.venv/bin/python backend/scripts/migrate_sqlite.py /caminho/backup-uniflow.db
```

Depois de publicar, confira o login e a agenda e acione uma execução de teste de **uniflow-automation** pelo painel de agendamentos. [Vercel Schedules](https://vercel.com/docs/schedules)

Para habilitar o Google na instalação pública, cadastre no cliente Web o endereço HTTPS exato de `GOOGLE_REDIRECT_URI`. Configure o público externo e habilite a Google Calendar API. Use a página `/privacidade` na configuração do aplicativo. Antes de liberar o escopo `https://www.googleapis.com/auth/calendar.events` para uso público, conclua a verificação de escopos sensíveis do Google. [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Verificação de escopos sensíveis](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)

Com o endereço de produção definido, use o manifesto público em `/manifest.webmanifest` como entrada do Bubblewrap. Guarde a chave de assinatura fora do repositório e sirva em `/.well-known/assetlinks.json` o vínculo do pacote e do certificado usado no APK. [Guia de empacotamento Android](https://developer.chrome.com/docs/android/trusted-web-activity/quick-start)

Para publicar uma atualização do APK, mantenha o ID do pacote e a chave de assinatura, aumente o `versionCode` e escolha um `versionName` maior. Coloque o arquivo em `frontend/public/downloads/UniFlow-<versionName>.apk` e atualize o campo `version` em `frontend/public/downloads/android-release.json` no mesmo deploy. O aviso usa a versão que o Chrome informa sobre o APK instalado. [Atualizações de apps no Android](https://developer.android.com/google/play/app-updates)

## 5. Demonstração (Resultados)

> *Adicione aqui capturas de tela reais ou um GIF curto antes da entrega final.*

Sugestão de evidências para anexar nesta seção:
- **Dashboard do UniFlow:** visão "O que preciso fazer hoje?" com tarefas, prazos e status da sincronização.
- **Google Calendar sincronizado:** tarefa criada no UniFlow refletida automaticamente no Google Calendar e atualizada de volta após edição remota.
- **Importação ICS:** upload do arquivo `sample_academic_calendar.ics` gerando eventos somente leitura sem duplicatas.
- **Resiliência e Logs (`sync_runs`):** registro de execução bem-sucedida e captura controlada de erro HTTP 503 via botão **Simular falha (Demo)**.

Exemplo de saída real de uma execução registrada em `GET /api/v1/integrations/sync-runs`:

```json
{
  "id": "8cbfeb59-215c-4bf1-b13f-2ecb20c5cf7f",
  "provider": "google",
  "trigger": "manual",
  "status": "completed",
  "items_created": 2,
  "items_updated": 1,
  "items_deleted": 0,
  "items_unchanged": 14,
  "error_summary": null
}
```

---

## 6. Melhorias Futuras (Roadmap)

1. **Resolução visual de conflitos bidirecionais:** tela dedicada exibindo diff campo a campo quando um mesmo evento é editado simultaneamente no UniFlow e no Google Calendar.
2. **Fila de mutações offline via IndexedDB:** permitir criar e concluir tarefas mesmo sem conexão no celular, reconciliando automaticamente ao retornar online.
3. **Importação assistida de cronogramas em PDF:** extração estruturada de datas de provas e entregas a partir do plano de ensino da disciplina com revisão manual antes do cadastro.
