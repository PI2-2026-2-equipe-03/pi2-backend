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

Novos documentos de KT devem ser adicionados a este índice para manter a documentação centralizada e facilitar sua consulta.