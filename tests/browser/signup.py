"""Cadastro nos roteiros de navegador: a resposta mostra a chave de recuperação uma vez; aqui ela é dispensada."""
LATER = "Agora não (gere outra depois em Configurações)"


def after_signup(page, origin):
    page.get_by_role("link", name=LATER, exact=True).click()
    page.wait_for_url(origin + "/")


def signup(page, origin):
    with page.expect_response(lambda r: r.url == origin + "/register" and r.request.method == "POST") as event:
        page.get_by_role("button", name="Criar workspace", exact=True).click()
    assert event.value.status == 200, f"/register HTTP {event.value.status}"
    after_signup(page, origin)
