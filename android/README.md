# Lembretes no APK

O próximo APK usa `pwabuilder-config.json` com a delegação de notificações ativa. Antes de empacotar, publique o novo ícone do app em `/icon-512.png` e `/icon-192.png`, a versão adaptável em `/icon-maskable-512.png` e a silhueta branca transparente em `/notification-badge.png`. Assine com a mesma chave do APK anterior e confira pacote, certificado e versão antes de atualizar a página de download.

O backend ativa o Web Push quando `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` e `PUSH_VAPID_SUBJECT` estiverem configurados. Use um contato válido no formato `mailto:` em `PUSH_VAPID_SUBJECT`. A chave privada deve ficar no ambiente do backend. Preserve o par de chaves entre releases para manter as inscrições existentes.

O controle fica em **Avisos** no app Android. As tarefas seguem o prazo e a antecedência definidos, e os eventos com horário entram na janela de 30 minutos antes do início. O envio acompanha a frequência da automação existente. Faça o teste final com o novo APK instalado, o aparelho bloqueado e o app fechado.
