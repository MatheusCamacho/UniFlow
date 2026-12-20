export function PrivacyPage() {
  return (
    <main className="min-h-screen bg-paper px-4 py-10">
      <article className="panel mx-auto max-w-2xl space-y-5 p-6 sm:p-8">
        <h1 className="page-heading">Privacidade do UniFlow</h1>
        <section className="space-y-2">
          <h2 className="section-heading">Conta e dados acadêmicos</h2>
          <p>O UniFlow salva seu nome, e-mail, fuso horário, disciplinas, tarefas, agenda e configurações de integração para que você possa acessá-los em outros dispositivos. Senhas são armazenadas na forma de hash. Um cookie mantém sua sessão ativa.</p>
        </section>
        <section className="space-y-2">
          <h2 className="section-heading">Acesso com Google e calendário</h2>
          <p>Se você entrar com Google, o UniFlow usa seu identificador Google, nome e e-mail para criar ou localizar sua conta. Entrar com Google não concede acesso ao seu calendário.</p>
          <p>Se você conectar o Google Calendar em Integrações, o UniFlow lê os eventos dos calendários conectados e pode criar, atualizar ou remover os eventos que você sincroniza. Os tokens de acesso e renovação ficam criptografados no banco. Os dados do Google são usados para os recursos do UniFlow que você aciona, sem publicidade ou venda desses dados.</p>
        </section>
        <section className="space-y-2">
          <h2 className="section-heading">Lembretes no Android</h2>
          <p>Quando você ativa os lembretes, o UniFlow guarda de forma criptografada a inscrição do aparelho no serviço de envio. O serviço recebe um aviso genérico e o identificador da notificação. Você pode desativar os lembretes em Avisos ou nas configurações do Android.</p>
        </section>
        <section className="space-y-2">
          <h2 className="section-heading">Controles da sua conta</h2>
          <p>Para interromper a sincronização, desconecte o calendário em Integrações. Você também pode remover o acesso na <a className="text-accent underline" href="https://myaccount.google.com/connections">sua Conta Google</a>. Em Minha conta, você pode alterar suas preferências ou apagar sua conta e os dados dela no UniFlow. Os eventos que já foram enviados ao Google continuam no seu calendário Google.</p>
        </section>
        <a className="button" href="/">Voltar ao UniFlow</a>
      </article>
    </main>
  );
}
