# KT — Infraestrutura, Ambiente e Segurança

## 1. Objetivo

Este documento apresenta os procedimentos operacionais para preparar, configurar, iniciar e manter o ambiente de infraestrutura do backend do Repeteco.

Abrange:

- Preparação de uma máquina do zero.
- Configuração das variáveis de ambiente.
- Inicialização em desenvolvimento e produção com Docker Compose.
- Verificação de disponibilidade e consulta de logs.
- Execução de testes e situação da integração contínua.
- Gerenciamento de usuários e perfis.
- Recuperação de senha e rotação de credenciais.
- Cuidados com dados, segredos e armazenamento externo.

Para detalhes sobre a arquitetura interna, organização do código e criação de rotas, consulte `docs/kt/backend-arquitetura.md`.

## 2. Requisitos para preparar o ambiente

### 2.1. Ferramentas necessárias

Para executar o backend com Docker:

- Git.
- Docker Desktop ou Docker Engine.
- Docker Compose V2.
- Acesso ao repositório do backend.

Para executar comandos de desenvolvimento, testes ou scripts diretamente na máquina:

- Node.js 22 ou superior.
- npm.
- PostgreSQL 16 ou superior, quando não for utilizado o banco disponibilizado pelo Docker Compose.

No Windows, os comandos deste documento podem ser executados pelo PowerShell.

### 2.2. Obter o projeto

Clone o repositório:

```powershell
git clone https://github.com/PI2-2026-2-equipe-03/pi2-backend.git
```

Entre no diretório:

```powershell
cd pi2-backend
```

Confira a versão do Node.js, caso vá executar comandos fora dos contêineres:

```powershell
node --version
npm --version
```

### 2.3. Preparar o arquivo de ambiente

Crie o arquivo local a partir do modelo:

```powershell
Copy-Item .env.example .env
```

Edite o `.env` e preencha as configurações necessárias para o ambiente.

Gere uma chave aleatória para `BETTER_AUTH_SECRET` com:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Utilize o resultado como valor de `BETTER_AUTH_SECRET`.

Também configure uma senha forte para `POSTGRES_PASSWORD` e ajuste as origens permitidas em `CORS_ORIGINS` e `BETTER_AUTH_URL`.

**Importante:** o arquivo `.env` contém credenciais e não deve ser enviado ao GitHub, compartilhado em mensagens ou incluído em evidências públicas. O `.env.example` deve conter somente valores de exemplo e configurações não sensíveis.

## 3. Dicionário de variáveis de ambiente

O arquivo `.env.example`, localizado na raiz do repositório, é a referência das variáveis de ambiente.

As variáveis são utilizadas pela aplicação, pelo Docker Compose ou pelos scripts de desenvolvimento e testes.

| Variável | Finalidade | Obrigatoriedade e observações |
|---|---|---|
| `NODE_ENV` | Define o ambiente de execução. | `development` no desenvolvimento e `production` em produção. |
| `HOST` | Endereço de interface utilizado pelo servidor HTTP. | No Docker, utiliza `0.0.0.0`. |
| `PORT` | Porta interna do servidor HTTP. | No Compose, utiliza `3000`. |
| `BACKEND_PORT` | Porta publicada no host para acessar o backend. | Obrigatória no Compose. |
| `POSTGRES_DB` | Nome do banco PostgreSQL. | Obrigatória no Compose. |
| `POSTGRES_USER` | Usuário do PostgreSQL. | Obrigatória no Compose. |
| `POSTGRES_PASSWORD` | Senha do usuário PostgreSQL. | Obrigatória no Compose. Utilize uma senha forte. |
| `POSTGRES_PORT` | Porta do PostgreSQL publicada no host. | Utilizada no desenvolvimento. Padrão sugerido: `5433`. |
| `DATABASE_URL` | String de conexão com PostgreSQL. | Necessária para a aplicação e scripts. No Compose, o backend utiliza o endereço interno `db:5432`. |
| `DB_SSL` | Controla a utilização de TLS na conexão com o banco. | `false` no PostgreSQL local do Compose. |
| `SUPABASE_CA_CERT` | Certificado CA utilizado na conexão TLS com banco remoto. | Opcional; necessário conforme a configuração do banco externo. |
| `DB_POOL_MAX` | Limite de conexões do pool principal do banco. | Obrigatória no Compose. |
| `AUTH_DB_POOL_MAX` | Limite de conexões do pool de autenticação. | Obrigatória no Compose. |
| `AUTH_LOCK_POOL_MAX` | Limite de conexões do pool utilizado pelo controle de bloqueios da autenticação. | Obrigatória no Compose. |
| `BETTER_AUTH_URL` | URL base utilizada pela autenticação. | Obrigatória no Compose; deve corresponder à origem configurada para a aplicação. |
| `BETTER_AUTH_SECRET` | Segredo utilizado pelo Better Auth e pelos mecanismos de autenticação. | Obrigatória. Não compartilhar. |
| `CORS_ORIGINS` | Lista de origens permitidas, separadas por vírgula. | Obrigatória no Compose e deve corresponder às origens autorizadas. |
| `CRON_SECRET` | Segredo de autenticação do endpoint de manutenção agendada. | Opcional; quando configurado, deve ser mantido em segredo. |
| `SMTP_HOST` | Servidor SMTP utilizado no envio de e-mails. | Opcional; necessário para envio real de e-mails. |
| `SMTP_PORT` | Porta do servidor SMTP. | Geralmente `465` para TLS ou `587` para STARTTLS. |
| `SMTP_USER` | Usuário da conta SMTP. | Necessário para autenticação SMTP. |
| `SMTP_PASS` | Senha ou credencial de aplicação SMTP. | Necessária para autenticação SMTP. |
| `EMAIL_FROM` | Remetente dos e-mails transacionais. | Necessária para habilitar o envio. |
| `EMAIL_SUPPORT` | Endereço de suporte exibido nos templates. | Opcional. |
| `MAILPIT_HOST` | Host SMTP usado pelo script de pré-visualização de e-mails. | Opcional; padrão `localhost`. |
| `MAILPIT_SMTP_PORT` | Porta SMTP do Mailpit. | Desenvolvimento; padrão `1025`. |
| `MAILPIT_UI_PORT` | Porta da interface web do Mailpit. | Desenvolvimento; padrão `8025`. |
| `S3_ENDPOINT` | Endpoint do armazenamento compatível com S3, utilizado pelo Cloudflare R2. | Necessário para habilitar o armazenamento. |
| `S3_REGION` | Região do armazenamento S3. | Opcional; padrão `auto`. |
| `S3_PRIVATE_BUCKET` | Bucket privado: replays, miniaturas e frames. | Necessário para habilitar o armazenamento. |
| `S3_PUBLIC_BUCKET` | Bucket público: capas, logos e avatares. Diferente de `S3_PRIVATE_BUCKET`. | Necessário para o upload de imagens públicas. |
| `S3_PUBLIC_URL` | Base de leitura do bucket público. | Necessário para o upload de imagens públicas. |
| `S3_ACCESS_KEY_ID` | Identificador da chave de acesso S3. | Necessário para habilitar o armazenamento. |
| `S3_SECRET_ACCESS_KEY` | Segredo da chave de acesso S3. | Necessário para habilitar o armazenamento. |
| `S3_BACKUP_BUCKET` | Bucket adicional para cópia de imagens. | Opcional. A falha na cópia não interrompe o upload principal. |
| `UPLOAD_URL_TTL_SECONDS` | Validade das URLs temporárias de upload. | Obrigatória no Compose; padrão `600` segundos. |
| `DOWNLOAD_URL_TTL_SECONDS` | Validade das URLs temporárias de download. | Obrigatória no Compose; padrão `3600` segundos. |
| `TEST_DATABASE_URL` | Conexão utilizada pelos testes de integração. | Opcional; deve apontar para um PostgreSQL descartável, nunca para produção. |
| `POSTMAN_RUNNER` | Caminho do executável utilizado para executar a coleção Postman nos testes de integração. | Opcional; sem configuração, o teste correspondente é ignorado. |
| `API_URL` | Endereço base utilizado pelos testes de API. | Opcional; na ausência, utiliza o endereço local padrão `http://localhost:3000/api`. |

A variável `VERCEL` é fornecida pela plataforma Vercel quando aplicável. Não deve ser configurada manualmente como segredo da aplicação.

### 3.1. Variáveis obrigatórias no Docker Compose de produção

O Compose principal valida a presença de algumas variáveis antes de iniciar os contêineres.

Entre elas:

- `POSTGRES_DB`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `BACKEND_PORT`
- `BETTER_AUTH_URL`
- `BETTER_AUTH_SECRET`
- `CORS_ORIGINS`
- `DB_POOL_MAX`
- `AUTH_DB_POOL_MAX`
- `AUTH_LOCK_POOL_MAX`
- `UPLOAD_URL_TTL_SECONDS`
- `DOWNLOAD_URL_TTL_SECONDS`

As integrações SMTP, armazenamento S3 e manutenção agendada podem permanecer desativadas quando suas respectivas variáveis opcionais não estiverem configuradas.

## 4. Inicialização do sistema com Docker Compose

O projeto possui dois arquivos Compose:

- `docker-compose.yml`: configuração principal, destinada à produção.
- `docker-compose.override.yml`: configuração adicional de desenvolvimento, carregada automaticamente pelo comando padrão `docker compose`.

### 4.1. Desenvolvimento

Com o Docker em execução e o `.env` configurado, execute:

```powershell
docker compose up -d --build
```

O ambiente de desenvolvimento utiliza:

- Estágio `dev` do Dockerfile.
- Backend com `tsx watch` e recarga automática.
- Bind mount do código-fonte.
- PostgreSQL com porta publicada no host.
- Mailpit para captura de e-mails.
- Dados sintéticos quando o volume do banco é criado pela primeira vez.

A interface do Mailpit fica disponível em:

```text
http://localhost:8025
```

O SMTP do Mailpit fica disponível localmente na porta `1025`.

O backend do ambiente de desenvolvimento recebe automaticamente a configuração SMTP do Mailpit. Assim, os e-mails gerados durante o desenvolvimento não são enviados a caixas reais.

### 4.2. Produção

Para iniciar utilizando exclusivamente o Compose principal, execute:

```powershell
docker compose -f docker-compose.yml up -d --build
```

Esse comando não carrega o override de desenvolvimento.

O ambiente utiliza:

- Estágio `runner` do Dockerfile.
- Imagem com dependências de produção.
- Código compilado.
- Banco de dados sem porta publicada externamente.
- Rede interna `pi2-net`.
- Volume persistente `tagravado_db_data`.
- Healthcheck do PostgreSQL e do backend.

O backend acessa o PostgreSQL pelo nome do serviço `db`, na porta interna `5432`.

A porta externa da API é definida por `BACKEND_PORT`.

### 4.3. Inicialização do banco

O serviço PostgreSQL utiliza o script:

```text
src/db/docker-init.sh
```

Esse script aplica os arquivos SQL de:

```text
src/db/init/
```

No desenvolvimento, quando o volume é novo, também são aplicados os dados sintéticos disponibilizados em:

```text
src/db/seed/
```

**Atenção:** os scripts de inicialização do PostgreSQL são executados quando o volume de dados é criado pela primeira vez. Alterar arquivos SQL não significa que eles serão reaplicados automaticamente em um volume já existente.

Não remova volumes nem execute novamente scripts de inicialização indiscriminadamente em bancos que contenham dados importantes.

### 4.4. Reinicialização e parada

Para reiniciar o ambiente de desenvolvimento:

```powershell
docker compose restart
```

Para parar os contêineres:

```powershell
docker compose down
```

Para parar a configuração de produção:

```powershell
docker compose -f docker-compose.yml down
```

O comando `down` preserva o volume do banco.

O comando `down -v` remove também os volumes e pode apagar permanentemente os dados armazenados. Utilize-o somente em ambientes descartáveis.

## 5. Verificação de disponibilidade

### 5.1. Conferir os contêineres

No desenvolvimento:

```powershell
docker compose ps
```

Em produção:

```powershell
docker compose -f docker-compose.yml ps
```

Verifique se o banco está saudável e se o backend está em execução.

### 5.2. Conferir o endpoint de saúde

Com a API iniciada, execute:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

A resposta esperada contém:

```json
{
  "status": "ok",
  "timestamp": "..."
}
```

Se `BACKEND_PORT` estiver configurada com outra porta, substitua `3000` pelo valor correspondente.

O endpoint de saúde confirma que a aplicação está respondendo. Para investigar problemas de conexão com o banco ou integrações externas, consulte também os logs.

## 6. Consulta de logs

A aplicação utiliza o logger do Fastify. Os logs são disponibilizados pela saída dos contêineres e podem ser consultados pelo Docker Compose.

### 6.1. Logs do backend

Desenvolvimento:

```powershell
docker compose logs -f backend
```

Produção:

```powershell
docker compose -f docker-compose.yml logs -f backend
```

### 6.2. Logs do banco de dados

Desenvolvimento:

```powershell
docker compose logs -f db
```

Produção:

```powershell
docker compose -f docker-compose.yml logs -f db
```

### 6.3. Consultar as últimas mensagens

Exemplo:

```powershell
docker compose logs --tail=100 backend
```

Para produção:

```powershell
docker compose -f docker-compose.yml logs --tail=100 backend
```

### 6.4. Boas práticas de análise

Ao investigar uma falha:

1. Verifique primeiro o estado dos contêineres.
2. Consulte os logs do backend.
3. Se houver falha de conexão, consulte também os logs do PostgreSQL.
4. Verifique as variáveis de ambiente necessárias à funcionalidade afetada.
5. Consulte os logs novamente após corrigir a configuração.

Não publique logs que contenham credenciais, tokens, dados pessoais ou informações sensíveis.

## 7. Gerenciamento de usuários e perfis

O sistema utiliza perfis de acesso definidos no banco de dados.

Os perfis existentes são:

| Perfil | Descrição |
|---|---|
| `ADM` | Administrador |
| `CLI` | Cliente ou gestor de arena |
| `USR` | Usuário comum |

Novos usuários recebem o perfil padrão `USR`, conforme as regras de inicialização e sincronização de perfis.

A autorização é verificada no backend por meio dos middlewares existentes. O sistema consulta o perfil persistido no banco; não se deve confiar em informações de perfil enviadas pelo frontend.

### 7.1. Solicitação de perfil de gestor

Um usuário autenticado pode solicitar acesso de gestor por:

```http
POST /api/manager-requests
```

A solicitação fica inicialmente com status `PENDING`.

### 7.2. Análise administrativa

Administradores podem consultar as solicitações:

```http
GET /api/manager-requests
```

E analisar uma solicitação:

```http
PATCH /api/manager-requests/:id
```

Os estados possíveis são:

- `PENDING`
- `APPROVED`
- `REJECTED`

Somente solicitações pendentes podem ser processadas. Uma solicitação já analisada não deve ser processada novamente.

Quando uma solicitação é aprovada, o vínculo de gestor com a arena é criado pelo backend.

### 7.3. Controle de permissões

As rotas administrativas utilizam autenticação e verificação de perfil.

Exemplos de regras implementadas:

- Métricas administrativas: perfil `ADM`.
- Consulta e análise de solicitações de gestor: perfil `ADM`.
- Métricas do gestor: perfil `CLI` ou `ADM`, com verificação do vínculo com a arena.
- Emissão de token de agente: perfil `ADM`.

Uma resposta `401` indica ausência de autenticação válida. Uma resposta `403` indica ausência de permissão para executar a operação.

A atribuição de privilégios administrativos deve ser realizada por procedimento controlado, com autorização do responsável pelo ambiente. Não se deve permitir que o próprio usuário altere seu perfil por meio de dados enviados pelo cliente.

## 8. Segurança e recuperação de senha

### 8.1. Requisitos de senha

A autenticação utiliza Better Auth.

As senhas devem respeitar as validações implementadas pelo backend, incluindo:

- Mínimo de 8 caracteres.
- Máximo de 72 caracteres.
- Pelo menos uma letra maiúscula.
- Pelo menos uma letra minúscula.
- Pelo menos um número.
- Pelo menos um caractere especial.

Não armazene senhas em texto puro nem altere diretamente os hashes no banco.

### 8.2. Recuperação de senha

O fluxo próprio de recuperação utiliza:

```http
POST /api/auth/forgot-password
```

Para solicitar a recuperação, o sistema exige que o serviço de e-mail esteja configurado.

O código de recuperação possui validade de 10 minutos e limite de tentativas. A resposta não deve revelar se determinado endereço de e-mail está cadastrado.

- O código permite no máximo 3 tentativas de validação.

Para concluir a recuperação:

```http
POST /api/auth/reset-password
```

Após a redefinição bem-sucedida, as sessões existentes do usuário são removidas e uma notificação de alteração de senha é enviada.

### 8.3. Alteração de senha autenticada

O Better Auth também disponibiliza o fluxo de alteração de senha autenticada:

```http
POST /api/auth/change-password
```

Utilize os mecanismos oficiais de autenticação para alterações de credenciais. Não realize atualizações manuais de hashes no banco.

## 9. Rotação de credenciais e segredos

A rotação de credenciais deve ser planejada para evitar indisponibilidade e impedir que credenciais antigas continuem válidas.

### 9.1. Segredo do Better Auth

Variável:

```text
BETTER_AUTH_SECRET
```

Procedimento:

1. Gere um novo segredo aleatório.
2. Planeje a alteração em uma janela controlada.
3. Atualize o valor no ambiente de execução.
4. Recrie o contêiner do backend.
5. Valide login, sessão, alteração e recuperação de senha.
6. Oriente os usuários a autenticar novamente caso os cookies ou artefatos de autenticação anteriores deixem de ser aceitos.

A alteração também afeta os mecanismos de assinatura utilizados pelos fluxos de recuperação. Códigos antigos de recuperação não devem ser considerados válidos após a troca.

### 9.2. Senha do PostgreSQL

Variável:

```text
POSTGRES_PASSWORD
```

A alteração de `POSTGRES_PASSWORD` no `.env` não modifica automaticamente a senha de um usuário PostgreSQL já existente.

Para rotacionar:

1. Acesse o banco por um canal administrativo.
2. Altere a senha da role PostgreSQL correspondente.
3. Atualize `POSTGRES_PASSWORD` no `.env`.
4. Atualize também qualquer conexão externa que utilize a credencial.
5. Recrie o backend para que ele utilize a nova string de conexão.
6. Valide a conexão e a saúde da API.

Exemplo de alteração SQL, substituindo o usuário e a senha pelos valores reais:

```sql
ALTER ROLE tagravado WITH PASSWORD 'NOVA_SENHA_FORTE';
```

Não remova nem recrie o volume para realizar uma rotação de senha.

### 9.3. Segredos SMTP

Variáveis:

```text
SMTP_USER
SMTP_PASS
```

Procedimento:

1. Gere ou solicite uma nova credencial no provedor SMTP.
2. Atualize as variáveis no ambiente.
3. Recrie o backend.
4. Valide o envio de um e-mail de teste.
5. Revogue a credencial anterior após confirmar o funcionamento da nova.

No Gmail, utilize senha de aplicativo quando aplicável, com verificação em duas etapas habilitada.

Em desenvolvimento, os envios do backend pelo Compose são direcionados ao Mailpit.

### 9.4. Credenciais do Cloudflare R2

Variáveis:

```text
S3_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY
```

Procedimento:

1. Crie uma nova chave de acesso no Cloudflare R2, limitada aos buckets necessários.
2. Atualize as duas variáveis no ambiente.
3. Recrie o backend.
4. Valide a geração e utilização de URLs temporárias.
5. Revogue a chave anterior após confirmar a operação.

O bucket utilizado para armazenamento de mídias deve permanecer privado. O acesso aos objetos é realizado por URLs assinadas e temporárias.

### 9.5. Segredo de manutenção agendada

Variável:

```text
CRON_SECRET
```

O endpoint protegido é:

```http
GET /api/cron/expire-replays
```

A autenticação utiliza:

```http
Authorization: Bearer <CRON_SECRET>
```

Para rotacionar:

1. Gere um novo segredo.
2. Atualize `CRON_SECRET` no backend.
3. Atualize também a credencial utilizada pelo agendador externo.
4. Recrie o backend.
5. Valide a chamada autenticada do agendador.

O endpoint retorna erro quando o segredo não está configurado ou quando o valor recebido não corresponde ao esperado.

### 9.6. Tokens dos agentes de arena

Os tokens dos agentes são credenciais individuais por arena.

Características:

- Gerados com 256 bits de aleatoriedade.
- Armazenados no banco somente como hash SHA-256.
- Exibidos uma única vez durante a emissão.
- A emissão de um novo token desativa os agentes ativos anteriores da mesma arena.

A emissão pode ser realizada por um administrador autenticado:

```http
POST /api/arenas/:id/agent-token
```

Também existe o script:

```powershell
npm run agent:token -- <id_arena>
```

O script exige `DATABASE_URL` configurada e deve ser executado em um ambiente que tenha acesso ao banco e às dependências de desenvolvimento instaladas.

Procedimento de rotação:

1. Identifique a arena e o agente correspondente.
2. Emita um novo token.
3. Copie o valor exibido imediatamente.
4. Atualize `agent_token` no `config.json` do agente.
5. Reinicie o agente.
6. Verifique se a autenticação voltou a funcionar.

A emissão desativa os agentes ativos anteriores na mesma transação em que o novo agente é criado. Portanto, coordene a troca para evitar que o agente permaneça utilizando o token antigo.

## 10. Armazenamento e retenção de mídias

O backend utiliza armazenamento compatível com S3, por meio do Cloudflare R2.

As variáveis necessárias são:

```text
S3_ENDPOINT
S3_REGION
S3_PRIVATE_BUCKET
S3_PUBLIC_BUCKET
S3_PUBLIC_URL
S3_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY
```

O bucket principal (`S3_PRIVATE_BUCKET`) deve permanecer privado. O banco guarda a chave do objeto, e o backend gera URLs temporárias para acesso. Só o `S3_PUBLIC_BUCKET` tem leitura anônima.

Validades padrão:

- Upload: 600 segundos.
- Download: 3600 segundos.

A variável `S3_BACKUP_BUCKET`, quando configurada, permite uma cópia adicional das imagens públicas (exceto avatares). A falha dessa cópia é registrada em log e não interrompe o upload principal.

A retenção de mídias é executada pelo plugin `src/plugins/replay-retention.ts`. Em ambientes Vercel, o plugin não inicia o agendamento interno, pois a retenção deve ser executada pelo agendamento da plataforma.

Para procedimentos de backup e restauração do banco, consulte:

```text
docs/rotina-backup-restore.md
```
### Retenção de replays e exclusão de arquivos

O repositório identifica como vencidos os replays cuja data `expira_em` seja menor ou igual ao horário atual e cujo status ainda não seja `excluido`. O motivo registrado para essas tarefas é `Retenção de 168 horas`.

Ao expirar um replay, o sistema:
- Registra uma tarefa na tabela `media_deletion_job`, caso exista um arquivo associado.
- Atualiza o status do replay para `excluido`.
- Limpa o campo `arquivo_url` do registro do replay. A referência original é preservada na fila para permitir a exclusão do arquivo físico.

O processamento da fila ocorre em lotes de até 100 tarefas por execução. Quando o armazenamento está configurado, o backend tenta remover o arquivo original e sua miniatura. URLs externas antigas são ignoradas, pois não representam objetos armazenados no bucket do backend.

Após a exclusão bem-sucedida, a tarefa é marcada como concluída. Em caso de falha, ela permanece pendente e recebe uma nova data de tentativa, com intervalo crescente até o limite de 24 horas.

**Agendamento:**
- Fora da Vercel, a rotina executa na inicialização do backend e, depois, a cada 24 horas.
- Na Vercel, o agendamento interno é desativado e a execução fica a cargo do agendamento da plataforma.

**Atenção operacional:** embora a fila calcule intervalos de nova tentativa em minutos, o agendamento interno do plugin só dispara novamente a cada 24 horas (ou na próxima inicialização). Portanto, uma nova tentativa pode demorar até a próxima execução programada.

## 11. Integração contínua e validação

### 11.1. Situação atual do CI

Na revisão do repositório utilizada para elaborar este documento, não foi encontrada a pasta `.github/workflows` nem uma pipeline de GitHub Actions configurada.

Portanto, não se deve considerar que os testes e a compilação são executados automaticamente em cada push ou pull request.

As validações abaixo devem ser executadas manualmente antes da entrega de alterações.

### 11.2. Instalação reproduzível

Na raiz do projeto:

```powershell
npm ci
```

O comando instala as dependências conforme o `package-lock.json`.

### 11.3. Testes unitários

```powershell
npm test
```

Executa os testes unitários configurados no Vitest.

### 11.4. Compilação

```powershell
npm run build
```

Executa a compilação TypeScript.

### 11.5. Testes de integração

Configure `TEST_DATABASE_URL` para apontar para um PostgreSQL descartável, com permissão para criar bancos de dados.

Execute:

```powershell
npm run test:integration
```

A suíte cria e remove um banco exclusivo para os testes. Nunca utilize um banco de produção nessa variável.

### 11.6. Testes de API

Com a API iniciada e acessível:

```powershell
npm run test:api
```

A suíte utiliza por padrão:

```text
http://localhost:3000/api
```

Caso seja necessário utilizar outro endereço, configure `API_URL`.

### 11.7. Outros comandos de validação

Os scripts disponíveis também incluem:

```powershell
npm run test:rn
npm run test:es
npm run test:n-es
npm run test:watch
```

A lista completa de scripts está no `package.json`.

Não há script `lint` configurado nesse arquivo na revisão utilizada para este documento.

## 12. Cuidados operacionais

Antes de realizar alterações em ambientes compartilhados ou de produção:

1. Confirme o ambiente e a conexão utilizada.
2. Verifique a disponibilidade de backup recente.
3. Não execute comandos destrutivos sem autorização.
4. Não remova volumes que contenham dados importantes.
5. Não compartilhe arquivos `.env` ou credenciais.
6. Restrinja as chaves de armazenamento aos buckets necessários.
7. Valide a aplicação depois de alterações em credenciais.
8. Consulte os logs em caso de falha.
9. Registre alterações relevantes na documentação e na issue correspondente.

## 13. Referências

| Documento | Finalidade |
|---|---|
| `README.md` | Visão geral, tecnologias e estrutura do repositório. |
| `docs/kt/backend-arquitetura.md` | Arquitetura, organização do código e desenvolvimento de rotas. |
| `docs/rotina-backup-restore.md` | Procedimentos de backup e restauração. |
| `docs/regras-de-negocio-implementadas.md` | Regras de negócio e evidências de validação. |
| `docs/referencias/contrato-api.md` | Contrato e endpoints da API. |
| `.env.example` | Referência das variáveis de ambiente. |
| `docker-compose.yml` | Configuração principal de produção. |
| `docker-compose.override.yml` | Configuração de desenvolvimento. |
| `Dockerfile` | Estágios de construção e execução da aplicação. |
| `package.json` | Scripts e dependências do projeto. |

---

- **Documento:** KT — Infraestrutura, Ambiente e Segurança
- **Localização:** `docs/kt/infraestrutura.md`
- **Projeto:** Repeteco
- **Finalidade:** Transferência de conhecimento para implantação, operação, manutenção e segurança da infraestrutura do backend.