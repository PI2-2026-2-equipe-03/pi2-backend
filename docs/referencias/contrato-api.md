# Contrato da API

## Mapeamento entre Rotas e Requisitos Funcionais

A tabela abaixo relaciona os endpoints definidos no contrato da API com os requisitos funcionais atendidos por cada rota.

| Método | Endpoint | Requisito Funcional | Descrição |
|---|---|---|---|
| POST | `/auth/register` | RF-01 | Cadastro de usuário |
| POST | `/auth/login` | RF-02 | Login de usuário |
| GET | `/me` | RF-02 | Usuário autenticado e seu perfil |
| GET | `/admin/metrics` | RF-03 | Métricas para o administrador |
| GET | `/manager/metrics` | RF-04 | Métricas para o cliente/gestor |
| POST | `/replays` | RF-05 / RF-09 | Grava o replay e associa quadra, data e horário |
| GET | `/replays/{id}/download` | RF-06 | Download de vídeo |
| GET / POST | `/sponsors` | RF-07 | Listagem e cadastro de patrocinadores (só gestor: administrador e usuário recebem `403`) |
| GET / PATCH / DELETE | `/sponsors/{id}` | RF-07 | Consulta, edição e exclusão de patrocinador (só o gestor dono) |
| DELETE | `/replays/{id}` | RF-10 | Exclusão manual de vídeos |
| POST | `/auth/forgot-password` | RF-11 | Solicitação de recuperação de senha |
| POST | `/manager-requests` | RF-12 | Solicitação de cadastro como gestor de quadra |
| POST | `/arenas/{id}/agent-token` | — | Geração do token do agente da arena (administrador) |
| DELETE | `/arenas/{id}/agent-token` | — | Revogação do token do agente da arena (administrador) |
| GET | `/arenas/agent-tokens` | — | Arenas com o status do token do agente (administrador) |
| GET / PUT / DELETE | `/cameras/{id}/composition` | — | Composição do replay por câmera: proporção, recorte, posição do vídeo e arte de fundo (gestor dono da arena) |
| PUT | `/cameras/{id}/frame` | — | Frame de referência enviado manualmente para o editor de composição (gestor dono da arena) |

Observação: o RF-08 define a exclusão automática dos vídeos após 7 dias. Como esse comportamento é executado internamente pelo sistema, ele não foi representado como um endpoint público específico neste contrato.

## Visão geral

Este documento descreve o contrato da API do sistema de replays esportivos, com base nos requisitos funcionais definidos para o projeto.

A API utiliza JSON para envio e recebimento de dados, exceto em rotas relacionadas ao download de vídeos.

Base sugerida da API:

```text
/api
```

Para rotas protegidas, o cliente deve enviar o token de autenticação no cabeçalho:

```text
Authorization: Bearer <token>
```

Os exemplos abaixo representam uma proposta de contrato para implementação do sistema. Alguns detalhes técnicos, como uso de JWT, identificadores numéricos e nomes exatos dos campos, são decisões de projeto.

## 1. Cadastrar usuário

### POST /auth/register

Cadastra um novo usuário no sistema. Após o cadastro, envia o e-mail de boas-vindas; uma falha no envio não altera a resposta.

### Entrada

```json
{
  "name": "João da Silva",
  "email": "joao@email.com",
  "phone": "85999999999",
  "password": "senha123"
}
```

### Saída de sucesso

Status: `201 Created`

```json
{
  "id": 1,
  "name": "João da Silva",
  "email": "joao@email.com",
  "phone": "85999999999",
  "role": "USER",
  "createdAt": "2026-09-24T14:00:00Z"
}
```

### Possíveis erros

Status: `400 Bad Request`

```json
{
  "error": "Todos os campos obrigatórios devem ser preenchidos."
}
```

Status: `409 Conflict`

```json
{
  "error": "Já existe uma conta associada a este e-mail."
}
```

## 2. Login do usuário

### POST /auth/login

Autentica um usuário cadastrado no sistema.

### Entrada

```json
{
  "email": "joao@email.com",
  "password": "senha123"
}
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "token": "token-de-autenticacao",
  "expiresIn": 1800,
  "user": {
    "id": 1,
    "name": "João da Silva",
    "email": "joao@email.com",
    "role": "USER"
  }
}
```

O campo `expiresIn` representa o tempo de sessão em segundos. Neste contrato foi adotado o valor de 1800 segundos, equivalente a 30 minutos.

### Possíveis erros

Status: `401 Unauthorized`

```json
{
  "error": "E-mail ou senha inválidos."
}
```

Status: `429 Too Many Requests`

```json
{
  "error": "Número máximo de tentativas de login excedido.",
  "retryAfter": 300
}
```

### GET /me

Retorna o usuário da sessão atual e seu perfil de acesso. O frontend usa o perfil apenas para adaptar a interface; a autorização continua sendo feita em cada rota.

### Saída de sucesso

Status: `200 OK`

```json
{
  "data": {
    "id": "uuid",
    "name": "João da Silva",
    "email": "joao@email.com",
    "role": "USR"
  }
}
```

O campo `role` assume os valores `ADM`, `CLI` ou `USR`.

### Possíveis erros

Status: `401 Unauthorized`: sessão ausente, inválida ou expirada.

Status: `403 Forbidden`: cadastro do usuário incompleto.

### DELETE /me

Encerra a conta do usuário autenticado. Exige uma sessão válida e a confirmação da senha atual.

**Autenticação:** `Authorization: Bearer <token>`.

### Entrada

```json
{
  "password": "senha-atual"
}
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "message": "Conta encerrada com sucesso"
}
```

### Possíveis erros

- `400 Bad Request`: senha ausente ou entrada inválida.
- `401 Unauthorized`: sessão ausente, inválida ou expirada.
- `403 Forbidden`: senha incorreta ou perfil do usuário não encontrado.
- `409 Conflict`: gestor ainda possui arenas vinculadas ou usuário é o último administrador.
- `429 Too Many Requests`: conta temporariamente bloqueada por tentativas inválidas.

O encerramento revoga o acesso e as sessões, remove os vínculos de perfil administrativo ou de gestor e anonimiza os dados básicos do usuário. Gestores devem remover suas arenas antes do encerramento; o último administrador não pode encerrar a própria conta.

Após a conclusão da operação, a API envia `accountClosedEmail` por meio de `notify()`. Falhas no envio são registradas em log e não desfazem o encerramento.

## 3. Solicitar recuperação de senha

### POST /auth/forgot-password

Solicita o envio de um e-mail para redefinição de senha.

### Entrada

```json
{
  "email": "joao@email.com"
}
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "message": "Se o e-mail estiver cadastrado, uma mensagem de recuperação será enviada."
}
```

A resposta é mantida genérica para não informar publicamente se determinado e-mail existe no sistema.

O e-mail traz o link `{BETTER_AUTH_URL}/reset-password?token=<token>`, válido por 10 minutos e de uso único (RN-07). O token nunca é devolvido pela API.

### Possíveis erros

Status: `503 Service Unavailable`

- Serviço de e-mail não configurado (`SMTP_*` e `EMAIL_FROM` ausentes): `"O serviço de recuperação de senha não está configurado"`.
- Falha no envio do e-mail: `"Não foi possível enviar o e-mail de recuperação. Tente novamente mais tarde"`. Nesse caso, o código gerado é descartado e não fica válido.

## 4. Redefinir senha

### POST /auth/reset-password

Atualiza a senha do usuário a partir do token enviado no processo de recuperação.

Após redefinir a senha, envia ao titular o aviso de senha alterada. O aviso só sai no caminho de sucesso, e uma falha no envio não altera a resposta.

### Entrada

```json
{
  "token": "token-de-recuperacao",
  "password": "novaSenha123",
  "passwordConfirmation": "novaSenha123"
}
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "message": "Senha redefinida com sucesso."
}
```

### Possíveis erros

Status: `400 Bad Request`

```json
{
  "error": "As senhas informadas não coincidem."
}
```

Status: `401 Unauthorized`

```json
{
  "error": "Token de recuperação inválido ou expirado."
}
```

## 5. Listar replays

### GET /replays

Retorna os replays disponíveis para consulta.

A rota pode receber filtros por cidade, quadra, data e horário.

### Exemplo de requisição

```text
GET /replays?city=Fortaleza&courtId=3&date=2026-09-24
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "replays": [
    {
      "id": 42,
      "court": {
        "id": 3,
        "name": "Quadra 01"
      },
      "city": "Fortaleza",
      "recordedAt": "2026-09-24T18:30:00Z",
      "duration": 30,
      "thumbnailUrl": "https://...",
      "expiresAt": "2026-10-01T18:30:00Z"
    }
  ]
}
```

`thumbnailUrl` (também presente em `GET /replays/{id}`) é uma URL temporária da miniatura (JPG), com a mesma validade da URL do vídeo. É `null` para vídeos com URL externa. Como o envio da miniatura pelo agente não é obrigatório, a URL pode responder `404`: o cliente deve ter uma alternativa visual.

## 6. Consultar replay específico

### GET /replays/{id}

Retorna os dados de um replay específico.

### Entrada

O identificador do replay é enviado pela URL.

```text
GET /replays/42
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "id": 42,
  "court": {
    "id": 3,
    "name": "Quadra 01"
  },
  "city": "Fortaleza",
  "recordedAt": "2026-09-24T18:30:00Z",
  "duration": 30,
  "videoUrl": "/replays/42/stream",
  "thumbnailUrl": "https://...",
  "expiresAt": "2026-10-01T18:30:00Z"
}
```

### Possíveis erros

Status: `404 Not Found`

```json
{
  "error": "Replay não encontrado."
}
```

## 7. Registrar novo replay

### POST /replays

Registra um replay após o acionamento do botão da quadra.

O sistema deve armazenar os últimos 30 segundos gravados e associar o replay à quadra, data e horário da solicitação.

### Entrada

```json
{
  "courtId": 3
}
```

### Saída de sucesso

Status: `201 Created`

```json
{
  "id": 42,
  "courtId": 3,
  "recordedAt": "2026-09-24T18:30:00Z",
  "duration": 30,
  "status": "AVAILABLE",
  "expiresAt": "2026-10-01T18:30:00Z"
}
```

### Possíveis erros

Status: `404 Not Found`

```json
{
  "error": "Quadra não encontrada."
}
```

Status: `500 Internal Server Error`

```json
{
  "error": "Não foi possível armazenar o replay.",
  "status": "PENDING"
}
```

## 8. Baixar replay

### GET /replays/{id}/download

Realiza o download do vídeo correspondente ao replay em formato MP4.

### Entrada

O identificador do replay é enviado pela URL.

```text
GET /replays/42/download
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "fileName": "replay-42.mp4",
  "format": "MP4",
  "downloadUrl": "/files/replay-42.mp4"
}
```

Na implementação final, a rota também poderá retornar diretamente o arquivo de vídeo em vez de uma resposta JSON.

### Possíveis erros

Status: `404 Not Found`

```json
{
  "error": "Vídeo não encontrado ou não está mais disponível."
}
```

## 9. Excluir replay

### DELETE /replays/{id}

Exclui manualmente um replay.

Essa operação deve ser permitida apenas para o gestor responsável pela quadra ou para um administrador.

### Entrada

O identificador do replay é enviado pela URL.

```text
DELETE /replays/42
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "message": "Replay excluído com sucesso."
}
```

### Possíveis erros

Status: `403 Forbidden`

```json
{
  "error": "Usuário sem permissão para excluir este replay."
}
```

Status: `404 Not Found`

```json
{
  "error": "Replay não encontrado."
}
```

## 10. Cadastrar patrocinador

### POST /sponsors

Cadastra um novo patrocinador e permite associá-lo a uma ou mais quadras do gestor.

### Entrada

```json
{
  "name": "Empresa Exemplo",
  "imageUrl": "/uploads/patrocinador.png",
  "duration": 10,
  "scale": 0.75,
  "value": 500.0,
  "courtIds": [3, 4]
}
```

`scale` é opcional: fração do tamanho máximo que a logo ocupa no replay, de `0` (exclusivo) a `1`, com até duas casas decimais. O agente encaixa a logo na caixa máxima sem distorcer e aplica a escala. Sem o campo, vale `1`. Valor fora do intervalo retorna `400`. O mesmo campo vale no `PATCH /sponsors/{id}` e volta em todas as respostas de patrocinador.

### Saída de sucesso

Status: `201 Created`

```json
{
  "id": 8,
  "name": "Empresa Exemplo",
  "imageUrl": "/uploads/patrocinador.png",
  "duration": 10,
  "scale": 0.75,
  "value": 500.0,
  "courtIds": [3, 4]
}
```

### Possíveis erros

Status: `409 Conflict`

```json
{
  "error": "Patrocinador já cadastrado."
}
```

Status: `400 Bad Request`

```json
{
  "error": "Não foi possível adicionar novos patrocinadores às quadras selecionadas."
}
```

## 11. Consultar métricas do administrador

### GET /admin/metrics

Retorna dados gerais para o dashboard do administrador.

### Entrada

Não possui payload.

### Saída de sucesso

Status: `200 OK`

```json
{
  "activeUsers": 125,
  "totalCourts": 18,
  "totalReplays": 842,
  "mostAccessedCourts": [
    {
      "courtId": 3,
      "name": "Quadra 01",
      "accesses": 320
    },
    {
      "courtId": 5,
      "name": "Arena Central",
      "accesses": 275
    }
  ]
}
```

## 12. Consultar métricas do gestor

### GET /manager/metrics

Retorna métricas relacionadas às quadras do gestor autenticado.

### Entrada

Não possui payload.

### Saída de sucesso

Status: `200 OK`

```json
{
  "totalReplays": 186,
  "totalSponsors": 5,
  "peakHours": [
    {
      "hour": "19:00",
      "accesses": 72
    },
    {
      "hour": "20:00",
      "accesses": 61
    }
  ],
  "courts": [
    {
      "id": 3,
      "name": "Quadra 01",
      "replays": 120
    },
    {
      "id": 4,
      "name": "Quadra 02",
      "replays": 66
    }
  ]
}
```

## 13. Solicitar cadastro como gestor de quadra

### POST /manager-requests

Permite que um usuário cadastrado solicite a alteração de seu perfil para gestor de quadra.

### Entrada

```json
{
  "cpf": "12345678900",
  "cnpj": "12345678000199",
  "companyName": "Arena Exemplo LTDA",
  "courtQuantity": 2,
  "address": {
    "street": "Rua Principal, 100",
    "neighborhood": "Centro",
    "zipCode": "60000000",
    "city": "Fortaleza",
    "state": "CE"
  }
}
```

### Saída de sucesso

Status: `201 Created`

```json
{
  "id": 15,
  "userId": 1,
  "status": "PENDING",
  "message": "Solicitação enviada. Aguarde a análise dos administradores."
}
```

### Possíveis erros

Status: `400 Bad Request`

```json
{
  "error": "CPF ou CNPJ inválido."
}
```

Status: `409 Conflict`

```json
{
  "error": "Já existe uma solicitação pendente para este usuário."
}
```

## 14. Analisar solicitação de gestor

### PATCH /manager-requests/{id}

Permite que um administrador aprove ou reprove uma solicitação de cadastro como gestor de quadra.

### Entrada

```json
{
  "status": "APPROVED"
}
```

Também pode ser enviado:

```json
{
  "status": "REJECTED"
}
```

### Saída de sucesso

Status: `200 OK`

```json
{
  "id": 15,
  "userId": 1,
  "status": "APPROVED",
  "message": "Solicitação atualizada com sucesso."
}
```

Ao aprovar (`APPROVED`), o solicitante recebe um e-mail de confirmação, enviado depois que a aprovação é gravada. Uma falha no envio, ou o serviço de e-mail não configurado, **não** altera a resposta nem desfaz a aprovação: a falha só é registrada no log. A recusa (`REJECTED`) envia o aviso de recusa, com as mesmas regras. Como uma solicitação só pode ser analisada uma vez (`409` nas tentativas seguintes), cada análise gera no máximo um e-mail.

### Possíveis erros

Status: `403 Forbidden`

```json
{
  "error": "Apenas administradores podem analisar solicitações."
}
```

Status: `404 Not Found`

```json
{
  "error": "Solicitação não encontrada."
}
```

## Composição do replay por câmera (gestor dono da arena)

Rotas do app, só para o **gestor (`CLI`) dono da arena** da câmera (`requireRole("CLI")` mais checagem de posse via `arena.id_gestor`): administrador, usuário e outro gestor recebem `403`, câmera inexistente `404` e sem sessão `401`. Diferente das demais rotas de câmera, que também aceitam o administrador. O contrato público usa inglês e camelCase; o banco e as rotas do agente usam português. O agente puxa a configuração a cada 10 minutos, então o editor grava e mostra "aguardando o agente" até `applied.version` alcançar `version`.

Sem linha de composição, a câmera **herda** o padrão do agente (`inherited: true`, `version: null` e os campos com os valores padrão `16:9`, recorte `0.5/0.5/1`, `center`, `padrao`).

```json
{
  "data": {
    "cameraId": "UUID", "inherited": false,
    "aspectRatio": "4:5", "crop": { "x": 0.42, "y": 0.55, "zoom": 1.25 },
    "videoPosition": "high", "background": "ondas",
    "version": 3, "updatedAt": "2026-12-01T10:00:00.000Z", "updatedBy": { "id": "UUID", "name": "Ana" },
    "applied": { "version": 2, "at": "2026-12-01T09:50:00.000Z" },
    "frame": { "url": "https://...", "source": "agent", "width": 1920, "height": 1080, "capturedAt": "2026-12-01T09:00:00.000Z" },
    "agentLastSeenAt": "2026-12-01T10:05:00.000Z"
  }
}
```

`frame.url` do frame do agente é uma URL GET assinada (mesma validade das URLs de vídeo); o frame manual também (fica no bucket privado). `agentLastSeenAt` é o maior `ultimo_contato_em` dos agentes ativos da arena da câmera.

| Rota | Faz | Respostas |
|---|---|---|
| `GET /cameras/{id}/composition` | Devolve a composição (ou os padrões herdados) | `200`; `401`; `403`; `404` |
| `PUT /cameras/{id}/composition` | **Substitui** a composição inteira e incrementa `version` | `200`; `400`; `401`; `403`; `404`; `409 VERSION_CONFLICT` |
| `DELETE /cameras/{id}/composition` | Apaga a composição: a câmera volta a herdar (idempotente). Recriar recomeça em `version: 1` | `200 { message }`; `401`; `403`; `404` |
| `PUT /cameras/{id}/frame` | Registra o frame manual `{ imageKey, width, height }` (`imageKey` é a `key` de `POST /uploads?context=frame`). Substituir um frame manual enfileira o objeto antigo para exclusão. Não altera `version` | `200` (composição); `400`; `401`; `403`; `404` |

Corpo do `PUT /cameras/{id}/composition` (todos os campos são obrigatórios, é substituição e não patch):

```json
{
  "aspectRatio": "4:5",
  "crop": { "x": 0.42, "y": 0.55, "zoom": 1.25 },
  "videoPosition": "high",
  "background": "ondas",
  "expectedVersion": 2
}
```

- `aspectRatio`: `9:16`, `4:5`, `1:1`, `4:3` ou `16:9`. `videoPosition`: `center` ou `high`. `background`: `ondas`, `quadra`, `padrao` ou `liso`. Valor fora da lista retorna `400`.
- `crop.x` e `crop.y` em `[0, 1]` com até 3 casas decimais; `crop.zoom` em `[1, 3]` com até 2 casas. O backend não confere se o recorte cabe no frame.
- `expectedVersion` é a `version` que o editor carregou, ou `null` quando a câmera estava herdando. É obrigatório mesmo quando vale `null`. Se não bater com a versão atual, nada é gravado e a resposta é `409` com `{ "error": { "code": "VERSION_CONFLICT", "message": "..." } }`: duas pessoas não se sobrescrevem em silêncio. A conferência e a gravação são uma só instrução SQL, então gravações simultâneas resultam em um `200` e um `409`.

## Agente da arena

Rotas usadas pelo agente local (`agent-node`) instalado em cada arena. Os dados usam campos em `snake_case`, e os erros seguem o formato padrão da API: `{ "error": { "code": "MIN_INTERVAL", "message": "..." } }`.

**Autenticação:** `Authorization: Bearer <token do agente>`. O token é gerado por arena (`POST /arenas/{id}/agent-token` ou `npm run agent:token -- <id_arena>`) e guardado só como hash SHA-256. Token ausente, inválido ou inativo retorna `401`. Quadra, arena ou replay de outra arena retorna `403`.

**Novas tentativas:** o agente repete indefinidamente respostas `409`, `429` e `5xx`; os demais `4xx` são definitivos. Por isso, violações de regra de negócio respondem `422`.

| Método | Rota | Faz | Respostas |
|---|---|---|---|
| GET | `/api/agent/arenas/{codigo}/config` | Devolve a arena (com a logo) e suas quadras disponíveis, com a câmera ativa (`identificador` = canal do DVR) e os patrocinadores de cada quadra. A arena é identificada pelo código `ARENA-XXXX` | `200`, `400`, `403` |
| POST | `/api/agent/replays` | Cria o replay `pendente` com o horário do clique | `201` criado; `200` reenvio do mesmo clique; `400`; `403`; `404` quadra não encontrada; `422` quadra indisponível, intervalo de 10 s ou `pressed_at` fora da janela |
| POST | `/api/agent/replays/{id}/upload-urls` | Gera URLs `PUT` pré-assinadas para o vídeo e a miniatura | `200`; `409` se não estiver `pendente` ou se expirou; `503` sem storage configurado |
| POST | `/api/agent/replays/{id}/complete` | Confere o vídeo no R2, marca `disponivel` e grava metadados e log de gravação | `200` (idempotente); `409` vídeo ainda não chegou; `503` sem storage |
| DELETE | `/api/agent/replays/{id}` | Descarta o replay `pendente` (falha no recorte) e registra a falha | `204`; `404` |

### POST /arenas/{id}/agent-token

Rota do app (sessão de **administrador**, `Authorization: Bearer <token da sessão>` ou cookie), não do agente. O `id` da arena é escolhido na lista de `GET /arenas`. Gera um novo token para o agente da arena e, na mesma transação, desativa os agentes ativos anteriores dela. Quem usava o token antigo passa a receber `401`.

Sem corpo na entrada. Saída (`201`, com `Cache-Control: no-store`):

```json
{
  "agentId": "UUID",
  "arenaId": "UUID",
  "arenaCode": "ARENA-7K3P",
  "token": "token opaco em base64url",
  "revokedAgents": 1
}
```

O `token` aparece só nesta resposta e deve ir para `agent_token` no `config.json` do agente. O `arenaCode` é o código legível da arena (`ARENA-XXXX`), que identifica a arena no agente. Erros: `400` com `id` inválido, `401` sem sessão, `403` com perfil diferente de administrador e `404` com arena inexistente.

### DELETE /arenas/{id}/agent-token

Rota do app (sessão de **administrador**). Revoga o token da arena sem gerar outro: os agentes ativos dela são desativados (`ativo = false`), não apagados, para manter o histórico. Quem usava o token passa a receber `401`.

Sem corpo na entrada. Saída (`200`):

```json
{
  "arenaId": "UUID",
  "arenaCode": "ARENA-7K3P",
  "revokedAgents": 1
}
```

É idempotente: arena sem token ativo responde `200` com `revokedAgents: 0`. Erros: `400` com `id` inválido, `401` sem sessão, `403` com perfil diferente de administrador e `404` com arena inexistente.

### GET /arenas/agent-tokens

Rota do app (sessão de **administrador**). Lista as arenas com o status do token do agente, para a interface decidir entre "gerar token" (`agent: null`) e "gerar novo" / "revogar". Aceita os mesmos filtros e a mesma paginação de `GET /arenas` (`cidade`, `q`, `page`, `limit`).

```json
{
  "data": [
    {
      "id": "UUID", "codigo": "ARENA-7K3P", "nome": "Arena Exemplo", "cidade": "Fortaleza",
      "agent": { "id": "UUID", "createdAt": "2026-12-01T12:00:00.000Z", "lastContactAt": "2026-12-01T12:05:00.000Z" }
    },
    { "id": "UUID", "codigo": "ARENA-9QW2", "nome": "Arena Sem Agente", "cidade": "Fortaleza", "agent": null }
  ],
  "pagination": { "total": 2, "totalPages": 1, "currentPage": 1, "limit": 10 }
}
```

`agent.lastContactAt` é a última chamada autenticada do agente (`null` se ele nunca se conectou). O token em si nunca é devolvido; ele só aparece na geração. Erros: `400` com filtro inválido, `401` sem sessão e `403` com perfil diferente de administrador.

### GET /api/agent/arenas/{codigo}/config

O `{codigo}` é o código da arena (`ARENA-XXXX`, só maiúsculas e sem `0`, `O`, `1` e `I`), o mesmo `arenaCode` devolvido na geração do token. O UUID não é aceito. Formato inválido retorna `400`. Código de outra arena ou inexistente retorna `403`.

```json
{
  "arena": { "id_arena": "UUID", "codigo_arena": "ARENA-7K3P", "nome": "Arena Exemplo", "foto_url": "https://..." },
  "quadras": [
    {
      "id_quadra": "UUID", "nome": "Quadra 1",
      "camera": {
        "id_camera": "UUID", "identificador": "1",
        "composicao": {
          "versao": 3, "proporcao": "4:5", "recorte": { "x": 0.42, "y": 0.55, "zoom": 1.25 },
          "posicao_video": "alto", "arte_fundo": "ondas"
        }
      },
      "patrocinadores": [{ "id_patrocinador": "UUID", "nome": "Patrocinador X", "foto_url": "https://...", "duracao": 10, "escala": 0.75 }]
    },
    { "id_quadra": "UUID", "nome": "Quadra 2", "camera": null, "patrocinadores": [] }
  ]
}
```

`arena.foto_url` é a URL pública da imagem da arena, que o agente exibe como logo no replay, ou `null` se a arena não tem imagem. Trocar ou remover a imagem em `PATCH /api/arenas/{id}` (`fotoUrl`) vale na leitura seguinte.

`camera.composicao` é a composição da **câmera ativa** da quadra (a primeira ativa por `identificador`; a de câmera inativa fica guardada e só vale quando ela voltar a ser a ativa). `null` significa que a câmera herda o padrão do `config.json` do agente (`aspect_ratio`, ou `9:16`). Os campos de `composicao` seguem o banco, em português: `proporcao` (`9:16`, `4:5`, `1:1`, `4:3` ou `16:9`), `recorte` (`x` e `y` em `[0, 1]`, o centro do recorte como fração da largura e da altura do frame; `zoom` em `[1, 3]`), `posicao_video` (`centro` ou `alto`) e `arte_fundo` (`ondas`, `quadra`, `padrao` ou `liso`). Todos os números chegam como número, não como texto. O backend não confere se o recorte cabe no frame: o agente limita às bordas. `versao` cresce a cada gravação do gestor; o agente confirma a versão em uso em `composition/applied`.

`patrocinadores` lista os patrocinadores vinculados à quadra, ordenados por nome, para o agente aplicar os logos como marca d'água no replay. Quadra sem patrocinador devolve `[]`, e patrocinador sem logo vem com `foto_url: null`. `duracao` é o tempo, em segundos (1 a 30), que a logo fica visível no replay, e `escala` é a fração (0 a 1) do tamanho máximo que ela ocupa, mantendo a proporção (padrão `1`).

### POST /api/agent/replays

Entrada:

```json
{ "id_quadra": "UUID", "pressed_at": "2026-11-19T13:00:00.000Z" }
```

Aplica as mesmas regras do `POST /replays`: quadra disponível, intervalo de 10 s entre replays da quadra (comparando os horários dos cliques), cópia dos patrocinadores, duração de 30 s e expiração em 168 h a partir do clique. `pressed_at` não pode estar mais de 5 minutos no futuro nem ser mais antigo que a retenção.

Saída (`201`):

```json
{
  "id_replay": "UUID", "id_quadra": "UUID", "arquivo_url": null,
  "data_geracao": "2026-11-19", "hora_geracao": "13:00:00",
  "status": "pendente", "criado_em": "2026-11-19T13:00:00.000Z", "expira_em": "2026-11-26T13:00:00.000Z"
}
```

### POST /api/agent/replays/{id}/upload-urls

```json
{
  "expira_em_segundos": 600,
  "video": { "key": "replays/<arena>/<quadra>/2026/11/19/<id>.mp4", "url": "https://...", "method": "PUT", "headers": { "Content-Type": "video/mp4" } },
  "thumb": { "key": "replays/<arena>/<quadra>/2026/11/19/<id>.jpg", "url": "https://...", "method": "PUT", "headers": { "Content-Type": "image/jpeg" } }
}
```

O agente envia os arquivos direto ao R2; o vídeo não passa pelo backend.

### POST /api/agent/replays/{id}/complete

Retorna o replay no mesmo formato da criação, com `status: "disponivel"` e `arquivo_url` com a **chave** do objeto (o bucket é privado; o app recebe URLs temporárias pelas rotas de replay).

Entrada opcional: `{ "duracao_segundos": 27 }`, a duração real do vídeo enviado (número de 1 a 120, arredondado para inteiro). Ausente, o replay mantém 30 s, então agentes antigos continuam funcionando. Fora do intervalo ou de outro tipo, `400`, e o replay segue `pendente`. `GET /replays` e `GET /replays/{id}` devolvem o valor em `duration`.

### POST /api/agent/cameras/{id}/frame-upload-url

Entrada: `{}`. Gera a URL PUT do frame de referência da câmera, um JPG por câmera, sempre sobrescrito (`frames/<id_arena>/<id_camera>.jpg`).

```json
{ "expira_em_segundos": 600, "key": "frames/<arena>/<camera>.jpg", "url": "https://...", "method": "PUT", "headers": { "Content-Type": "image/jpeg" } }
```

Erros: `403` câmera de outra arena, `404` câmera inexistente, `503 STORAGE_UNAVAILABLE` sem armazenamento configurado.

### POST /api/agent/cameras/{id}/frame/complete

Entrada: `{ "largura": 1920, "altura": 1080, "capturado_em": "2026-12-01T10:00:00.000Z" }`. Confere o objeto no armazenamento e registra o frame como o mais recente da câmera (`origem = 'agente'`; vale o último, agente ou upload manual do gestor). Saída (`200`): `{ "capturado_em": "..." }`. Exceção: se o frame atual é manual com menos de 24 h (o gestor enviou para ver algo agora), o agente não o substitui e a resposta traz `{ "capturado_em": "...", "ignorado": true, "motivo": "frame_manual_recente" }` — campos extras que o agente pode ignorar; o objeto dele (`frames/<arena>/<camera>.jpg`, chave fixa) não acumula no bucket. Ao substituir um frame manual, o objeto antigo (`images/frames/…`) é enfileirado em `object_deletion_job` para exclusão assíncrona. Erros: `400` corpo inválido, `403`, `404`, `409` objeto ainda ausente (o agente repete), `422` `capturado_em` mais de 5 minutos no futuro.

### POST /api/agent/cameras/{id}/composition/applied

Entrada: `{ "versao": 3 }` ou `{ "versao": null }`. Grava `versao_aplicada` e `aplicada_em` da composição. `null` quer dizer "estou usando o padrão herdado" e limpa a confirmação. Versão **menor** que a atual é aceita (o agente confirmou uma leitura antiga; o editor segue mostrando "aguardando o agente"). Versão **maior** que a atual, ou qualquer número para câmera sem composição, retorna `422`. Saída (`200`): `{ "versao": 3 }`. Erros: `400`, `403`, `404`, `422`.

### DELETE /api/agent/replays/{id}

Entrada opcional: `{ "reason": "descrição da falha" }` (mesmo campo do `DELETE /replays/{id}`). Marca o replay como `excluido` e grava `gravacao_log` com `resultado = 'falha'`.

## Códigos HTTP utilizados

| Código | Significado |
|---|---|
| 200 | Requisição realizada com sucesso |
| 201 | Recurso criado com sucesso |
| 400 | Dados inválidos ou campos obrigatórios ausentes |
| 401 | Usuário não autenticado ou credenciais inválidas |
| 403 | Usuário autenticado, mas sem permissão |
| 404 | Recurso não encontrado |
| 409 | Conflito com um recurso já existente |
| 422 | Regra de negócio violada |
| 429 | Limite de tentativas excedido |
| 500 | Erro interno do servidor |
| 503 | Serviço dependente (e-mail ou armazenamento) não configurado |

## Observações

Os vídeos devem permanecer disponíveis por até 7 dias. Após esse período, o sistema deverá realizar a exclusão automática.

Cada replay deve possuir vínculo com a quadra em que foi gerado e registrar data e horário da gravação.

O login deve respeitar o limite máximo de tentativas definido nos requisitos do sistema.

Os nomes das rotas, campos, tipos de identificadores e mecanismo de autenticação podem ser ajustados posteriormente de acordo com as tecnologias escolhidas pela equipe, desde que o comportamento definido neste contrato seja mantido.
