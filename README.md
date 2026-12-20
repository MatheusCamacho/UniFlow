<p align="center">
  <img src="frontend/public/icon-192.png" width="88" alt="Ícone do UniFlow">
</p>

# UniFlow

Agenda, tarefas e disciplinas para quem estuda. Dá para acompanhar aulas, provas e entregas de mais de uma faculdade, com tudo separado por disciplina.

[**Abrir o UniFlow**](https://uniflow-brown.vercel.app/) · [**Baixar para Android**](https://uniflow-brown.vercel.app/downloads/UniFlow-1.3.1.apk)

## No dia a dia

- **Agenda semanal** com compromissos recorrentes e avisos de conflito de horário.
- **Tarefas** com prazo, prioridade, esforço estimado e histórico de conclusão.
- **Lembretes no Android** no horário marcado ou com antecedência. Ative pelo menu **Avisos** depois de instalar o APK.
- **Calendários externos** por integração com o Google Agenda ou importação de arquivos `.ics`.
- **Histórico e lixeira** para consultar mudanças, restaurar itens e exportar seus dados.

## Desenvolvimento

O site usa React, TypeScript e Vite. A API usa FastAPI com SQLite no ambiente local e PostgreSQL em produção.

Com Python 3.11+ e Node.js 20+, use `./iniciar.sh` no Linux ou macOS, ou `iniciar.bat` no Windows. O inicializador prepara o ambiente local e abre o site em `localhost:5173`.

Depois de iniciar o projeto, rode os testes da API com `cd backend && .venv/bin/python -m pytest` ou compile o site com `cd frontend && npm run build`.
