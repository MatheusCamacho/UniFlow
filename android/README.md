# Lembretes no APK

## Preparar o APK com notificações nativas

1. Cadastre `com.matheuscamacho.uniflow` como app Android no projeto Firebase do UniFlow e baixe `google-services.json`. No backend, configure `PUSH_FCM_CREDENTIALS_JSON` como variável sensível com a credencial de uma conta de serviço autorizada a enviar pelo Firebase Cloud Messaging HTTP v1 nesse projeto.
2. Gere um projeto Android pelo PWABuilder a partir de `pwabuilder-config.json`. Para essa geração, habilite `includeSourceCode`, desabilite `enableNotifications` para usar o serviço de notificações do APK e incremente `appVersion` e `appVersionCode`.
3. Aplique o código nativo na pasta do projeto gerado com `python android/prepare-native-push.py /caminho/projeto-android /caminho/google-services.json`. Compile a variante release com `./gradlew :app:assembleRelease` a partir do projeto Android. Assine com a chave do APK anterior. Compare pacote, versão e certificado antes de disponibilizar o arquivo.
4. Na versão candidata, abra **Avisos**, use **Ativar neste aparelho** e confirme no aplicativo. Use **Enviar teste agora** e confira o remetente **UniFlow** na central de notificações do Android. Faça também o teste com o app fechado e a tela bloqueada antes de atualizar o download público.

O envio para o navegador usa `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` e `PUSH_VAPID_SUBJECT`. Preserve esse par de chaves entre releases. Ao vincular o APK, o backend desativa a inscrição anterior do navegador informada por aquela sessão.

As tarefas seguem o prazo e a antecedência definidos. Os eventos com horário entram na janela de 30 minutos antes do início. O envio acompanha a frequência da automação existente.
