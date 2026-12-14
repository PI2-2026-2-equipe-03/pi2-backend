# Spec (pi2-frontend): exibir a miniatura do replay

## Objetivo

Usar a miniatura (JPG) enviada pelo agente como capa do replay, no lugar de baixar o vídeo para pintar um frame.

## Contrato

`GET /replays` (em cada item) e `GET /replays/{id}` passam a retornar:

```ts
thumbnailUrl: string | null
```

- URL temporária, com a mesma validade da URL do vídeo. Não persistir nem montar no front.
- `null`: vídeo com URL externa (legado).
- Pode responder `404`: o envio da miniatura pelo agente não é obrigatório.
- `POST /replays` e `GET /replays/{id}/download` não mudam.

**Dependência:** o backend da branch `alanbfx/fix-retorno-miniatura-replay` precisa estar publicado. Sem o campo, o front deve se comportar como hoje.

## Ordem de exibição

1. `thumbnailUrl` em `<img>`;
2. se ausente ou com erro, o frame do vídeo (comportamento atual);
3. se o vídeo também falhar, `MediaPlaceholder`.

## Mudanças

| Arquivo | Mudança |
|---|---|
| `src/lib/api/replays.ts` | `thumbnailUrl?: string \| null` em `ReplayDto` e `ReplayDetailDto`. |
| `src/lib/types.ts` | `thumbnailUrl: string` em `ReplayView` e `ReplayDetailView` (`''` quando não há). Atualizar o comentário sobre a capa ser um frame do vídeo. |
| `src/lib/api/mappers.ts` | `thumbnailUrl: dto.thumbnailUrl ?? ''` em `toReplayView` e `toReplayDetailView`. |
| `src/components/replay-thumb.tsx` | Nova prop `poster?: string`, seguindo a ordem acima. |
| `src/pages/app/components/replay-card.tsx` | Passar `poster={resolveMediaUrl(replay.thumbnailUrl)}`. |
| `src/components/featured-card.tsx` | Idem. |
| `src/pages/app/quadras.tsx` | Idem. |
| `src/pages/app/replay-detail.tsx` | Passar `poster` ao `ReplayPlayer`, repassando ao `<video>`. |
| `src/lib/mocks.ts` e `src/lib/api/mocks/replays.ts` | Incluir o campo (`''` nas views, `null` ou a view nos DTOs). |

## Cuidados

- Guardar **qual** URL falhou, como em `MediaThumb` (`failedSrc`), e não um booleano: as URLs assinadas mudam a cada refetch e o card precisa tentar de novo. Vale também para o `failed` atual do vídeo.
- No `<img>`: `alt=""`, `aria-hidden` e `loading="lazy"`.
- `featured-card.tsx` usa `max-md:[&:is(img)]:hidden` para esconder a arte do placeholder no celular. Esse seletor também esconderia a miniatura: restringir ao placeholder.
- Um `poster` com `404` no player apenas fica em branco; não precisa de tratamento extra.

## Critérios de aceite

- Listagem, destaque da home e tela de quadras mostram o JPG, sem requisitar o MP4.
- O player do detalhe exibe o JPG antes do play.
- Sem miniatura ou com `404`, a capa continua aparecendo pelo vídeo.
- No celular, o destaque mostra a miniatura.
- `npm run build`, `npm run lint` e `npm test` passam.
