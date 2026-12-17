# Repeteco — Backend

API REST do sistema **Repeteco**, responsável pelas funcionalidades do backend da aplicação, incluindo gerenciamento de arenas, quadras, câmeras e replays.

O backend disponibiliza endpoints HTTP sob o prefixo `/api`, utiliza PostgreSQL para persistência de dados e integra serviços de autenticação, armazenamento de mídias e comunicação com os agentes instalados nas arenas.

## 1. Visão Geral do Sistema

A aplicação foi desenvolvida em TypeScript e utiliza o Fastify para disponibilizar sua API REST.

Principais responsabilidades:

- Disponibilizar endpoints para as funcionalidades do sistema.
- Gerenciar usuários, autenticação e sessões.
- Administrar arenas, quadras, câmeras e patrocinadores.
- Gerenciar registros e operações relacionadas aos replays.
- Integrar-se aos agentes responsáveis pela captura e envio de vídeos.
- Persistir dados no PostgreSQL e utilizar armazenamento compatível com S3 para as mídias.

O servidor é iniciado por `src/server.ts`, enquanto `src/application.ts` concentra a configuração da aplicação, o registro de plugins e as rotas.

O endpoint `GET /api/health` permite verificar a disponibilidade da API.

Para conhecer os procedimentos de instalação, configuração, execução, testes e integrações, consulte o [documento de arquitetura e infraestrutura do backend](docs/kt/backend-arquitetura.md).

## 2. Tecnologias e Versões

As principais tecnologias utilizadas no projeto são:

| Tecnologia | Versão declarada ou utilizada | Finalidade |
|---|---:|---|
| Node.js | 22 | Ambiente de execução |
| TypeScript | `^7.0.2` | Linguagem de desenvolvimento |
| Fastify | `^5.12.5` | Framework HTTP da API |
| PostgreSQL | 16 | Banco de dados relacional |
| `pg` | `^8.23.1` | Conexão com PostgreSQL |
| Zod | `^4.6.5` | Validação de dados e schemas |
| Better Auth | `^1.7.7` | Autenticação e gerenciamento de sessões |
| Vitest | `^5.0.4` | Testes automatizados |
| tsx | `^4.23.15` | Execução de TypeScript em desenvolvimento |
| AWS SDK S3 | `^3.1172.0` | Integração com armazenamento compatível com S3 |
| Nodemailer | `^10.6.1` | Envio de e-mails por SMTP |
| Docker | — | Contêineres da aplicação |
| Docker Compose | — | Orquestração dos serviços |

As versões com `^` representam as faixas declaradas no `package.json`. As versões das imagens de Node.js e PostgreSQL são definidas no `Dockerfile` e no `docker-compose.yml`.

## 3. Estrutura de Diretórios

A estrutura principal do repositório está organizada da seguinte forma:

```text
pi2-backend/
├── docs/
│   ├── evidencias/
│   ├── kt/
│   │   └── backend-arquitetura.md
│   ├── postman/
│   ├── referencias/
│   ├── plano-integracao-agente.md
│   ├── regras-de-negocio-implementadas.md
│   └── rotina-backup-restore.md
│
├── scripts/
│   └── Scripts auxiliares de backup e restauração
│
├── src/
│   ├── controllers/
│   ├── db/
│   ├── http/
│   ├── integration/
│   ├── lib/
│   ├── middlewares/
│   ├── plugins/
│   ├── repositories/
│   ├── schemas/
│   ├── scripts/
│   ├── services/
│   ├── tests/
│   ├── application.ts
│   └── server.ts
│
├── tests/
│   └── Testes de API
│
├── .env.example
├── Dockerfile
├── docker-compose.yml
├── docker-compose.override.yml
├── package.json
├── package-lock.json
└── tsconfig.json
```

### Responsabilidades dos principais diretórios

| Diretório ou arquivo | Responsabilidade |
|---|---|
| `docs/` | Documentação técnica, evidências, referências e materiais de apoio |
| `docs/kt/` | Documentos de transferência de conhecimento (Knowledge Transfer) |
| `scripts/` | Scripts auxiliares para operações de manutenção |
| `src/controllers/` | Endpoints e processamento das requisições HTTP |
| `src/db/` | Inicialização, migrações SQL, seeds e recursos de banco de dados |
| `src/http/` | Tratamento de erros e utilitários HTTP |
| `src/integration/` | Testes de integração |
| `src/lib/` | Funcionalidades e configurações compartilhadas |
| `src/middlewares/` | Autenticação, autorização e validações intermediárias |
| `src/plugins/` | Plugins e integrações registrados no Fastify |
| `src/repositories/` | Operações de persistência e acesso a dados |
| `src/schemas/` | Schemas de validação e documentação |
| `src/scripts/` | Scripts executados pela aplicação |
| `src/services/` | Regras de negócio e funcionalidades reutilizáveis |
| `src/tests/` | Testes unitários |
| `tests/` | Testes de API |
| `src/application.ts` | Configuração da aplicação e registro de rotas |
| `src/server.ts` | Inicialização do servidor |

## 4. Índice de Documentos de KT

A pasta `docs/kt/` reúne os documentos de transferência de conhecimento do backend. Esses materiais apoiam a compreensão da arquitetura, a manutenção do código e a continuidade do desenvolvimento.

| Documento | Descrição |
|---|---|
| [KT — Arquitetura da Infraestrutura de Backend e APIs](docs/kt/backend-arquitetura.md) | Apresenta a arquitetura do backend, tecnologias, organização dos diretórios, configuração do ambiente, execução, testes, integrações e orientações para adicionar novas rotas. |
## Testes

```bash
npm test                  # Testes unitários (src/tests); não precisam de banco nem de API no ar
npm run build             # TypeScript
TEST_DATABASE_URL=postgresql://usuario@127.0.0.1:5433/postgres npm run test:integration
npm run test:api          # Testes de API (tests/); exigem a API no ar em API_URL (padrão http://localhost:3000/api)
npm run db:expire         # Retenção + exclusão de mídias e frames no R2
```

A integração requer PostgreSQL local e permissão de criação de banco. Cria e remove seu próprio banco descartável, sem mocks de banco/autenticação. O envio de e-mail é capturado com `vi.spyOn`; as operações do R2 são simuladas (`vi.spyOn`) durante os testes.

Importe a [coleção Postman](docs/postman/b302.postman_collection.json) para testar as oito rotas do núcleo. A [documentação de evidências](docs/regras-de-negocio-implementadas.md#validação-reproduzível-e-evidências) explica as variáveis e a execução via Newman.

## Integrações

A autenticação nativa Better Auth em `/api/auth/*` permanece disponível, além de `/auth/register` e `/auth/login`. Novos cadastros exigem telefone e senha forte. Replays novos ficam pendentes até um serviço real de captura/processamento fornecer a mídia. Marca d'água e buffer de câmera dependem desse serviço.

Recuperação de senha e os avisos por e-mail (boas-vindas, senha alterada e análise de gestor) exigem o serviço de e-mail configurado (`SMTP_*` e `EMAIL_FROM`, ver `.env.example`). Em dev, use o Mailpit (`docker compose up -d mailpit`).

### Armazenamento de vídeos (Cloudflare R2)

Os vídeos ficam num bucket R2 **privado**. O banco guarda só a chave do objeto (`replays/<arena>/<quadra>/<AAAA>/<MM>/<DD>/<replay>.mp4`), e `GET /replays`, `GET /replays/:id` e `/download` devolvem URLs temporárias.

As variáveis `S3_*` estão descritas no `.env.example`. As credenciais vêm de um token de API do R2 com permissão *Object Read & Write* restrita aos buckets privado (`S3_PRIVATE_BUCKET`) e público (`S3_PUBLIC_BUCKET`).

Ao criar o token (R2 → *Manage API tokens*), a Cloudflare exibe uma única vez o valor do token, o *Access Key ID* e o *Secret Access Key*. A API S3 usa só os dois últimos; o valor do token serve para a API REST da Cloudflare e não é configurado aqui. Restringir o token a esses buckets limita o impacto de um vazamento das credenciais.

Os frames de referência das câmeras (`frames/<arena>/<camera>.jpg`) ficam no mesmo bucket privado e chegam ao editor por URL assinada.

Sem as variáveis `S3_*`, as rotas de upload do agente respondem `503` e as filas de exclusão (`media_deletion_job`, dos replays, e `object_deletion_job`, dos frames de referência) ficam pendentes até o storage ser configurado.

#### Imagens públicas: bucket separado

| Bucket | Variável | Acesso | Conteúdo |
|---|---|---|---|
| privado | `S3_PRIVATE_BUCKET` | sem domínio público e sem `r2.dev` | replays, miniaturas e frames de câmera |
| público | `S3_PUBLIC_BUCKET` | leitura anônima | capas de arena e quadra, logos e avatares |

> **Nunca habilite acesso público no `S3_PRIVATE_BUCKET`.** No R2 a liberação vale para o bucket inteiro.

`POST /uploads` devolve a URL que fica no banco (`foto_url`), lida direto pelo navegador e pelo agente. Por isso há dois endereços:

| Variável | Para quê | Exemplos |
|---|---|---|
| `S3_ENDPOINT` | API S3: escrita e URLs assinadas | `https://<conta>.r2.cloudflarestorage.com`, `http://minio:9000` |
| `S3_PUBLIC_URL` | leitura do bucket público, sem barra final | `https://imagens.repeteco.app`, `http://localhost:9000/repeteco-public` |

Sem `S3_PUBLIC_BUCKET` e `S3_PUBLIC_URL`, ou com o bucket público igual ao privado, o upload de imagens públicas responde `503 STORAGE_UNAVAILABLE`. O frame manual (`?context=frame`) vai para o bucket privado: a resposta traz uma `url` temporária e a `key` a enviar em `PUT /cameras/:id/frame`.

##### Migração de um ambiente que usava um bucket só

1. Crie o bucket público, habilite a leitura anônima e dê ao token acesso a ele.
2. Copie as imagens públicas (repita para `courts`, `sponsors` e `avatars`):
   ```bash
   aws s3 cp s3://<privado>/images/arenas/ s3://<publico>/images/arenas/ --recursive --endpoint-url "$S3_ENDPOINT"
   ```
3. Publique o backend com as novas variáveis (e o front, que passa a enviar `imageKey`).
4. Corrija o banco, informando em `S3_OLD_PUBLIC_URL` a base pública anterior (script idempotente):
   ```bash
   S3_OLD_PUBLIC_URL=https://<base-antiga> npm run db:migrate-image-urls
   ```
5. Desative o acesso público do bucket privado, confira as imagens e apague dele `images/{arenas,courts,sponsors,avatars}/`. Remova também `images/avatars/` do bucket de backup.

O bucket precisa de uma regra de CORS só se algum navegador fizer upload direto; o agente (Node) não precisa.

### Agente da arena

Cada arena roda o `agent-node`, que grava as câmeras e envia os clipes pelas rotas `/api/agent/*` (contrato em [contrato-api.md](docs/referencias/contrato-api.md#agente-da-arena)). O token de uma arena é exibido uma única vez (só o hash SHA-256 fica no banco). Gerar um novo token desativa os anteriores da mesma arena. Há duas formas de gerá-lo:

- pelo app, com sessão de administrador: `POST /api/arenas/{id}/agent-token` (o `id` vem de `GET /api/arenas`);
- pelo terminal:

```bash
npm run agent:token -- <id_arena>
# com Docker: docker compose exec backend npm run agent:token -- <id_arena>
```

Para revogar sem gerar outro, use `DELETE /api/arenas/{id}/agent-token`; `GET /api/arenas/agent-tokens` mostra quais arenas têm token ativo. Em banco existente, aplique `src/db/init/013_agente.sql` uma única vez.

Novos documentos de KT devem ser adicionados a este índice para manter a documentação centralizada e facilitar sua consulta.