# Lembretes no APK

## Preparar o APK com notificações nativas

1. Cadastre `com.matheuscamacho.uniflow` como app Android no projeto Firebase do UniFlow e baixe `google-services.json`. No backend, configure `PUSH_FCM_CREDENTIALS_JSON` como variável sensível com a credencial de uma conta de serviço autorizada a enviar pelo Firebase Cloud Messaging HTTP v1 nesse projeto.
2. Gere um projeto Android pelo PWABuilder a partir de `pwabuilder-config.json`. Para essa geração, habilite `includeSourceCode`, desabilite `enableNotifications` para usar o serviço de notificações do APK e incremente `appVersion` e `appVersionCode`.
3. Aplique o código nativo na pasta do projeto gerado com `python android/prepare-native-push.py /caminho/projeto-android /caminho/google-services.json`. Compile a variante release com `./gradlew :app:assembleRelease` a partir do projeto Android. Assine com a chave do APK anterior. Compare pacote, versão e certificado antes de disponibilizar o arquivo.
4. Em uma instalação limpa no Android 13 ou posterior, abra o APK e confirme que o sistema pede permissão para notificações. Teste permitir e recusar em instalações separadas. Nos dois casos, o app deve abrir e seguir sem repetir o pedido nas próximas aberturas.
5. Com a permissão concedida, entre na conta, abra **Avisos**, selecione **Ativar neste aparelho** e confirme no aplicativo. Use **Enviar teste agora** e confira o remetente **UniFlow** na central de notificações do Android. Faça também o teste com o app fechado e a tela bloqueada antes de atualizar o download público.

O envio para o navegador usa `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` e `PUSH_VAPID_SUBJECT`. Preserve esse par de chaves entre releases. Ao vincular o APK, o backend desativa a inscrição anterior do navegador informada por aquela sessão.

Tarefas com prazo e eventos com horário usam a antecedência selecionada no formulário. A opção de avisar no horário libera o lembrete a partir do início do evento ou do prazo. O servidor envia na primeira verificação que encontrar o lembrete vencido, conforme a frequência da automação.

Antes de liberar um APK com mudanças nos lembretes, teste um compromisso no horário e uma tarefa com antecedência. Feche o app, bloqueie a tela e confira o remetente. Com a sessão ativa, toque em cada aviso e confira se o UniFlow abre o item correspondente. Repita depois de remarcar um compromisso e cancelar uma tarefa para verificar os horários antigos.
